package license

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"
)

// serviceFixture trusts a fresh root key, isolates the state dir, and returns
// a minting helper.
func serviceFixture(t *testing.T) func(seat string) string {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	priv, pub := keypair(t)
	t.Cleanup(SetVerifyKeyForTest(pub))
	return func(seat string) string {
		n := time.Now().UTC()
		blob, err := Mint(priv, &Payload{Email: "dev@example.com", IssuedAt: n, Expiry: n.Add(30 * 24 * time.Hour), SeatID: seat})
		if err != nil {
			t.Fatal(err)
		}
		return blob
	}
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func TestRedeem_InstallsLicenseAndDevice(t *testing.T) {
	mint := serviceFixture(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if r.URL.Path != "/v1/redeem" || r.Method != http.MethodPost || body["code"] != "CODE123" {
			reply(w, 400, map[string]string{"error": "bad request"})
			return
		}
		reply(w, 200, map[string]string{"license": mint("seat_1"), "device_token": "tok1"})
	}))
	defer srv.Close()

	p, err := Redeem(context.Background(), srv.Client(), srv.URL, " CODE123 ")
	if err != nil {
		t.Fatalf("Redeem: %v", err)
	}
	if p.SeatID != "seat_1" {
		t.Fatalf("seat %q", p.SeatID)
	}
	d, err := LoadDevice("seat_1")
	if err != nil || d.Token != "tok1" || d.Server != srv.URL || d.SeatID != "seat_1" {
		t.Fatalf("device %+v err %v", d, err)
	}
	// Windows has no such mode bits: the user's own folder keeps others out there.
	if info, err := os.Stat(seatPath("seat_1")); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("device file mode: %v %v", info, err)
	}
	if blob, err := Load(); err != nil || blob == "" {
		t.Fatalf("license not installed: %v", err)
	}
}

func TestRedeem_RefusesWhatDoesNotVerifyAndSavesNothing(t *testing.T) {
	mint := serviceFixture(t)
	strangerPriv, _ := keypair(t)
	n := time.Now().UTC()
	untrusted, _ := Mint(strangerPriv, &Payload{Email: "x@example.com", IssuedAt: n, Expiry: n.Add(time.Hour), SeatID: "seat_1"})

	for _, tc := range []struct {
		name, license, want string
	}{
		{"untrusted key", untrusted, "a key this version of agnt does not accept"},
		{"not for a seat", mint(""), "not for a seat"},
		{"no license", "", "missing the license"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("XDG_STATE_HOME", t.TempDir())
			// An older version's damaged record is no reason to drop the new one.
			if err := writeAtomic(devicePath(), []byte("{")); err != nil {
				t.Fatal(err)
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				reply(w, 200, map[string]string{"license": tc.license, "device_token": "tok"})
			}))
			defer srv.Close()
			_, err := Redeem(context.Background(), srv.Client(), srv.URL, "c")
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("want error naming %q, got %v", tc.want, err)
			}
			// The code is spent, so a seat the reply names is saved: a newer
			// agnt or a right clock can then fetch its license.
			if _, err := LoadDevice("seat_1"); (err == nil) != (tc.name == "untrusted key") {
				t.Fatalf("device after a refused reply: %v", err)
			}
			if _, err := Load(); err != ErrNoLicense {
				t.Fatalf("license saved after a refused reply: %v", err)
			}
		})
	}
}

func TestRefresh_SendsTheSavedTokenToTheSavedOrigin(t *testing.T) {
	mint := serviceFixture(t)
	var gotAuth atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth.Store(r.Header.Get("Authorization"))
		if r.URL.Path != "/v1/refresh" {
			reply(w, 404, map[string]string{"error": "not found"})
			return
		}
		reply(w, 200, map[string]string{"license": mint("seat_1")})
	}))
	defer srv.Close()
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok1", SeatID: "seat_1"}); err != nil {
		t.Fatal(err)
	}

	// The env override is for redeem only: refresh must go to the saved origin.
	t.Setenv(ServerEnv, "https://elsewhere.invalid")
	if _, err := Refresh(context.Background(), srv.Client(), ""); err != nil {
		t.Fatalf("Refresh: %v", err)
	}
	if gotAuth.Load() != "Bearer tok1" {
		t.Fatalf("sent %v, want the saved token", gotAuth.Load())
	}
	if d, _ := LoadDevice("seat_1"); d.Token != "tok1" {
		t.Fatalf("token changed: %+v", d)
	}
	// A lost reply is retried with the same token.
	if _, err := Refresh(context.Background(), srv.Client(), ""); err != nil {
		t.Fatalf("retry: %v", err)
	}
}

