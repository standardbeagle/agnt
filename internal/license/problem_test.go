package license

import (
	"bytes"
	"context"
	"encoding/base32"
	"encoding/gob"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/hyperboloide/lk"
)

func contains(t *testing.T, got string, wants ...string) {
	t.Helper()
	for _, w := range wants {
		if !strings.Contains(got, w) {
			t.Errorf("%q does not say %q", got, w)
		}
	}
}

func containsNone(t *testing.T, got string, nots ...string) {
	t.Helper()
	for _, n := range nots {
		if strings.Contains(strings.ToLower(got), n) {
			t.Errorf("%q says %q", got, n)
		}
	}
}

// A clock that is behind is named as that, never as a bad license, and nothing
// is lost over it: with the clock set right everything works.
func TestClockBehind(t *testing.T) {
	f := newRevokeFixture(t) // licenses are issued an hour before f.at
	seat := f.mint(f.b, "seat_1", 300, "")
	other := f.mint(f.b, "seat_2", 200, "")
	in := &installFixture{t: t, at: f.at}
	srv, sent := in.serve(&seat, "tok_1")
	clockSays := func(err error) {
		t.Helper()
		var clock *ClockError
		if !errors.As(err, &clock) {
			t.Fatalf("want a clock error, got %v", err)
		}
		contains(t, Explain(err), "clock looks wrong", "2027-02-26", "2027-03-01")
		containsNone(t, Explain(err), "invalid", "damaged")
	}
	behind, right := f.at.Add(-3*24*time.Hour), f.at

	pinNow(t, behind)
	_, err := Activate(other, false)
	clockSays(err)
	_, err = Redeem(context.Background(), srv.Client(), srv.URL, "code")
	clockSays(err)
	contains(t, err.Error(), "clock looks wrong", "needs no new code", "agnt license refresh seat_1")
	containsNone(t, err.Error(), "invalid")

	// The clock is set right: the code that was spent is not lost.
	pinNow(t, right)
	if out, err := Refresh(context.Background(), srv.Client(), "seat_1"); err != nil || !out.InUse || *sent != "tok_1" {
		t.Fatalf("%+v, %v", out, err)
	}
	out, err := Activate(other, false)
	if err != nil || out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}

	// Installed and saved licenses, and an agnt that runs through it all.
	m := NewManager()
	pinNow(t, behind)
	_, err = m.Check(CapWholeSite)
	if err == nil {
		t.Fatal("served a license from the future")
	}
	contains(t, err.Error(), "clock looks wrong")
	containsNone(t, err.Error(), "invalid")
	_, err = Use(out.SavedID)
	clockSays(err)
	// Deactivating now must not take the token of a seat that has another
	// license saved, although that one does not verify at the moment.
	if _, err := setAside(f.mint(f.b, "seat_1", 100, "")); err != nil {
		t.Fatal(err)
	}
	if err := Deactivate(false); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadDevice("seat_1"); err != nil {
		t.Fatalf("the seat's token is gone: %v", err)
	}
	if err := Save(seat); err != nil {
		t.Fatal(err)
	}
	pinNow(t, right)
	if _, err := m.Check(CapWholeSite); err != nil {
		t.Fatalf("the clock is right again: %v", err)
	}
	pinNow(t, behind)
	if _, err := m.Check(CapWholeSite); err == nil {
		t.Fatal("a running agnt did not notice the clock going wrong")
	}
	pinNow(t, right)
	if got, err := Load(); err != nil || got != seat {
		t.Fatalf("the installed license changed: %v", err)
	}
	if _, err := Use(out.SavedID); err != nil {
		t.Fatalf("the saved license is gone: %v", err)
	}
}

// Far ahead ends every license; set right, Pro returns by itself. Turned back
// after the end it works again too, which we accept: agnt asks nobody.
func TestClockAheadAndBack(t *testing.T) {
	f := newRevokeFixture(t)
	if err := Save(f.mint(f.b, "seat_1", 30, "")); err != nil {
		t.Fatal(err)
	}
	m := NewManager()
	for _, step := range []struct {
		why   string
		at    time.Time
		works bool
	}{
		{"right", f.at, true},
		{"a year ahead", f.at.Add(365 * 24 * time.Hour), false},
		{"right again", f.at, true},
		{"after the license ended", f.at.Add(60 * 24 * time.Hour), false},
		{"turned back", f.at.Add(10 * 24 * time.Hour), true},
	} {
		pinNow(t, step.at)
		if _, err := m.Check(CapWholeSite); (err == nil) != step.works {
			t.Fatalf("%s: %v", step.why, err)
		}
	}
}

