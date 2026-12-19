package figmaexport

import (
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func reply(t *testing.T, root, slug string, data any) string {
	t.Helper()
	e, err := Load(root, slug)
	require.NoError(t, err)
	j, _, _, err := e.current()
	require.NoError(t, err)
	body := ascii(data)
	return fmt.Sprintf("agnt.figma.result/1 %s %s %s %s", j.key, j.sum(), checksum(body), body)
}

func start() result {
	return result{Resources: Resources{Notes: "1:1", StatusLine: "1:2", Holder: "1:3", Staging: "1:4"}}
}

func TestRecord_RejectsUnknownRunnerHash(t *testing.T) {
	root, slug := saved(t, fixture(2))
	s := reply(t, root, slug, start())
	require.ErrorContains(t, Record(root, slug, "begin", strings.Replace(s, "begin ", "begin x", 1)), "checksum")
	require.Error(t, Record(root, slug, "begin", strings.Replace(s, "1:1", "1:7", 1)))
}

func TestRecord_RejectsOutOfOrderChunk(t *testing.T) {
	root, slug := saved(t, fixture(2))
	require.ErrorContains(t, Record(root, slug, "build-1", reply(t, root, slug, start())), "expected begin")
}

func TestRecord_RecoversLostResult(t *testing.T) {
	root, slug := saved(t, fixture(2))
	d := start()
	d.Recovered = true
	s := reply(t, root, slug, d)
	require.NoError(t, Record(root, slug, "begin", object{"result": ascii(ascii(s))}))
	require.NoError(t, Record(root, slug, "begin", s))
	e, err := Load(root, slug)
	require.NoError(t, err)
	require.True(t, e.Steps["begin"].Recovered)
}

func TestRecord_AmbiguousOwnershipStops(t *testing.T) {
	root, slug := saved(t, fixture(2))
	require.NoError(t, Record(root, slug, "begin", reply(t, root, slug, start())))
	for _, ids := range []map[string]string{{"s1": "1:5"}, {"s1": "1:1", "s2": "1:9"}, {"s1": "1:5", "s2": "1:5"}, {"s1": "1:5", "s2": "oops"}, {"s1": "1:5", "s2": "1:6", "s3": "1:7"}} {
		require.ErrorIs(t, Record(root, slug, "build-1", reply(t, root, slug, result{Nodes: ids})), ambiguous)
	}
}

func TestNext_SubstitutesRuntimeIds(t *testing.T) {
	root, slug := saved(t, fixture(60))
	require.NoError(t, Record(root, slug, "begin", reply(t, root, slug, start())))
	ids := map[string]string{}
	for i := 1; i <= 50; i++ {
		ids[fmt.Sprintf("s%d", i)] = fmt.Sprintf("2:%d", i)
	}
	require.NoError(t, Record(root, slug, "build-1", reply(t, root, slug, result{Nodes: ids})))
	s, err := Next(root, slug)
	require.NoError(t, err)
	require.Contains(t, s.Code, `"parent":"2:1"`)
	require.Contains(t, s.Code, `"runtime":"2:1"`)
	last := map[string]string{}
	for i := 51; i <= 60; i++ {
		last[fmt.Sprintf("s%d", i)] = fmt.Sprintf("2:%d", i)
	}
	d := result{Nodes: last, Errors: [][]string{{"s1", "minWidth", "Unavailable"}}}
	require.NoError(t, Record(root, slug, s.Step, reply(t, root, slug, d)))
	e, err := Load(root, slug)
	require.NoError(t, err)
	require.Len(t, e.Limits, 1)
	require.Equal(t, "s1", e.Limits[0].PlanNode)
	require.Contains(t, e.Limits[0].Did, "Figma refused")
}

func withText() Plan { p := fixture(2); p.Root.Children[0] = textNode(); return p }

func TestRecord_FontSubstitutionIsALimit(t *testing.T) {
	root, slug := saved(t, withText())
	d := start()
	d.Fonts = []Resolved{{"Inter", "Regular", "family"}}
	require.NoError(t, Record(root, slug, "begin", reply(t, root, slug, d)))
	e, err := Load(root, slug)
	require.NoError(t, err)
	require.Len(t, e.Limits, 1)
	require.Equal(t, "font", e.Limits[0].Property)
}

func TestRecord_TextMismatchIsALimit(t *testing.T) {
	e := Export{Plan: withText(), State: State{Fonts: []Resolved{{"Inter", "Regular", "family"}}}}
	err := e.compare(e.Plan.Root.Children, [][]any{{"s2", "different", "Inter", "Regular", 14., 1., 30., 10., 50., 50.}})
	require.NoError(t, err)
	require.Len(t, e.Limits, 1)
	require.Equal(t, "text content", e.Limits[0].Property)
}

// Figma stores a size as a 32-bit float, so 18.72 reads back as 18.719999313354492.
func TestRecord_FontSizeRoundingIsNotALimit(t *testing.T) {
	for size, want := range map[float64]int{float64(float32(18.72)): 0, 18.5: 1} {
		p := withText()
		n := p.Root.Children[0]
		n.Text.Size = 18.72
		e := Export{Plan: p, State: State{Fonts: []Resolved{{"Inter", "Regular", "exact"}}}}
		row := []any{"s2", checksum(n.Text.Chars), "Inter", "Regular", size, 1., 0., 0., n.Box.W, n.Box.H}
		require.NoError(t, e.compare(p.Root.Children, [][]any{row}))
		require.Len(t, e.Limits, want)
	}
}

func TestNotes_ListsEveryLimitOnce(t *testing.T) {
	e := Export{Plan: fixture(4)}
	for _, n := range e.Plan.Root.Children {
		e.limit(n, "mask", "x", "Omitted.", "Unsupported.", "does not map")
	}
	for i := range 900 {
		e.limit(e.Plan.Root, "gap", fmt.Sprintf("value-%d!", i), "Fixed.", "Unavailable.", "approximates")
	}
	jobs := e.notes()
	require.Greater(t, len(jobs), 1)
	var all string
	for _, j := range jobs {
		all += ascii(j.payload)
	}
	require.Equal(t, 1, strings.Count(all, "mask:"))
	require.Contains(t, all, "(3 layers)")
	for i := range 900 {
		require.Equal(t, 1, strings.Count(all, fmt.Sprintf("value-%d!", i)))
	}
}

func TestNotes_NamesLayersByTheTextAroundThem(t *testing.T) {
	p := fixture(4)
	row := p.Root.Children[0]
	row.Name, row.Type = "field", "FRAME"
	input := &Node{ID: "s9", Name: "f1", Type: "FRAME", Role: "direct"}
	label := textNode()
	label.ID, label.Text.Chars = "s8", "Workspace"
	row.Children = []*Node{label, input}
	e := Export{Plan: p, State: State{Nodes: map[string]Correspondence{"s9": {FigmaNodeID: "5:9"}}}}
	e.limit(input, "type", "text", "Left out the field value", "Never copied.", "does not map")
	require.Equal(t, `field "Workspace"`, e.labels()[row.ID])
	blocks := e.notes()[0].payload["blocks"].([]block)
	last := blocks[len(blocks)-1]
	require.True(t, strings.HasPrefix(last[1].(string), "f1 near \"Workspace\"\ntype: text - Left out"), last[1])
	require.Equal(t, "5:9", last[4])
	require.Contains(t, e.done(), `f1 near "Workspace" - type`)
}

func TestDiscard_OnlyWhileBuilding(t *testing.T) {
	root, slug := saved(t, fixture(2))
	s, err := Discard(root, slug)
	require.NoError(t, err)
	require.Equal(t, "discard", s.Step)
	require.NoError(t, Record(root, slug, "discard", reply(t, root, slug, result{Discarded: true})))
	_, err = Discard(root, slug)
	require.Error(t, err)
}
