package secaudit

import (
	"context"
	"errors"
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
	// Initiator, when the page reported it, names the control and the app
	// code that sent this request; findings about the endpoint carry it.
	Initiator *Initiator `json:"initiator,omitempty"`
}

// Config parameterises a run.
type Config struct {
	// Pages are the document paths seen in the browser; "/" when empty.
	Pages   []string
	Budget  Budget
	Consent Consent
	// Page, when set, lets a probe send a request from a trusted page with
	// the app's own session (Request.ViaPage). Nil means no page: such
	// requests are refused with ErrPageUnavailable and reported not tested.
	Page PageExecutor
	// Progress, when set, receives progress events: at every phase and
	// endpoint, and at least every half second while the run is going.
	Progress func(Progress)
	// Track, when set, is told when each request starts and ends, so output
	// it causes on the server can be tied to it (see Attribute).
	Track func(method, path string) func(status int, failed bool)
	// Nonce, when set, is the probe label value (StartRun supplies it).
	Nonce string
	// Mutations, when set, makes this a mutation-test run: only these
	// recommended tests are sent, each through the same guarded client, and
	// the baseline checks are not run.
	Mutations []MutationTest
	// Session, when set, is a credential the operator supplied (one header,
	// for a dev test account). Direct requests carry it, so the checks reach
	// the code behind sign-in; missing-auth sends its signed-out leg without
	// it. It is never logged, stored or echoed into the report.
	Session *Session
}

// checkState accumulates a check's status across endpoints.
type checkState struct {
	ran     bool
	found   int
	reasons []string // distinct not-tested reasons, in order seen
	exerc   string   // last non-empty ExercisedAs seen for this check
	walled  int      // endpoints where every answer was 401/403
}

func (cs *checkState) addReason(r string) {
	if r == "" {
		return
	}
	for _, have := range cs.reasons {
		if have == r {
			return
		}
	}
	cs.reasons = append(cs.reasons, r)
}

// authWallExempt are checks whose verdict is still true when every answer was
// a 401/403: response headers are on the 401 too, a refusal is exactly what
// missing-auth wants, and a server that answers did not fall over.
// The JWT checks are exempt too: a forged token answered 401 is their pass.
var authWallExempt = map[string]bool{"security-headers": true, "missing-auth": true, "server-stability": true, "jwt": true, "jwt-weak-key": true}

// refusedBy403 are checks for which a 403 is the control working (a CSRF
// check is refused with 403), so only an all-401 window means no session.
var refusedBy403 = map[string]bool{"csrf-origin": true}

// runState threads through the probe classes.
type runState struct {
	runCtx   context.Context
	prog     *progressTracker
	cl       *client
	cfg      Config
	findings []Finding
	checks   map[string]*checkState
	order    []string
}

func (s *runState) state(check string) *checkState {
	cs := s.checks[check]
	if cs == nil {
		cs = &checkState{}
		s.checks[check] = cs
		s.order = append(s.order, check)
	}
	return cs
}

func (s *runState) mark(check string, found bool, reason, exercisedAs string) {
	cs := s.state(check)
	cs.ran = true
	if found {
		cs.found++
	}
	if exercisedAs != "" {
		cs.exerc = exercisedAs
	}
}

// authWalledReason is the not-tested reason for a check that only ever got a
// 401/403. It names the way to test it.
func (s *runState) authWalledReason() string {
	if s.cl != nil && s.cl.hasSession() {
		return "every answer was 401/403 even with the supplied session; check the session is valid for this app"
	}
	return "not tested: needs a session — every answer was 401/403 without one; pass a test account's credential (session_header) to test it"
}

// add is the only way into the report, so it is where secrets are masked.
func (s *runState) add(f Finding) {
	if info, ok := checkInfo(f.Check); ok {
		f.Side = info.Side
	} else {
		panic("secaudit: check " + f.Check + " is not in the registry")
	}
	// Every current API probe sends with the direct sender (no session). A
	// check that sent from the page sets ExercisedPageSession itself; one
	// that could not run for want of a session sets ExercisedNone. A finding
	// that ran but said nothing defaults to the direct sender.
	if f.ExercisedAs == "" && f.Status != StatusNotTested {
		f.ExercisedAs = ExercisedDirectNoSession
		if s.cl != nil && s.cl.hasSession() {
			f.ExercisedAs = ExercisedSuppliedSession
		}
	}
	f.Evidence = s.scrub(redactBody(f.Evidence))
	f.What = s.scrub(redactString(f.What))
	f.Where = s.scrub(redactString(f.Where))
	f.Reason = s.scrub(redactString(f.Reason))
	// A pass whose every answer was a 401/403 never reached the code the
	// check tests: it is not tested, not passed.
	if f.Status == StatusPassed && !authWallExempt[f.Check] && f.ExercisedAs != ExercisedPageSession && s.cl != nil && s.cl.windowAuthWalled(!refusedBy403[f.Check]) {
		f.Status, f.Reason, f.ExercisedAs = StatusNotTested, s.authWalledReason(), ExercisedNone
		s.findings = append(s.findings, f)
		cs := s.state(f.Check)
		cs.walled++
		cs.addReason(f.Reason)
		if cs.exerc == "" {
			cs.exerc = ExercisedNone
		}
		return
	}
	s.findings = append(s.findings, f)
	if f.Status == StatusFound && s.prog != nil {
		s.prog.findings.Add(1)
	}
	s.mark(f.Check, f.Status == StatusFound, f.Reason, f.ExercisedAs)
}

