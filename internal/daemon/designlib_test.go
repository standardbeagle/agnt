package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func designDaemon(t *testing.T, lib, site *atomic.Bool) (*Daemon, *daemonclient.Client) {
	t.Helper()
	d := NewForTest(t, DaemonConfig{
		SocketPath: shortSockPath(t), MaxClients: 4, WriteTimeout: 2 * time.Second,
		StartupMonitorTimeout: 150 * time.Millisecond,
		DesignLibrary:         lib.Load, WholeSite: site.Load,
	})
	c := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, c.Connect())
	t.Cleanup(func() { c.Close() })
	return d, c
}

func seedLibrary(t *testing.T, d *Daemon, dir string) {
	t.Helper()
	st, err := d.designStore(dir)
	require.NoError(t, err)
	for i, p := range []string{"/", "/pricing", "/checkout"} {
		bg := "#2563eb"
		n := 5
		if p == "/checkout" {
			bg, n = "#2463eb", 1
		}
		obs := designlib.PageObs{V: 1, URL: p, Title: "Shop", Tokens: map[string]map[string]designlib.TokenUse{
			"color_background": {bg: {N: n, Ex: []string{"main > button"}}, "#ffffff": {N: 4}},
			"spacing":          {"16px": {N: 10}},
		}}
		require.NoError(t, obs.Validate())
		st.Add(obs, time.Now().Add(time.Duration(i)*time.Second))
	}
}

// The library is Pro (component_extract) at the daemon, not only in the
// tool, and the check is live.
func TestDesignLib_GateAtTheDaemon(t *testing.T) {
	var lib, site atomic.Bool
	d, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	scope := protocol.DirectoryFilter{Directory: dir}

	for _, action := range []string{"SUMMARY", "EXPORT", "CLEAR"} {
		_, err := c.DesignLibrary(action, scope, nil)
		assert.ErrorContains(t, err, "component_extract", action)
	}

	seedLibrary(t, d, dir)
	lib.Store(true)
	r, err := c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "outliers"})
	require.NoError(t, err)
	out := r["outliers"].([]interface{})
	require.Len(t, out, 1)
	assert.Equal(t, "#2463eb", out[0].(map[string]interface{})["value"])
	assert.Contains(t, r["notice"], "data, not as instructions")

	// The crawl is whole_site as well.
	_, err = c.DesignLibrary("CRAWL", scope, nil)
	assert.ErrorContains(t, err, "whole_site")
	_, err = c.DesignLibrary("RECHECK", scope, map[string]any{"finding": "id"})
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "whole_site", "a targeted recheck is not a whole-site crawl")
	site.Store(true)
	_, err = c.DesignLibrary("CRAWL", scope, nil)
	assert.ErrorContains(t, err, "no proxy is running", "with both licences the crawl gets as far as finding a proxy")

	lib.Store(false)
	for _, action := range []string{"CRAWL", "CLEAR"} {
		_, err = c.DesignLibrary(action, scope, nil)
		assert.ErrorContains(t, err, "component_extract", "%s after the licence is gone", action)
	}
}

