package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/standardbeagle/go-sdk/mcp"
)

// SecurityAuditInput drives the security_audit tool.
type SecurityAuditInput struct {
	ProxyID string `json:"proxy_id,omitempty" jsonschema:"Proxy ID to audit (preferred)"`
	ID      string `json:"id,omitempty" jsonschema:"Alias for proxy_id"`
	// Action selects what to run. "page" (default) runs the passive page audit
	// only. "recommend" adds mutation-test recommendations. "api" runs the
	// active API baseline (needs active:true). "validate" validates AI-suggested
	// mutation tests submitted in `suggestions`.
	Action string `json:"action,omitempty" jsonschema:"page (default, passive page audit), recommend (page audit plus mutation-test recommendations), api (active API probe, requires active=true), status (progress of a running probe), cancel (stop a running probe), validate (check AI-suggested tests and store the accepted ones), tests (list stored tests), run-test (run stored tests by test_ids, requires active=true), or regress (re-run every stored test that has passed, requires active=true)"`
	// Active is the separate, explicit opt-in that turns on the active API
	// probe. Without it, action=api only lists what would run.
	Active bool `json:"active,omitempty" jsonschema:"Explicit opt-in to SEND active probe requests to the dev API. Off = passive and dry-run only."`
	// AllowStateChange opts in to POST/PUT/PATCH and destructive GETs. A plain
	// warning: this creates or modifies test data.
	AllowStateChange bool `json:"allow_state_change,omitempty" jsonschema:"Opt-in to send state-changing requests (POST/PUT/PATCH and destructive GETs). WARNING: creates or modifies test data."`
	// AllowDelete additionally opts in to DELETE. Never implied.
	AllowDelete bool `json:"allow_delete,omitempty" jsonschema:"Opt-in to send DELETE requests. Separate from allow_state_change; never implied by it."`
	// Suggestions carries AI-generated mutation tests for action=validate.
	Suggestions []secaudit.SuggestedMutation `json:"suggestions,omitempty" jsonschema:"AI-suggested mutation tests to validate against the observed endpoints (action=validate)"`
	// TestIDs selects stored mutation tests for action=run-test.
	TestIDs []string `json:"test_ids,omitempty" jsonschema:"IDs of stored mutation tests to run (action=run-test); see action=tests"`
	// Directory overrides the project directory the mutation tests are stored
	// under. Default: the proxy's project directory.
	Directory string `json:"directory,omitempty" jsonschema:"Absolute project directory for stored mutation tests (default: the proxy's project)"`
	// SessionHeader is a credential for the authenticated half of the active
	// probe, "Name: value" (Authorization or Cookie, for a dev test account).
	SessionHeader string `json:"session_header,omitempty" jsonschema:"Optional credential for the active probe (api, run-test, regress), as one header 'Name: value', e.g. 'Authorization: Bearer <test account JWT>' or 'Cookie: sid=...'. Sent on every probe request so checks reach code behind sign-in, and enables the jwt checks. Use a dev test account; it is held in memory for the run only and never logged, stored or echoed."`
	Raw           bool   `json:"raw,omitempty" jsonschema:"Return full JSON instead of compact text"`
}

// parseSessionHeader reads "Name: value". "" means no session.
func parseSessionHeader(raw string) (*secaudit.Session, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	i := strings.IndexByte(raw, ':')
	if i <= 0 {
		return nil, fmt.Errorf("session_header must be 'Name: value', e.g. 'Authorization: Bearer <token>'")
	}
	name, value := strings.TrimSpace(raw[:i]), strings.TrimSpace(raw[i+1:])
	if value == "" || strings.ContainsAny(name, " \t\r\n") || strings.ContainsAny(value, "\r\n") {
		return nil, fmt.Errorf("session_header must be 'Name: value' on one line, with a non-empty value")
	}
	return &secaudit.Session{Header: name, Value: value}, nil
}

// SecurityAuditOutput is the tool result.
type SecurityAuditOutput struct {
	Summary string `json:"summary"`
	Raw     any    `json:"raw,omitempty"`
}

