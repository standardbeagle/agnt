package license

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// installFixture trusts a throwaway key, isolates the state directory, and
// mints licenses. days is the term from now; no caps means whole_site alone.
type installFixture struct {
	t    *testing.T
	priv string
	at   time.Time
}

func newInstallFixture(t *testing.T) *installFixture {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	at := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)
	pinNow(t, at)
	return &installFixture{t: t, priv: testKeypair(t), at: at}
}

func (f *installFixture) mint(plan, seat string, days int, caps ...Capability) string {
	f.t.Helper()
	if len(caps) == 0 {
		caps = []Capability{CapWholeSite}
	}
	p := &Payload{Email: "dev@example.com", Plan: plan, SeatID: seat, IssuedAt: f.at.Add(-400 * 24 * time.Hour), Expiry: f.at.Add(time.Duration(days) * 24 * time.Hour)}
	for _, c := range caps {
		p.Capabilities = append(p.Capabilities, string(c))
	}
	blob, err := Mint(f.priv, p)
	if err != nil {
		f.t.Fatal(err)
	}
	return blob
}

func (f *installFixture) inUse(want, why string) {
	f.t.Helper()
	if got, err := Load(); err != nil || got != want {
		f.t.Fatalf("%s: the wrong license is in use (%v)", why, err)
	}
}

func (f *installFixture) saved() []Saved {
	f.t.Helper()
	all, err := List()
	if err != nil {
		f.t.Fatal(err)
	}
	return all
}

// serve answers redeem and refresh with whatever *blob holds, and records the
// token of the last refresh.
func (f *installFixture) serve(blob *string, token string) (srv *httptest.Server, sent *string) {
	f.t.Helper()
	sent = new(string)
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/refresh" {
			*sent = strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		}
		reply(w, 200, map[string]string{"license": *blob, "device_token": token})
	}))
	f.t.Cleanup(srv.Close)
	return srv, sent
}

func TestActivate_KeepsTheBetterLicense(t *testing.T) {
	both := []Capability{CapWholeSite, CapAdvancedTesting}
	for _, tc := range []struct {
		name              string
		curPlan, nextPlan string
		curDays, nextDays int
		curCaps, nextCaps []Capability
		keep              bool
	}{
		{name: "the installed one runs longer", curDays: 300, nextDays: 30, keep: true},
		{name: "the new one runs longer", curDays: 30, nextDays: 300},
		{name: "the same end", curDays: 30, nextDays: 30, nextCaps: both},
		{name: "the installed one grants more", curDays: 30, nextDays: 300, curCaps: both, keep: true},
		{name: "a trial over a paid license", curPlan: "team", nextPlan: PlanTrial, curDays: 5, nextDays: 14, keep: true},
		{name: "a paid license over a trial", curPlan: PlanTrial, nextPlan: "team", curDays: 14, nextDays: 30},
		{name: "the installed one is in grace", curDays: -2, nextDays: 5, curCaps: both},
		{name: "the installed one has ended", curDays: -60, nextDays: 5, curCaps: both},
		{name: "the new one has ended", curDays: 5, nextDays: -60, nextCaps: both, keep: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newInstallFixture(t)
			cur, next := f.mint(tc.curPlan, "", tc.curDays, tc.curCaps...), f.mint(tc.nextPlan, "", tc.nextDays, tc.nextCaps...)
			if err := Save(cur); err != nil {
				t.Fatal(err)
			}
			out, err := Activate(next, false)
			if err != nil {
				t.Fatal(err)
			}
			if out.InUse == tc.keep {
				t.Fatalf("InUse = %v, want %v", out.InUse, !tc.keep)
			}
			used, other := next, cur
			if tc.keep {
				used, other = cur, next
			}
			f.inUse(used, tc.name)
			// The other one is a command away, in both directions.
			if out.SavedID == "" || out.Other == nil {
				t.Fatalf("the license not in use is not named: %+v", out)
			}
			back, err := Use(out.SavedID)
			if err != nil {
				t.Fatal(err)
			}
			f.inUse(other, "after use")
			if _, err := Use(back.SavedID); err != nil {
				t.Fatal(err)
			}
			f.inUse(used, "after using the first again")
			if n := len(f.saved()); n != 1 {
				t.Fatalf("%d saved licenses, want the one not in use", n)
			}
		})
	}
}

