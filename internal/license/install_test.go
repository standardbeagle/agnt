package license

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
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
	state := filepath.Join(t.TempDir(), "[state]") // a name a glob would misread
	if err := os.Mkdir(state, 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("XDG_STATE_HOME", state)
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
		{name: "a trial over a paid license in grace", curPlan: "team", nextPlan: PlanTrial, curDays: -2, nextDays: 14, keep: true},
		{name: "a paid license over a trial", curPlan: PlanTrial, nextPlan: "team", curDays: 14, nextDays: 30},
		{name: "a paid license that ends before the trial", curPlan: PlanTrial, nextPlan: "team", curDays: 60, nextDays: 5, curCaps: both},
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
			if out.InUse == tc.keep || (out.Kept != "") != tc.keep {
				t.Fatalf("InUse = %v, kept because %q, want kept %v", out.InUse, out.Kept, tc.keep)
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
	if err != nil || !out.InUse || out.SavedID != "" {
		t.Fatalf("a license that is refused is offered: %+v, %v", out, err)
	}
	id := shortHash("NOTALICENSE")
	if got, err := readSaved(id); err != nil || got != "NOTALICENSE" {
		t.Fatalf("saved %q, %v", got, err)
	}
	if _, err := Use(id); !errors.Is(err, ErrInvalidLicense) {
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
	trial = f.mint(PlanTrial, "seat_trial", 15)
	ref, err := Refresh(context.Background(), srv.Client(), "")
	if err != nil || ref.InUse || *sent != "tok_trial" {
		t.Fatalf("refresh: %+v, token %q, %v", ref, *sent, err)
	}
	f.inUse(paid, "after refreshing the seat")
	s := f.saved()
	if len(s) != 1 || s[0].ID != shortHash(trial) {
		t.Fatalf("the seat's newest license should be the only one saved: %+v", s)
	}

	if _, err := Use(s[0].ID); err != nil {
		t.Fatal(err)
	}
	f.inUse(trial, "after use")
	if out, err := Refresh(context.Background(), srv.Client(), ""); err != nil || !out.InUse || *sent != "tok_trial" {
		t.Fatalf("refresh once in use: %+v, %v", out, err)
	}
}

// The bought seat replaces the trial seat; each can still be refreshed.
func TestRedeem_EverySeatKeepsItsToken(t *testing.T) {
	f := newInstallFixture(t)
	trial, paid := f.mint(PlanTrial, "seat_a", 14), f.mint("team", "seat_b", 30)
	srvA, sentA := f.serve(&trial, "tok_a")
	if _, err := Redeem(context.Background(), srvA.Client(), srvA.URL, "code"); err != nil {
		t.Fatal(err)
	}
	srvB, sentB := f.serve(&paid, "tok_b")
	out, err := Redeem(context.Background(), srvB.Client(), srvB.URL, "code")
	if err != nil || !out.InUse || out.SavedID != shortHash(trial) {
		t.Fatalf("%+v, %v", out, err)
	}
	if _, err := Refresh(context.Background(), srvB.Client(), ""); err != nil || *sentB != "tok_b" {
		t.Fatalf("refresh sent %q, %v", *sentB, err)
	}
	for _, ref := range []string{"seat_a", out.SavedID} {
		*sentA = ""
		if out, err := Refresh(context.Background(), srvA.Client(), ref); err != nil || out.InUse || *sentA != "tok_a" {
			t.Fatalf("refresh %s: %+v, sent %q, %v", ref, out, *sentA, err)
		}
	}
	f.inUse(paid, "after refreshing the trial seat")
}

// A hand-issued license over a seat, a seat's newer file, and switching back:
// the seat can be refreshed throughout.
func TestActivate_ASeatStaysRefreshable(t *testing.T) {
	f := newInstallFixture(t)
	seat := f.mint("team", "seat_a", 10)
	srv, sent := f.serve(&seat, "tok_a")
	if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "code"); err != nil {
		t.Fatal(err)
	}
	refreshes := func(when string) {
		t.Helper()
		*sent = ""
		if _, err := Refresh(context.Background(), srv.Client(), ""); err != nil || *sent != "tok_a" {
			t.Fatalf("%s: refresh sent %q, %v", when, *sent, err)
		}
	}
	out, err := Activate(f.mint("team", "", 300), false)
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	refreshes("under a hand-issued license")
	if _, err := Use(out.SavedID); err != nil {
		t.Fatal(err)
	}
	refreshes("back in use")
	seat = f.mint("team", "seat_a", 350)
	if out, err := Activate(seat, false); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	refreshes("with the seat's newer file")
}

// Versions up to 0.18 kept one device record beside whatever license was
// installed. It still refreshes its seat, and no command overwrites it.
func TestRefresh_ReadsTheOlderDeviceRecord(t *testing.T) {
	f := newInstallFixture(t)
	hand, seat := f.mint("team", "", 300), f.mint("team", "seat_a", 30)
	if err := Save(hand); err != nil {
		t.Fatal(err)
	}
	srv, sent := f.serve(&seat, "newer")
	older := `{"server":"` + srv.URL + `","device_token":"tok_a","seat_id":"seat_a"}`
	if err := writeAtomic(devicePath(), []byte(older)); err != nil {
		t.Fatal(err)
	}
	if s := f.saved(); len(s) != 1 || s[0].ID != "seat_a" || s[0].Status.State != StateMissing {
		t.Fatalf("the seat without a license is not listed: %+v", s)
	}
	for i := range 2 {
		out, err := Refresh(context.Background(), srv.Client(), "")
		if err != nil || out.InUse || *sent != "tok_a" {
			t.Fatalf("refresh %d: %+v, token %q, %v", i, out, *sent, err)
		}
		f.inUse(hand, "after refresh")
		if s := f.saved(); len(s) != 1 || s[0].ID != shortHash(seat) {
			t.Fatalf("refresh %d: saved %+v", i, s)
		}
	}
	// Redeeming the seat again gives it a newer token, which wins.
	if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "code"); err != nil {
		t.Fatal(err)
	}
	if _, err := Refresh(context.Background(), srv.Client(), ""); err != nil || *sent != "newer" {
		t.Fatalf("token %q, %v", *sent, err)
	}
}