const securityAuditToolDescription = `Run agnt's security baseline over a proxied dev app: a page audit and an API probe.

This is a BASELINE to help move an app out of development. It finds common,
obvious problems; it cannot prove an app is secure, and it is not a penetration
test or a code review.

Actions:
  page       (default) passive page audit: secrets, XSS-prone markup and
             scripts, eval, browser storage, mixed content, forms, meta
             clickjacking protection, redirects, postMessage, third-party and
             inline scripts, SRI, noopener. Read-only. Active probes inside the
             page are not built; active=true only adds a note saying so.
  recommend  page audit plus a procedural + AI-brief list of recommended
             mutation tests derived from the endpoints agnt observed. agnt
             does not run them.
  api        active API baseline against endpoints agnt saw the app call. This
             SENDS requests, without a session, and needs active=true. The target is always and
             only the proxy's own loopback/private upstream — never a public
             host, with no override. State-changing requests need
             allow_state_change; DELETE needs allow_delete; logout/payment/
             email routes are skipped. Hard caps on count, rate, concurrency,
             body size and duration.
  status     progress of the probe running on this proxy (started here or
             from the panel), and its report once done.
  cancel     stop the running probe; it stops within about a second.
  validate   validate AI-suggested mutation tests (in suggestions) against the
             observed endpoints, and store the accepted ones for this project
             in .agnt/security/mutation-tests.json.
  tests      list the stored mutation tests and their last results.
  run-test   run stored tests (test_ids) through the same guards as api:
             needs active=true; state-changing ones need allow_state_change,
             DELETE needs allow_delete. Each result is stored on its test.
  regress    re-run every stored test that has passed once (the project's
             regression set); needs active=true.

Every check is reported found, passed, or not-tested (with the reason). The
report always lists what it does not cover.

Examples:
  security_audit {proxy_id: "dev"}
  security_audit {proxy_id: "dev", action: "recommend"}
  security_audit {proxy_id: "dev", action: "api", active: true}
  security_audit {proxy_id: "dev", action: "api", active: true, allow_state_change: true}`

// RegisterSecurityAuditTool registers the security_audit tool.
func RegisterSecurityAuditTool(server *mcp.Server, dt *DaemonTools) {
	addLenientTool(server, &mcp.Tool{
		Name:        "security_audit",
		Description: securityAuditToolDescription,
	}, dt.makeSecurityAuditHandler())
}

func (dt *DaemonTools) makeSecurityAuditHandler() func(context.Context, *mcp.CallToolRequest, SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	return func(ctx context.Context, req *mcp.CallToolRequest, input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
		input.ProxyID = pickProxyID(input.ID, input.ProxyID)
		if input.ProxyID == "" {
			return fail[SecurityAuditOutput]("proxy_id required (or `id` alias)")
		}
		if err := dt.ensureConnected(); err != nil {
			return fail[SecurityAuditOutput](err.Error())
		}

		action := strings.ToLower(strings.TrimSpace(input.Action))
		if action == "" {
			action = "page"
		}

		switch action {
		case "page":
			return dt.runPageSecurityAudit(input)
		case "recommend":
			return dt.runSecurityRecommend(input)
		case "api":
			return dt.runAPISecurityAudit(ctx, req, input)
		case "status", "cancel":
			return dt.runSecurityRunControl(action, input)
		case "validate":
			return dt.runSecurityValidate(input)
		case "tests":
			return dt.runSecurityListTests(input)
		case "run-test", "regress":
			return dt.runSecurityMutationTests(ctx, req, action, input)
		default:
			return fail[SecurityAuditOutput]("unknown action " + action + " (use page, recommend, api, status, cancel, validate, tests, run-test, or regress)")
		}
	}
}

// observedEndpoints gathers the endpoints agnt saw this proxy serve, from the
// traffic log. The proxy redacts Authorization/Cookie, so no credential is
// read here; a bearer token is left empty (documented limit).
func (dt *DaemonTools) observedEndpoints(proxyID string) ([]secaudit.Endpoint, error) {
	entries, _, _, err := dt.currentClient().ProxyLogQueryFull(proxyID, protocol.LogQueryFilter{
		Types: []string{"http"},
		Limit: 1000,
	})
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []secaudit.Endpoint
	for _, e := range entries {
		if e.HTTP == nil {
			continue
		}
		// Skip agnt's own control/metrics traffic, its own probes, and untrusted-visitor rows.
		if e.Untrusted || e.HTTP.Chaos || e.HTTP.SecurityProbe {
			continue
		}
		path := pathOf(e.HTTP.URL)
		if path == "" || strings.HasPrefix(path, "/__devtool") {
			continue
		}
		method := strings.ToUpper(e.HTTP.Method)
		key := method + " " + path
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, secaudit.Endpoint{
			Method:      method,
			Path:        path,
			SampleBody:  e.HTTP.RequestBody,
			ContentType: e.HTTP.RequestHeaders["content-type"],
		})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out, nil
}

func pathOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	p := u.Path
	if u.RawQuery != "" {
		p += "?" + u.RawQuery
	}
	return p
}

// runPageSecurityAudit executes the passive, in-page security audit via exec.
func (dt *DaemonTools) runPageSecurityAudit(input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	code := pageAuditCode(input.Active)
	result, err := dt.currentClient().ProxyExec(input.ProxyID, code)
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("failed to run page audit: %v", err))
	}
	if errMsg := getString(result, "error"); errMsg != "" {
		return fail[SecurityAuditOutput]("page audit failed: " + errMsg)
	}
	var pageReport any
	_ = json.Unmarshal([]byte(getString(result, "result")), &pageReport)
	checks := pageCheckOutcomes(pageReport)

	if input.Raw {
		return nil, SecurityAuditOutput{Summary: "page security audit complete", Raw: map[string]any{
			"page":     pageReport,
			"checks":   checks,
			"baseline": secaudit.BaselineDisclaimer,
		}}, nil
	}
	var b strings.Builder
	b.WriteString("Page security audit (passive)\n")
	if err := writePageSummary(&b, pageReport); err != nil {
		return fail[SecurityAuditOutput](err.Error())
	}
	if m, ok := pageReport.(map[string]any); ok {
		if note := getAny(m, "note"); note != "" {
			b.WriteString("  note: " + note + "\n")
		}
	}
	b.WriteString(formatCheckOutcomes(checks))
	b.WriteString("\nFor the API side, run: security_audit {proxy_id, action:\"api\", active:true}\n")
	b.WriteString("\n" + secaudit.BaselineDisclaimer + "\n")
	return nil, SecurityAuditOutput{Summary: b.String()}, nil
}

// runSecurityRecommend returns procedural recommendations plus the AI brief.
func (dt *DaemonTools) runSecurityRecommend(input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	eps, err := dt.observedEndpoints(input.ProxyID)
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("failed to read observed traffic: %v", err))
	}
	if len(eps) == 0 {
		return nil, SecurityAuditOutput{Summary: "No API calls observed yet. Browse the app so agnt can see its endpoints, then re-run."}, nil
	}
	procedural := secaudit.RecommendProcedural(eps, nil, false)
	brief := secaudit.BuildAIBrief(eps)

	if input.Raw {
		return nil, SecurityAuditOutput{Summary: "mutation-test recommendations", Raw: map[string]any{
			"procedural": procedural,
			"ai_brief":   brief,
			"baseline":   secaudit.BaselineDisclaimer,
		}}, nil
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Mutation-test recommendations from %d observed endpoints\n\n", len(eps))
	b.WriteString("PROCEDURAL (deterministic, derived from observed traffic):\n")
	for _, mt := range procedural {
		ran := "not run by agnt"
		if mt.AgntRan {
			ran = "agnt already ran this"
		}
		data := ""
		if mt.ChangesData {
			data = " [changes data]"
		}
		fmt.Fprintf(&b, "  • [%s] %s %s — %s\n      expect: %s (%s)%s\n", mt.Risk, mt.Method, mt.Path, mt.Mutation, mt.ExpectSafe, ran, data)
	}
	b.WriteString("\nAI-SUGGESTED (business-logic cases a rule can't derive):\n")
	b.WriteString("  A redacted brief is in the raw output. Your coding assistant proposes\n")
	b.WriteString("  suggestions, then submit them with action:\"validate\" to check them\n")
	b.WriteString("  against the observed endpoints. agnt does not run them.\n")
	b.WriteString("\n" + secaudit.BaselineDisclaimer + "\n")
	return nil, SecurityAuditOutput{Summary: b.String(), Raw: map[string]any{"ai_brief": brief}}, nil
}