func TestActivate_ReplaceIsTheUsersChoice(t *testing.T) {
	f := newInstallFixture(t)
	long, short := f.mint("team", "", 300), f.mint("team", "", 30)
	if err := Save(long); err != nil {
		t.Fatal(err)
	}
	out, err := Activate(short, true)
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(short, "--replace")
	if s := f.saved(); len(s) != 1 || s[0].ID != out.SavedID || !s[0].Status.Payload.Expiry.Equal(out.Other.Expiry) {
		t.Fatalf("the replaced license is not saved: %+v", s)
	}
}

func TestActivate_SameLicenseAgainSavesNothing(t *testing.T) {
	f := newInstallFixture(t)
	blob := f.mint("team", "", 30)
	for range 2 {
		out, err := Activate(blob+"\n", false)
		if err != nil || !out.InUse || out.SavedID != "" || out.Other != nil {
			t.Fatalf("%+v, %v", out, err)
		}
	}
	if n := len(f.saved()); n != 0 {
		t.Fatalf("%d saved licenses", n)
	}
}

func TestActivate_KeepsALicenseThisVersionCannotVerify(t *testing.T) {
	f := newInstallFixture(t)
	if err := Save("NOTALICENSE"); err != nil {
		t.Fatal(err)
	}
	next := f.mint("team", "", 30)
	out, err := Activate(next, false)
	if err != nil || !out.InUse || out.SavedID == "" {
		t.Fatalf("%+v, %v", out, err)
	}
	if r, err := readSaved(out.SavedID); err != nil || r.License != "NOTALICENSE" {
		t.Fatalf("saved %+v, %v", r, err)
	}
	if _, err := Use(out.SavedID); !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("using it: %v", err)
	}
	f.inUse(next, "after a refused use")
}

// A trial redeemed over a paid license: the paid one stays, and the one-time
// code is not wasted, because the seat and its token are saved.
func TestRedeem_KeepsABetterLicenseAndTheSeat(t *testing.T) {
	f := newInstallFixture(t)
	paid, trial := f.mint("team", "", 300), f.mint(PlanTrial, "seat_trial", 14)
	if err := Save(paid); err != nil {
		t.Fatal(err)
	}
	srv, sent := f.serve(&trial, "tok_trial")
	out, err := Redeem(context.Background(), srv.Client(), srv.URL, "code")
	if err != nil || out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(paid, "after redeeming a trial")

	// Refresh still reaches the seat, and leaves the paid license in use.
	first := trial
	trial = f.mint(PlanTrial, "seat_trial", 15)
	ref, err := Refresh(context.Background(), srv.Client())
	if err != nil || ref.InUse || *sent != "tok_trial" {
		t.Fatalf("refresh: %+v, token %q, %v", ref, *sent, err)
	}
	f.inUse(paid, "after refreshing the seat")
	s := f.saved()
	if len(s) != 1 || s[0].record.License != trial || s[0].record.License == first {
		t.Fatalf("the seat's newest license should be the only one saved: %+v", s)
	}

	if _, err := Use(s[0].ID); err != nil {
		t.Fatal(err)
	}
	f.inUse(trial, "after use")
	if d, err := LoadDevice(); err != nil || d.Token != "tok_trial" {
		t.Fatalf("device %+v, %v", d, err)
	}
}

// The bought seat replaces the trial seat; both seats keep their tokens.
func TestRedeem_ReplacingASeatKeepsItsDeviceRecord(t *testing.T) {
	f := newInstallFixture(t)
	trial, paid := f.mint(PlanTrial, "seat_a", 14), f.mint("team", "seat_b", 30)
	srvA, _ := f.serve(&trial, "tok_a")
	if _, err := Redeem(context.Background(), srvA.Client(), srvA.URL, "code"); err != nil {
		t.Fatal(err)
	}
	srvB, sent := f.serve(&paid, "tok_b")
	out, err := Redeem(context.Background(), srvB.Client(), srvB.URL, "code")
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	r, err := readSaved(out.SavedID)
	if err != nil || r.Device == nil || r.Device.Token != "tok_a" {
		t.Fatalf("the replaced seat lost its token: %+v, %v", r, err)
	}
	if _, err := Refresh(context.Background(), srvB.Client()); err != nil || *sent != "tok_b" {
		t.Fatalf("refresh sent %q, %v", *sent, err)
	}
}