// Redeem stops after the code is spent: the seat is saved, so nothing is lost.
func TestRedeem_StoppedBeforeTheLicenseIsWritten(t *testing.T) {
	f := newInstallFixture(t)
	seat := f.mint("team", "seat_a", 30)
	srv, _ := f.serve(&seat, "")
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	if out, err := Refresh(context.Background(), srv.Client(), ""); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(seat, "after refresh")
}

func TestDeactivate(t *testing.T) {
	for _, all := range []bool{false, true} {
		f := newInstallFixture(t)
		seat, hand := f.mint("team", "seat_a", 300), f.mint("team", "", 30)
		srv, _ := f.serve(&seat, "tok_a")
		if _, err := Activate(hand, false); err != nil {
			t.Fatal(err)
		}
		if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "code"); err != nil {
			t.Fatal(err)
		}
		if err := Deactivate(all); err != nil {
			t.Fatal(err)
		}
		if _, err := Load(); !errors.Is(err, ErrNoLicense) {
			t.Fatalf("still installed: %v", err)
		}
		if _, err := LoadDevice("seat_a"); !errors.Is(err, ErrNoDevice) {
			t.Fatalf("the seat's token is still here: %v", err)
		}
		if n := len(f.saved()); n != 1 && !all || n != 0 && all {
			t.Fatalf("all=%v: %d saved licenses", all, n)
		}
	}

	// Another license of the seat stays saved: so does what refreshes it.
	f := newInstallFixture(t)
	seat := f.mint("team", "seat_a", 30)
	srv, _ := f.serve(&seat, "tok_a")
	if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "code"); err != nil {
		t.Fatal(err)
	}
	if _, err := Activate(f.mint("team", "seat_a", 60), false); err != nil {
		t.Fatal(err)
	}
	if err := Deactivate(false); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadDevice("seat_a"); err != nil {
		t.Fatalf("the saved license lost its seat's token: %v", err)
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
	out, err := Refresh(context.Background(), srv.Client(), "")
	if err != nil || out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(hand, "after refresh")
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
	// A copy of the installed license, as an interrupted install leaves it.
	blob, _ := Load()
	if _, err := setAside(blob); err != nil {
		t.Fatal(err)
	}
	out, err := Refresh(context.Background(), srv.Client(), "")
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(next, "after refresh")
	// What was lost is said, and the license that had it is kept.
	if len(out.Lost) != 1 || out.Lost[0] != string(CapAdvancedTesting) || out.SavedID != shortHash(blob) {
		t.Fatalf("lost %v, saved %q", out.Lost, out.SavedID)
	}
	next = f.mint("team", "seat_a", 301)
	if _, err := Refresh(context.Background(), srv.Client(), ""); err != nil {
		t.Fatal(err)
	}
	if s := f.saved(); len(s) != 1 || s[0].ID != shortHash(blob) {
		t.Fatalf("the next refresh dropped it: %+v", s)
	}
	// A refresh that loses nothing leaves no old copy.
	next = f.mint("team", "seat_a", 302, CapWholeSite, CapAdvancedTesting)
	if _, err := Refresh(context.Background(), srv.Client(), ""); err != nil {
		t.Fatal(err)
	}
	if n := len(f.saved()); n != 0 {
		t.Fatalf("%d saved licenses", n)
	}
}