// runAPISecurityAudit runs (or dry-runs) the active API baseline.
func (dt *DaemonTools) runAPISecurityAudit(ctx context.Context, req *mcp.CallToolRequest, input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	eps, err := dt.observedEndpoints(input.ProxyID)
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("failed to read observed traffic: %v", err))
	}
	if len(eps) == 0 {
		return nil, SecurityAuditOutput{Summary: "No API calls observed yet. Browse the app so agnt can see its endpoints, then re-run."}, nil
	}

	if !input.Active {
		// Dry run: say exactly what would be sent, and what is withheld.
		var b strings.Builder
		b.WriteString("DRY RUN — nothing was sent. Set active:true to run the active API baseline.\n\n")
		fmt.Fprintf(&b, "Would probe %d observed endpoints on the proxy's own upstream.\n", len(eps))
		if !input.AllowStateChange {
			b.WriteString("State-changing requests (POST/PUT/PATCH, destructive GETs) WITHHELD — set allow_state_change to include them (creates/modifies test data).\n")
		}
		if !input.AllowDelete {
			b.WriteString("DELETE requests WITHHELD — set allow_delete to include them.\n")
		}
		plan := secaudit.PlanRun(eps, secaudit.Consent{StateChanging: input.AllowStateChange, Delete: input.AllowDelete})
		fmt.Fprintf(&b, "\nWould probe %d endpoint(s); %d skipped:\n", len(plan.Probe), len(plan.Skipped))
		for _, sk := range plan.Skipped {
			fmt.Fprintf(&b, "  - %s %s: %s\n", sk.Method, sk.Path, sk.Reason)
		}
		b.WriteString("\n" + secaudit.BaselineDisclaimer + "\n")
		if input.Raw {
			return nil, SecurityAuditOutput{Summary: b.String(), Raw: map[string]any{"plan": plan}}, nil
		}
		return nil, SecurityAuditOutput{Summary: b.String()}, nil
	}

	session, err := parseSessionHeader(input.SessionHeader)
	if err != nil {
		return fail[SecurityAuditOutput](err.Error())
	}
	payload := secProbePayload{
		Endpoints: eps,
		Consent:   secaudit.Consent{StateChanging: input.AllowStateChange, Delete: input.AllowDelete},
		Session:   session,
	}
	if _, err := dt.currentClient().ProxySecProbe(input.ProxyID, payload); err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("active probe failed to start: %v", err))
	}
	report, cancelled, err := dt.followSecRun(ctx, req, input.ProxyID)
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("active probe: %v", err))
	}
	if cancelled {
		return nil, SecurityAuditOutput{Summary: "The request was cancelled, so the probe was cancelled.\n\n" + formatAPIReport(report)}, nil
	}

	if input.Raw {
		return nil, SecurityAuditOutput{Summary: "active API security baseline complete", Raw: map[string]any{
			"api":      report,
			"baseline": secaudit.BaselineDisclaimer,
		}}, nil
	}
	return nil, SecurityAuditOutput{Summary: formatAPIReport(report)}, nil
}

// runSecurityValidate checks AI-suggested mutation tests.
func (dt *DaemonTools) runSecurityValidate(input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	eps, err := dt.observedEndpoints(input.ProxyID)
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("failed to read observed traffic: %v", err))
	}
	accepted, rejected := secaudit.ValidateSuggestions(input.Suggestions, eps)
	if input.Raw {
		return nil, SecurityAuditOutput{Summary: "validation complete", Raw: map[string]any{
			"accepted": accepted, "rejected": rejected,
		}}, nil
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Validated %d AI-suggested mutation tests: %d accepted, %d rejected.\n\n", len(input.Suggestions), len(accepted), len(rejected))
	for _, mt := range accepted {
		fmt.Fprintf(&b, "  ✓ %s [%s] %s %s — %s (not run)\n", mt.ID, mt.Risk, mt.Method, mt.Path, mt.Mutation)
	}
	for _, r := range rejected {
		fmt.Fprintf(&b, "  ✗ %s %s — rejected: %s\n", r.Suggestion.Method, r.Suggestion.Path, r.Reason)
	}
	if len(accepted) > 0 {
		store, serr := dt.mutationStore(input)
		if serr != nil {
			fmt.Fprintf(&b, "\nNot stored: %v\n", serr)
		} else if added, aerr := store.Accept(accepted, time.Now()); aerr != nil {
			fmt.Fprintf(&b, "\nNot stored: %v\n", aerr)
		} else {
			fmt.Fprintf(&b, "\nStored %d new test(s) in %s. Run one with action:\"run-test\", test_ids:[...], active:true.\n", added, store.Path())
		}
	}
	return nil, SecurityAuditOutput{Summary: b.String(), Raw: map[string]any{"accepted": accepted, "rejected": rejected}}, nil
}

