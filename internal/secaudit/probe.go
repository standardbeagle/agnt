package secaudit

import (
	"context"
	"net/url"
	"sort"
	"strings"
	"time"
)

// Endpoint is one call the app was observed to make, gathered from the proxy
// log or a flow recording. The prober only ever uses Method and Path; Path's
// host is ignored entirely (the origin is always the guarded target), so an
// endpoint string can never point the prober elsewhere.
type Endpoint struct {
	Method      string `json:"method"`
	Path        string `json:"path"` // path (+ optional query), no scheme/host
	SampleBody  string `json:"sample_body,omitempty"`
	ContentType string `json:"content_type,omitempty"`
	// BearerToken, when the app sent one in Authorization, lets the JWT probes
	// run. It is never echoed into a finding (redacted).
	BearerToken string `json:"bearer_token,omitempty"`
}

// Config parameterises a run.
type Config struct {
	Budget  Budget
	Consent Consent
}

// checkState accumulates a check's status across endpoints.
type checkState struct {
	ran    bool
	found  int
	reason string
}

// runState threads through the probe classes.
type runState struct {
	cl       *client
	cfg      Config
	findings []Finding
	checks   map[string]*checkState
	order    []string
}

func (s *runState) mark(check string, found bool, reason string) {
	cs := s.checks[check]
	if cs == nil {
		cs = &checkState{}
		s.checks[check] = cs
		s.order = append(s.order, check)
	}
	cs.ran = true
	if found {
		cs.found++
	}
	if reason != "" {
		cs.reason = reason
	}
}

// add is the only way into the report, so it is where secrets are masked.
func (s *runState) add(f Finding) {
	f.Evidence = redactBody(f.Evidence)
	f.What = redactString(f.What)
	f.Where = redactString(f.Where)
	f.Reason = redactString(f.Reason)
	s.findings = append(s.findings, f)
	s.mark(f.Check, f.Status == StatusFound, f.Reason)
}

// notTested records a check that could not run for a stated reason.
func (s *runState) notTested(check, reason string) {
	cs := s.checks[check]
	if cs == nil {
		cs = &checkState{}
		s.checks[check] = cs
		s.order = append(s.order, check)
	}
	if cs.reason == "" {
		cs.reason = reason
	}
}

// Run executes the active API baseline against target and returns the report.
// It never panics on a dead server or a cancelled context: it stops and reports
// what it has. target MUST come from ResolveTarget.
func Run(ctx context.Context, target *Target, endpoints []Endpoint, cfg Config) *APIReport {
	budget := cfg.Budget.Clamp()
	cfg.Budget = budget
	start := time.Now()

	runCtx, cancel := context.WithTimeout(ctx, budget.MaxDuration)
	defer cancel()

	cl := newClient(target, budget, cfg.Consent)
	defer cl.close()

	st := &runState{cl: cl, cfg: cfg, checks: map[string]*checkState{}}

	rep := &APIReport{
		Target:  target.Origin(),
		Consent: ConsentReport{StateChanging: cfg.Consent.StateChanging, Delete: cfg.Consent.Delete},
	}

	deduped := dedupeEndpoints(endpoints)
	rep.EndpointsSeen = len(deduped)

	stopped := ""
	var probed []Endpoint // endpoints the policy admitted; the burst picks only from these
	for _, ep := range deduped {
		if runCtx.Err() != nil {
			stopped = "time or request budget reached"
			break
		}
		path := ep.Path
		if path == "" {
			path = "/"
		}
		cleanPath := stripQuery(path)
		decision := classifyRoute(ep.Method, path, cfg.Consent)
		if !decision.Probe {
			rep.Skipped = append(rep.Skipped, SkippedRoute{Method: ep.Method, Path: cleanPath, Reason: decision.Skipped})
			continue
		}
		rep.EndpointsProbed++
		if !looksDestructive(path) {
			probed = append(probed, ep)
		}
		cl.destructive = looksDestructive(path)

		if err := probeEndpoint(runCtx, st, ep, decision); err != nil {
			if err == ErrServerDown || strings.Contains(err.Error(), ErrServerDown.Error()) {
				rep.ServerDied = cl.serverDiedAfter()
				st.add(Finding{
					Check: "server-stability", Side: "api", Status: StatusFound,
					Severity: SeverityHigh, Confidence: ConfidenceHigh,
					Where:  cl.serverDiedAfter(),
					What:   "the dev server stopped responding during the probe — a request made it crash or hang",
					Fix:    "look at the server's logs for the request named above; a request that can take the server down is a denial-of-service bug",
					Reason: err.Error(),
				})
				stopped = "the dev server stopped responding"
				break
			}
			if err == ErrBudgetExhausted {
				stopped = "request budget reached"
				break
			}
			// A per-endpoint error (one bad request) is not fatal: record and move on.
		}
	}

	// Cross-endpoint probes that need the whole picture.
	if runCtx.Err() == nil && stopped == "" {
		cl.destructive = false
		rateLimitProbe(runCtx, st, probed)
	} else {
		st.notTested("rate-limiting", "run stopped before the rate-limit burst")
	}

	rep.Findings = sortFindings(st.findings)
	rep.Checks = rollup(st)
	rep.RequestsSent = cl.requestsSent()
	rep.Duration = time.Since(start)
	rep.Stopped = stopped
	rep.Limits = limitsFor(cfg, deduped, endpoints)
	return rep
}