// scrub removes a caller-supplied session value from report text.
func (s *runState) scrub(v string) string {
	if s.cl == nil || !s.cl.hasSession() || v == "" {
		return v
	}
	sess := s.cl.session.Value
	v = strings.ReplaceAll(v, sess, "[REDACTED]")
	if i := strings.IndexByte(sess, ' '); i > 0 && len(sess)-i > 8 {
		// "Bearer <token>": the token alone is a secret too.
		v = strings.ReplaceAll(v, strings.TrimSpace(sess[i+1:]), "[REDACTED]")
	}
	return v
}

// notTested records a check that could not run for a stated reason.
func (s *runState) notTested(check, reason string) {
	s.state(check).addReason(reason)
}

// needsSession records a check that could not run because it needs a signed-in
// session (the page sender). It is not_tested with exercised_as "none", so the
// report can say "couldn't test — needs a session" rather than just "passed".
func (s *runState) needsSession(check, reason string) {
	cs := s.state(check)
	cs.addReason(reason)
	cs.exerc = ExercisedNone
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
	if cfg.Page != nil {
		cl.page = &PageTransport{Exec: cfg.Page}
	}
	cl.track = cfg.Track
	if cfg.Session != nil && cfg.Session.Value != "" && cfg.Session.Header != "" {
		cl.session = cfg.Session
		endpoints = withSessionBearer(endpoints, cfg.Session)
	}
	if cfg.Nonce != "" {
		cl.nonce = cfg.Nonce
	}
	defer cl.close()

	prog := &progressTracker{start: start, cl: cl, emit: cfg.Progress}
	st := &runState{runCtx: runCtx, cl: cl, cfg: cfg, checks: map[string]*checkState{}, prog: prog}
	tickDone := make(chan struct{})
	defer close(tickDone)
	if cfg.Progress != nil {
		go func() {
			t := time.NewTicker(500 * time.Millisecond)
			defer t.Stop()
			for {
				select {
				case <-tickDone:
					return
				case <-t.C:
					prog.publish()
				}
			}
		}()
	}
	prog.set(func(p *Progress) { p.Phase = "documents" })

	rep := &APIReport{
		Target:  target.Origin(),
		Consent: ConsentReport{StateChanging: cfg.Consent.StateChanging, Delete: cfg.Consent.Delete},
	}

	deduped := dedupeEndpoints(endpoints)
	rep.EndpointsSeen = len(deduped)

	if len(cfg.Mutations) > 0 {
		prog.set(func(p *Progress) { p.Phase, p.EndpointsTotal = "mutation-tests", len(cfg.Mutations) })
		rep.Mutations = runMutations(runCtx, st, cfg.Mutations, deduped)
		rep.Created = cleanupCreated(runCtx, st)
		rep.RequestsSent = cl.requestsSent()
		rep.Duration = time.Since(start)
		rep.Limits = []string{"mutation-test run: only the selected recommended tests were sent; the baseline checks did not run"}
		if err := runCtx.Err(); err != nil {
			rep.Stopped = stopReason(st, rep, err)
		}
		prog.set(func(p *Progress) { p.Phase = "done" })
		return rep
	}

	stopped := ""
	var probed []Endpoint // endpoints the policy admitted; the burst picks only from these
	// Data endpoints go first and static assets are one class: a couple
	// stand for the rest, so the request cap is spent on the API.
	deduped, assetSkips := prioritizeEndpoints(deduped)
	rep.Skipped = append(rep.Skipped, assetSkips...)
	cl.resetWindow()
	if err := documentProbes(runCtx, st, cfg.Pages); err != nil {
		stopped = stopReason(st, rep, err)
	}
	prog.set(func(p *Progress) { p.Phase, p.EndpointsTotal = "endpoints", len(deduped) })
	for i, ep := range deduped {
		prog.set(func(p *Progress) { p.EndpointsDone, p.Current = i, strings.ToUpper(ep.Method)+" "+stripQuery(ep.Path) })
		if stopped != "" {
			break
		}
		if runCtx.Err() != nil {
			stopped = stopReason(st, rep, runCtx.Err())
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
			if stopped = stopReason(st, rep, err); stopped != "" {
				break
			}
			// A per-endpoint error (one bad request) is not fatal: record and move on.
		}
	}

	// Cross-endpoint probes that need the whole picture.
	prog.set(func(p *Progress) { p.EndpointsDone, p.Current = len(deduped), "" })
	if runCtx.Err() == nil && stopped == "" {
		prog.set(func(p *Progress) { p.Phase = "rate-limit" })
		cl.destructive = false
		cl.resetWindow()
		rateLimitProbe(runCtx, st, probed)
	} else {
		st.notTested("rate-limiting", "run stopped before the rate-limit burst")
	}

	rep.Created = cleanupCreated(runCtx, st)
	rep.Findings = groupFindings(sortFindings(st.findings))
	prog.findings.Store(int32(countFound(rep.Findings))) // grouped, as the report reads
	linkInitiators(rep.Findings, endpoints)
	rep.Checks = rollup(st)
	rep.RequestsSent = cl.requestsSent()
	rep.Duration = time.Since(start)
	rep.Stopped = stopped
	rep.Limits = limitsFor(cfg, deduped, endpoints)
	if stopped == "" && runCtx.Err() != nil {
		rep.Stopped = stopReason(st, rep, runCtx.Err())
	}
	prog.set(func(p *Progress) { p.Phase = "done" })
	return rep
}

