package tools

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/standardbeagle/go-sdk/mcp"
)

// mutationStore opens the project's stored mutation tests. The directory is
// the explicit one, else the proxy's own project, else AGNT_PROJECT_PATH; never
// the process cwd (a cwd fallback writes into whatever tree the MCP server
// happened to start in).
func (dt *DaemonTools) mutationStore(input SecurityAuditInput) (*secaudit.MutationStore, error) {
	dir := strings.TrimSpace(input.Directory)
	if dir == "" {
		if st, err := dt.currentClient().ProxyStatus(input.ProxyID); err == nil {
			if p, _ := st["path"].(string); p != "" {
				dir = p
			}
		}
	}
	if dir == "" {
		if env := os.Getenv("AGNT_PROJECT_PATH"); env != "" {
			if abs, err := filepath.Abs(env); err == nil {
				dir = abs
			}
		}
	}
	if dir == "" {
		return nil, fmt.Errorf("no project directory: pass directory, or start the proxy from the project")
	}
	return secaudit.NewMutationStore(dir)
}

// runSecurityListTests serves action=tests.
func (dt *DaemonTools) runSecurityListTests(input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	store, err := dt.mutationStore(input)
	if err != nil {
		return fail[SecurityAuditOutput](err.Error())
	}
	tests, err := store.Load()
	if err != nil {
		return fail[SecurityAuditOutput](err.Error())
	}
	if input.Raw {
		return nil, SecurityAuditOutput{Summary: "stored mutation tests", Raw: map[string]any{"path": store.Path(), "tests": tests}}, nil
	}
	if len(tests) == 0 {
		return nil, SecurityAuditOutput{Summary: "No stored mutation tests in " + store.Path() + ". Accept suggestions with action:\"validate\"."}, nil
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%d stored mutation test(s) in %s\n\n", len(tests), store.Path())
	for _, t := range tests {
		last := "never run"
		if t.LastRun != nil {
			last = t.LastRun.Outcome + " " + t.LastRun.At.Format(time.RFC3339)
			if t.LastRun.Reason != "" {
				last += " (" + t.LastRun.Reason + ")"
			}
		}
		reg := ""
		if t.Regression {
			reg = " [regression]"
		}
		fmt.Fprintf(&b, "  %s  %s %s %s — %s\n      last: %s%s\n", t.ID, t.Kind, t.Method, t.Path, t.Mutation, last, reg)
	}
	return nil, SecurityAuditOutput{Summary: b.String()}, nil
}

// runSecurityMutationTests serves action=run-test and action=regress. The
// tests go to the proxy as an ordinary SEC-PROBE run, so they pass through
// exactly the guards the baseline does: the proxy's own private upstream,
// consent, the skip list, caps, rate, labelling, cancel.
func (dt *DaemonTools) runSecurityMutationTests(ctx context.Context, req *mcp.CallToolRequest, action string, input SecurityAuditInput) (*mcp.CallToolResult, SecurityAuditOutput, error) {
	store, err := dt.mutationStore(input)
	if err != nil {
		return fail[SecurityAuditOutput](err.Error())
	}
	var tests []secaudit.MutationTest
	if action == "regress" {
		if tests, err = store.RegressionSet(); err != nil {
			return fail[SecurityAuditOutput](err.Error())
		}
		if len(tests) == 0 {
			return nil, SecurityAuditOutput{Summary: "The regression set is empty: a stored test joins it the first time it passes."}, nil
		}
	} else {
		if len(input.TestIDs) == 0 {
			return fail[SecurityAuditOutput]("test_ids required (see action:\"tests\")")
		}
		var missing []string
		if tests, missing, err = store.Select(input.TestIDs); err != nil {
			return fail[SecurityAuditOutput](err.Error())
		}
		if len(missing) > 0 {
			return fail[SecurityAuditOutput]("not stored: " + strings.Join(missing, ", "))
		}
	}
	if !input.Active {
		var b strings.Builder
		fmt.Fprintf(&b, "DRY RUN — nothing was sent. Set active:true to run %d stored test(s):\n", len(tests))
		for _, t := range tests {
			fmt.Fprintf(&b, "  %s  %s %s %s\n", t.ID, t.Kind, t.Method, t.Path)
		}
		return nil, SecurityAuditOutput{Summary: b.String()}, nil
	}
	eps, err := dt.observedEndpoints(input.ProxyID)
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("failed to read observed traffic: %v", err))
	}
	session, err := parseSessionHeader(input.SessionHeader)
	if err != nil {
		return fail[SecurityAuditOutput](err.Error())
	}
	payload := secProbePayload{
		Endpoints: eps,
		Consent:   secaudit.Consent{StateChanging: input.AllowStateChange, Delete: input.AllowDelete},
		Mutations: tests,
		Session:   session,
	}
	if _, err := dt.currentClient().ProxySecProbe(input.ProxyID, payload); err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("mutation tests failed to start: %v", err))
	}
	report, cancelled, err := dt.followSecRun(ctx, req, input.ProxyID)
	if err != nil {
		return fail[SecurityAuditOutput](fmt.Sprintf("mutation tests: %v", err))
	}
	var b strings.Builder
	if cancelled {
		b.WriteString("The request was cancelled, so the run was cancelled.\n\n")
	}
	if rerr := store.Record(report.Mutations, time.Now()); rerr != nil {
		fmt.Fprintf(&b, "Results not stored: %v\n\n", rerr)
	}
	if input.Raw {
		return nil, SecurityAuditOutput{Summary: "mutation tests complete", Raw: map[string]any{"report": report, "store": store.Path()}}, nil
	}
	b.WriteString(formatMutationResults(report))
	return nil, SecurityAuditOutput{Summary: b.String()}, nil
}

func formatMutationResults(r *secaudit.APIReport) string {
	var b strings.Builder
	counts := map[string]int{}
	for _, m := range r.Mutations {
		counts[m.Outcome]++
	}
	fmt.Fprintf(&b, "Mutation tests — %d passed, %d failed, %d not tested; %d requests\n\n",
		counts[secaudit.MutationPassed], counts[secaudit.MutationFailed], counts[secaudit.MutationNotTested], r.RequestsSent)
	for _, m := range r.Mutations {
		mark := map[string]string{secaudit.MutationPassed: "✓", secaudit.MutationFailed: "✗", secaudit.MutationNotTested: "–"}[m.Outcome]
		fmt.Fprintf(&b, "  %s %s  %s %s %s", mark, m.TestID, m.Kind, m.Method, m.Path)
		if m.Status != 0 {
			fmt.Fprintf(&b, " → %d", m.Status)
		}
		b.WriteString("\n")
		if m.Judged != "" {
			fmt.Fprintf(&b, "      rule: %s\n", m.Judged)
		}
		if m.Reason != "" {
			fmt.Fprintf(&b, "      %s: %s\n", m.Outcome, m.Reason)
		}
	}
	for _, c := range r.Created {
		fmt.Fprintf(&b, "  created %s %s id=%s: %s\n", c.Method, c.Path, c.ID, c.Cleanup)
	}
	if r.Stopped != "" {
		fmt.Fprintf(&b, "\nStopped: %s\n", r.Stopped)
	}
	b.WriteString("\nPassing tests join the project's regression set; re-run it with action:\"regress\".\n")
	b.WriteString(secaudit.BaselineDisclaimer + "\n")
	return b.String()
}
