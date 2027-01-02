package incident

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestSkillHints_AreShipped pins every skill hint the routing table can emit so
// a typo (the historic "systematic-debugging" / "agnt-process-manager" /
// "agnt-browser-debug" that pointed at non-existent skills) fails CI. Each
// route's skill must be in ValidSkillHints, and every in-repo skill named there
// must exist on disk under .claude/skills/<name>.
func TestSkillHints_AreShipped(t *testing.T) {
	t.Parallel()

	check := func(name, skill string) {
		if skill == "" {
			t.Errorf("%s: empty skill hint", name)
			return
		}
		if !ValidSkillHints[skill] {
			t.Errorf("%s: skill %q not in ValidSkillHints (uninvokable skill hint)", name, skill)
		}
	}
	for src, r := range routes {
		check(string(src), r.skill)
	}
	check("genericFallback", genericFallback.skill)

	// In-repo skills must resolve to a real .claude/skills/<name>/SKILL.md.
	root := repoRoot(t)
	for _, name := range inRepoSkillHints {
		if !ValidSkillHints[name] {
			t.Errorf("inRepoSkillHints entry %q missing from ValidSkillHints", name)
		}
		path := filepath.Join(root, ".claude", "skills", name, "SKILL.md")
		if _, err := os.Stat(path); err != nil {
			t.Errorf("in-repo skill %q not found on disk: %s", name, path)
		}
	}
}

// repoRoot walks up from the test's working directory until it finds go.mod.
func repoRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatalf("getwd: %v", err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatalf("go.mod not found walking up from test dir")
		}
		dir = parent
	}
}

// allSources lists every Source constant for exhaustiveness checks.
// TestAllSources_ListsEverySourceConstant keeps it complete.
var allSources = []Source{
	SourceBrowserJS,
	SourceBrowserJSUntrusted,
	SourceHTTP5xx,
	SourceHTTP5xxUntrusted,
	SourceHTTP4xx,
	SourceTransportErr,
	SourceProxyDiag,
	SourceProcessAlert,
	SourceProcessOutput,
	SourceProcessCrash,
	SourceBrowserCrash,
	SourceAutomationCrash,
	SourceBuildFail,
	SourceChaosSwallow,
	SourceChaosReported,
	SourceRenderStorm,
	SourceExternal,
}

// ── exhaustiveness ────────────────────────────────────────────────────────────

// TestAllSources_ListsEverySourceConstant parses envelope.go and fails when
// a Source constant is declared there but missing from allSources, so a new
// source cannot silently skip the route exhaustiveness check.
func TestAllSources_ListsEverySourceConstant(t *testing.T) {
	t.Parallel()
	f, err := parser.ParseFile(token.NewFileSet(), "envelope.go", nil, 0)
	if err != nil {
		t.Fatalf("parse envelope.go: %v", err)
	}
	listed := map[Source]bool{}
	for _, src := range allSources {
		listed[src] = true
	}
	declared := 0
	for _, decl := range f.Decls {
		gd, ok := decl.(*ast.GenDecl)
		if !ok || gd.Tok != token.CONST {
			continue
		}
		for _, spec := range gd.Specs {
			vs := spec.(*ast.ValueSpec)
			if id, ok := vs.Type.(*ast.Ident); !ok || id.Name != "Source" {
				continue
			}
			for i, name := range vs.Names {
				lit, ok := vs.Values[i].(*ast.BasicLit)
				if !ok {
					t.Fatalf("Source constant %s is not a string literal", name.Name)
				}
				declared++
				if v := Source(strings.Trim(lit.Value, `"`)); !listed[v] {
					t.Errorf("Source constant %s (%q) missing from allSources", name.Name, v)
				}
			}
		}
	}
	if declared != len(allSources) {
		t.Errorf("envelope.go declares %d Source constants, allSources lists %d", declared, len(allSources))
	}
}

// TestRoute_AllSourcesHaveEntry requires a dedicated route for every source.
// Checking only that Resolve returns something would pass on the generic
// fallback, which is how browser_js_untrusted and chaos_swallowed_error went
// unrouted.
func TestRoute_AllSourcesHaveEntry(t *testing.T) {
	t.Parallel()
	for _, src := range allSources {
		if _, ok := routes[src]; !ok {
			t.Errorf("Source %q has no route (falls back to the generic get_incidents route)", src)
		}
		ev := NewIncidentEvent(src, SeverityError, "cat", "msg", Context{}, nil)
		r := Resolve(&ev)
		if r.PrimaryTool == "" {
			t.Errorf("Source %q: Resolve returned empty PrimaryTool", src)
		}
		if r.SkillHint == "" {
			t.Errorf("Source %q: Resolve returned empty SkillHint", src)
		}
	}
}