// probeEndpoint runs every applicable probe class against one endpoint.
func probeEndpoint(ctx context.Context, st *runState, ep Endpoint, d RouteDecision) error {
	method := strings.ToUpper(strings.TrimSpace(ep.Method))
	if method == "" {
		method = "GET"
	}
	cleanPath := stripQuery(ep.Path)
	safe := method == "GET" || method == "HEAD" || method == "OPTIONS"

	// Baseline (only a safe method is sent as the real method; a state-changing
	// endpoint without mutate consent is baselined with OPTIONS instead).
	var base *probeResponse
	var err error
	if safe {
		base, err = st.cl.send(ctx, method, ep.Path, nil, "")
	} else if d.Mutate {
		base, err = st.cl.send(ctx, method, ep.Path, hdr(ep), ep.SampleBody)
	} else {
		base, err = st.cl.send(ctx, "OPTIONS", cleanPath, nil, "")
	}
	if err != nil {
		return err
	}

	// Checks that only read.
	if err := securityHeaderProbe(st, ep, base); err != nil {
		return err
	}
	if err := corsProbe(ctx, st, ep); err != nil {
		return err
	}
	if err := methodTamperProbe(ctx, st, ep); err != nil {
		return err
	}
	if safe {
		if err := missingAuthProbe(ctx, st, ep, base); err != nil {
			return err
		}
		if err := injectionProbe(ctx, st, ep, base); err != nil {
			return err
		}
		if err := verboseErrorProbe(ctx, st, ep); err != nil {
			return err
		}
		if err := jwtProbe(ctx, st, ep); err != nil {
			return err
		}
	} else if d.Mutate {
		if err := injectionProbe(ctx, st, ep, base); err != nil {
			return err
		}
		if err := verboseErrorProbe(ctx, st, ep); err != nil {
			return err
		}
		if err := jwtProbe(ctx, st, ep); err != nil {
			return err
		}
	} else {
		st.notTested("sql-injection", "state-changing endpoint "+cleanPath+" not sent (no state-change consent)")
	}
	return nil
}

func hdr(ep Endpoint) map[string]string {
	h := map[string]string{}
	if ep.ContentType != "" {
		h["Content-Type"] = ep.ContentType
	} else if ep.SampleBody != "" {
		h["Content-Type"] = "application/json"
	}
	if ep.BearerToken != "" {
		h["Authorization"] = "Bearer " + ep.BearerToken
	}
	return h
}

func stripQuery(p string) string {
	if i := strings.IndexByte(p, '?'); i >= 0 {
		return p[:i]
	}
	return p
}