func TestExplainNamesTheCause(t *testing.T) {
	f := newRevokeFixture(t)
	stranger, _ := keypair(t)
	foreignRoot := certify(t, stranger, "online-2030", "00000000000000dd", f.at.Add(500*24*time.Hour), 400)
	_, pub := keypair(t)
	newer := signStatement(t, f.root, keyCertPrefix, `{"v":2,"serial":"00000000000000ee","name":"online-2030","pub":"`+pub.ToB32String()+`","not_after":"2030-01-01","max_days":400}`)
	good := f.mint(f.b, "seat_1", 30, "")
	for name, tc := range map[string]struct {
		blob  string
		wants []string
	}{
		"another root, no certificate":   {mint(t, stranger, f.at, f.at.Add(time.Hour)), []string{"a key this version of agnt does not accept", "upgrade agnt"}},
		"a certificate of another root":  {f.mint(foreignRoot, "seat_1", 30, ""), []string{"Upgrade agnt"}},
		"a certificate of a new version": {f.mint(serviceKey{priv: f.b.priv, cert: newer}, "seat_1", 30, ""), []string{"Upgrade agnt"}},
		"cut in copying":                 {good[:len(good)/2], []string{"damaged", "in one piece"}},
		"no license":                     {"hello", []string{"not an agnt license"}},
		"over the term":                  {f.mint(f.b, "seat_1", 450, ""), []string{"runs longer than 400 days", "for a new one"}},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := Validate(tc.blob)
			if !errors.Is(err, ErrInvalidLicense) {
				t.Fatalf("got %v", err)
			}
			got := Explain(err)
			contains(t, got, tc.wants...)
			if strings.ContainsAny(got, "\n") || strings.HasSuffix(got, ".") {
				t.Errorf("not one line without a final period: %q", got)
			}
			if err := Save(tc.blob); err != nil {
				t.Fatal(err)
			}
			_, err = NewManager().Check(CapWholeSite)
			contains(t, err.Error(), tc.wants...)
		})
	}
}

// A license made for earlier versions gets a plain message and grants nothing,
// and neither does anything else its key signs.
func TestFormerRootIsNamedAndNotTrusted(t *testing.T) {
	f := newRevokeFixture(t)
	oldPriv, oldPub := keypair(t)
	prev, prevAddress := formerRoot, supportAddress
	t.Cleanup(func() { formerRoot, supportAddress = prev, prevAddress })
	formerRoot, supportAddress = oldPub, "help@example.com"

	in := &installFixture{t: t, priv: oldPriv, at: f.at}
	old := in.mint("team", "", 300)
	if err := Save(old); err != nil {
		t.Fatal(err)
	}
	_, err := NewManager().Check(CapWholeSite)
	var gate *GateError
	if !errors.As(err, &gate) || gate.State != StateInvalid {
		t.Fatalf("it grants something: %v", err)
	}
	contains(t, err.Error(), "made for earlier versions", "no longer accepts it", "Nothing was deleted", "saved work stays readable",
		"the version you had still works", "write to help@example.com")
	containsNone(t, err.Error(), "invalid", "tampered", "damaged")
	if got, err := Load(); err != nil || got != old {
		t.Fatalf("the license is gone: %v", err)
	}
	if _, err := Activate(old, true); !errors.Is(err, ErrFormerRoot) {
		t.Fatalf("activate: %v", err)
	}
	certified := certify(t, oldPriv, "online-2027", "00000000000000ff", f.at.Add(500*24*time.Hour), 400)
	if _, err := Validate(f.mint(certified, "seat_1", 30, "")); !errors.Is(err, ErrInvalidLicense) {
		t.Fatalf("a key it certified is trusted: %v", err)
	}
	supportAddress = ""
	contains(t, Explain(err), "ask whoever gave you this one")
}

// Until sales open nothing may send people to pages that do not exist.
func TestNoLinkBeforeSalesOpen(t *testing.T) {
	texts := func() []string {
		t.Setenv("XDG_STATE_HOME", t.TempDir())
		at := time.Now()
		p := func(plan, seat string, end time.Duration) *Payload {
			return &Payload{Plan: plan, SeatID: seat, IssuedAt: at.Add(-time.Hour), Expiry: at.Add(end)}
		}
		var out []string
		for _, s := range []Status{
			{State: StateMissing},
			Evaluate(p("team", "", time.Hour), at),
			Evaluate(p("team", "", -1000*time.Hour), at),
			Evaluate(p(PlanTrial, "seat_1", -time.Hour), at),
		} {
			_, err := NewManagerForTest(s).Check(CapWholeSite)
			out = append(out, err.Error())
		}
		return append(out, GetLicense(), EndsSoon(Evaluate(p(PlanTrial, "seat_1", time.Hour), at)))
	}
	prev := salesOpen
	t.Cleanup(func() { salesOpen = prev })
	salesOpen = false
	for _, s := range texts() {
		containsNone(t, s, "http")
	}
	salesOpen = true
	for _, s := range texts() {
		contains(t, s, pricingURL)
	}
	contains(t, GetLicense(), trialURL)
}

