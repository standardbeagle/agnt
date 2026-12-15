package secaudit

import (
	"testing"
	"time"
)

func TestBudgetClamp_NeverExceedsCeilings(t *testing.T) {
	huge := Budget{
		MaxRequests:    1_000_000,
		MaxConcurrency: 1000,
		MaxRatePerSec:  100000,
		MaxBodyBytes:   1 << 30,
		MaxDuration:    24 * time.Hour,
	}
	c := huge.Clamp()
	if c.MaxRequests != MaxRequestsCeiling {
		t.Errorf("MaxRequests not clamped: %d", c.MaxRequests)
	}
	if c.MaxConcurrency != MaxConcurrencyCeiling {
		t.Errorf("MaxConcurrency not clamped: %d", c.MaxConcurrency)
	}
	if c.MaxRatePerSec != MaxRatePerSecCeiling {
		t.Errorf("MaxRatePerSec not clamped: %d", c.MaxRatePerSec)
	}
	if c.MaxBodyBytes != MaxBodyBytesCeiling {
		t.Errorf("MaxBodyBytes not clamped: %d", c.MaxBodyBytes)
	}
	if c.MaxDuration != MaxDurationCeiling {
		t.Errorf("MaxDuration not clamped: %v", c.MaxDuration)
	}
}

func TestBudgetClamp_FillsZero(t *testing.T) {
	c := Budget{}.Clamp()
	d := DefaultBudget()
	if c != d {
		t.Errorf("zero budget should clamp to default, got %+v want %+v", c, d)
	}
}

// Without consent, no route may be mutated. This is the gate that keeps a
// read-only run read-only.
func TestClassifyRoute_NoConsentNeverMutates(t *testing.T) {
	for _, m := range []string{"GET", "POST", "PUT", "PATCH", "DELETE"} {
		d := classifyRoute(m, "/api/items", Consent{})
		if d.Mutate {
			t.Errorf("%s with no consent must not be mutable", m)
		}
	}
}

func TestClassifyRoute_StateChangingNeedsConsent(t *testing.T) {
	d := classifyRoute("POST", "/api/items", Consent{StateChanging: true})
	if !d.Mutate {
		t.Fatalf("POST with StateChanging consent should be mutable")
	}
}

// DELETE is never implied by StateChanging — it has its own opt-in.
func TestClassifyRoute_DeleteIsItsOwnGate(t *testing.T) {
	d := classifyRoute("DELETE", "/api/items/5", Consent{StateChanging: true})
	if d.Mutate {
		t.Fatalf("DELETE must not be mutable under StateChanging alone")
	}
	d = classifyRoute("DELETE", "/api/items/5", Consent{StateChanging: true, Delete: true})
	if !d.Mutate {
		t.Fatalf("DELETE must be mutable only with Delete consent")
	}
}

func TestClassifyRoute_SensitiveRoutesSkipped(t *testing.T) {
	for _, p := range []string{"/logout", "/api/payment/charge", "/account/delete-account", "/send-email", "/api/sms"} {
		d := classifyRoute("POST", p, Consent{StateChanging: true, Delete: true})
		if d.Probe {
			t.Errorf("%s must be skipped even with full consent", p)
		}
		if d.Skipped == "" {
			t.Errorf("%s skip must carry a reason", p)
		}
	}
}

// A GET whose path implies a side effect is treated as state-changing.
func TestClassifyRoute_DestructiveGETNeedsConsent(t *testing.T) {
	d := classifyRoute("GET", "/admin/reset?scope=all", Consent{})
	if d.Mutate {
		t.Fatalf("GET /reset must not mutate without consent")
	}
	// Still probeable in read-only mode (headers, unauth check), just not mutated.
	if !d.Probe {
		t.Fatalf("GET /reset should still be probeable read-only")
	}
}