// ── context injection ─────────────────────────────────────────────────────────

func TestRoute_ContextInjection_BrowserJS_IncludesProxyID(t *testing.T) {
	t.Parallel()
	ev := NewIncidentEvent(SourceBrowserJS, SeverityError, "TypeError", "msg",
		Context{URL: "http://localhost:3000/dashboard", ProxyID: "dev"}, nil)
	r := Resolve(&ev)

	if r.PrimaryArgs["proxy_id"] != "dev" {
		t.Errorf("proxy_id not injected: got %v", r.PrimaryArgs["proxy_id"])
	}
}

func TestRoute_ContextInjection_HTTP5xx_IncludesProxyAndProcess(t *testing.T) {
	t.Parallel()
	ev := NewIncidentEvent(SourceHTTP5xx, SeverityError, "500", "msg",
		Context{ProxyID: "api", ProcessID: "backend"}, nil)
	r := Resolve(&ev)

	if r.PrimaryArgs["proxy_id"] != "api" {
		t.Errorf("proxy_id not injected: got %v", r.PrimaryArgs["proxy_id"])
	}
	// fallback also gets context
	if r.FallbackArgs["process_id"] != "backend" {
		t.Errorf("fallback process_id not injected: got %v", r.FallbackArgs["process_id"])
	}
}

// ── aggregate ─────────────────────────────────────────────────────────────────

func TestRoute_Aggregate_WeightedSkill(t *testing.T) {
	t.Parallel()
	// 5 browser_js (count=10 each) + 1 process_crash (count=1)
	// → dominant skill = "agnt:browser-debug"
	incidents := make([]IncidentView, 0, 6)
	for i := 0; i < 5; i++ {
		ev := NewIncidentEvent(SourceBrowserJS, SeverityError, "TypeError", "msg", Context{}, nil)
		incidents = append(incidents, IncidentView{
			Source:      ev.Source,
			Count:       10,
			Remediation: Resolve(&ev),
		})
	}
	crashEv := NewIncidentEvent(SourceProcessCrash, SeverityCritical, "crash", "msg", Context{}, nil)
	incidents = append(incidents, IncidentView{
		Source:      crashEv.Source,
		Count:       1,
		Remediation: Resolve(&crashEv),
	})

	skill, tools := AggregateRemediation(incidents)
	if skill != "agnt:browser-debug" {
		t.Errorf("dominant skill: got %q, want agnt:browser-debug", skill)
	}
	if len(tools) == 0 {
		t.Error("expected at least one tool suggestion")
	}
}

// A tie in skill weight must resolve the same way on every call. The pick used
// to come straight out of a map range, so one browser error and one 5xx (count
// 1 each) told the agent agnt:browser-debug on one pull and daemon-debug on
// the next. Ties go to the skill of the first incident listed — the pull is
// already in priority order.
func TestRoute_Aggregate_TieIsDeterministic(t *testing.T) {
	t.Parallel()
	browser := NewIncidentEvent(SourceBrowserJS, SeverityError, "TypeError", "msg", Context{}, nil)
	http := NewIncidentEvent(SourceHTTP5xx, SeverityError, "5xx", "msg", Context{}, nil)
	incidents := []IncidentView{
		{Source: browser.Source, Count: 1, Remediation: Resolve(&browser)},
		{Source: http.Source, Count: 1, Remediation: Resolve(&http)},
	}
	for i := 0; i < 100; i++ {
		if skill, _ := AggregateRemediation(incidents); skill != "agnt:browser-debug" {
			t.Fatalf("call %d: tied skill resolved to %q, want the first incident's agnt:browser-debug", i, skill)
		}
	}
}

// ── placeholder audit ─────────────────────────────────────────────────────────

