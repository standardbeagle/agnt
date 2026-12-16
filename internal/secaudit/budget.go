package secaudit

import (
	"net/url"
	"path"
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
	MaxBodyBytesCeiling   = 64 * 1024        // bytes sent in a probe body, and read from a response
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
	StateChanging bool `json:"state_changing"`
	// Delete additionally allows DELETE. Never implied by StateChanging — a
	// DELETE is the one method most likely to lose data, so it is always its
	// own opt-in.
	Delete bool `json:"delete"`
}

// RouteDecision is the per-endpoint verdict of the safety policy.
type RouteDecision struct {
	Probe   bool   // may this endpoint be probed at all
	Mutate  bool   // is the observed method itself state-changing, and consented to
	Skipped string // non-empty reason when Probe is false
}

// sensitiveRoutePatterns name routes that are never probed, whatever the
// consent: signing out, paying, or sending mail/SMS has real-world effects.
var sensitiveRoutePatterns = []string{
	"logout", "signout", "sign-out", "log-out", "signoff",
	"pay", "checkout", "charge", "billing", "invoice", "subscri", "refund", "purchase", "transfer", "donat",
	"mail", "sms", "message/send", "notify", "webhook", "invite", "otp", "forgot",
	"delete-account", "deactivate", "close-account",
}

// destructivePatterns name paths or queries that imply a side effect even on a
// GET (dev apps do ship GET /items/5/delete and GET /admin?action=reset).
var destructivePatterns = []string{
	"delete", "remove", "destroy", "drop", "reset", "revoke", "purge", "wipe",
	"clear", "truncate", "disable", "cancel", "approve", "reject", "seed", "migrate",
}

// normalizeForPolicy undoes percent-encoding and dot segments, so a route
// cannot be spelled past the policy (/log%6Fut, /x/../logout).
func normalizeForPolicy(p string) string {
	for i := 0; i < 3; i++ {
		u, err := url.PathUnescape(p)
		if err != nil || u == p {
			break
		}
		p = u
	}
	return strings.ToLower(path.Clean("/" + strings.ReplaceAll(p, "\\", "/")))
}

func matchAny(s string, patterns []string) string {
	for _, p := range patterns {
		if strings.Contains(s, p) {
			return p
		}
	}
	return ""
}

// authorize is the whole sending policy for one request. client.send calls it
// for every request, so a probe cannot bypass it. observedDestructive is true
// when the endpoint the request derives from looked destructive as observed.
func authorize(method, reqPath string, observedDestructive bool, consent Consent) error {
	p := normalizeForPolicy(stripQuery(reqPath))
	// A read of a static file cannot sign out, pay or send anything, whatever
	// its name: /assets/invoices-3f2a.js is a bundle, not a billing route.
	if m := matchAny(p, sensitiveRoutePatterns); m != "" && !isStaticAsset(method, p) {
		return &PolicyError{"a sensitive route (" + m + "): never probed, so the run cannot sign out, pay, or send messages"}
	}
	destructive := observedDestructive || matchAny(p, destructivePatterns) != ""
	switch method {
	case "DELETE":
		if !consent.Delete {
			return &PolicyError{"DELETE needs its own opt-in (allow_delete)"}
		}
		return nil
	case "GET", "HEAD":
		if destructive && !consent.StateChanging {
			return &PolicyError{"a " + method + " that looks destructive needs the state-change opt-in (allow_state_change)"}
		}
		return nil
	case "OPTIONS":
		// A preflight is how a browser asks about CORS. Still withheld on a
		// destructive path: a catch-all handler runs for any method.
		if destructive && !consent.StateChanging {
			return &PolicyError{"the path looks destructive and needs the state-change opt-in (allow_state_change)"}
		}
		return nil
	default:
		if !consent.StateChanging {
			return &PolicyError{method + " can change data and needs the state-change opt-in (allow_state_change)"}
		}
		return nil
	}
}

// PolicyError is a request the safety policy withheld.
type PolicyError struct{ Reason string }

func (e *PolicyError) Error() string { return "withheld: " + e.Reason }

// looksDestructive judges an endpoint as observed, query included.
func looksDestructive(rawPath string) bool {
	q := ""
	if i := strings.IndexByte(rawPath, '?'); i >= 0 {
		q = rawPath[i+1:]
		if u, err := url.QueryUnescape(q); err == nil {
			q = u
		}
	}
	return matchAny(normalizeForPolicy(stripQuery(rawPath))+"?"+strings.ToLower(q), destructivePatterns) != ""
}

// classifyRoute decides whether an observed endpoint may be probed.
func classifyRoute(method, rawPath string, consent Consent) RouteDecision {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m == "" {
		m = "GET"
	}
	destructive := looksDestructive(rawPath)
	if err := authorize(m, rawPath, destructive, consent); err != nil {
		return RouteDecision{Skipped: strings.TrimPrefix(err.Error(), "withheld: ")}
	}
	return RouteDecision{Probe: true, Mutate: destructive || (m != "GET" && m != "HEAD" && m != "OPTIONS")}
}

// PlannedRoute is an endpoint a run would probe.
type PlannedRoute struct {
	Method      string `json:"method"`
	Path        string `json:"path"`
	ChangesData bool   `json:"changes_data"` // sends requests that may create or change data
}

// Plan is what a run with this consent would touch, for a preview before it
// is started: every observed endpoint is either in Probe or in Skipped, with
// the reason.
type Plan struct {
	Consent Consent        `json:"consent"`
	Probe   []PlannedRoute `json:"probe"`
	Skipped []SkippedRoute `json:"skipped"`
}

// PlanRun applies the same route policy Run does, without sending anything.
func PlanRun(endpoints []Endpoint, consent Consent) Plan {
	p := Plan{Consent: consent, Probe: []PlannedRoute{}, Skipped: []SkippedRoute{}}
	assets := 0
	for _, ep := range endpoints {
		path := ep.Path
		if path == "" {
			path = "/"
		}
		method := strings.ToUpper(strings.TrimSpace(ep.Method))
		if method == "" {
			method = "GET"
		}
		d := classifyRoute(method, path, consent)
		if d.Probe && isStaticAsset(method, path) {
			if assets++; assets > maxAssetsProbed {
				p.Skipped = append(p.Skipped, SkippedRoute{Method: method, Path: stripQuery(path),
					Reason: "static asset: " + itoa(maxAssetsProbed) + " assets were probed to stand for the class, so the request cap goes to data endpoints"})
				continue
			}
		}
		if !d.Probe {
			p.Skipped = append(p.Skipped, SkippedRoute{Method: method, Path: stripQuery(path), Reason: d.Skipped})
			continue
		}
		p.Probe = append(p.Probe, PlannedRoute{Method: method, Path: stripQuery(path), ChangesData: d.Mutate})
	}
	return p
}
