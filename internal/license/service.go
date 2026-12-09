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
		return Device{}, fmt.Errorf("license: %s is damaged; redeem again from your claim link", devicePath())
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
// device token, verifies the license, and installs both. It returns the
// installed payload.
func Redeem(ctx context.Context, client *http.Client, server, code string) (*Payload, error) {
	origin, err := ServerOrigin(server)
	if err != nil {
		return nil, err
	}
	code = strings.TrimSpace(code)
	if code == "" {
		return nil, errors.New("license: the redeem code is empty")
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
	// The license first: if the device record then fails, Pro still works
	// and the error says to redeem again for refreshes.
	if err := Save(reply.License); err != nil {
		return nil, fmt.Errorf("saving the license: %w", err)
	}
	if err := SaveDevice(Device{Server: origin, Token: reply.DeviceToken, SeatID: payload.SeatID}); err != nil {
		return nil, fmt.Errorf("license installed, but saving the device token failed (redeem again to enable refresh): %w", err)
	}
	return payload, nil
}

// Refresh asks the server this machine redeemed with for the seat's current
// license, installs it, and returns the payload. The device token does not
// change, so a lost reply is simply retried.
func Refresh(ctx context.Context, client *http.Client) (*Payload, error) {
	d, err := LoadDevice()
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
	// Never replace the installed license with one that ends sooner.
	if blob, lerr := Load(); lerr == nil {
		if cur, _, verr := ValidateKey(blob); verr == nil && cur.SeatID == payload.SeatID && payload.Expiry.Before(cur.Expiry) {
			return nil, fmt.Errorf("license server sent a license ending %s, before the installed one (%s); keeping the installed one",
				payload.Expiry.Format("2006-01-02"), cur.Expiry.Format("2006-01-02"))
		}
	}
	if err := Save(reply.License); err != nil {
		return nil, fmt.Errorf("saving the license: %w", err)
	}
	return payload, nil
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

// writeAtomic writes b to path through a temp file and rename, at mode 600.
func writeAtomic(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+"-*.tmp")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(b); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(name, path)
}
