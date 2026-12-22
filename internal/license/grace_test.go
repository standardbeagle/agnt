package license

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/hyperboloide/lk"
)

// signRaw signs payload JSON as it stands, as the service does, so a test can
// send what Mint refuses and what an older agnt never wrote.
func signRaw(t *testing.T, privB32, payload string) string {
	t.Helper()
	priv, err := lk.PrivateKeyFromB32String(privB32)
	if err != nil {
		t.Fatal(err)
	}
	lic, err := lk.NewLicense(priv, []byte(payload))
	if err != nil {
		t.Fatal(err)
	}
	blob, err := lic.ToB32String()
	if err != nil {
		t.Fatal(err)
	}
	return blob
}

// The license states its own grace; a trial has none unless it says so.
func TestGraceIsTheLicensesOwn(t *testing.T) {
	expiry := time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)
	day := 24 * time.Hour
	for _, tc := range []struct {
		name, plan, field string
		days              int
	}{
		{"not stated", "team", "", 14},
		{"none", "team", `,"grace_days":0`, 0},
		{"shorter", "team", `,"grace_days":3`, 3},
		{"the most", "team", `,"grace_days":14`, 14},
		{"trial, not stated", "trial", "", 0},
		{"trial, none", "trial", `,"grace_days":0`, 0},
		{"trial, stated", "trial", `,"grace_days":2`, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("XDG_STATE_HOME", t.TempDir())
			priv := testKeypair(t)
			blob := signRaw(t, priv, `{"email":"a@example.com","plan":"`+tc.plan+`","issued_at":"2027-02-01T00:00:00Z","expiry":"2027-03-01T00:00:00Z","capabilities":["whole_site"]`+tc.field+`}`)
			if err := Save(blob); err != nil {
				t.Fatal(err)
			}
			stateAt := func(at time.Time) State {
				t.Helper()
				pinNow(t, at)
				return NewManager().Status().State
			}
			if got := stateAt(expiry.Add(-time.Second)); got != StateValid {
				t.Fatalf("before the end: %v", got)
			}
			end := expiry.Add(time.Duration(tc.days) * day)
			if tc.days > 0 {
				if got := stateAt(end.Add(-time.Second)); got != StateGrace {
					t.Fatalf("on the last day of grace: %v", got)
				}
			}
			if got := stateAt(end); got != StateExpired {
				t.Fatalf("%d day(s) after the end: %v", tc.days, got)
			}
			_, err := NewManager().Check(CapWholeSite)
			var gate *GateError
			if !errors.As(err, &gate) {
				t.Fatalf("got %v", err)
			}
			if strings.Contains(err.Error(), "14") != (tc.days == 14) {
				t.Fatalf("the refusal names a grace this license does not have: %v", err)
			}
		})
	}
}

func TestGraceOutOfRangeIsInvalid(t *testing.T) {
	priv := testKeypair(t)
	for _, v := range []string{"-1", "15", "100000", "1.5", `"3"`} {
		blob := signRaw(t, priv, `{"email":"a@example.com","issued_at":"2027-02-01T00:00:00Z","expiry":"2099-03-01T00:00:00Z","grace_days":`+v+`}`)
		if _, err := Validate(blob); !errors.Is(err, ErrInvalidLicense) {
			t.Errorf("grace_days %s: %v", v, err)
		}
	}
	for _, v := range []int{-1, 15} {
		if _, err := Mint(priv, &Payload{Email: "a@example.com", GraceDays: &v}); err == nil {
			t.Errorf("minted a license with %d days of grace", v)
		}
	}
}

// How long a license really works decides which is better.
func TestActivate_ComparesTheEndOfService(t *testing.T) {
	f := newInstallFixture(t)
	trial, paid := f.mint(PlanTrial, "", 14), f.mint("team", "", 10) // paid works 24 days
	if err := Save(trial); err != nil {
		t.Fatal(err)
	}
	if out, err := Activate(paid, false); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
}

// A refresh that would end service sooner keeps the installed license, also
// when only the grace is shorter.
func TestRefresh_ShorterGraceDoesNotEndServiceNow(t *testing.T) {
	f := newInstallFixture(t)
	have := signRaw(t, f.priv, `{"email":"a@example.com","issued_at":"2027-01-01T00:00:00Z","expiry":"2027-02-28T00:00:00Z","seat_id":"seat_a"}`)
	next := signRaw(t, f.priv, `{"email":"a@example.com","issued_at":"2027-01-01T00:00:00Z","expiry":"2027-02-28T00:00:00Z","seat_id":"seat_a","grace_days":0}`)
	if err := Save(have); err != nil {
		t.Fatal(err)
	}
	srv, _ := f.serve(&next, "")
	if err := SaveDevice(Device{Server: srv.URL, Token: "tok_a", SeatID: "seat_a"}); err != nil {
		t.Fatal(err)
	}
	if _, err := Refresh(context.Background(), srv.Client(), ""); err == nil || !strings.Contains(err.Error(), "keeping the installed one") {
		t.Fatalf("got %v", err)
	}
	f.inUse(have, "after refresh")
}