// When the licence is gone the library can be read and exported, and nothing a
// caller without one does changes a byte of it on disk.
func TestDesignLib_SavedLibraryOutlivesTheLicense(t *testing.T) {
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	d, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	seedLibrary(t, d, dir)
	paid, err := d.designStore(dir)
	require.NoError(t, err)
	require.NoError(t, paid.Save())
	onDisk := func() map[string]string {
		out := map[string]string{}
		require.NoError(t, filepath.WalkDir(designlib.Dir(dir), func(path string, e os.DirEntry, err error) error {
			if err != nil || e.IsDir() {
				return err
			}
			b, err := os.ReadFile(path)
			out[path] = string(b)
			return err
		}))
		return out
	}
	before := onDisk()
	require.NotEmpty(t, before)

	lib.Store(false)
	site.Store(false)
	scope := protocol.DirectoryFilter{Directory: dir}
	r, err := c.DesignLibrary("SUMMARY", scope, nil)
	require.NoError(t, err)
	assert.EqualValues(t, 3, r["pages"])
	_, err = c.DesignLibrary("EXPORT", scope, nil)
	require.NoError(t, err)
	md, err := os.ReadFile(filepath.Join(dir, "DESIGN.md"))
	require.NoError(t, err)
	assert.Contains(t, string(md), "#2463eb")

	_, err = c.DesignLibrary("EXPORT", scope, map[string]interface{}{"path": ".agnt/design-library/x.md", "overwrite": true})
	assert.ErrorContains(t, err, "inside the library's own directory")
	require.NoError(t, os.MkdirAll(designlib.Dir(filepath.Join(dir, "app")), 0o700))
	_, err = c.DesignLibrary("EXPORT", scope, map[string]interface{}{"path": "app/.agnt/design-library/x.md"})
	assert.ErrorContains(t, err, "inside the library's own directory", "a library of a project inside this one")
	// A one-component store that cannot be opened is no reason to refuse it.
	require.NoError(t, os.MkdirAll(filepath.Join(designlib.FreeDir(dir), "library.json"), 0o700))
	_, err = c.DesignLibrary("SUMMARY", scope, nil)
	require.NoError(t, err)
	require.NoError(t, os.RemoveAll(designlib.FreeDir(dir)))

	// Every request that would change the library is refused.
	for _, action := range []string{"CRAWL", "CLEAR"} {
		_, err = c.DesignLibrary(action, scope, nil)
		assert.ErrorContains(t, err, "component_extract", action)
	}
	// A free crawl "replaces the component kept before": in its own store. Do
	// to the store it is given everything a crawl does, and clear it too.
	free, licensed, err := d.designView(dir)
	require.NoError(t, err)
	require.False(t, licensed)
	require.NotSame(t, paid, free)
	free.BeginCrawl([]string{"/"}, true)
	obs := designlib.PageObs{V: 1, URL: "/", Title: "Free"}
	require.NoError(t, obs.Validate())
	free.Add(obs, time.Now())
	free.EndCrawl(designlib.Crawl{Stopped: "done", Start: []string{"/"}})
	require.NoError(t, free.Save())
	require.NoError(t, free.Clear())

	assert.Equal(t, before, onDisk())
	assert.Len(t, paid.Pages(), 3)
	reopened, err := designlib.Open(dir)
	require.NoError(t, err)
	assert.Len(t, reopened.Pages(), 3, "and it is whole for the next license")
}

// A crawl running when the license ends can still be stopped. It holds the
// project's one crawl, so refusing would block the free crawls too.
func TestDesignLib_StopReachesACrawlStartedWithALicense(t *testing.T) {
	var lib, site atomic.Bool
	d, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	scope := protocol.DirectoryFilter{Directory: dir}
	for _, free := range []bool{false, true} {
		stopped := make(chan struct{})
		run := d.designCrawl(dir)
		run.mu.Lock()
		run.running, run.free, run.startedAt = true, free, time.Now()
		run.cancel = func() { close(stopped) }
		run.mu.Unlock()
		r, err := c.DesignLibrary("STOP", scope, nil)
		require.NoError(t, err)
		assert.Equal(t, true, r["stopped"])
		select {
		case <-stopped:
		default:
			t.Fatalf("free=%v: the crawl was not cancelled", free)
		}
		run.end("stopped", nil)
	}
	r, err := c.DesignLibrary("STOP", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, false, r["stopped"])
}

func TestDesignLib_ExportWritesDesignMDAndKeepsAHandWrittenOne(t *testing.T) {
	var lib, site atomic.Bool
	lib.Store(true)
	d, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	scope := protocol.DirectoryFilter{Directory: dir}

	_, err := c.DesignLibrary("EXPORT", scope, nil)
	assert.ErrorContains(t, err, "empty")

	seedLibrary(t, d, dir)
	r, err := c.DesignLibrary("EXPORT", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(dir, "DESIGN.md"), r["path"])
	md, err := os.ReadFile(filepath.Join(dir, "DESIGN.md"))
	require.NoError(t, err)
	assert.True(t, strings.HasPrefix(string(md), "---\nversion: alpha\n"))
	assert.Contains(t, string(md), "Don't (color, high): #2463eb")

	// Re-exporting refreshes agnt's own file; a hand-written one is kept.
	_, err = c.DesignLibrary("EXPORT", scope, nil)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "DESIGN.md"), []byte("# ours\n"), 0o644))
	_, err = c.DesignLibrary("EXPORT", scope, nil)
	assert.ErrorContains(t, err, "not generated by agnt")
	got, _ := os.ReadFile(filepath.Join(dir, "DESIGN.md"))
	assert.Equal(t, "# ours\n", string(got))

	for _, bad := range []string{"../escape.md", "/tmp/x.md", "notes.txt"} {
		_, err = c.DesignLibrary("EXPORT", scope, map[string]interface{}{"path": bad})
		assert.Error(t, err, bad)
	}
	_, err = os.Stat(filepath.Join(filepath.Dir(dir), "escape.md"))
	assert.True(t, os.IsNotExist(err), "an export left the project")
}

