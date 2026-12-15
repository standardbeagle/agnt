package secaudit

import (
	"strings"
	"time"
)

// Hard ceilings. A caller may ask for LESS, never more: Clamp() lowers any
// request to these. This is a testing baseline, never a load or denial-of-
// service tool, so the ceilings are small and not agent-overridable.
const (
	MaxRequestsCeiling    = 600              // total probe requests in one run
	MaxConcurrencyCeiling = 6                // simultaneous in-flight probes
	MaxRatePerSecCeiling  = 20               // requests per second
	MaxBodyBytesCeiling   = 64 * 1024        // bytes read from any probe response
	MaxDurationCeiling    = 90 * time.Second // whole-run wall-clock budget
	MaxBurstCeiling       = 8                // concurrent requests in a rate-limit burst probe
)

// Budget bounds a probe run. Zero fields fall back to a sensible default, then
// everything is clamped to the ceilings above.
type Budget struct {
	MaxRequests    int
	MaxConcurrency int
	MaxRatePerSec  int
	MaxBodyBytes   int
	MaxDuration    time.Duration
}

// DefaultBudget is used when the caller passes a zero Budget.
func DefaultBudget() Budget {
	return Budget{
		MaxRequests:    300,
		MaxConcurrency: 4,
		MaxRatePerSec:  12,
		MaxBodyBytes:   32 * 1024,
		MaxDuration:    60 * time.Second,
	}
}

// Clamp fills zero fields from DefaultBudget and lowers every field to its
// ceiling. The result is always within the hard limits, whatever was asked.
func (b Budget) Clamp() Budget {
	d := DefaultBudget()
	if b.MaxRequests <= 0 {
		b.MaxRequests = d.MaxRequests
	}
	if b.MaxConcurrency <= 0 {
		b.MaxConcurrency = d.MaxConcurrency
	}
	if b.MaxRatePerSec <= 0 {
		b.MaxRatePerSec = d.MaxRatePerSec
	}
	if b.MaxBodyBytes <= 0 {
		b.MaxBodyBytes = d.MaxBodyBytes
	}
	if b.MaxDuration <= 0 {
		b.MaxDuration = d.MaxDuration
	}
	return Budget{
		MaxRequests:    min(b.MaxRequests, MaxRequestsCeiling),
		MaxConcurrency: min(b.MaxConcurrency, MaxConcurrencyCeiling),
		MaxRatePerSec:  min(b.MaxRatePerSec, MaxRatePerSecCeiling),
		MaxBodyBytes:   min(b.MaxBodyBytes, MaxBodyBytesCeiling),
		MaxDuration:    minDur(b.MaxDuration, MaxDurationCeiling),
	}
}

func minDur(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}

// Consent holds the operator's explicit opt-ins. Everything defaults off: an
// active run that only reads is the baseline, and each step that can change
// server state is a separate, named choice.
type Consent struct {
	// StateChanging allows non-GET methods (POST/PUT/PATCH) and GETs that look
	// destructive to be sent. Off by default: the run then only sends safe
	// reads and never creates or mutates data.
	StateChanging bool
	// Delete additionally allows DELETE. Never implied by StateChanging — a
	// DELETE is the one method most likely to lose data, so it is always its
	// own opt-in.
	Delete bool
}

// RouteDecision is the per-endpoint verdict of the safety policy.
type RouteDecision struct {
	Probe   bool   // may this endpoint be probed at all
	Mutate  bool   // may state-changing variants be sent to it
	Skipped string // non-empty reason when Probe is false
}

// sensitiveRoutePatterns name routes that are skipped by default even with
// consent: logging out, taking payment, or sending mail/SMS have real-world
// side effects a baseline must not trigger. They are reported as skipped.
var sensitiveRoutePatterns = []string{
	"logout", "signout", "sign-out", "log-out",
	"pay", "payment", "checkout", "charge", "billing", "invoice", "subscribe", "refund",
	"email", "mail", "sms", "message/send", "notify", "webhook",
	"delete-account", "deactivate", "close-account",
}

// destructiveGETPatterns name GET routes whose path implies a side effect
// (REST purists aside, dev apps ship GET /logout, GET /delete?id=…). These are
// treated as state-changing: skipped unless StateChanging is on.
var destructiveGETPatterns = []string{
	"logout", "signout", "delete", "remove", "destroy", "drop", "reset", "revoke", "purge", "wipe",
}

// classifyRoute decides whether and how an endpoint may be probed. method is
// the observed method; path is the URL path (query stripped by the caller).
func classifyRoute(method, path string, consent Consent) RouteDecision {
	lower := strings.ToLower(path)
	for _, p := range sensitiveRoutePatterns {
		if strings.Contains(lower, p) {
			return RouteDecision{Probe: false, Skipped: "a sensitive route (" + p + "): skipped so the baseline never logs out, pays, or sends mail"}
		}
	}

	m := strings.ToUpper(strings.TrimSpace(method))
	if m == "" {
		m = "GET"
	}

	// DELETE is its own gate.
	if m == "DELETE" {
		if !consent.Delete {
			return RouteDecision{Probe: true, Mutate: false, Skipped: ""}
		}
		return RouteDecision{Probe: true, Mutate: true}
	}

	stateChanging := m == "POST" || m == "PUT" || m == "PATCH"
	if m == "GET" {
		for _, p := range destructiveGETPatterns {
			if strings.Contains(lower, p) {
				stateChanging = true
				break
			}
		}
	}

	if stateChanging && !consent.StateChanging {
		// The endpoint may still be probed with safe, read-only variants
		// (unauth GET of a collection, header checks); state-changing variants
		// are withheld.
		return RouteDecision{Probe: true, Mutate: false}
	}
	return RouteDecision{Probe: true, Mutate: stateChanging || consent.StateChanging}
}