func TestRefresh_RefusesAnotherSeat(t *testing.T) {
	mint := serviceFixture(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]string{"license": mint("seat_OTHER"), "device_token": "tok2"})
	}))
	defer srv.Close()
	_ = SaveDevice(Device{Server: srv.URL, Token: "tok1", SeatID: "seat_1"})
	_, err := Refresh(context.Background(), srv.Client(), "")
	if err == nil || !strings.Contains(err.Error(), "not this machine's seat seat_1") {
		t.Fatalf("want a wrong-seat refusal, got %v", err)
	}
	if _, err := Load(); err != ErrNoLicense {
		t.Fatalf("another seat's license was installed: %v", err)
	}
}

func TestRefresh_ShowsTheServersReasonCleaned(t *testing.T) {
	serviceFixture(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply(w, 402, map[string]string{"error": "subscription is canceled\x1b[2J"})
	}))
	defer srv.Close()
	_ = SaveDevice(Device{Server: srv.URL, Token: "tok1", SeatID: "seat_1"})
	_, err := Refresh(context.Background(), srv.Client(), "")
	if err == nil || !strings.Contains(err.Error(), "subscription is canceled[2J (402)") {
		t.Fatalf("got %v", err)
	}
	if strings.ContainsRune(err.Error(), 0x1b) {
		t.Fatal("control character reached the terminal")
	}
}

func TestRefresh_RefusesAnOversizedReply(t *testing.T) {
	serviceFixture(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]string{"license": strings.Repeat("A", maxServiceReply), "device_token": "t"})
	}))
	defer srv.Close()
	_ = SaveDevice(Device{Server: srv.URL, Token: "tok1", SeatID: "seat_1"})
	if _, err := Refresh(context.Background(), srv.Client(), ""); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("got %v", err)
	}
}

func TestRefresh_NoDevice(t *testing.T) {
	serviceFixture(t)
	if _, err := Refresh(context.Background(), nil, ""); err != ErrNoDevice {
		t.Fatalf("got %v", err)
	}
}

func TestServerOrigin(t *testing.T) {
	ok := map[string]string{
		"https://agnt.standardbeagle.com":  "https://agnt.standardbeagle.com",
		"https://agnt.standardbeagle.com/": "https://agnt.standardbeagle.com",
		"http://127.0.0.1:8787":            "http://127.0.0.1:8787",
		"http://localhost:8787":            "http://localhost:8787",
		"http://[::1]:8787":                "http://[::1]:8787",
	}
	for in, want := range ok {
		if got, err := ServerOrigin(in); err != nil || got != want {
			t.Errorf("ServerOrigin(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{
		"http://agnt.standardbeagle.com",          // plain http off loopback
		"https://user:pw@agnt.standardbeagle.com", // user info
		"https://agnt.standardbeagle.com/v1",      // path
		"https://agnt.standardbeagle.com?x=1",     // query
		"ftp://agnt.standardbeagle.com",           // scheme
		"agnt.standardbeagle.com",                 // no scheme
	} {
		if _, err := ServerOrigin(bad); err == nil {
			t.Errorf("ServerOrigin(%q): want error", bad)
		}
	}
}

func TestRedeemServerPrecedence(t *testing.T) {
	t.Setenv(ServerEnv, "")
	if RedeemServer("") != DefaultServer {
		t.Fatal("default")
	}
	t.Setenv(ServerEnv, "http://127.0.0.1:1")
	if RedeemServer("") != "http://127.0.0.1:1" || RedeemServer("https://x.example") != "https://x.example" {
		t.Fatal("env / flag precedence")
	}
}

func TestRedeem_RequiresADeviceToken(t *testing.T) {
	mint := serviceFixture(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]string{"license": mint("seat_1")})
	}))
	defer srv.Close()
	if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "c"); err == nil || !strings.Contains(err.Error(), "device token") {
		t.Fatalf("got %v", err)
	}
	if _, err := Load(); err != ErrNoLicense {
		t.Fatalf("license saved without a device token: %v", err)
	}
}