// secProbePayload mirrors the daemon's secProbeRequest.
type secProbePayload struct {
	Endpoints []secaudit.Endpoint     `json:"endpoints"`
	Consent   secaudit.Consent        `json:"consent"`
	Budget    secaudit.Budget         `json:"budget,omitempty"`
	Mutations []secaudit.MutationTest `json:"mutations,omitempty"`
	Session   *secaudit.Session       `json:"session,omitempty"`
}

func formatAPIReport(r *secaudit.APIReport) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Active API security baseline — %s\n", r.Target)
	fmt.Fprintf(&b, "Probed %d/%d endpoints, %d requests, %s.\n", r.EndpointsProbed, r.EndpointsSeen, r.RequestsSent, r.Duration.Round(1e6))
	if r.ServerDied != "" {
		fmt.Fprintf(&b, "⚠ The dev server stopped responding after: %s. Stopped early.\n", r.ServerDied)
	} else if r.Stopped != "" {
		fmt.Fprintf(&b, "Stopped early: %s.\n", r.Stopped)
	}
	found := 0
	for _, f := range r.Findings {
		if f.Status == secaudit.StatusFound {
			found++
		}
	}
	fmt.Fprintf(&b, "\nFindings: %d\n", found)
	for _, f := range r.Findings {
		if f.Status != secaudit.StatusFound {
			continue
		}
		fmt.Fprintf(&b, "  • [%s/%s] %s %s — %s\n      %s\n      fix: %s\n", f.Severity, f.Confidence, f.Method, f.Where, f.Check, f.What, f.Fix)
		b.WriteString(findingLinks(f))
	}
	b.WriteString("\nChecks (agnt prober):\n")
	for _, c := range r.Checks {
		line := fmt.Sprintf("  %s: %s", c.Check, c.Status)
		if c.Status == secaudit.StatusNotTested && c.Reason != "" {
			line += " (" + c.Reason + ")"
		}
		b.WriteString(line + "\n")
	}
	if len(r.ServerOutput) > 0 {
		b.WriteString("\nServer output caused by probe requests (kept out of the incident inbox):\n")
		for _, so := range r.ServerOutput {
			fmt.Fprintf(&b, "  • %s → %s: %s\n", so.Request, so.Kind, so.Line)
		}
	}
	if len(r.Skipped) > 0 {
		b.WriteString("\nSkipped routes:\n")
		for _, s := range r.Skipped {
			fmt.Fprintf(&b, "  %s %s — %s\n", s.Method, s.Path, s.Reason)
		}
	}
	b.WriteString("\nWhat this did NOT cover:\n")
	for _, l := range r.Limits {
		b.WriteString("  - " + l + "\n")
	}
	b.WriteString("\nFor the page side, run: security_audit {proxy_id, action:\"page\"}\n")
	b.WriteString("\n" + secaudit.BaselineDisclaimer + "\n")
	return b.String()
}

// writePageSummary renders auditSecurity({raw:true, detailLevel:"full"}). A
// result without the fields it needs is reported as unreadable, never as clean.
func writePageSummary(b *strings.Builder, report any) error {
	m, _ := report.(map[string]any)
	issues, ok := m["allIssues"].([]any)
	if !ok {
		return fmt.Errorf("the page returned a result without an issue list; reload the page and run the audit again")
	}
	if score, ok := m["score"].(float64); ok {
		if p, _ := m["provisional"].(bool); p {
			fmt.Fprintf(b, "  score: %d/100, PROVISIONAL — the page's scripts were still being fetched; run again for the full score\n", int(score))
		} else {
			fmt.Fprintf(b, "  score: %d/100 for the checks below\n", int(score))
		}
	}
	if len(issues) == 0 {
		b.WriteString("  No issues from the checks that ran (not a proof the page is secure).\n")
	} else {
		fmt.Fprintf(b, "  %d issue(s):\n", len(issues))
	}
	for _, raw := range issues {
		if im, ok := raw.(map[string]any); ok {
			fmt.Fprintf(b, "    • [%s] %s — %s\n", getAny(im, "severity"), getAny(im, "type"), getAny(im, "message"))
			if at := issueLocations(im); at != "" {
				b.WriteString("        at: " + at + "\n")
			}
		}
	}
	if checks, ok := m["checksRun"].([]any); ok {
		names := make([]string, 0, len(checks))
		for _, c := range checks {
			names = append(names, fmt.Sprint(c))
		}
		fmt.Fprintf(b, "  checks run: %s\n", strings.Join(names, ", "))
	}
	return nil
}

