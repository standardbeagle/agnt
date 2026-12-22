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
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// The license service (docs/design/2026-12-09-license-service.md) issues
// seat licenses signed by an online key. The binary talks to it only when a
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

// Device is what redeem saves beside the license so refresh can ask for the
// same seat again. The token is a bearer credential fixed for the device's
// life; Server is the origin it may be sent to, and nothing else.
type Device struct {
	Server string `json:"server"`
	Token  string `json:"device_token"`
	SeatID string `json:"seat_id"`
}

// ErrNoDevice means no redeem has happened on this machine.
var ErrNoDevice = errors.New("license: this machine has not redeemed a seat; run `agnt license redeem <code>` from your claim link")

// errDeviceDamaged means the device record is there and holds nothing usable.
var errDeviceDamaged = errors.New("damaged; redeem again from your claim link")

func devicePath() string { return filepath.Join(filepath.Dir(statePath()), "license.device") }

// SaveDevice writes the device record atomically at mode 600.
func SaveDevice(d Device) error {
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return writeAtomic(devicePath(), b)
}

// LoadDevice reads the device record, or ErrNoDevice.
func LoadDevice() (Device, error) {
	var d Device
	b, err := os.ReadFile(devicePath())
	if errors.Is(err, os.ErrNotExist) {
		return d, ErrNoDevice
	}
	if err != nil {
		return d, err
	}
	if err := json.Unmarshal(b, &d); err != nil || d.Server == "" || d.Token == "" || d.SeatID == "" {
		return Device{}, fmt.Errorf("license: %s is %w", devicePath(), errDeviceDamaged)
	}
	return d, nil
}

// RemoveDevice deletes the device record. Absent is not an error.
func RemoveDevice() error {
	err := os.Remove(devicePath())
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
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
	if _, err := readInstalled(); err != nil {
		return nil, fmt.Errorf("the code was not used: %w", err)
	}
	if err := checkWritable(); err != nil {
		return nil, fmt.Errorf("the code was not used: the license cannot be saved on this machine: %w", err)
	}
	reply, err := callService(ctx, client, origin+"/v1/redeem", "", map[string]string{"code": code})
	if err != nil {
		return nil, err
	}
	if reply.DeviceToken == "" {
		return nil, errors.New("license server reply is missing the device token")
	}
	payload, err := acceptReply(reply, "")
	if err != nil {
		return nil, err
	}
	out, err := install(reply.License, &Device{Server: origin, Token: reply.DeviceToken, SeatID: payload.SeatID}, false)
	if err != nil {
		return nil, fmt.Errorf("%w. The code is used up: open your claim link again for a new one", err)
	}
	return out, nil
}

// refreshRecord picks the seat to refresh: the one in use, then one set aside
// (the newest first). savedID is empty for the record beside the installed
// license.
func refreshRecord(cur installed) (d Device, savedID string, err error) {
	if cur.device != nil {
		return *cur.device, "", nil
	}
	// A damaged record is reported rather than passed over for another seat's.
	if _, err := LoadDevice(); !errors.Is(err, ErrNoDevice) {
		return d, "", err
	}
	all, err := List()
	if err != nil {
		return d, "", err
	}
	var found *Saved
	for i, s := range all {
		if s.record.Device == nil {
			continue
		}
		if found == nil || cur.payload != nil && s.SeatID == cur.payload.SeatID {
			found = &all[i]
		}
	}
	if found == nil {
		return d, "", ErrNoDevice
	}
	return *found.record.Device, found.ID, nil
}

// Refresh asks the server this machine redeemed with for the seat's current
// license and installs it. When a better license of another seat, or a
// hand-issued one, is in use, that one is kept and the seat's license is
// updated where it was set aside. The device token does not change, so a lost
// reply is simply retried.
func Refresh(ctx context.Context, client *http.Client) (*Outcome, error) {
	cur, err := readInstalled()
	if err != nil {
		return nil, err
	}
	d, savedID, err := refreshRecord(cur)
	if err != nil {
		return nil, err
	}
	origin, err := ServerOrigin(d.Server)
	if err != nil {
		return nil, fmt.Errorf("saved license server: %w", err)
	}
	reply, err := callService(ctx, client, origin+"/v1/refresh", d.Token, map[string]string{})
	if err != nil {
		return nil, err
	}
	payload, err := acceptReply(reply, d.SeatID)
	if err != nil {
		return nil, err
	}
	have := cur.payload
	if have == nil || have.SeatID != payload.SeatID {
		have = nil
		if r, err := readSaved(savedID); err == nil && r.License != "" {
			if p, err := Validate(r.License); err == nil && p.SeatID == payload.SeatID {
				have = p
			}
		}
	}
	// Never replace a seat's license with one that ends sooner.
	if have != nil && payload.Expiry.Before(have.Expiry) {
		return nil, fmt.Errorf("license server sent a license ending %s, before the installed one (%s); keeping the installed one",
			payload.Expiry.Format("2006-01-02"), have.Expiry.Format("2006-01-02"))
	}
	// For the seat in use the server's answer is the current truth, also when
	// the team's plan now grants less.
	inUse := cur.payload != nil && cur.payload.SeatID == payload.SeatID
	out, err := install(reply.License, &d, inUse)
	if err != nil {
		return nil, err
	}
	if inUse && out.SavedID != "" {
		// The seat's earlier license, which this one supersedes.
		if err := os.Remove(savedPath(out.SavedID)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("license refreshed, but removing the seat's old one failed: %w", err)
		}
		out.SavedID, out.Other = "", nil
	}
	if err := dropSuperseded(payload, out.SavedID); err != nil {
		return nil, fmt.Errorf("license refreshed, but removing the seat's old one failed: %w", err)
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
		return nil, fmt.Errorf("license server sent a license that does not verify: %w", err)
	}
	if payload.SeatID == "" {
		return nil, errors.New("license server sent a license that is not for a seat")
	}
	if wantSeat != "" && payload.SeatID != wantSeat {
		return nil, fmt.Errorf("license server sent a license for seat %s, not this machine's seat %s", payload.SeatID, wantSeat)
	}
	return payload, nil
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
		return reply, fmt.Errorf("license server: %s (%d)", msg, resp.StatusCode)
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