// The bearer token must never follow a redirect to another origin.
func TestRefresh_DoesNotFollowRedirects(t *testing.T) {
	serviceFixture(t)
	var leaked atomic.Bool
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			leaked.Store(true)
		}
		reply(w, 200, map[string]string{})
	}))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL+"/v1/refresh", http.StatusTemporaryRedirect)
	}))
	defer srv.Close()
	_ = SaveDevice(Device{Server: srv.URL, Token: "tok1", SeatID: "seat_1"})
	if _, err := Refresh(context.Background(), srv.Client(), ""); err == nil {
		t.Fatal("want an error for a redirect")
	}
	if leaked.Load() {
		t.Fatal("token followed the redirect")
	}
}

func TestRefresh_KeepsALongerInstalledLicense(t *testing.T) {
	serviceFixture(t)
	priv, pub := keypair(t)
	t.Cleanup(SetVerifyKeyForTest(pub))
	n := time.Now().UTC()
	mintFor := func(days int) string {
		b, err := Mint(priv, &Payload{Email: "dev@example.com", IssuedAt: n, Expiry: n.Add(time.Duration(days) * 24 * time.Hour), SeatID: "seat_1"})
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	installed := mintFor(300)
	if err := Save(installed); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]string{"license": mintFor(30)})
	}))
	defer srv.Close()
	_ = SaveDevice(Device{Server: srv.URL, Token: "tok1", SeatID: "seat_1"})
	_, err := Refresh(context.Background(), srv.Client(), "")
	if err == nil || !strings.Contains(err.Error(), "before the installed one") {
		t.Fatalf("got %v", err)
	}
	if got, _ := Load(); got != installed {
		t.Fatal("the longer installed license was replaced")
	}
}

func TestCleanServerText_StripsBidiAndCutsOnRunes(t *testing.T) {
	if got := cleanServerText("ok\u202Edenied"); got != "okdenied" {
		t.Fatalf("bidi override kept: %q", got)
	}
	long := strings.Repeat("é", maxServiceErrLen+5)
	got := cleanServerText(long)
	if !utf8.ValidString(got) || utf8.RuneCountInString(got) != maxServiceErrLen {
		t.Fatalf("cut mid-rune or wrong length: %d runes, valid=%v", utf8.RuneCountInString(got), utf8.ValidString(got))
	}
}

