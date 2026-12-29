package tools

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/stretchr/testify/require"
)

// The library needs component_extract and a whole crawl whole_site too. The
// refusal names the capability, and no daemon call is made (dt is nil: a
// call would panic).
func TestDesignLibraryToolGate(t *testing.T) {
	future := time.Now().Add(30 * 24 * time.Hour)
	cases := []struct {
		name   string
		mgr    *license.Manager
		action string
		want   string
	}{
		{"no licence", license.NewManager(), "clear", "component_extract"},
		{"no licence names what is free", license.NewManager(), "crawl", designlib.FreeOption},
		{"other caps", managerWith(t, future, license.CapAdvancedTesting, license.CapWholeSite), "clear", "component_extract"},
		{"record without a licence", license.NewManager(), "record", "component_extract"},
		{"record without component_extract", managerWith(t, future, license.CapWholeSite), "record", "component_extract"},
		{"record without whole_site", managerWith(t, future, license.CapComponentExtract), "record", "whole_site"},
		{"crawl without whole_site", managerWith(t, future, license.CapComponentExtract), "crawl", "whole_site"},
	}
	for _, c := range cases {
		t.Setenv("HOME", t.TempDir())
		h := makeDesignLibraryHandler(c.mgr, nil)
		input := DesignLibraryInput{Action: c.action}
		if c.action == "record" {
			input.Name = "x"
		}
		res, _, err := h(context.Background(), nil, input)
		if err != nil || res == nil || !res.IsError || !strings.Contains(mocksText(res), c.want) || !strings.Contains(mocksText(res), "agnt Pro") {
			t.Errorf("%s: %v %q", c.name, err, mocksText(res))
		}
	}
}

// Without a license the tool reads a library that was crawled before, and names
// the license when there is none to read.
func TestDesignLibraryToolReadsASavedLibraryWithoutALicense(t *testing.T) {
	for _, saved := range []bool{false, true} {
		t.Run(fmt.Sprintf("saved=%v", saved), func(t *testing.T) {
			project := t.TempDir()
			t.Chdir(project)
			if saved {
				store, err := designlib.Open(project)
				require.NoError(t, err)
				obs := designlib.PageObs{V: 1, URL: "/", Title: "Shop"}
				require.NoError(t, obs.Validate())
				store.Add(obs, time.Now())
				require.NoError(t, store.Save())
			}
			socket := shortDemoSock(t)
			daemon.NewForTest(t, daemon.DaemonConfig{SocketPath: socket, MaxClients: 10, WriteTimeout: 5 * time.Second})
			owner := daemonclient.NewClient(daemonclient.WithSocketPath(socket))
			require.NoError(t, owner.Connect())
			t.Cleanup(func() { _ = owner.Close() })
			_, err := owner.SessionRegister("saved", "-", project, "test", nil)
			require.NoError(t, err)
			tools := NewDaemonTools(daemonclient.AutoStartConfig{SocketPath: socket}, "")
			t.Cleanup(func() { _ = tools.Close() })
			handler := makeDesignLibraryHandler(managerWith(t, time.Now().Add(-60*24*time.Hour), license.CapComponentExtract), tools)

			result, out, err := handler(t.Context(), nil, DesignLibraryInput{Action: "summary"})
			require.NoError(t, err)
			if saved {
				require.EqualValues(t, 1, out.Result["pages"])
				return
			}
			// The refusal names the state of the license, not only the gate.
			require.True(t, result.IsError)
			require.Contains(t, mocksText(result), "expired more than 14 days ago")
			require.Contains(t, mocksText(result), designlib.FreeOption)
		})
	}
}