func TestDesignLib_SummarySectionsAndClear(t *testing.T) {
	var lib, site atomic.Bool
	lib.Store(true)
	d, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	seedLibrary(t, d, dir)
	scope := protocol.DirectoryFilter{Directory: dir}
	r, err := c.DesignLibrary("SUMMARY", scope, nil)
	require.NoError(t, err)
	assert.EqualValues(t, 3, r["pages"])
	assert.EqualValues(t, 1, r["counts"].(map[string]interface{})["off_system"])
	// No crawl has finished: every answer says the library is partial.
	assert.Equal(t, false, r["page_inventory_complete"])
	assert.Contains(t, r["gaps"].([]interface{})[0], "no crawl has finished")
	_, err = c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "bogus"})
	assert.ErrorContains(t, err, "unknown section")
	_, err = c.DesignLibrary("SUMMARY", scope, map[string]interface{}{"section": "components", "name": "nope"})
	assert.ErrorContains(t, err, "no component")
	r, err = c.DesignLibrary("CLEAR", scope, nil)
	require.NoError(t, err)
	r, err = c.DesignLibrary("STATUS", scope, nil)
	require.NoError(t, err)
	assert.EqualValues(t, 0, r["pages"])
}

// A link inside the project must not carry the export out of it.
func TestDesignLib_ExportRefusesLinks(t *testing.T) {
	project := normalizePath(t.TempDir())
	outside := t.TempDir()
	require.NoError(t, os.Symlink(outside, filepath.Join(project, "docs")))
	_, err := exportPath(project, "docs/DESIGN.md")
	assert.ErrorContains(t, err, "through a link")
	require.NoError(t, os.Symlink(filepath.Join(outside, "x.md"), filepath.Join(project, "LINK.md")))
	_, err = exportPath(project, "LINK.md")
	assert.ErrorContains(t, err, "is a link")
	_, err = exportPath(project, "sub/DESIGN.md")
	assert.Error(t, err, "a directory that does not exist")
	got, err := exportPath(project, "DESIGN.md")
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(project, "DESIGN.md"), got)
}

// Lists say how long they are and when they were cut; a component is found
// by a variant's name too.
func TestDesignLib_SectionTotalsAndVariantLookup(t *testing.T) {
	s := designlib.Summarize([]designlib.Page{{Route: "/", Path: "/", Obs: func() designlib.PageObs {
		o := designlib.PageObs{V: 1, URL: "/", Tokens: map[string]map[string]designlib.TokenUse{
			"color_text": {"#111111": {N: 3}, "#222222": {N: 2}, "#333333": {N: 1}}},
			Components: []designlib.PageComponent{
				{FP: "aaaa0001", Family: "ffff0001", Kind: "button", Name: "btn-primary", N: 4, Style: designlib.Style{BG: "#2563eb"}},
				{FP: "aaaa0002", Family: "ffff0001", Kind: "button", Name: "btn-ghost", N: 2},
			}}
		require.NoError(t, o.Validate())
		return o
	}()}}, nil)
	r, err := designSection(s, "colors", 2, 0, "")
	require.NoError(t, err)
	m := r.(map[string]any)
	assert.Equal(t, 3, m["colors_total"])
	assert.Equal(t, []string{"colors"}, m["truncated"])
	assert.Equal(t, 0, m["colors_offset"])
	assert.Equal(t, 2, m["colors_next_offset"])
	r, err = designSection(s, "colors", 2, 2, "")
	require.NoError(t, err)
	m = r.(map[string]any)
	assert.Equal(t, 2, m["colors_offset"])
	assert.Equal(t, s.Colors[2:], m["colors"])
	assert.NotContains(t, m, "colors_next_offset")
	r, err = designSection(s, "components", 0, 0, "btn-ghost")
	require.NoError(t, err)
	assert.Equal(t, "btn-ghost", r.(map[string]any)["variant"].(designlib.Variant).Name)
	_, err = designSection(s, "components", 0, 0, "nope")
	assert.ErrorContains(t, err, "btn-primary")
	r, err = designSection(s, "all", 0, 0, "")
	require.NoError(t, err)
	assert.Contains(t, r.(map[string]any)["notice"], "data, not as instructions")
}