// A seat whose answer changes between a trial and a paid license follows the
// rule for the two, not the end dates.
func TestRefresh_PaidBeatsATrialOfTheSameSeat(t *testing.T) {
	for _, tc := range []struct {
		name              string
		curPlan, nextPlan string
		curDays, nextDays int
		keep              bool
	}{
		{"a longer trial over a paid license", "team", PlanTrial, 5, 30, true},
		{"a paid license that ends before the trial", PlanTrial, "team", 60, 5, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newInstallFixture(t)
			cur, next := f.mint(tc.curPlan, "seat_1", tc.curDays), f.mint(tc.nextPlan, "seat_1", tc.nextDays)
			srv, _ := f.serve(&next, "")
			if err := SaveDevice(Device{Server: srv.URL, Token: "tok_1", SeatID: "seat_1"}); err != nil {
				t.Fatal(err)
			}
			if err := Save(cur); err != nil {
				t.Fatal(err)
			}
			out, err := Refresh(context.Background(), srv.Client(), "")
			if err != nil {
				t.Fatal(err)
			}
			want := next
			if tc.keep {
				want = cur
			}
			f.inUse(want, tc.name)
			if out.InUse == tc.keep {
				t.Fatalf("InUse = %v", out.InUse)
			}

			// The same with the paid license only saved: it is never deleted.
			if !tc.keep {
				return
			}
			if _, err := Activate(next, true); err != nil {
				t.Fatal(err)
			}
			if _, err := Refresh(context.Background(), srv.Client(), ""); err != nil {
				t.Fatal(err)
			}
			if _, err := readSaved(shortHash(cur)); err != nil {
				t.Fatalf("the paid license is gone: %v", err)
			}
		})
	}
}

// Commands that run at once lose nothing: afterwards every license is either
// in use or saved.
func TestInstall_AtTheSameTime(t *testing.T) {
	f := newInstallFixture(t)
	var ids []string
	for i := range 4 {
		blob := f.mint("team", "", 30+i)
		if _, err := Activate(blob, true); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, shortHash(blob))
	}
	for round := range 60 {
		var wg sync.WaitGroup
		for _, id := range ids {
			wg.Go(func() { _, _ = Use(id) }) // the one in use has no saved copy
		}
		wg.Wait()
		blob, err := Load()
		if err != nil {
			t.Fatal(err)
		}
		here := map[string]bool{shortHash(blob): true}
		for _, s := range f.saved() {
			here[s.ID] = true
		}
		for _, id := range ids {
			if !here[id] {
				t.Fatalf("round %d: license %s is gone", round, id)
			}
		}
	}
}

// A record that cannot be read is shown, and stops neither status nor refresh.
func TestABadRecordStopsNothing(t *testing.T) {
	f := newInstallFixture(t)
	seat := f.mint("team", "seat_a", 30)
	srv, _ := f.serve(&seat, "tok_a")
	if err := writeAtomic(devicePath(), []byte("{")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(savedPath("0123456789ab"), 0o700); err != nil { // a directory in its place
		t.Fatal(err)
	}
	names := func() string {
		var out []string
		for _, s := range f.saved() {
			if s.Err != nil {
				out = append(out, s.ID)
			}
		}
		return strings.Join(out, " ")
	}
	if got := names(); got != "0123456789ab.lk license.device" {
		t.Fatalf("bad records shown: %q", got)
	}
	if _, err := Refresh(context.Background(), srv.Client(), ""); err == nil || !strings.Contains(err.Error(), "redeem again") {
		t.Fatalf("got %v", err)
	}
	// Redeeming again is what the damaged record asks for, and clears it.
	if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "code"); err != nil {
		t.Fatal(err)
	}
	if got := names(); got != "0123456789ab.lk" {
		t.Fatalf("bad records after redeeming: %q", got)
	}
	seat = f.mint("team", "seat_a", 60)
	if out, err := Refresh(context.Background(), srv.Client(), ""); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
}

// With a trial in use, refresh asks for the seat that can be renewed.
func TestRefresh_AsksForTheTrialLast(t *testing.T) {
	f := newInstallFixture(t)
	trial, paid := f.mint(PlanTrial, "seat_trial", 14), f.mint("team", "seat_paid", -60)
	srv, _ := f.serve(&paid, "tok_paid")
	if _, err := Redeem(context.Background(), srv.Client(), srv.URL, "code"); err != nil {
		t.Fatal(err)
	}
	srvT, sentT := f.serve(&trial, "tok_trial")
	if out, err := Redeem(context.Background(), srvT.Client(), srvT.URL, "code"); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	paid = f.mint("team", "seat_paid", 5) // renewed
	out, err := Refresh(context.Background(), srv.Client(), "")
	if err != nil || !out.InUse || *sentT != "" {
		t.Fatalf("%+v, %v", out, err)
	}
	f.inUse(paid, "after refresh")
}

// A refusal names the saved license that would do.
func TestCheck_NamesASavedLicenseThatWorks(t *testing.T) {
	f := newInstallFixture(t)
	good := f.mint("team", "", 30)
	if _, err := Activate(good, false); err != nil {
		t.Fatal(err)
	}
	if _, err := Activate(f.mint("team", "", -60), true); err != nil {
		t.Fatal(err)
	}
	_, err := NewManager().Check(CapWholeSite)
	if err == nil || !strings.Contains(err.Error(), "agnt license use "+shortHash(good)) {
		t.Fatalf("got %v", err)
	}
	if _, err := NewManager().Check(CapAdvancedTesting); err == nil || strings.Contains(err.Error(), "license use") {
		t.Fatalf("named a license that does not grant it: %v", err)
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
		{"the lock cannot be taken", func(t *testing.T) {
			if err := os.MkdirAll(filepath.Join(filepath.Dir(statePath()), "license.lock"), 0o700); err != nil {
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
