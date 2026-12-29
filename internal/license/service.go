package license

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// The license service (docs/design/2026-12-09-license-service.md) issues
// seat licenses signed by a key the root certified. The binary talks to it only when a
// person runs `agnt license redeem` or `agnt license refresh`; Pro itself
// never needs the network.

// DefaultServer is the license service's origin.
const DefaultServer = "https://agnt.standardbeagle.com"

// ServerEnv overrides the server for redeem only (refresh uses the origin
// saved at redeem time).
const ServerEnv = "AGNT_LICENSE_SERVER"

const (
	serviceTimeout   = 15 * time.Second
	maxServiceReply  = 64 << 10
	maxServiceErrLen = 200
)

// Device is what redeem saves so refresh can ask for the same seat again. The
// token is a bearer credential fixed for the device's life; Server is the
// origin it may be sent to, and nothing else.
type Device struct {
	Server string `json:"server"`
	Token  string `json:"device_token"`
	SeatID string `json:"seat_id"`
	// Spare are further tokens of the seat, to try when the server no longer
	// knows Token: those of redeems whose license could not be used here, so
	// that nothing showed which token is the good one. Newest first.
	Spare []SpareToken `json:"spare,omitempty"`
}

// SpareToken is a token with the origin it may be sent to.
type SpareToken struct {
	Server string `json:"server"`
	Token  string `json:"device_token"`
}

// maxSpare is how many spare tokens a seat keeps: the server knows at most
// three devices of a seat.
const maxSpare = 3

// withSpare adds a token to try after the ones d has.
func (d Device) withSpare(server, token string) Device {
	spare := []SpareToken{{Server: server, Token: token}}
	for _, s := range d.Spare {
		if s != spare[0] && len(spare) < maxSpare {
			spare = append(spare, s)
		}
	}
	d.Spare = spare
	return d
}

// ErrNoDevice means no redeem has happened on this machine.
var ErrNoDevice = errors.New("license: this machine has not redeemed a seat; run `agnt license redeem <code>` from your claim link")

// devicePath is where versions up to 0.18 kept their one device record. It is
// read, never written: a seat's own file takes precedence over it.
func devicePath() string { return filepath.Join(filepath.Dir(statePath()), "license.device") }

func seatPath(seat string) string {
	return filepath.Join(savedDir(), "seat-"+shortHash(seat)+".json")
}

// errDamaged means a device record holds nothing usable.
var errDamaged = errors.New("damaged; redeem again from your claim link")

// SaveDevice writes the seat's device record atomically at mode 600,
// replacing an earlier one of the same seat.
func SaveDevice(d Device) error {
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return writeAtomic(seatPath(d.SeatID), b)
}

func readDevice(path string) (Device, error) {
	var d Device
	b, err := os.ReadFile(path)
	if err != nil {
		return d, err
	}
	if err := json.Unmarshal(b, &d); err != nil || d.Server == "" || d.Token == "" || d.SeatID == "" {
		return Device{}, fmt.Errorf("license: %s is %w", path, errDamaged)
	}
	return d, nil
}

// LoadDevice reads a seat's device record, or ErrNoDevice.
func LoadDevice(seat string) (Device, error) {
	d, err := readDevice(seatPath(seat))
	if !errors.Is(err, os.ErrNotExist) {
		return d, err
	}
	d, err = readDevice(devicePath())
	if errors.Is(err, os.ErrNotExist) || err == nil && d.SeatID != seat {
		return Device{}, ErrNoDevice
	}
	return d, err
}

// loadDevices reads every device record, the newest first. Records that cannot
// be read come back in bad: they must not hide the others.
func loadDevices() (devices []Device, bad []Saved, err error) {
	entries, err := os.ReadDir(savedDir())
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	var paths []string
	for _, e := range entries {
		if n := e.Name(); strings.HasPrefix(n, "seat-") && strings.HasSuffix(n, ".json") {
			paths = append(paths, filepath.Join(savedDir(), n))
		}
	}
	at := map[string]time.Time{}
	for _, p := range append(paths, devicePath()) {
		if info, err := os.Stat(p); err == nil {
			at[p] = info.ModTime()
		}
	}
	sort.SliceStable(paths, func(i, j int) bool { return at[paths[i]].After(at[paths[j]]) })
	seen := map[string]bool{}
	for _, p := range append(paths, devicePath()) {
		d, err := readDevice(p)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			bad = append(bad, Saved{ID: filepath.Base(p), Status: Status{State: StateInvalid}, Err: err})
			continue
		}
		if !seen[d.SeatID] {
			seen[d.SeatID] = true
			devices = append(devices, d)
		}
	}
	return devices, bad, nil
}

// removeDevice deletes a seat's device record.
func removeDevice(seat string) error {
	if d, err := readDevice(devicePath()); err == nil && d.SeatID == seat {
		if err := removeFile(devicePath()); err != nil {
			return err
		}
	}
	return removeFile(seatPath(seat))
}