func TestDesignLibraryToolValidation(t *testing.T) {
	require.NoError(t, validateDesignLibraryInput(DesignLibraryInput{Action: "recheck", Family: "button"}))
	yes := true
	neg := -1
	for _, in := range []DesignLibraryInput{
		{Action: "recheck", Finding: []string{}}, {Action: "states", Finding: []any{"a", 1}}, {Action: "recheck", Finding: []string{"id", " "}},
		{Action: "recheck"}, {Action: "recheck", Finding: "target", Family: "button"}, {Action: "nuke"}, {Action: "states", Kind: "unsupported"}, {Action: "states", Severity: "severe"}, {Action: "summary", Kind: "contrast"},
		{Action: "states", Detail: "invalid"}, {Action: "summary", Detail: "full"},
		{Action: "status", States: &yes},
		{Action: "summary", Offset: -1},
		{Action: "record"}, {Action: "compare"}, {Action: "summary", Before: "a"}, {Action: "crawl", Discard: true}, {Action: "list", Library: "a"},
		{Action: "status", Global: &yes},
		{Action: "crawl", Start: []string{"https://evil.example/"}},
		{Action: "crawl", Start: []string{"//evil.example/"}},
		{Action: "crawl", MaxPages: -1},
		{Action: "crawl", Wait: &neg},
		{Action: "crawl", Plan: true}, {Action: "status", Plan: true}, {Action: "states", Selector: ".btn"},
		{Action: "crawl", Selector: ".btn"}, {Action: "crawl", Selector: ".btn", Start: []string{"/", "/a"}},
		{Action: "crawl", Family: "button", MaxPages: 2}, {Action: "crawl", Family: "button", States: new(false)},
	} {
		if err := validateDesignLibraryInput(in); err == nil {
			t.Errorf("accepted %+v", in)
		}
	}
	require.NoError(t, validateDesignLibraryInput(DesignLibraryInput{Action: "crawl", Family: "button", Plan: true}))
	require.NoError(t, validateDesignLibraryInput(DesignLibraryInput{Action: "crawl", Selector: ".btn", Start: []string{"/settings"}}))
	if err := validateDesignLibraryInput(DesignLibraryInput{Action: "crawl", States: &yes, Start: []string{"/", "/pricing"}}); err != nil {
		t.Errorf("refused a good crawl: %v", err)
	}
}

// Reading what was recorded, and ending a recording, need no licence.
func TestDesignLibraryToolSavedLibrariesAreFree(t *testing.T) {
	project := t.TempDir()
	t.Chdir(project)
	for name, radius := range map[string]string{"before": "8px", "after": "6px"} {
		obs := fmt.Sprintf(`{"v":1,"url":"/","w":1280,"components":[{"fp":"aaaa0001","family":"fa000001","kind":"button","name":"buy","n":1,"sel":"#buy","style":{"bg":"#2563eb","radius":%q}}]}`, radius)
		_, _, err := designlib.SaveWalk(project, name, time.Now(), []designlib.WalkReading{{Obs: []byte(obs), At: time.Now()}}, designlib.Walk{})
		require.NoError(t, err)
	}
	socket := shortDemoSock(t)
	daemon.NewForTest(t, daemon.DaemonConfig{SocketPath: socket, MaxClients: 10, WriteTimeout: 5 * time.Second})
	owner := daemonclient.NewClient(daemonclient.WithSocketPath(socket))
	require.NoError(t, owner.Connect())
	t.Cleanup(func() { _ = owner.Close() })
	_, err := owner.SessionRegister("saved", "-", project, "test", nil)
	require.NoError(t, err)
	tools := NewDaemonTools(daemonclient.AutoStartConfig{SocketPath: socket}, "")
	t.Cleanup(func() { _ = tools.Close() })
	handler := makeDesignLibraryHandler(license.NewManager(), tools)
	for _, in := range []DesignLibraryInput{
		{Action: "list"}, {Action: "status"}, {Action: "stop"}, {Action: "summary", Library: "before"}, {Action: "summary", Library: "after", Section: "findings"},
		{Action: "compare", Before: "before", After: "after"}, {Action: "export", Library: "after"},
	} {
		result, out, err := handler(t.Context(), nil, in)
		require.NoError(t, err)
		require.Nil(t, result, "%+v: %s", in, mocksText(result))
		require.NotEmpty(t, out.Result, "%+v", in)
	}
}