// dedupeEndpoints collapses endpoints that share a method and templated path
// (numeric/uuid segments normalised) so the prober does not hammer the same
// route once per id. The first sample body/token for a template is kept.
func dedupeEndpoints(in []Endpoint) []Endpoint {
	seen := map[string]bool{}
	var out []Endpoint
	for _, ep := range in {
		m := strings.ToUpper(strings.TrimSpace(ep.Method))
		if m == "" {
			m = "GET"
		}
		key := m + " " + templatePath(stripQuery(ep.Path))
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, ep)
	}
	return out
}

var (
	numSeg = func(s string) bool {
		return s != "" && strings.IndexFunc(s, func(r rune) bool { return r < '0' || r > '9' }) < 0
	}
)

// templatePath replaces numeric and uuid-ish path segments with ":id" so
// /api/items/1 and /api/items/2 are one template.
func templatePath(p string) string {
	parts := strings.Split(p, "/")
	for i, s := range parts {
		if numSeg(s) || looksLikeUUID(s) {
			parts[i] = ":id"
		}
	}
	return strings.Join(parts, "/")
}

func looksLikeUUID(s string) bool {
	if len(s) < 16 {
		return false
	}
	hex, dashes := 0, 0
	for _, r := range s {
		switch {
		case (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F'):
			hex++
		case r == '-':
			dashes++
		default:
			return false
		}
	}
	return hex >= 12 && dashes >= 1
}

func sortFindings(fs []Finding) []Finding {
	rank := map[Severity]int{SeverityCritical: 0, SeverityHigh: 1, SeverityMedium: 2, SeverityLow: 3, SeverityInfo: 4}
	sort.SliceStable(fs, func(i, j int) bool {
		if fs[i].Status != fs[j].Status {
			return fs[i].Status == StatusFound // found first
		}
		return rank[fs[i].Severity] < rank[fs[j].Severity]
	})
	return fs
}

func rollup(st *runState) []CheckOutcome {
	var out []CheckOutcome
	for _, name := range st.order {
		cs := st.checks[name]
		status := StatusNotTested
		if cs.found > 0 {
			status = StatusFound
		} else if cs.ran {
			status = StatusPassed
		}
		out = append(out, CheckOutcome{Check: name, Status: status, Found: cs.found, Reason: cs.reason})
	}
	return out
}

// limitsFor states, truthfully, everything the run did not cover.
func limitsFor(cfg Config, probed, all []Endpoint) []string {
	lims := []string{
		"Session-cookie-authenticated endpoints are probed WITHOUT the browser's session (the proxy redacts cookies), so findings there are from an unauthenticated viewpoint; the page-side audit covers the authenticated session.",
		"Business-logic flaws, authorization between two real users (IDOR/BOLA) without configured personas, and anything needing a valid multi-step session are not tested.",
		"Only endpoints agnt actually observed the app call are probed; routes never exercised in the browser are invisible to it.",
		"This is a baseline, not a penetration test: timing/blind injection, second-order and stored attacks, and deep protocol fuzzing are out of scope.",
	}
	if !cfg.Consent.StateChanging {
		lims = append(lims, "State-changing requests (POST/PUT/PATCH and destructive GETs) were NOT sent — enable state-change consent to probe them, which will create or modify test data.")
	}
	if !cfg.Consent.Delete {
		lims = append(lims, "DELETE requests were never sent.")
	}
	return lims
}

// cloneQuery copies a url.Values so a probe can mutate one parameter without
// disturbing the baseline query.
func cloneQuery(in url.Values) url.Values {
	out := url.Values{}
	for k, vs := range in {
		cp := make([]string, len(vs))
		copy(cp, vs)
		out[k] = cp
	}
	return out
}

// pathHasReflectableInput reports whether a path/query has something to mutate
// for reflection/injection probes (a query value or a trailing id segment).
func reflectionPoints(rawPath string) (base string, query url.Values, lastSeg string) {
	p := rawPath
	q := url.Values{}
	if i := strings.IndexByte(p, '?'); i >= 0 {
		q, _ = url.ParseQuery(p[i+1:])
		p = p[:i]
	}
	seg := ""
	if parts := strings.Split(strings.TrimRight(p, "/"), "/"); len(parts) > 0 {
		seg = parts[len(parts)-1]
	}
	return p, q, seg
}