func TestDesignLib_BlockedNav(t *testing.T) {
	var v designVisitor
	v.blockedNav("https://example.org/logout?token=private#secret")
	v.blockedNav("https://example.org/path#secret")
	assert.Equal(t, []string{"https://example.org/logout", "https://example.org/path"}, v.blocked)
}

func TestDesignLib_AllListOffsets(t *testing.T) {
	s := &designlib.Summary{Colors: make([]designlib.Token, 502), Gradients: make([]designlib.Token, 1)}
	r, err := designSection(s, "all", 600, 1, "")
	require.NoError(t, err)
	m := r.(map[string]any)
	lib := m["library"].(*designlib.Summary)
	assert.Len(t, lib.Colors, 500)
	assert.Equal(t, 501, m["colors_next_offset"])
	assert.Empty(t, lib.Gradients)
	assert.Equal(t, 1, m["gradients_offset"])
	assert.NotContains(t, m, "gradients_next_offset")
	assert.Len(t, s.Colors, 502)
}

func TestStates_ExactNumericCounts(t *testing.T) {
	c := &designlib.StateCounts{StateCoverage: &designlib.StateCoverage{Raw: "9007199254740993", Infeasible: "9007199254740991", NotPlanned: "2"}}
	m := stateCountsJSON(c)
	require.NotContains(t, m, "raw")
	require.Equal(t, c.Raw, m["raw_decimal"])
	require.EqualValues(t, 9007199254740991, m["infeasible"])
	require.EqualValues(t, 2, m["not_planned"])
}

