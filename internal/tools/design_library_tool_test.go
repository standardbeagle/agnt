package tools

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/stretchr/testify/require"
)

// Every action needs component_extract; crawl needs whole_site too. The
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
		{"no licence", license.NewManager(), "status", "component_extract"},
		{"other caps", managerWith(t, future, license.CapAdvancedTesting, license.CapWholeSite), "summary", "component_extract"},
		{"crawl without whole_site", managerWith(t, future, license.CapComponentExtract), "crawl", "whole_site"},
	}
	for _, c := range cases {
		t.Setenv("HOME", t.TempDir())
		h := makeDesignLibraryHandler(c.mgr, nil)
		res, _, err := h(context.Background(), nil, DesignLibraryInput{Action: c.action})
		if err != nil || res == nil || !res.IsError || !strings.Contains(mocksText(res), c.want) || !strings.Contains(mocksText(res), "agnt Pro") {
			t.Errorf("%s: %v %q", c.name, err, mocksText(res))
		}
	}
}

func TestDesignLibraryToolValidation(t *testing.T) {
	yes := true
	neg := -1
	for _, in := range []DesignLibraryInput{
		{Action: "nuke"}, {Action: "states", Detail: "invalid"}, {Action: "summary", Detail: "full"},
		{Action: "status", States: &yes},
		{Action: "summary", Offset: -1},
		{Action: "status", Global: &yes},
		{Action: "crawl", Start: []string{"https://evil.example/"}},
		{Action: "crawl", Start: []string{"//evil.example/"}},
		{Action: "crawl", MaxPages: -1},
		{Action: "crawl", Wait: &neg},
	} {
		if err := validateDesignLibraryInput(in); err == nil {
			t.Errorf("accepted %+v", in)
		}
	}
	if err := validateDesignLibraryInput(DesignLibraryInput{Action: "crawl", States: &yes, Start: []string{"/", "/pricing"}}); err != nil {
		t.Errorf("refused a good crawl: %v", err)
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
	graph.Findings = map[string][]designlib.Finding{"abcdef34": {
		{Kind: "no_visible_focus", Contract: "Tab reachable and stable", Message: "No visible focus", Evidence: []int{0, 1}},
		{Kind: "rule_no_effect", Contract: "Witness only", Message: "No change", Evidence: []int{0, 1}},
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
	require.Equal(t, []any{map[string]any{"from": float64(0), "to": float64(1)}}, output.Result["edges"])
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
	require.Equal(t, []any{float64(0), float64(1)}, f["evidence"])
	require.NotContains(t, output.Result, "findings_next_offset")
	require.Equal(t, "no model bound", output.Result["model"])
	for _, bad := range []DesignLibraryInput{{Action: "states", Offset: -1}, {Action: "states", Family: "missing"}, {Action: "states", Global: new(true)}} {
		result, _, err = handler(t.Context(), nil, bad)
		require.NoError(t, err)
		require.True(t, result.IsError)
	}
}