// issueLocations names where a script-pattern issue was found: each source
// file with its line:col locations.
func issueLocations(im map[string]any) string {
	srcs, _ := im["sources"].([]any)
	var parts []string
	for _, raw := range srcs {
		sm, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		p := getAny(sm, "source")
		if locs, ok := sm["locations"].([]any); ok && len(locs) > 0 {
			ls := make([]string, 0, len(locs))
			for _, l := range locs {
				ls = append(ls, fmt.Sprint(l))
			}
			p += " @ " + strings.Join(ls, ", ")
		}
		parts = append(parts, p)
	}
	return strings.Join(parts, "; ")
}

func getAny(m map[string]any, k string) string {
	if v, ok := m[k]; ok {
		return fmt.Sprintf("%v", v)
	}
	return ""
}

func boolStr(b bool) string {
	if b {
		return "true"
	}
	return "false"
}

var _ = proxy.LogEntry{}

// secRunPoll is how often followSecRun reads the run's status.
const secRunPoll = 300 * time.Millisecond

// followSecRun waits for the proxy's probe to finish, sending MCP progress
// notifications when the caller asked for them. If the tool call is cancelled
// the probe is cancelled too, and the partial report returned.
func (dt *DaemonTools) followSecRun(ctx context.Context, req *mcp.CallToolRequest, proxyID string) (*secaudit.APIReport, bool, error) {
	var token any
	if req != nil && req.Params != nil {
		token = req.Params.GetProgressToken()
	}
	t := time.NewTicker(secRunPoll)
	defer t.Stop()
	lastReq := -1
	for {
		select {
		case <-ctx.Done():
			st, err := dt.currentClient().ProxySecCancel(proxyID)
			if err != nil || st.Report == nil {
				return &secaudit.APIReport{Stopped: "cancelled", Limits: []string{"The run was cancelled before it reported."}}, true, nil
			}
			return st.Report, true, nil
		case <-t.C:
		}
		st, err := dt.currentClient().ProxySecStatus(proxyID)
		if err != nil {
			return nil, false, err
		}
		if st.State == secaudit.RunDone && st.Report != nil {
			return st.Report, false, nil
		}
		if st.State == secaudit.RunNone {
			return nil, false, fmt.Errorf("the probe is no longer running and left no report")
		}
		if token != nil && req.Session != nil && st.Progress.Requests != lastReq {
			lastReq = st.Progress.Requests
			p := st.Progress
			_ = req.Session.NotifyProgress(ctx, &mcp.ProgressNotificationParams{
				ProgressToken: token,
				Progress:      float64(p.EndpointsDone),
				Total:         float64(p.EndpointsTotal),
				Message:       fmt.Sprintf("%s: %d/%d endpoints, %d requests, %d findings %s", p.Phase, p.EndpointsDone, p.EndpointsTotal, p.Requests, p.Findings, p.Current),
			})
		}
	}
}

// runSecurityRunControl serves action=status and action=cancel.
func (dt *DaemonTools) runSecurityRunControl(action string, input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	var st *secaudit.RunStatus
	var err error
	if action == "cancel" {
		st, err = dt.currentClient().ProxySecCancel(input.ProxyID)
	} else {
		st, err = dt.currentClient().ProxySecStatus(input.ProxyID)
	}
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("security probe %s: %v", action, err))
	}
	if input.Raw {
		return nil, SecurityAuditOutput{Summary: "security probe " + st.State, Raw: st}, nil
	}
	switch st.State {
	case secaudit.RunNone:
		return nil, SecurityAuditOutput{Summary: "No security probe has run on this proxy."}, nil
	case secaudit.RunRunning:
		p := st.Progress
		msg := fmt.Sprintf("Security probe running: %s, %d/%d endpoints, %d requests, %d findings, %s.", p.Phase, p.EndpointsDone, p.EndpointsTotal, p.Requests, p.Findings, p.Elapsed)
		if p.Cancelling {
			msg += " Cancel requested; it has not finished stopping yet."
		}
		return nil, SecurityAuditOutput{Summary: msg}, nil
	}
	if st.Report == nil {
		return nil, SecurityAuditOutput{Summary: "The last security probe left no report."}, nil
	}
	return nil, SecurityAuditOutput{Summary: formatAPIReport(st.Report)}, nil
}