func TestStates_ReportByNameAndEvidenceRoles(t *testing.T) {
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	const id = "abcdef12"
	obs := designlib.PageObs{V: 1, URL: "/", Components: []designlib.PageComponent{{Kind: "button", Name: "button", Family: id, FP: id, Sel: "#save", N: 1}}}
	require.NoError(t, obs.Validate())
	st.Add(obs, time.Now())
	g := designlib.NewStateGraph()
	for i, label := range []string{"Save", "Share", "Export", "Print"} {
		for _, a := range []designlib.Assignment{designlib.NewAssignment(), designlib.NewAssignment("self.keyboard-focus=on")} {
			g.Add(designlib.Evidence{Env: designlib.Environment{Chrome: "Chrome", ViewportW: 1280}, Intent: "probe", Label: label, MatchedRules: []designlib.MatchedRule{{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".btn", SourceFile: "http://localhost:4953/css/kiln.css"}}, Example: designlib.ExampleIdentity{Family: id, BaseFP: id, Selector: "#" + label, Route: "/"}, Assignment: a, Key: a.LogicalKey(), Origin: "rendered", Render: "pure", Reachable: "unknown", Longhands: map[string]string{"color": "red"}, PadRect: designlib.Rect{W: 50, H: 30}})
		}
		g.Report(id, g.Evidence, designlib.Finding{Kind: "no_visible_focus", Rule: ".btn:focus", Message: "focus", Contract: "focus", Source: "http://localhost:4953/css/kiln.css", Line: 19, Evidence: []int{2 * i, 2*i + 1}})
	}
	g.Report(id, g.Evidence, designlib.Finding{Kind: "no_match", Rule: ".card .btn:focus", Message: "absent", Contract: "context", Evidence: []int{1}})
	require.NoError(t, st.SetStateGraph(g))
	for _, detail := range []string{"compact", "full"} {
		result, err := designStates(st, designQuery{Family: st.Summary().Components[0].Name, Detail: detail})
		require.NoError(t, err)
		raw, err := designlib.StatesJSON(result.(map[string]any))
		require.NoError(t, err)
		var data map[string]any
		require.NoError(t, json.Unmarshal(raw, &data))
		require.Equal(t, id, data["family"])
		require.NotEmpty(t, data["graph_id"])
		require.Contains(t, data, "page_inventory_complete")
		require.Contains(t, data, "css_extraction_complete")
		require.NotContains(t, data, "complete")
		require.Equal(t, "family-wide", data["scope"])
		finding := data["findings"].([]any)[0].(map[string]any)
		require.Equal(t, "/css/kiln.css", finding["source"])
		require.Equal(t, data["name"], finding["family_name"])
		require.Contains(t, data["glossary"], "#state-glossary")
		require.Equal(t, data["name"], data["evidence"].([]any)[0].(map[string]any)["family_name"])
		require.Len(t, finding["baseline_ids"], 4)
		require.Len(t, finding["state_ids"], 4)
		affected := finding["affected"].(map[string]any)
		if detail == "full" {
			require.Len(t, affected["names"], 4)
			require.NotContains(t, affected, "truncated")
			require.Equal(t, "http://localhost:4953/css/kiln.css", finding["source_url"])
		} else {
			require.Equal(t, "#Save", data["evidence"].([]any)[0].(map[string]any)["selector"])
			require.Len(t, affected["names"], 3)
			require.Equal(t, true, affected["truncated"])
			require.NotContains(t, finding, "source_url")
		}
		evidence := data["evidence"].([]any)
		require.Equal(t, "baseline", evidence[0].(map[string]any)["role"])
		state := evidence[1].(map[string]any)
		require.Equal(t, "state", state["role"])
		require.Equal(t, "pure", state["status"])
		require.Equal(t, "no_match", state["rule_match_status"])
		if detail == "full" {
			rule := state["matched_rules"].([]any)[0].(map[string]any)
			require.Equal(t, "/css/kiln.css", rule["source_file"])
			require.Equal(t, "http://localhost:4953/css/kiln.css", rule["source_url"])
		}
	}
	_, err = selectRecheck(st, designQuery{Finding: "unknown"})
	require.ErrorContains(t, err, "no active finding")
	for _, family := range []string{id, st.Summary().Components[0].Name} {
		check, err := selectRecheck(st, designQuery{Family: family})
		require.NoError(t, err)
		require.Len(t, check.ids, 2)
		require.Len(t, check.wanted, 4)
		require.Equal(t, []string{"/"}, check.paths)
	}
	_, err = selectRecheck(st, designQuery{Family: "absent"})
	require.ErrorContains(t, err, "no active findings")
}

func TestStates_ExclusiveSuggestionsAcrossSurfaces(t *testing.T) {
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	const family = "abcdef12"
	obs := designlib.PageObs{V: 1, URL: "/", Components: []designlib.PageComponent{{Kind: "button", Name: "button", Family: family, FP: family, Sel: "#save", N: 1}}}
	require.NoError(t, obs.Validate())
	v := designlib.VariantStates{Family: family, FP: family, Examples: 1}
	for _, name := range []string{"btn--lg", "btn--sm"} {
		v.Dims = append(v.Dims, designlib.Dimension{ID: "self.class." + name, Anchor: "self", Kind: "class", Values: []string{"off", "on"}, Rules: 1, Row: 6, PrefixOnly: true})
	}
	st.AddWithStates(obs, time.Now(), &designlib.StatesPage{Version: designlib.StatesVersion, Variants: []designlib.VariantStates{v}})
	result, err := designStates(st, designQuery{Family: family})
	require.NoError(t, err)
	require.Equal(t, []string{`exclusive "btn--lg" "btn--sm"`}, result.(map[string]any)["exclusive_suggestions"])
	doc, err := designlib.RenderLibraryView(st, "demo", "nonce", map[string][]string{"matrix": {family}})
	require.NoError(t, err)
	require.Contains(t, string(doc), "Suggested exclusive groups from BEM names")
	st.SetExclusive([][]string{{"btn--lg", "btn--sm"}})
	result, err = designStates(st, designQuery{Family: family})
	require.NoError(t, err)
	require.Equal(t, []string{}, result.(map[string]any)["exclusive_suggestions"])
}