// TestRoutePrimariesCarryNoPlaceholderIdentifiers scans every route's primary
// and fallback arg strings for tokens a caller would have to invent —
// "selector", "<...>" placeholders, bare JS identifiers in proxy exec code. A
// route primary must be an exact, argument-complete tool call: the agent runs
// it verbatim.
func TestRoutePrimariesCarryNoPlaceholderIdentifiers(t *testing.T) {
	t.Parallel()

	scan := func(name string, tc toolCall) {
		for k, v := range tc.args {
			s, ok := v.(string)
			if !ok {
				continue
			}
			for _, tok := range []string{"selector", "<", ">"} {
				if strings.Contains(s, tok) {
					t.Errorf("%s: arg %q carries placeholder token %q: %q", name, k, tok, s)
				}
			}
			// Raw JS through proxy exec is a last resort, never a route primary.
			if tc.tool == "proxy" && strings.Contains(s, "window.__devtool") {
				t.Errorf("%s: primary routes through raw proxy exec JS: %q", name, s)
			}
		}
	}
	for src, r := range routes {
		scan(string(src)+" primary", r.primary)
		scan(string(src)+" fallback", r.fallback)
	}
	scan("genericFallback primary", genericFallback.primary)
}

// TestRoute_BrowserJS_PrimaryIsCurrentPageTriage pins the browser_js route:
// primary is currentpage action=triage (session-scoped, argument-complete),
// with proxylog as the fallback — never a raw-JS placeholder call.
func TestRoute_BrowserJS_PrimaryIsCurrentPageTriage(t *testing.T) {
	t.Parallel()
	ev := NewIncidentEvent(SourceBrowserJS, SeverityError, "TypeError", "msg",
		Context{URL: "http://localhost:3000/x", ProxyID: "dev"}, nil)
	r := Resolve(&ev)
	if r.PrimaryTool != "currentpage" {
		t.Errorf("browser_js PrimaryTool: got %q, want currentpage", r.PrimaryTool)
	}
	if r.PrimaryArgs["action"] != "triage" {
		t.Errorf("browser_js primary action: got %v, want triage", r.PrimaryArgs["action"])
	}
	if r.PrimaryArgs["proxy_id"] != "dev" {
		t.Errorf("browser_js primary must inject proxy_id: got %v", r.PrimaryArgs["proxy_id"])
	}
	if r.FallbackTool != "proxylog" {
		t.Errorf("browser_js FallbackTool: got %q, want proxylog", r.FallbackTool)
	}
}

// ── unknown source fallback ───────────────────────────────────────────────────

func TestRoute_UnknownSource_ReturnsGenericFallback(t *testing.T) {
	t.Parallel()
	ev := IncidentEvent{Source: Source("unknown_future_source"), Severity: SeverityError}
	r := Resolve(&ev)

	if r.PrimaryTool != "get_incidents" {
		t.Errorf("unknown source PrimaryTool: got %q, want get_incidents", r.PrimaryTool)
	}
	if r.SkillHint != "daemon-debug" {
		t.Errorf("unknown source SkillHint: got %q, want daemon-debug", r.SkillHint)
	}
}

// TestAllSources_DocumentedForGetIncidents keeps the agent-facing `sources`
// filter lists — the docs/mcp-tools.md parameter row and the get_incidents
// jsonschema tag — naming every Source, so a new source is never an
// undocumented filter value (browser_js_untrusted, http_5xx_untrusted and
// process_output were once missing from both).
func TestAllSources_DocumentedForGetIncidents(t *testing.T) {
	t.Parallel()
	root := repoRoot(t)
	line := func(rel, marker string) string {
		data, err := os.ReadFile(filepath.Join(root, rel))
		if err != nil {
			t.Fatalf("read %s: %v", rel, err)
		}
		for _, l := range strings.Split(string(data), "\n") {
			if strings.Contains(l, marker) {
				return l
			}
		}
		t.Fatalf("%s: no line containing %q", rel, marker)
		return ""
	}
	lists := map[string]string{
		"docs/mcp-tools.md sources row": line("docs/mcp-tools.md", "| `sources` | string[] |"),
		"get_incidents sources tag":     line("internal/tools/get_incidents.go", "Filter by source:"),
	}
	for where, l := range lists {
		for _, src := range allSources {
			// Delimited match so browser_js does not pass for browser_js_untrusted.
			found := false
			for _, tok := range strings.FieldsFunc(l, func(r rune) bool {
				return !(r == '_' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
			}) {
				if tok == string(src) {
					found = true
					break
				}
			}
			if !found {
				t.Errorf("%s does not list source %q", where, src)
			}
		}
	}
}