// ServerOrigin checks a license server address and returns its origin
// (scheme://host[:port]). HTTPS is required, except plain HTTP to a loopback
// host for local testing. A path, query, fragment or user info is refused so
// a token can only ever go to the origin named.
func ServerOrigin(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("license server %q is not a URL", raw)
	}
	if u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("license server %q must be an origin, like %s", raw, DefaultServer)
	}
	switch u.Scheme {
	case "https":
	case "http":
		if !isLoopbackHost(u.Hostname()) {
			return "", fmt.Errorf("license server %q must use https (http only on loopback)", raw)
		}
	default:
		return "", fmt.Errorf("license server %q must use https", raw)
	}
	return u.Scheme + "://" + u.Host, nil
}

func isLoopbackHost(h string) bool {
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// RedeemServer picks the server for redeem: the flag, then ServerEnv, then
// DefaultServer.
func RedeemServer(flag string) string {
	if flag != "" {
		return flag
	}
	if v := strings.TrimSpace(os.Getenv(ServerEnv)); v != "" {
		return v
	}
	return DefaultServer
}

type serviceReply struct {
	License     string `json:"license"`
	DeviceToken string `json:"device_token"`
	Error       string `json:"error"`
}

// Redeem exchanges a one-time code from a claim link for a seat license and a
// device token, verifies the license, and installs both. A better license
// already in use is kept: the seat's license and device record are then set
// aside, because the code cannot be used twice.
func Redeem(ctx context.Context, client *http.Client, server, code string) (*Outcome, error) {
	origin, err := ServerOrigin(server)
	if err != nil {
		return nil, err
	}
	code = strings.TrimSpace(code)
	if code == "" {
		return nil, errors.New("license: the redeem code is empty")
	}
	// The code works once. Find out now what would keep us from saving the
	// answer, while the code is still good.
	if err := locked(func() error {
		if _, _, err := readInstalled(); err != nil {
			return err
		}
		return checkWritable()
	}); err != nil {
		return nil, fmt.Errorf("the code was not used: the license could not be saved on this machine: %w", err)
	}
	reply, err := callService(ctx, client, origin+"/v1/redeem", "", map[string]string{"code": code})
	if err != nil {
		return nil, err
	}
	if reply.DeviceToken == "" {
		return nil, errors.New("license server reply is missing the device token")
	}
	// The code is spent. The device record is saved before anything else: from
	// there on `agnt license refresh` fetches the license again.
	const newCode = "The code is used up: open your claim link again for a new one"
	payload, refused := acceptReply(reply, "")
	seat := claimedSeat(reply.License)
	if refused == nil {
		seat = payload.SeatID
	}
	if seat == "" {
		return nil, fmt.Errorf("%w. %s", refused, newCode)
	}
	saved := false
	var out *Outcome
	err = locked(func() error {
		// A reply that is refused may be fine for a newer agnt or a right clock.
		// It only claims its seat, and the record here may work or may be dead:
		// keep both, and let refresh find out.
		d := Device{Server: origin, Token: reply.DeviceToken, SeatID: seat}
		if have, err := LoadDevice(seat); refused != nil && err == nil {
			d = have.withSpare(origin, reply.DeviceToken)
		}
		if err := SaveDevice(d); err != nil {
			return fmt.Errorf("saving the device record: %w", err)
		}
		saved = true
		if refused != nil {
			// Judged again, now that the seat is here: the way out may be refresh.
			if _, err := acceptReply(reply, ""); err != nil {
				return err
			}
		}
		// A damaged record of an older version named a seat nobody can tell any
		// more. This redeem is the way out it asks for.
		if _, err := readDevice(devicePath()); errors.Is(err, errDamaged) {
			if err := removeFile(devicePath()); err != nil {
				return fmt.Errorf("removing the damaged %s: %w", devicePath(), err)
			}
		}
		out, err = install(reply.License, keepBetter)
		return err
	})
	switch {
	case err == nil:
		return out, nil
	case !saved:
		return nil, fmt.Errorf("%w. %s", err, newCode)
	}
	return nil, fmt.Errorf("%w. Your seat is saved and needs no new code: once that is fixed, run `agnt license refresh %s`", err, seat)
}

// refreshDevice picks the seat to refresh. ref is a seat id or the id of a
// saved license. Empty means the seat in use, or else the one redeemed last; a
// trial's seat, in use or not, comes after every other one, because a trial is
// never renewed.
func refreshDevice(ref string) (Device, error) {
	if ref != "" {
		seat := ref
		if blob, err := readSaved(ref); err == nil {
			seat = claimedSeat(blob) // also when it no longer verifies
		} else if !errors.Is(err, ErrNoSaved) {
			return Device{}, err
		}
		return LoadDevice(seat)
	}
	blob, cur, err := readInstalled()
	if err != nil {
		return Device{}, err
	}
	// The seat of the license in use, also when that no longer verifies.
	if seat := claimedSeat(blob); seat != "" && (cur == nil || !cur.Trial()) {
		if d, err := LoadDevice(seat); !errors.Is(err, ErrNoDevice) {
			return d, err
		}
	}
	devices, bad, err := loadDevices()
	if err != nil {
		return Device{}, err
	}
	trial := map[string]bool{}
	if saved, err := savedLicenses(); err == nil {
		for _, s := range saved {
			if p := s.Status.Payload; p != nil && p.Trial() {
				trial[p.SeatID] = true
			}
		}
	}
	if cur != nil && cur.Trial() {
		trial[cur.SeatID] = true
	}
	for _, d := range devices {
		if !trial[d.SeatID] {
			return d, nil
		}
	}
	switch {
	case cur != nil && cur.Trial():
		return LoadDevice(cur.SeatID)
	case len(devices) > 0:
		return devices[0], nil
	case len(bad) > 0:
		return Device{}, bad[0].Err
	}
	return Device{}, ErrNoDevice
}

// Refresh asks the server a seat was redeemed with for its current license and
// installs it (refreshDevice explains ref). When a better license of another
// seat, or a hand-issued one, is in use, that one is kept and the seat's
// license is updated where it was set aside. The device token does not change,
// so a lost reply is simply retried.
func Refresh(ctx context.Context, client *http.Client, ref string) (*Outcome, error) {
	// Read first: a deactivate from here on is noticed under the lock.
	before, _, err := readInstalled()
	if err != nil {
		return nil, err
	}
	d, err := refreshDevice(ref)
	if err != nil {
		return nil, err
	}
	reply, works, dead, err := askWithTokens(ctx, client, d)
	if err != nil {
		return nil, err
	}
	payload, err := acceptReply(reply, d.SeatID)
	if err != nil {
		return nil, err
	}
	var out *Outcome
	err = locked(func() error {
		// A deactivate during the network call wins: it took the seat's record,
		// or the license that was in use.
		now, _, err := readInstalled()
		if err != nil {
			return err
		}
		if _, err := LoadDevice(d.SeatID); errors.Is(err, ErrNoDevice) || before != "" && now == "" {
			return errDeactivated
		}
		orderErr := preferToken(d.SeatID, works, dead)
		if out, err = installRefreshed(strings.TrimSpace(reply.License), payload, ref); err != nil {
			return err
		}
		if orderErr != nil && out.Warning == "" {
			// The next refresh asks with the old token first again, no more.
			out.Warning = "the order of the seat's tokens could not be saved: " + orderErr.Error()
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// errDeactivated ends a refresh that a deactivate overtook.
var errDeactivated = errors.New("license: this license was deactivated while it was being refreshed; nothing was installed")

// tokens lists every token of the seat, the one to try first first.
func (d Device) tokens() []SpareToken {
	return append([]SpareToken{{Server: d.Server, Token: d.Token}}, d.Spare...)
}

// askWithTokens asks for the seat's license with its token, and goes on to the
// spare ones when the server does not know that token, or when it cannot be
// reached and a spare one belongs to another server. Any other answer stands.
// It returns the token that worked, and the dead ones the server refused.
func askWithTokens(ctx context.Context, client *http.Client, d Device) (reply serviceReply, works SpareToken, dead []SpareToken, err error) {
	down := map[string]bool{}
	var unknown, unreachable error
	for _, t := range d.tokens() {
		origin, err := ServerOrigin(t.Server)
		if err != nil {
			return serviceReply{}, t, nil, fmt.Errorf("saved license server: %w", err)
		}
		if down[origin] {
			continue
		}
		reply, err := callService(ctx, client, origin+"/v1/refresh", t.Token, map[string]string{})
		var refused *serviceError
		switch {
		case err == nil:
			return reply, t, dead, nil
		case !errors.As(err, &refused):
			down[origin] = true
			if unreachable == nil {
				unreachable = err
			}
		case refused.status == http.StatusUnauthorized:
			dead = append(dead, t)
			if unknown == nil {
				unknown = err
			}
		default:
			return reply, t, nil, err
		}
	}
	if unreachable != nil {
		return serviceReply{}, works, nil, unreachable // trying again later may help
	}
	return serviceReply{}, works, nil, unknown
}

// preferToken puts the token that works first in the seat's record and drops
// the dead ones. The caller holds the lock, and the record is read again under
// it: another command may have replaced or removed it during the network call,
// and then it is left as it is.
func preferToken(seat string, works SpareToken, dead []SpareToken) error {
	if len(dead) == 0 {
		return nil
	}
	d, err := LoadDevice(seat)
	if err != nil || !slices.Contains(d.tokens(), works) {
		return nil
	}
	next := Device{Server: works.Server, Token: works.Token, SeatID: seat}
	for _, t := range d.tokens() {
		if t != works && !slices.Contains(dead, t) {
			next.Spare = append(next.Spare, t)
		}
	}
	return saveDevice(next)
}

// saveDevice is SaveDevice; tests make it fail.
var saveDevice = SaveDevice

// installRefreshed installs the license a refresh of ref fetched, and removes
// the seat's older ones that it supersedes: those that end no later and grant
// nothing more.
func installRefreshed(blob string, p *Payload, ref string) (*Outcome, error) {
	// Never replace a seat's license with one that ends sooner; install checks
	// the one in use.
	if old, err := readSaved(ref); err == nil {
		// Judged by what the new license says too: one that it withdraws is no
		// reason to refuse it.
		known := loadRevocations()
		if fresh, k, err := openLicense(blob); err == nil {
			known.learn(blob, fresh, k)
		}
		if have, _, err := verify(old, known); err == nil && have.SeatID == p.SeatID && have.Trial() == p.Trial() && p.ServesUntil().Before(have.ServesUntil()) {
			return nil, errors.Join(endsSooner(p, have), known.save()) // as in install
		}
	}
	out, err := install(blob, refreshSeat)
	if err != nil {
		return nil, err
	}
	older, err := savedOfSeat(p.SeatID)
	if err != nil {
		return nil, fmt.Errorf("license refreshed, but looking for the seat's old ones failed: %w", err)
	}
	for _, s := range older {
		have := s.Status.Payload
		if s.ID == shortHash(blob) || p.Trial() && !have.Trial() || have.ServesUntil().After(p.ServesUntil()) || len(lacks(p, have)) > 0 {
			continue
		}
		if err := removeFile(savedPath(s.ID)); err != nil {
			return nil, fmt.Errorf("license refreshed, but removing the seat's old one failed: %w", err)
		}
	}
	return out, nil
}

// acceptReply verifies a service reply: a license that validates against the
// trusted keys and is for a seat (the same seat when wantSeat is set).
func acceptReply(r serviceReply, wantSeat string) (*Payload, error) {
	if r.License == "" {
		return nil, errors.New("license server reply is missing the license")
	}
	payload, _, err := ValidateKey(r.License)
	if err != nil {
		return nil, &replyError{err}
	}
	if payload.SeatID == "" {
		return nil, errors.New("license server sent a license that is not for a seat")
	}
	if wantSeat != "" && payload.SeatID != wantSeat {
		return nil, fmt.Errorf("license server sent a license for seat %s, not this machine's seat %s", payload.SeatID, wantSeat)
	}
	return payload, nil
}

// serviceError is the server's refusal of a request.
type serviceError struct {
	status int
	msg    string
}

func (e *serviceError) Error() string { return fmt.Sprintf("license server: %s (%d)", e.msg, e.status) }

// replyError is the refusal of a license the server sent.
type replyError struct{ err error }

func (e *replyError) Unwrap() error { return e.err }

func (e *replyError) Error() string {
	return "the license server sent a license that cannot be used here: " + Explain(e.err)
}

func callService(ctx context.Context, client *http.Client, endpoint, token string, body any) (serviceReply, error) {
	var reply serviceReply
	// A bearer token must reach only the saved origin, so redirects are never
	// followed: a 3xx is reported as an error.
	c := http.Client{Timeout: serviceTimeout}
	if client != nil {
		c = *client
	}
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	b, _ := json.Marshal(body)
	ctx, cancel := context.WithTimeout(ctx, serviceTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(b))
	if err != nil {
		return reply, err
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.Do(req)
	if err != nil {
		return reply, fmt.Errorf("reaching the license server: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxServiceReply+1))
	if err != nil {
		return reply, fmt.Errorf("reading the license server reply: %w", err)
	}
	if len(raw) > maxServiceReply {
		return reply, errors.New("license server reply is too large")
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return reply, fmt.Errorf("license server answered %d with something that is not JSON", resp.StatusCode)
	}
	if resp.StatusCode != http.StatusOK {
		msg := cleanServerText(reply.Error)
		if msg == "" {
			msg = http.StatusText(resp.StatusCode)
		}
		return reply, &serviceError{status: resp.StatusCode, msg: msg}
	}
	return reply, nil
}

// cleanServerText keeps a server's error sentence printable and short before
// it reaches a terminal.
func cleanServerText(s string) string {
	s = strings.Map(func(r rune) rune {
		// Control and format characters (including bidi overrides) could
		// rearrange what the terminal shows.
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == utf8.RuneError {
			return -1
		}
		return r
	}, s)
	if r := []rune(s); len(r) > maxServiceErrLen {
		s = string(r[:maxServiceErrLen])
	}
	return strings.TrimSpace(s)
}