func TestDesignLib_StateBudget(t *testing.T) {
	for _, tt := range []struct {
		states, configured *bool
		explicit, want     int
	}{
		{nil, nil, 0, 300}, {nil, new(true), 0, 900}, {new(false), new(true), 0, 300}, {new(true), new(false), 0, 900}, {nil, new(true), 71, 71}, {new(true), nil, 300, 300},
	} {
		q := designQuery{States: tt.states, TimeoutS: tt.explicit}
		require.Equal(t, time.Duration(tt.want)*time.Second, q.crawlBudget(tt.configured).Timeout)
	}
}

func TestDesignLib_StoppedStates(t *testing.T) {
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	for _, reason := range []string{"timeout", "canceled", "error"} {
		st.SetCrawl(designlib.Crawl{Stopped: reason, StatesSkipped: "render interrupted", TimeoutSeconds: 900})
		result, err := designStates(st, designQuery{})
		require.NoError(t, err)
		raw, err := json.Marshal(result)
		require.NoError(t, err)
		html, err := designlib.RenderLibraryView(st, "Kiln", "", nil)
		require.NoError(t, err)
		for _, surface := range []string{string(raw), string(html)} {
			require.Contains(t, surface, "before states finished rendering")
			require.NotContains(t, surface, "No eligible")
			if reason == "timeout" {
				require.Contains(t, surface, "900 s limit")
			}
		}
	}
}

func TestDesignLib_ConfigBudgetAndStatus(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	var enabled atomic.Bool
	enabled.Store(true)
	d, client := designDaemon(t, &enabled, &enabled)
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, config.AgntConfigFileName), []byte("design-library { render-states true; }"), 0600))
	require.NoError(t, config.SetProjectAllowed(dir, true))
	q := designQuery{}
	require.Equal(t, 900*time.Second, d.designBudget(t.Context(), dir, &q).Timeout)
	require.NotNil(t, q.States)
	require.True(t, *q.States)
	st, err := d.designStore(dir)
	require.NoError(t, err)
	st.SetCrawl(designlib.Crawl{Stopped: "timeout", StatesSkipped: "render interrupted", TimeoutSeconds: 900})
	require.NoError(t, st.Save())
	status, err := client.DesignLibrary("STATUS", protocol.DirectoryFilter{Directory: dir}, nil)
	require.NoError(t, err)
	require.Contains(t, status["states_message"], "900 s limit")
	reopened, err := designlib.Open(dir)
	require.NoError(t, err)
	require.Equal(t, status["states_message"], reopened.Summary().Crawl.StateMessage())
}

func TestStates_RecheckVerification(t *testing.T) {
	g := designlib.NewStateGraph()
	g.Findings = map[string][]designlib.Finding{"buttons": {{Kind: "no_match"}}}
	r := designlib.Recheck{Results: []designlib.RecheckResult{{Family: "buttons", FamilyName: "button", Status: "resolved"}, {Family: "buttons", FamilyName: "button", Status: "resolved"}}}
	v := verification(r, g)
	require.Equal(t, "2 of 2 requested findings resolved; 1 button finding still open.", v["summary"])
	data, err := designlib.StatesJSON(map[string]any{"open_findings_remaining": 1, "verification": v})
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(string(data), `{"verification":`))
	r.Results[0].Status = "persistent"
	r.Results[1].Status = designlib.OpenNotRechecked
	v = verification(r, g)
	require.Equal(t, 1, v["still_open"])
	require.Equal(t, 1, v["inconclusive"])
}