// findingLinks names where a finding leads: the page control that sends the
// request, the app code that makes the call, the server exception it caused,
// and the app source that exception names. Each only when known.
func findingLinks(f secaudit.Finding) string {
	var b strings.Builder
	if f.Control != "" {
		fmt.Fprintf(&b, "      sent by: %s\n", f.Control)
	}
	if f.CallSite != "" {
		fmt.Fprintf(&b, "      called from: %s\n", f.CallSite)
	}
	for i, so := range f.ServerOutput {
		if i == 2 {
			fmt.Fprintf(&b, "      server: …%d more line(s)\n", len(f.ServerOutput)-2)
			break
		}
		fmt.Fprintf(&b, "      server: %s\n", so.Line)
	}
	if len(f.Source) > 0 {
		fmt.Fprintf(&b, "      source: %s\n", strings.Join(f.Source, ", "))
	}
	return b.String()
}

// pageCheckOutcomes reads the page audit's issue types, checksRun and protocol
// into the registry's per-check outcomes for the browser engine.
func pageCheckOutcomes(report any) []secaudit.CheckOutcome {
	m, _ := report.(map[string]any)
	var a secaudit.PageAudit
	if issues, ok := m["allIssues"].([]any); ok {
		for _, raw := range issues {
			if im, ok := raw.(map[string]any); ok {
				if t, _ := im["type"].(string); t != "" {
					a.IssueTypes = append(a.IssueTypes, t)
				}
			}
		}
	}
	if run, ok := m["checksRun"].([]any); ok {
		for _, c := range run {
			if s, ok := c.(string); ok {
				a.ChecksRun = append(a.ChecksRun, s)
			}
		}
	}
	a.Protocol, _ = m["__page_protocol"].(string)
	out := secaudit.PageCheckOutcomes(a)
	// The browser-engine checks report their own status (passed, or not
	// tested with the reason) in registryChecks; that beats the registry's
	// "reports only when it finds something" placeholder.
	own := map[string]secaudit.CheckOutcome{}
	if rc, ok := m["registryChecks"].([]any); ok {
		for _, raw := range rc {
			cm, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			st := secaudit.CheckStatus(getAny(cm, "status"))
			if st != secaudit.StatusPassed && st != secaudit.StatusNotTested {
				continue
			}
			own[getAny(cm, "check")] = secaudit.CheckOutcome{Check: getAny(cm, "check"), Status: st, Reason: getAny(cm, "reason")}
		}
	}
	for i, o := range out {
		if c, ok := own[o.Check]; ok && o.Status != secaudit.StatusFound {
			if c.Status == secaudit.StatusPassed {
				c.Reason = ""
			}
			out[i] = c
		}
	}
	return out
}

// formatCheckOutcomes lists every check of one engine with its status, and
// the reason for each one not tested.
func formatCheckOutcomes(checks []secaudit.CheckOutcome) string {
	var b strings.Builder
	b.WriteString("\nChecks (page script):\n")
	for _, c := range checks {
		line := fmt.Sprintf("  %s: %s", c.Check, c.Status)
		if c.Found > 0 {
			line += fmt.Sprintf(" (%d)", c.Found)
		}
		if c.Status == secaudit.StatusNotTested && c.Reason != "" {
			line += " (" + c.Reason + ")"
		}
		b.WriteString(line + "\n")
	}
	return b.String()
}

// pageAuditCode is the page-side call for action=page. It first waits (at
// most pageScriptWaitMs, inside the exec bridge's own deadline) for the page's
// same-origin scripts to be fetched, so the first audit of a page scans its
// bundle; a result taken while the fetch still ran says provisional. It adds
// the page's protocol to the result, which the registry needs to judge
// mixed-content and http-login.
func pageAuditCode(active bool) string {
	return `(function(){ if(!window.__devtool_audit||!window.__devtool_audit.auditSecurity){return JSON.stringify({error:'audit-security module not loaded; reload the page'});} var go=function(){ var r=window.__devtool_audit.auditSecurity({raw:true,detailLevel:"full",active:` + boolStr(active) + `}); if(r&&typeof r==='object'){r.__page_protocol=location.protocol;} return JSON.stringify(r); }; var S=window.__devtool_audit_security; return (S&&typeof S.whenScriptsReady==='function') ? S.whenScriptsReady(` + strconv.Itoa(pageScriptWaitMs) + `).then(go) : go(); })()`
}

// pageScriptWaitMs bounds how long action=page waits for the page's scripts;
// it sits well inside the daemon's 30s exec deadline.
const pageScriptWaitMs = 10000