// The warning comes from the one place every tool asks, in time to act on it,
// and not with every call.
func TestEndsSoon(t *testing.T) {
	at := time.Date(2027, 3, 1, 12, 0, 0, 0, time.UTC)
	day := 24 * time.Hour
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	if err := SaveDevice(Device{Server: "https://x.example", Token: "t", SeatID: "seat_1"}); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, plan, seat string
		left             time.Duration
		want             string // "" = quiet
	}{
		{"seat, 10 days", "team", "seat_1", 10 * day, "agnt license refresh"},
		{"seat, 11 days", "team", "seat_1", 10*day + time.Hour, ""},
		{"a seat's file", "team", "seat_2", 5 * day, "team's admin"},
		{"trial, 3 days", PlanTrial, "seat_1", 3 * day, "free trial ends on 2027-03-04"},
		{"trial, 4 days", PlanTrial, "seat_1", 4 * day, ""},
		{"hand-issued", "team", "", 5 * day, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pinNow(t, at)
			p := &Payload{Plan: tc.plan, SeatID: tc.seat, IssuedAt: at.Add(-day), Expiry: at.Add(tc.left), Capabilities: []string{string(CapWholeSite)}}
			m := NewManagerForTest(Evaluate(p, at))
			check := func() string {
				t.Helper()
				got, err := m.Check(CapWholeSite)
				if err != nil {
					t.Fatal(err)
				}
				return got
			}
			got := check()
			if (got == "") != (tc.want == "") {
				t.Fatalf("warning %q", got)
			}
			contains(t, got, tc.want)
			if got := check(); got != "" {
				t.Fatalf("again on the next call: %q", got)
			}
			pinNow(t, at.Add(25*time.Hour))
			if got := check(); (got == "") != (tc.want == "") {
				t.Fatalf("a day later: %q", got)
			}
		})
	}
}

// A license that cannot be read is a disk problem, not a missing license.
func TestCheckNamesADiskProblem(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	if err := os.MkdirAll(statePath(), 0o700); err != nil { // a directory in its place
		t.Fatal(err)
	}
	_, err := NewManager().Check(CapWholeSite)
	var gate *GateError
	if err == nil || errors.As(err, &gate) {
		t.Fatalf("got %v", err)
	}
	contains(t, err.Error(), "reading license", "was left as it is")

	// Once it is fixed a running agnt goes on by itself.
	m := NewManager()
	if _, err := m.Check(CapWholeSite); errors.As(err, &gate) {
		t.Fatalf("got %v", err)
	}
	m.mu.Lock()
	m.stamp = diskStamp{} // as when only the permissions change
	m.mu.Unlock()
	if err := os.Remove(statePath()); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Check(CapWholeSite); !errors.As(err, &gate) || gate.State != StateMissing {
		t.Fatalf("still the old answer: %v", err)
	}
}

// What an unsigned text holds is never repeated: it would reach the terminal,
// and the agent through the gate.
func TestExplain_DoesNotQuoteUnsignedText(t *testing.T) {
	newInstallFixture(t)
	type EVILNAME struct{ Data int } // the decoder names it when Data is not bytes
	var buf bytes.Buffer
	if err := gob.NewEncoder(&buf).Encode(EVILNAME{1}); err != nil {
		t.Fatal(err)
	}
	evil := bytes.ReplaceAll(buf.Bytes(), []byte("EVILNAME"), []byte("\x1b[2J:RUN"))
	blob := base32.StdEncoding.EncodeToString(evil)
	if _, err := lk.LicenseFromB32String(blob); err == nil || !strings.Contains(err.Error(), "\x1b[2J:RUN") {
		t.Fatalf("premise broken: the decoder does not quote the text: %v", err)
	}
	_, err := Activate(blob, false)
	if err == nil {
		t.Fatal("installed")
	}
	if err := Save(blob); err != nil {
		t.Fatal(err)
	}
	_, gate := NewManager().Check(CapWholeSite)
	if gate == nil {
		t.Fatal("served")
	}
	for _, got := range []string{err.Error(), Explain(err), gate.Error()} {
		containsNone(t, got, "\x1b", ":run")
	}
	contains(t, Explain(err), "damaged or not an agnt license")
}