// cleanupCreated accounts for every record the write probes created. With
// delete opted in, it tries a RESTful DELETE on each (which also tests whether
// the API offers one); otherwise, or when the DELETE is refused or the id was
// not readable, the record is listed as left behind, by id. It never leaves a
// created record unaccounted for.
func cleanupCreated(ctx context.Context, st *runState) []CreatedRecord {
	recs := st.cl.createdRecords()
	if len(recs) == 0 {
		return nil
	}
	out := make([]CreatedRecord, 0, len(recs))
	for _, r := range recs {
		switch {
		case r.ID == "":
			r.Cleanup = "left_behind: the create response carried no id to delete"
		case !st.cfg.Consent.Delete:
			r.Cleanup = "left_behind: delete was not opted in"
		default:
			// DELETE is opted in: try the RESTful path. A 2xx means the API
			// offered it and the record is gone; anything else leaves it.
			resp, err := st.cl.send(ctx, "DELETE", r.Path+"/"+r.ID, nil, "")
			switch {
			case err != nil:
				r.Cleanup = "left_behind: delete failed (" + err.Error() + ")"
			case resp.Status >= 200 && resp.Status < 300:
				r.Cleanup = "deleted"
			default:
				r.Cleanup = "left_behind: delete returned " + itoa(resp.Status)
			}
		}
		out = append(out, r)
	}
	return out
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

	// Checks that only read. Each starts a fresh answer window, so a check
	// whose own requests were all refused 401/403 reads not tested.
	type probeFn func() error
	run := func(fns ...probeFn) error {
		for _, fn := range fns {
			st.cl.resetWindow()
			if err := fn(); err != nil {
				return err
			}
		}
		return nil
	}
	if err := run(
		func() error { return securityHeaderProbe(st, ep, base) },
		func() error { return corsProbe(ctx, st, ep) },
		func() error { return methodTamperProbe(ctx, st, ep) },
	); err != nil {
		return err
	}
	if safe {
		return run(
			func() error { return missingAuthProbe(ctx, st, ep, base) },
			func() error { return otherUsersObjectsProbe(ctx, st, ep) },
			func() error { return injectionProbe(ctx, st, ep, base) },
			func() error { return queryInjectionProbes(ctx, st, ep, base) },
			func() error { return verboseErrorProbe(ctx, st, ep) },
			func() error { return jwtProbe(ctx, st, ep) },
			func() error { return jwtWeakKeyProbe(ctx, st, ep) },
		)
	} else if d.Mutate {
		return run(
			func() error { return injectionProbe(ctx, st, ep, base) },
			func() error { return queryInjectionProbes(ctx, st, ep, base) },
			func() error { return bodyProbes(ctx, st, ep, base) },
			func() error { return verboseErrorProbe(ctx, st, ep) },
			func() error { return jwtProbe(ctx, st, ep) },
			func() error { return jwtWeakKeyProbe(ctx, st, ep) },
			func() error { return storedXSSProbe(ctx, st, ep) },
		)
	}
	for _, c := range []string{"sql-injection", "mass-assignment", "type-confusion", "oversized-body", "csrf-origin", "stored-xss", "graphql-introspection", "double-submit"} {
		st.notTested(c, "state-changing endpoint "+cleanPath+" not sent (no state-change consent)")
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

// rollup reports every registered check, so one that never ran is visible.
func rollup(st *runState) []CheckOutcome {
	out := make([]CheckOutcome, 0, len(Checks))
	for _, info := range Checks {
		// Browser-engine checks run in the page script, not here; the Go API
		// report never speaks for them.
		if info.Engine == "browser" {
			continue
		}
		o := CheckOutcome{Check: info.ID, Status: StatusNotTested, Reason: "nothing observed gave this check something to test"}
		if cs := st.checks[info.ID]; cs != nil {
			o.Found = cs.found
			switch {
			case cs.found > 0:
				o.Status, o.Reason = StatusFound, ""
			case cs.ran:
				o.Status, o.Reason = StatusPassed, ""
			case len(cs.reasons) > 0:
				o.Reason = summarizeReasons(cs.reasons)
			}
			o.ExercisedAs = cs.exerc
		}
		if info.ID == "server-stability" && o.Status == StatusNotTested && st.cl.requestsSent() > 0 {
			o.Status, o.Reason, o.ExercisedAs = StatusPassed, "", ExercisedDirectNoSession
		}
		out = append(out, o)
	}
	return out
}

// summarizeReasons states every distinct reason a check was not tested, so the
// table never speaks for one endpoint as if it were the whole run.
func summarizeReasons(rs []string) string {
	const show = 3
	if len(rs) <= show {
		return strings.Join(rs, "; ")
	}
	return strings.Join(rs[:show], "; ") + "; and " + itoa(len(rs)-show) + " more"
}

// stopReason reports an error that ends the run, recording a dead server as a
// finding. It returns "" for an error that concerns one request only.
func stopReason(st *runState, rep *APIReport, err error) string {
	switch {
	case errors.Is(err, ErrServerDown):
		rep.ServerDied = st.cl.serverDiedAfter()
		st.add(Finding{Check: "server-stability", Status: StatusFound, Severity: SeverityHigh, Confidence: ConfidenceMedium,
			Where: rep.ServerDied, What: "the dev server stopped answering at this request",
			Fix:    "check the server's log for this request; one request should not be able to take the server down",
			Reason: err.Error()})
		return "the dev server stopped responding"
	case errors.Is(err, ErrBudgetExhausted):
		return "request budget reached"
	}
	// Only the run's own context ends the run. A single request that timed
	// out also reports a deadline error, and must not stop the others.
	switch st.runCtx.Err() {
	case context.Canceled:
		return "cancelled"
	case context.DeadlineExceeded:
		return "time budget reached"
	}
	return ""
}

// limitsFor states, truthfully, everything the run did not cover.
func limitsFor(cfg Config, probed, all []Endpoint) []string {
	sessionLine := "Most API checks are sent WITHOUT the browser's session (the proxy redacts cookies and Authorization), so their findings are from an unauthenticated viewpoint, and a check whose every answer was 401/403 is reported not tested. Only checks whose exercised_as is page_session were sent from a trusted page with the app's own session; pass session_header with a test account's credential to run the rest signed in."
	if cfg.Session != nil && cfg.Session.Value != "" {
		sessionLine = "API checks were sent with the supplied session (exercised_as direct_supplied_session); missing-auth also sent each request without it to compare. The session is one account's: access control between two users is not tested."
	}
	lims := []string{
		sessionLine,
		"Business-logic flaws, authorization between two real users (IDOR/BOLA) without configured personas, and anything needing a valid multi-step session are not tested.",
		"Only endpoints agnt actually observed the app call are probed; routes never exercised in the browser are invisible to it.",
		"This is a baseline, not a penetration test: timing/blind injection, second-order attacks other than the stored-XSS check, and deep protocol fuzzing are out of scope.",
		"signin-fail-open is not probed from the API: it is covered page-side, by the panel's in-page phase, which faults the app's session dependency inside an audit frame.",
		"header-injection (CR/LF reaching a response header) is not probed: Go's HTTP client strips CR/LF from header values, so a faithful test needs a raw connection, and the signal is low for that cost.",
	}
	for _, ep := range probed {
		if looksGraphQL(ep) {
			lims = append(lims, "GraphQL is not modelled: "+stripQuery(ep.Path)+" was probed as one HTTP endpoint. Operations and their variables are never varied, so injection, other-users-objects and mass-assignment do not reach the resolvers; only graphql-introspection is GraphQL-aware.")
			break
		}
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

func countFound(fs []Finding) int {
	n := 0
	for _, f := range fs {
		if f.Status == StatusFound {
			n++
		}
	}
	return n
}