func TestDesignLibraryStatesPagingAndErrors(t *testing.T) {
	project := t.TempDir()
	t.Chdir(project)
	store, err := designlib.Open(project)
	require.NoError(t, err)
	graph := designlib.NewStateGraph()
	for _, family := range []string{"abcdef12", "abcdef34"} {
		for _, assignment := range []designlib.Assignment{designlib.NewAssignment(), designlib.NewAssignment("self.keyboard-focus=on")} {
			e := designlib.Evidence{
				Assignment: assignment, Key: assignment.LogicalKey(),
				Example: designlib.ExampleIdentity{Family: family, BaseFP: family, Route: "/", Selector: "#save"},
				Env:     designlib.Environment{ViewportW: 1280, Chrome: "Chrome/123"},
				Render:  "pure", Reachable: "unknown", Origin: "rendered",
				Longhands: map[string]string{"color": "blue"}, PadRect: designlib.Rect{W: 40, H: 20},
			}
			if len(assignment) > 0 {
				e.Intent = "probe"
			}
			graph.Add(e)
		}
	}
	refused := graph.Evidence[0]
	refused.Example.Selector = "#hidden"
	refused.Render = "not_rendered: not visible"
	refused.Longhands = nil
	graph.Add(refused)
	graph.Findings = map[string][]designlib.Finding{"abcdef34": {
		{ID: "focus-id", Kind: "no_visible_focus", Severity: "high", Measured: "No change", Required: "Visible outline", Source: "http://localhost/site.css", Line: 6, Next: "Restore focus", Contract: "Tab reachable and stable", Message: "No visible focus", Evidence: []int{0, 1}},
		{Kind: "rule_no_effect", Severity: "review", Contract: "Witness only", Message: "No change", Evidence: []int{0, 1}},
	}}
	graph.Reviews = map[string][]designlib.Review{"abcdef12": {
		{ID: "old-focus", Kind: "no_visible_focus", Rechecked: 1, Previous: 1, Status: "resolved", Evidence: []int{1}},
	}}
	require.NoError(t, store.SetStateGraph(graph))
	require.NoError(t, store.Save())
	socket := shortDemoSock(t)
	daemon.NewForTest(t, daemon.DaemonConfig{SocketPath: socket, MaxClients: 10, WriteTimeout: 5 * time.Second, DesignLibrary: func() bool { return true }})
	owner := daemonclient.NewClient(daemonclient.WithSocketPath(socket))
	require.NoError(t, owner.Connect())
	t.Cleanup(func() { _ = owner.Close() })
	_, err = owner.SessionRegister("matrix", "-", project, "test", nil)
	require.NoError(t, err)
	tools := NewDaemonTools(daemonclient.AutoStartConfig{SocketPath: socket}, "")
	t.Cleanup(func() { _ = tools.Close() })
	handler := makeDesignLibraryHandler(managerWith(t, time.Now().Add(24*time.Hour), license.CapComponentExtract), tools)
	input := DesignLibraryInput{Action: "states", Limit: 1}
	result, output, err := handler(t.Context(), nil, input)
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.True(t, strings.HasPrefix(mocksText(result), `{"summary":`))
	require.EqualValues(t, 1, output.Result["families_next_offset"])
	review := output.Result["since_last_crawl"].([]any)[0].(map[string]any)
	require.Equal(t, "resolved", review["status"])
	require.Equal(t, "abcdef12", review["family"])
	// The second family starts at crawl-wide index 2. Its edge must
	// address the full family even when only one endpoint is on the page.
	input.Family = "abcdef34"
	result, output, err = handler(t.Context(), nil, input)
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.NotContains(t, output.Result, "edges")
	require.NotContains(t, output.Result, "diagnostics")
	row := output.Result["evidence"].([]any)[0].(map[string]any)
	require.Contains(t, row, "diff")
	require.NotContains(t, row, "longhands")
	require.Less(t, strings.Index(mocksText(result), `"findings":[`), strings.Index(mocksText(result), `"evidence":[{`))
	input.Detail = "full"
	result, output, err = handler(t.Context(), nil, input)
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.EqualValues(t, 1, output.Result["evidence_next_offset"])
	require.EqualValues(t, 1, output.Result["findings_next_offset"])
	require.EqualValues(t, 2, output.Result["findings_total"])
	a, b := graph.Evidence[2].StableID(), graph.Evidence[3].StableID()
	require.Equal(t, []any{map[string]any{"from": a, "to": b}}, output.Result["edges"])
	require.Equal(t, a, row["id"])
	require.NotContains(t, row, "index")
	require.Equal(t, map[string]any{}, row["diff"])
	require.EqualValues(t, 2, output.Result["skipped"].(map[string]any)["rendered_pure"])
	input.Offset = 1
	result, output, err = handler(t.Context(), nil, input)
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.EqualValues(t, 2, output.Result["evidence_total"])
	require.EqualValues(t, 1, output.Result["evidence_offset"])
	require.NotContains(t, output.Result, "evidence_next_offset")
	require.Len(t, output.Result["evidence"], 1)
	require.Len(t, output.Result["findings"], 1)
	f := output.Result["findings"].([]any)[0].(map[string]any)
	require.Equal(t, "Witness only", f["contract"])
	require.NotContains(t, f, "evidence")
	require.Equal(t, []any{a}, f["baseline_ids"])
	require.Equal(t, []any{b}, f["state_ids"])
	require.Equal(t, "baseline", row["role"])
	require.Equal(t, "state", output.Result["evidence"].([]any)[0].(map[string]any)["role"])
	require.Equal(t, graph.ID, output.Result["graph_id"])
	require.Equal(t, graph.Version, output.Result["graph_version"])
	require.NotContains(t, output.Result, "findings_next_offset")
	require.Equal(t, "no model bound", output.Result["model"])
	result, output, err = handler(t.Context(), nil, DesignLibraryInput{Action: "states", Finding: []string{"focus-id", "old-focus"}})
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.Len(t, output.Result["findings"], 2)
	require.Len(t, output.Result["evidence"], 4)
	require.NotContains(t, output.Result, "family_findings")
	require.Len(t, output.Result["summary"].(map[string]any)["by_family"], 2)
	require.Equal(t, "family-wide", output.Result["scope"])
	result, output, err = handler(t.Context(), nil, DesignLibraryInput{Action: "states", Detail: "fix", Family: "abcdef34", Kind: "no_visible_focus", Severity: "high"})
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.Contains(t, output.Result, "exclusive_suggestions")
	require.Equal(t, []any{}, output.Result["exclusive_suggestions"])
	require.Len(t, output.Result["findings"], 1)
	require.EqualValues(t, 1, output.Result["findings_total"])
	for _, key := range []string{"summary", "evidence", "plan", "dimensions", "complete", "family_findings"} {
		require.NotContains(t, output.Result, key)
	}
	fix := output.Result["findings"].([]any)[0].(map[string]any)
	require.Equal(t, "/site.css", fix["source"])
	require.EqualValues(t, 6, fix["line"])
	for _, key := range []string{"id", "kind", "severity", "measured", "required", "next", "affected"} {
		require.Contains(t, fix, key)
	}
	require.NotContains(t, fix, "contract")
	_, output, err = handler(t.Context(), nil, DesignLibraryInput{Action: "states", Detail: "fix", Kind: "no_visible_focus", Severity: "review"})
	require.NoError(t, err)
	require.Equal(t, []any{}, output.Result["findings"])
	for _, q := range []DesignLibraryInput{
		{Action: "states", EvidenceIDs: []string{b, a}},
		{Action: "states", Finding: "focus-id", Status: "pure"},
		{Action: "states", Family: "abcdef34", EvidenceIDs: []string{a, b}, Detail: "full"},
	} {
		result, out, err := handler(t.Context(), nil, q)
		require.NoError(t, err)
		require.False(t, result.IsError)
		rows := out.Result["evidence"].([]any)
		require.Len(t, rows, 2)
		require.Equal(t, b, rows[1].(map[string]any)["id"])
	}
	result, output, err = handler(t.Context(), nil, DesignLibraryInput{Action: "states", Family: "abcdef12", Status: "not_rendered"})
	require.NoError(t, err)
	require.False(t, result.IsError)
	require.Len(t, output.Result["not_rendered"], 1)
	gap := output.Result["evidence"].([]any)[0].(map[string]any)
	require.NotContains(t, gap, "diff")
	require.Equal(t, "not visible", gap["reason"])
	require.Equal(t, refused.Render, gap["diff_unavailable"])
	for _, bad := range []DesignLibraryInput{{Action: "states", Status: "captured"}, {Action: "status", Finding: "id"}, {Action: "states", Offset: -1}, {Action: "states", Family: "missing"}, {Action: "states", Global: new(true)}} {
		result, _, err = handler(t.Context(), nil, bad)
		require.NoError(t, err)
		require.True(t, result.IsError)
	}
}