// Activating a hand-issued license over a seat moves the seat's token with it.
func TestActivate_OverASeatKeepsItsDeviceRecord(t *testing.T) {
	f := newInstallFixture(t)
	if err := Save(f.mint("team", "seat_a", 10)); err != nil {
		t.Fatal(err)
	}
	if err := SaveDevice(Device{Server: "https://x.example", Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	out, err := Activate(f.mint("team", "", 300), false)
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	if _, err := LoadDevice(); !errors.Is(err, ErrNoDevice) {
		t.Fatalf("the seat's token is beside a license of nobody's seat: %v", err)
	}
	if _, err := Use(out.SavedID); err != nil {
		t.Fatal(err)
	}
	if d, err := LoadDevice(); err != nil || d.Token != "tok_a" {
		t.Fatalf("device %+v, %v", d, err)
	}
}

// A seat's newer file, activated by hand, keeps the token for the next
// refresh, and so does switching back.
func TestActivate_SameSeatNewerFile(t *testing.T) {
	f := newInstallFixture(t)
	if err := Save(f.mint("team", "seat_a", 10)); err != nil {
		t.Fatal(err)
	}
	if err := SaveDevice(Device{Server: "https://x.example", Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	out, err := Activate(f.mint("team", "seat_a", 300), false)
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	for range 2 {
		if d, err := LoadDevice(); err != nil || d.Token != "tok_a" {
			t.Fatalf("device %+v, %v", d, err)
		}
		if n := len(f.saved()); n != 1 {
			t.Fatalf("%d saved licenses, want the seat's other one", n)
		}
		if out, err = Use(out.SavedID); err != nil {
			t.Fatal(err)
		}
	}
}

// A crash between writing the license and its device record loses neither
// seat's token: the next refresh uses the installed seat's.
func TestInstall_CrashBeforeTheDeviceRecord(t *testing.T) {
	f := newInstallFixture(t)
	oldSeat, newSeat := f.mint(PlanTrial, "seat_a", 14), f.mint("team", "seat_b", 30)
	srv, sent := f.serve(&newSeat, "")
	devA, devB := Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}, Device{Server: srv.URL, Token: "tok_b", SeatID: "seat_b"}
	// What install has written by then: both records set aside, the new license
	// in use, the old seat's token beside it.
	for _, r := range []savedRecord{{License: newSeat, Device: &devB}, {License: oldSeat, Device: &devA}} {
		if _, err := setAside(r); err != nil {
			t.Fatal(err)
		}
	}
	if err := Save(newSeat); err != nil {
		t.Fatal(err)
	}
	if err := SaveDevice(devA); err != nil {
		t.Fatal(err)
	}
	out, err := Refresh(context.Background(), srv.Client())
	if err != nil || !out.InUse || *sent != "tok_b" {
		t.Fatalf("%+v, token %q, %v", out, *sent, err)
	}
	if d, err := LoadDevice(); err != nil || d.Token != "tok_b" {
		t.Fatalf("device %+v, %v", d, err)
	}
	if s := f.saved(); len(s) != 1 || s[0].record.Device == nil || s[0].record.Device.Token != "tok_a" {
		t.Fatalf("the first seat was lost: %+v", s)
	}
}

// The same crash while redeeming the same seat again: the older token in
// license.device may have been dropped by the server.
func TestInstall_CrashBeforeTheSameSeatsNewToken(t *testing.T) {
	f := newInstallFixture(t)
	blob := f.mint("team", "seat_a", 30)
	srv, sent := f.serve(&blob, "")
	if err := Save(blob); err != nil {
		t.Fatal(err)
	}
	if err := SaveDevice(Device{Server: srv.URL, Token: "older", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	if _, err := setAside(savedRecord{License: blob, Device: &Device{Server: srv.URL, Token: "newer", SeatID: "seat_a"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := Refresh(context.Background(), srv.Client()); err != nil || *sent != "newer" {
		t.Fatalf("token %q, %v", *sent, err)
	}
	if n := len(f.saved()); n != 0 {
		t.Fatalf("%d saved licenses", n)
	}
}

// A seat that is only a token, left by an older version, is reached by its id
// also when another seat is in use.
func TestRefreshSaved_ReachesASeatNotInUse(t *testing.T) {
	f := newInstallFixture(t)
	if err := Save(f.mint("team", "seat_b", 300)); err != nil {
		t.Fatal(err)
	}
	seat := f.mint("team", "seat_a", 30)
	srv, sent := f.serve(&seat, "")
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_b", SeatID: "seat_b"}); err != nil {
		t.Fatal(err)
	}
	id, err := setAside(savedRecord{Device: &Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}})
	if err != nil {
		t.Fatal(err)
	}
	out, err := RefreshSaved(context.Background(), srv.Client(), id)
	if err != nil || out.InUse || *sent != "tok_a" {
		t.Fatalf("%+v, token %q, %v", out, *sent, err)
	}
	if s := f.saved(); len(s) != 1 || s[0].record.License != seat {
		t.Fatalf("saved %+v", s)
	}
	if d, err := LoadDevice(); err != nil || d.Token != "tok_b" {
		t.Fatalf("the seat in use lost its token: %+v, %v", d, err)
	}
}

// Another command may switch licenses while refresh waits for the server.
func TestRefresh_ALicenseInstalledMeanwhileIsKept(t *testing.T) {
	f := newInstallFixture(t)
	if err := Save(f.mint("team", "seat_a", 10)); err != nil {
		t.Fatal(err)
	}
	hand, next := f.mint("team", "", 300), f.mint("team", "seat_a", 30)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := Activate(hand, false); err != nil {
			t.Error(err)
		}
		reply(w, 200, map[string]string{"license": next})
	}))
	defer srv.Close()
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	out, err := Refresh(context.Background(), srv.Client())
	if err != nil || out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(hand, "after refresh")
}

// Older versions left a seat's token beside a hand-issued license, having
// overwritten the seat's license. Neither may be lost now.
func TestRefresh_OlderVersionsLeftATokenBesideAnotherLicense(t *testing.T) {
	f := newInstallFixture(t)
	hand := f.mint("team", "", 300)
	if err := Save(hand); err != nil {
		t.Fatal(err)
	}
	seat := f.mint("team", "seat_a", 30)
	srv, sent := f.serve(&seat, "")
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		out, err := Refresh(context.Background(), srv.Client())
		if err != nil || out.InUse || *sent != "tok_a" {
			t.Fatalf("refresh %d: %+v, token %q, %v", i, out, *sent, err)
		}
		f.inUse(hand, "after refresh")
		if s := f.saved(); len(s) != 1 || s[0].record.License != seat {
			t.Fatalf("refresh %d: saved %+v", i, s)
		}
	}

	// Activating over it keeps the token even though no license goes with it.
	f = newInstallFixture(t)
	if err := Save(f.mint("team", "", 10)); err != nil {
		t.Fatal(err)
	}
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Activate(f.mint("team", "", 300), false); err != nil {
		t.Fatal(err)
	}
	seat = f.mint("team", "seat_a", 30)
	if _, err := Refresh(context.Background(), srv.Client()); err != nil || *sent != "tok_a" {
		t.Fatalf("the token was lost: %q, %v", *sent, err)
	}
}

// The seat in use follows the server, also when the plan now grants less.
func TestRefresh_SeatInUseTakesTheServersPlan(t *testing.T) {
	f := newInstallFixture(t)
	if err := Save(f.mint("team", "seat_a", 10, CapWholeSite, CapAdvancedTesting)); err != nil {
		t.Fatal(err)
	}
	next := f.mint("solo", "seat_a", 300)
	srv, _ := f.serve(&next, "")
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	out, err := Refresh(context.Background(), srv.Client())
	if err != nil || !out.InUse || out.SavedID != "" {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(next, "after refresh")
	if n := len(f.saved()); n != 0 {
		t.Fatalf("%d saved licenses", n)
	}
}

// What stops the answer from being saved is found before the code is spent.
func TestRedeem_DoesNotSpendTheCodeWhenItCannotSave(t *testing.T) {
	for _, tc := range []struct {
		name  string
		block func(t *testing.T)
	}{
		{"the installed license cannot be read", func(t *testing.T) {
			if err := os.MkdirAll(statePath(), 0o700); err != nil { // a directory in its place
				t.Fatal(err)
			}
		}},
		{"licenses cannot be set aside", func(t *testing.T) {
			if err := os.MkdirAll(filepath.Dir(savedDir()), 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(savedDir(), nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}},
		{"the state directory cannot be made", func(t *testing.T) {
			if err := os.WriteFile(filepath.Dir(statePath()), nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newInstallFixture(t)
			tc.block(t)
			calls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				reply(w, 200, map[string]string{"license": f.mint("team", "seat_a", 30), "device_token": "t"})
			}))
			defer srv.Close()
			_, err := Redeem(context.Background(), srv.Client(), srv.URL, "code")
			if err == nil || !strings.Contains(err.Error(), "the code was not used") {
				t.Fatalf("got %v", err)
			}
			if calls != 0 {
				t.Fatal("the one-time code was sent")
			}
		})
	}
}

func TestUse_RefusesUnknownAndUnsafeIDs(t *testing.T) {
	newInstallFixture(t)
	for _, id := range []string{"", "0123456789ab", "../license", "../../etc/passwd", "0123456789AB"} {
		if _, err := Use(id); !errors.Is(err, ErrNoSaved) {
			t.Errorf("Use(%q): %v", id, err)
		}
	}
}