func TestLoadDevice_RefusesARecordWithoutASeat(t *testing.T) {
	serviceFixture(t)
	if err := writeAtomic(devicePath(), []byte(`{"server":"https://x.example","device_token":"t"}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadDevice("seat_1"); err == nil || !strings.Contains(err.Error(), "damaged") {
		t.Fatalf("got %v", err)
	}
}

// A refused reply only claims its seat, and nothing shows whether the record
// here still works. Both tokens are kept, and refresh finds the one that does.
func TestRedeem_ARefusedReplyKeepsBothTokens(t *testing.T) {
	for _, alive := range []string{"before", "new"} {
		t.Run(alive+" works", func(t *testing.T) {
			f := newRevokeFixture(t)
			seat := f.mint(f.b, "seat_1", 300, "")
			var asked []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v1/refresh" {
					token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
					asked = append(asked, token)
					if token != alive {
						reply(w, 401, map[string]string{"error": "this device is no longer registered"})
						return
					}
				}
				reply(w, 200, map[string]string{"license": seat, "device_token": "new"})
			}))
			defer srv.Close()
			if err := SaveDevice(Device{Server: srv.URL, Token: "before", SeatID: "seat_1"}); err != nil {
				t.Fatal(err)
			}
			pinNow(t, f.at.Add(-3*24*time.Hour)) // the clock is behind
			if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "c"); err == nil {
				t.Fatal("accepted")
			}
			pinNow(t, f.at)
			for i := range 2 {
				if out, err := Refresh(context.Background(), srv.Client(), ""); err != nil || !out.InUse {
					t.Fatalf("refresh %d with %v: %+v, %v", i, asked, out, err)
				}
			}
			// The one that works is asked first from then on.
			if last := asked[len(asked)-1]; last != alive || alive == "new" && len(asked) != 3 {
				t.Fatalf("asked with %v", asked)
			}
		})
	}
}

// What another command did to the record while refresh asked the server stands.
func TestRefresh_LeavesARecordThatChangedMeanwhile(t *testing.T) {
	for name, tc := range map[string]struct {
		meanwhile func(server string) error
		want      string // the token to find afterwards; "" for none
	}{
		"redeemed again": {func(server string) error {
			return SaveDevice(Device{Server: server, Token: "newest", SeatID: "seat_1"})
		}, "newest"},
		"deactivated": {func(string) error { return Deactivate(false) }, ""},
		"another spare": {func(server string) error {
			d, err := LoadDevice("seat_1")
			if err != nil {
				return err
			}
			return SaveDevice(d.withSpare(server, "third"))
		}, "works"},
	} {
		t.Run(name, func(t *testing.T) {
			mint := serviceFixture(t)
			var srv *httptest.Server
			srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer works" {
					reply(w, 401, map[string]string{"error": "unknown"})
					return
				}
				if err := tc.meanwhile(srv.URL); err != nil {
					t.Error(err)
				}
				reply(w, 200, map[string]string{"license": mint("seat_1")})
			}))
			defer srv.Close()
			if err := SaveDevice(Device{Server: srv.URL, Token: "dead", SeatID: "seat_1"}.withSpare(srv.URL, "works")); err != nil {
				t.Fatal(err)
			}
			if err := Save(mint("seat_1")); err != nil {
				t.Fatal(err)
			}
			if _, err := Refresh(context.Background(), srv.Client(), ""); (err != nil) != (tc.want == "") {
				t.Fatal(err)
			}
			if _, err := Load(); (err != nil) != (tc.want == "") {
				t.Fatalf("the license that was deactivated is back, or the refreshed one is missing: %v", err)
			}
			d, err := LoadDevice("seat_1")
			if tc.want == "" {
				if err != ErrNoDevice {
					t.Fatalf("the record is back: %+v, %v", d, err)
				}
				return
			}
			if err != nil || d.Token != tc.want {
				t.Fatalf("%+v, %v", d, err)
			}
			if name == "another spare" && (len(d.Spare) != 1 || d.Spare[0].Token != "third") {
				t.Fatalf("spare tokens: %+v", d.Spare)
			}
		})
	}
}

// A deactivate that keeps the seat's token, because another license of the seat
// is saved, still wins over a refresh that was on its way.
func TestRefresh_DeactivateWinsAlsoWhenTheTokenStays(t *testing.T) {
	f := newInstallFixture(t)
	seat, saved := f.mint("team", "seat_a", 30), f.mint("team", "seat_a", 10)
	if err := Save(seat); err != nil {
		t.Fatal(err)
	}
	if _, err := setAside(saved); err != nil {
		t.Fatal(err)
	}
	next := f.mint("team", "seat_a", 60)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := Deactivate(false); err != nil {
			t.Error(err)
		}
		reply(w, 200, map[string]string{"license": next})
	}))
	defer srv.Close()
	if err := SaveDevice(Device{Server: srv.URL, Token: "t", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Refresh(context.Background(), srv.Client(), ""); err == nil || !strings.Contains(err.Error(), "deactivated while") {
		t.Fatalf("got %v", err)
	}
	if _, err := Load(); err != ErrNoLicense {
		t.Fatalf("a license is in use again: %v", err)
	}
}

// The license that was just fetched is installed even when the order of the
// tokens cannot be saved.
func TestRefresh_AFailedTokenOrderIsAWarning(t *testing.T) {
	mint := serviceFixture(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer works" {
			reply(w, 401, map[string]string{"error": "unknown"})
			return
		}
		reply(w, 200, map[string]string{"license": mint("seat_1")})
	}))
	defer srv.Close()
	if err := SaveDevice(Device{Server: srv.URL, Token: "dead", SeatID: "seat_1"}.withSpare(srv.URL, "works")); err != nil {
		t.Fatal(err)
	}
	prev := saveDevice
	t.Cleanup(func() { saveDevice = prev })
	saveDevice = func(Device) error { return os.ErrPermission }
	out, err := Refresh(context.Background(), srv.Client(), "")
	if err != nil || !out.InUse || !strings.Contains(out.Warning, "order of the seat's tokens") {
		t.Fatalf("%+v, %v", out, err)
	}
	if d, err := LoadDevice("seat_1"); err != nil || len(d.tokens()) != 2 {
		t.Fatalf("%+v, %v", d, err)
	}
}

// A server that cannot be reached is no reason to skip a token of another one.
func TestRefresh_TriesASpareOnAnotherServer(t *testing.T) {
	mint := serviceFixture(t)
	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]string{"license": mint("seat_1")})
	}))
	defer srv.Close()
	if err := SaveDevice(Device{Server: gone.URL, Token: "a", SeatID: "seat_1"}.withSpare(srv.URL, "b")); err != nil {
		t.Fatal(err)
	}
	if out, err := Refresh(context.Background(), srv.Client(), ""); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	// The other server may be back tomorrow: its token stays.
	if d, err := LoadDevice("seat_1"); err != nil || d.Token != "a" || len(d.Spare) != 1 {
		t.Fatalf("%+v, %v", d, err)
	}
}

// Files that are in use elsewhere are tried again for a while, and only those.
func TestWhenFree(t *testing.T) {
	prev := blocksOpenFiles
	t.Cleanup(func() { blocksOpenFiles = prev })
	for _, tc := range []struct {
		blocks bool
		err    error
		free   int // the attempt that succeeds
		calls  int
		ok     bool
	}{
		{true, os.ErrPermission, 3, 3, true},
		{true, syscall.Errno(32), 2, 2, true},
		{true, os.ErrNotExist, 3, 1, false},
		{false, os.ErrPermission, 3, 1, false},
		{true, os.ErrPermission, 1000, busyTries + 1, false},
	} {
		blocksOpenFiles = tc.blocks
		calls := 0
		err := whenFree(func() error {
			if calls++; calls == tc.free {
				return nil
			}
			return tc.err
		})
		if calls != tc.calls || (err == nil) != tc.ok {
			t.Errorf("%+v: %d calls, %v", tc, calls, err)
		}
	}
}

// With no token left that the server knows, its own reason is shown.
func TestRefresh_NoTokenWorks(t *testing.T) {
	serviceFixture(t)
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		reply(w, 401, map[string]string{"error": "redeem again from a claim link"})
	}))
	defer srv.Close()
	d := Device{Server: srv.URL, Token: "a", SeatID: "seat_1"}
	for _, t := range []string{"b", "c", "d", "e"} {
		d = d.withSpare(srv.URL, t)
	}
	if err := SaveDevice(d); err != nil {
		t.Fatal(err)
	}
	_, err := Refresh(context.Background(), srv.Client(), "")
	if err == nil || !strings.Contains(err.Error(), "redeem again from a claim link (401)") || calls != 1+maxSpare {
		t.Fatalf("%d calls, %v", calls, err)
	}
}

// Until a license verifies, the seat it names is not repeated to the user
// unless it looks like one.
func TestClaimedSeatIsPlain(t *testing.T) {
	priv, _ := keypair(t)
	for seat, want := range map[string]string{
		"seat_01HV-x": "seat_01HV-x", "": "", "a b": "", "$(x)": "", "a\x1b[2J": "", strings.Repeat("a", 65): "",
	} {
		blob, err := Mint(priv, &Payload{Email: "x@example.com", SeatID: seat})
		if err != nil {
			t.Fatal(err)
		}
		if got := claimedSeat(blob); got != want {
			t.Errorf("claimedSeat(%q) = %q", seat, got)
		}
	}
}