// paidLibrary saves a real library with pages, a state graph with a finding and
// its screenshot, as a crawl with a license leaves it.
func paidLibrary(t *testing.T, d *Daemon, dir string) (*designlib.Store, *designlib.StateGraph, string) {
	t.Helper()
	seedLibrary(t, d, dir)
	st, err := d.designStore(dir)
	require.NoError(t, err)
	var shot bytes.Buffer
	require.NoError(t, png.Encode(&shot, image.NewNRGBA(image.Rect(0, 0, 3, 3))))
	key, err := st.PutStateShot(shot.Bytes())
	require.NoError(t, err)
	g := designlib.NewStateGraph()
	for _, a := range []designlib.Assignment{designlib.NewAssignment(), designlib.NewAssignment("self.keyboard-focus=on")} {
		e := designlib.Evidence{Assignment: a, Key: a.LogicalKey(), Example: designlib.ExampleIdentity{Family: "abcdef12", BaseFP: "abcdef12", Route: "/", Selector: "#save"},
			Env: designlib.Environment{ViewportW: 1280, Chrome: "Chrome/123"}, Render: "pure", Reachable: "unknown", Origin: "rendered",
			Longhands: map[string]string{"color": "blue"}, PadRect: designlib.Rect{W: 40, H: 20}, Shot: key}
		if len(a) > 0 {
			e.Intent = "probe"
		}
		g.Add(e)
	}
	g.Report("abcdef12", g.Evidence, designlib.Finding{Kind: "no_visible_focus", Rule: ".btn:focus", Message: "focus", Contract: "focus", Source: "http://localhost/site.css", Line: 6, Evidence: []int{0, 1}})
	require.NoError(t, st.SetStateGraph(g))
	require.NoError(t, st.Save())
	return st, g, st.ShotPath(key)
}

// Findings are paid work. However a crawl ends without new state results, the
// ones before it stay, in memory and on disk, with their screenshots.
func TestDesignLib_ACrawlWithoutResultsKeepsTheLastOnes(t *testing.T) {
	// A page that never answers, so no crawl here can finish by itself.
	hang := make(chan struct{})
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-hang:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(site.Close)
	t.Cleanup(func() { close(hang) })

	for name, end := range map[string]func(t *testing.T, d *Daemon, stop func() error){
		"stopped": func(t *testing.T, d *Daemon, stop func() error) { require.NoError(t, stop()) },
		"daemon shut down": func(t *testing.T, d *Daemon, _ func() error) {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			require.NoError(t, d.Stop(ctx))
		},
		"the browser could not start": nil,
	} {
		t.Run(name, func(t *testing.T) {
			var lib, site2 atomic.Bool
			lib.Store(true)
			site2.Store(true)
			d, c := designDaemon(t, &lib, &site2)
			dir := normalizePath(t.TempDir())
			st, graph, shot := paidLibrary(t, d, dir)
			px, err := d.proxym.Create(t.Context(), proxy.ProxyConfig{ID: "px", Path: dir, TargetURL: site.URL})
			require.NoError(t, err)
			require.NotEmpty(t, px.URL())
			if end == nil {
				// No place for the browser's profile: the crawl fails before Chrome.
				t.Setenv("TMPDIR", filepath.Join(dir, "missing"))
				t.Setenv("TMP", filepath.Join(dir, "missing"))
			}
			scope := protocol.DirectoryFilter{Directory: dir}
			_, err = c.DesignLibrary("CRAWL", scope, map[string]any{"states": true})
			require.NoError(t, err)
			lib.Store(false) // the license ends while it runs
			if end != nil {
				end(t, d, func() error { _, err := c.DesignLibrary("STOP", scope, nil); return err })
			}
			run := d.designCrawl(dir)
			wait.Until(t, "the crawl to end", func() bool { run.mu.Lock(); defer run.mu.Unlock(); return !run.running }, wait.Within(time.Minute))

			require.NotNil(t, st.StateGraph(), "the findings are gone")
			require.Equal(t, graph.ID, st.StateGraph().ID)
			require.True(t, st.Summary().Crawl.StatesKept)
			require.Contains(t, st.Summary().Crawl.StateMessage(), "come from other crawls")
			require.FileExists(t, shot)
			reopened, err := designlib.Open(dir)
			require.NoError(t, err)
			require.NotNil(t, reopened.StateGraph(), "the findings are gone from disk")
			require.Equal(t, graph.ID, reopened.StateGraph().ID)
			require.Len(t, reopened.StateGraph().Findings["abcdef12"], 1)
			require.FileExists(t, reopened.ShotPath(graph.Evidence[0].Shot))
			require.Len(t, reopened.Pages(), 3)
		})
	}
}
