package designlib

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Cancel at the publication boundary, after the store has taken its
// lock. An earlier check alone must not allow the swap.
type cancelOnPublish struct {
	context.Context
	store  *Store
	cancel context.CancelFunc
}

func (c cancelOnPublish) Err() error {
	if c.store.mu.TryLock() {
		c.store.mu.Unlock()
	} else {
		c.cancel()
	}
	return c.Context.Err()
}

func TestStates_PublishCanceledUnderLock(t *testing.T) {
	s := &Store{}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	err := s.SetStateGraphContext(cancelOnPublish{ctx, s, cancel}, NewStateGraph())
	require.ErrorIs(t, err, context.Canceled)
	require.Nil(t, s.StateGraph())
	require.Zero(t, s.rev)
}

func TestStates_R9IdenticalPNG(t *testing.T) {
	data := renderPNG(t, 1)
	diff, err := PixelsDiffer(data, bytes.Clone(data), 0)
	require.NoError(t, err)
	require.False(t, diff)
	truncated := data[:len(data)-8]
	_, err = png.DecodeConfig(bytes.NewReader(truncated))
	require.NoError(t, err)
	_, err = PixelsDiffer(truncated, bytes.Clone(truncated), 0)
	require.Error(t, err)
}

func TestStates_FocusPaintOverlap(t *testing.T) {
	shot := func(size, position int) []byte {
		img := image.NewRGBA(image.Rect(0, 0, size*PreviewScale, size*PreviewScale))
		for dy := range PreviewScale {
			for dx := range PreviewScale {
				img.Set(position*PreviewScale+dx, position*PreviewScale+dy, color.White)
			}
		}
		var buf bytes.Buffer
		require.NoError(t, png.Encode(&buf, img))
		return buf.Bytes()
	}
	a, b := Rect{X: 1, Y: 1, W: 3, H: 3}, Rect{W: 5, H: 5}
	changed, err := FocusPaintChanged(shot(3, 1), shot(5, 2), a, b)
	require.NoError(t, err)
	require.False(t, changed)
	changed, err = FocusPaintChanged(shot(3, 1), shot(5, 1), a, b)
	require.NoError(t, err)
	require.True(t, changed)
	good := shot(3, 1)
	for _, bad := range [][]byte{nil, []byte("garbage"), good[:len(good)-5], shot(4, 1)} {
		for _, args := range [][2][]byte{{good, bad}, {bad, good}} {
			_, err := PixelsDiffer(args[0], args[1], 8)
			require.Error(t, err)
			_, err = FocusPaintChanged(args[0], args[1], a, a)
			require.Error(t, err)
		}
	}
	_, err = FocusPaintChanged(good, good, a, Rect{X: 9, W: 3, H: 3})
	require.Error(t, err)
}

func TestStates_AssignmentCanonical(t *testing.T) {
	a := NewAssignment("self.pseudo.hover=on", "self.attr.data-x=a=b", "self.pseudo.hover=on")
	b := Assignment{"self.attr.data-x=a=b", "self.pseudo.hover=on"}
	require.Equal(t, b, a)
	require.Equal(t, `["self.attr.data-x=a=b","self.pseudo.hover=on"]`, a.Canonical())
	require.Equal(t, a.LogicalKey(), Assignment{a[1], a[0]}.LogicalKey())
	require.Equal(t, NewAssignment().LogicalKey(), Assignment(nil).LogicalKey())
	require.NotEqual(t, NewAssignment(StatePair("a=b", "c")).LogicalKey(), NewAssignment(StatePair("a", "b=c")).LogicalKey())
}

func graphEvidence(pairs ...string) Evidence {
	a := NewAssignment(pairs...)
	e := Evidence{Example: ExampleIdentity{Route: "/", Selector: "#b", Family: "01234567", BaseFP: "12345678"}, Assignment: a, Key: a.LogicalKey(), Env: Environment{ViewportW: 1280, Chrome: "Chrome/123"}, Render: "pure", Origin: "rendered", Reachable: "unknown", Longhands: map[string]string{"color": "red"}, PadRect: Rect{W: 3, H: 3}}
	if len(a) > 0 {
		e.Witness = &MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: "#b"}
		e.MatchedRules = []MatchedRule{*e.Witness}
	}
	return e
}

func TestStates_RenderEdges(t *testing.T) {
	g := NewStateGraph()
	for _, e := range []Evidence{graphEvidence(), graphEvidence("a=1"), graphEvidence("a=2"), graphEvidence("a=2", "b=1"), graphEvidence("b=1")} {
		g.Add(e)
	}
	require.Equal(t, []Edge{{0, 1}, {0, 2}, {1, 2}, {2, 3}, {0, 4}, {3, 4}}, g.Edges)
	for _, change := range []func(*Evidence){
		func(e *Evidence) { e.Example.Route = "/other" }, func(e *Evidence) { e.Example.Selector = ".other" },
		func(e *Evidence) { e.Example.Family = "11223344" }, func(e *Evidence) { e.Example.BaseFP = "abcdef12" },
		func(e *Evidence) { e.Env.Touch = true }, func(e *Evidence) { e.Env.Chrome = "other" },
		func(e *Evidence) { e.Env.ViewportW++ }, func(e *Evidence) { e.Env.Media = map[string]string{"hover": "none"} },
	} {
		g := NewStateGraph()
		g.Add(graphEvidence())
		e := graphEvidence("a=1")
		change(&e)
		g.Add(e)
		require.Empty(t, g.Edges)
	}
}

func renderPNG(t *testing.T, value uint8) []byte {
	t.Helper()
	im := image.NewNRGBA(image.Rect(0, 0, 3, 3))
	im.SetNRGBA(2, 2, color.NRGBA{G: value, A: 255})
	var b bytes.Buffer
	require.NoError(t, png.Encode(&b, im))
	return b.Bytes()
}

func TestStates_RenderPixelThreshold(t *testing.T) {
	for _, tc := range []struct {
		delta, threshold uint8
		want             bool
	}{{8, 8, false}, {9, 8, true}, {1, 0, true}, {0, 0, false}} {
		got, err := PixelsDiffer(renderPNG(t, 0), renderPNG(t, tc.delta), tc.threshold)
		require.NoError(t, err)
		require.Equal(t, tc.want, got)
		got, err = PixelsDiffer(renderPNG(t, 255), renderPNG(t, 255-tc.delta), tc.threshold)
		require.NoError(t, err)
		require.Equal(t, tc.want, got)
	}
	_, err := PixelsDiffer([]byte("bad png"), renderPNG(t, 0), 8)
	require.Error(t, err)
}

func TestStates_RenderStoreRoundTrip(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	require.NoError(t, err)
	require.NoError(t, st.Save())
	path := filepath.Join(Dir(dir), "library.json")
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "state_graph")
	st, err = Open(dir)
	require.NoError(t, err)
	require.Nil(t, st.StateGraph())
	png := renderPNG(t, 42)
	key, err := st.PutStateShot(png)
	require.NoError(t, err)
	require.Len(t, key, 64)
	g := NewStateGraph()
	e := graphEvidence()
	e.Shot = key
	g.Add(e)
	impure := graphEvidence("self.pseudo.hover=on")
	impure.Render = "impure: page mutated"
	g.Add(impure)
	g.SkipBudget(e.Example.Family, 5)
	require.NoError(t, st.SetStateGraph(g))
	require.NoError(t, st.Save())
	st, err = Open(dir)
	require.NoError(t, err)
	require.Equal(t, g, st.StateGraph())
	data, err := os.ReadFile(st.ShotFile(key + ".png"))
	require.NoError(t, err)
	require.Equal(t, png, data)
	st.BeginCrawl(nil, false)
	require.Nil(t, st.StateGraph())
	require.False(t, st.HasShot(key))
}

func TestStates_RenderStoreHostileLoad(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	require.NoError(t, err)
	require.NoError(t, st.Save())
	for name, corrupt := range map[string]func(*StateGraph){
		"version":   func(g *StateGraph) { g.Version = "unknown" },
		"key":       func(g *StateGraph) { g.Evidence[0].Key = "bad" },
		"traversal": func(g *StateGraph) { g.Evidence[0].Shot = "../../other" },
		"reason":    func(g *StateGraph) { g.Evidence[0].Render = "impure: " + strings.Repeat("x", 201) },
		"injected":  func(g *StateGraph) { g.Evidence[0].Example.Selector = "bad\u202e" },
		"longhand":  func(g *StateGraph) { g.Evidence[0].Longhands["color"] = strings.Repeat("x", 1025) },
		"edges":     func(g *StateGraph) { g.Edges = []Edge{{0, 999}} },
		"counts":    func(g *StateGraph) { g.Skipped["01234567"].Planned++ },
		"records":   func(g *StateGraph) { g.Evidence = make([]Evidence, MaxEvidence+1) },
		"dimension": func(g *StateGraph) { g.Evidence[0] = graphEvidence("a=x", "a=y") },
		"subject":   func(g *StateGraph) { g.Evidence[0].Subject = Rect{X: 1, W: 3, H: 1} },
		"negative":  func(g *StateGraph) { g.Evidence[0].Subject = Rect{Y: -1, W: 2, H: 1} },
		"bounds":    func(g *StateGraph) { g.Evidence[0].PadRect.W = 1 << 30 },
	} {
		t.Run(name, func(t *testing.T) {
			g := NewStateGraph()
			g.Add(graphEvidence())
			corrupt(g)
			raw, err := json.Marshal(file{Version: schemaVersion, StateGraph: g})
			require.NoError(t, err)
			require.NoError(t, os.WriteFile(filepath.Join(Dir(dir), "library.json"), raw, 0600))
			_, err = Open(dir)
			require.Error(t, err)
		})
	}
}

func TestStates_RenderRecordBounds(t *testing.T) {
	g := NewStateGraph()
	good := graphEvidence("media.hover=hover")
	good.Env.Media = map[string]string{"hover": "hover"}
	g.Add(good)
	for _, bad := range []Evidence{
		graphEvidence("x=" + strings.Repeat("a", 201)),
		graphEvidence("media.condition." + strings.Repeat("x", 601) + "=on"),
		graphEvidence("bad\nname=on"),
		graphEvidence("a=bad\u202e"),
	} {
		g.Add(bad)
	}
	for k, v := range map[string]string{"unsafe\nname": "dark", "feature": "unsafe\u202e", "long": strings.Repeat("x", 201)} {
		bad := graphEvidence()
		bad.Env.Media = map[string]string{k: v}
		g.Add(bad)
	}
	require.Equal(t, []Evidence{good}, g.Evidence)
	require.Equal(t, &StateCounts{Planned: 8, RenderedPure: 1, NotRendered: map[string]int{"budget": 7}}, g.Skipped[good.Example.Family])
	require.NoError(t, g.validate(nil))
}

func TestStates_RenderShedGraphBeforePages(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	require.NoError(t, err)
	st.BeginCrawl([]string{"/"}, false)
	key, err := st.PutStateShot(renderPNG(t, 42))
	require.NoError(t, err)
	g := NewStateGraph()
	e := graphEvidence()
	e.Shot = key
	g.Add(e)
	g.SkipBudget(e.Example.Family, 3)
	require.NoError(t, st.SetStateGraph(g))
	st.data.Pages["/"] = &Page{Route: "/", Path: "/", Obs: PageObs{V: 1, URL: "/"}, States: &StatesPage{Version: StatesVersion}}
	raw, err := json.Marshal(st.data)
	require.NoError(t, err)
	st.data.Pages["/"].States.RuleKeys = []string{strings.Repeat("a", MaxFileBytes-len(raw)+1)}
	path := st.ShotPath(key)
	require.NoError(t, st.Save())
	require.NoFileExists(t, path)
	st, err = Open(dir)
	require.NoError(t, err)
	require.Nil(t, st.StateGraph())
	require.Len(t, st.Pages(), 1)
	require.Zero(t, st.data.Evicted)
	require.Equal(t, 4, st.data.Crawl.Skipped["state graph file budget"])
	require.Empty(t, st.Shots())
}

func TestStates_RenderProvenanceBounds(t *testing.T) {
	for _, at := range [][]string{{"@media (hover: hover)"}, make([]string, 65)} {
		r := StateRecord{StateWitness: StateWitness{Selector: ".btn", At: at, Media: []MediaCondition{{Query: "(pointer: fine)"}}}, Matched: 1}
		require.False(t, validRecord(&r, 1, 1, map[string]int{}))
	}
	// S1 retains long conditions by hash. Their shortened display text
	// cannot serve as proof in S2.
	long := StateRecord{StateWitness: StateWitness{Selector: ".btn", At: []string{"@media " + strings.Repeat("x", 201)}}, Matched: 1}
	require.True(t, validRecord(&long, 1, 1, map[string]int{}))
	require.True(t, long.AtTruncated)
	require.NotEmpty(t, long.AtHash)
	require.Len(t, long.At[0], 200)
	r := StateRecord{StateWitness: StateWitness{Selector: ".btn", At: []string{"@media (hover: hover)\n and (pointer: fine)"}}, Matched: 1}
	require.True(t, validRecord(&r, 1, 1, map[string]int{}))
	require.Equal(t, "@media (hover: hover) and (pointer: fine)", r.At[0])
}

func TestStates_RenderWitnessConfidenceBeforeMerge(t *testing.T) {
	st := stateStore(t)
	path := ContextPath{Combinator: "descendant", Path: ":scope *"}
	context := StateTemplate{ID: "ancestor(.group).pseudo.hover", Kind: "context", Anchor: "ancestor(.group)", Context: &path, Values: []string{"off", "on"}, Value: "on"}
	classes := map[string]int{"btn": 3}
	addStatePage(t, st, "/", stateRecordPage(3, classes,
		StateRecord{StateWitness: StateWitness{Selector: ".group:hover .btn"}, Matched: 3, Classes: []string{"btn"}, Carried: classes, Templates: []StateTemplate{context}},
		StateRecord{StateWitness: StateWitness{Rule: 1, Selector: ".group:hover button", Confidence: "high"}, Matched: 3, Templates: []StateTemplate{context}},
	))
	v := st.States().Families[0].Variants[0]
	require.Len(t, v.Dims, 1)
	require.Equal(t, "high", v.Dims[0].Confidence)
	got := map[string]string{}
	for _, w := range v.Witnesses {
		got[w.Selector] = w.Confidence
	}
	require.Equal(t, map[string]string{".group:hover .btn": "high", ".group:hover button": "low"}, got)
}

func TestStates_RenderRefusalEdgesAndProvenance(t *testing.T) {
	g := NewStateGraph()
	g.Add(graphEvidence())
	e := graphEvidence("x=1")
	e.Render = "not_rendered: clipped by frame"
	g.Add(e)
	require.Empty(t, g.Edges)
	g.Edges = []Edge{{0, 1}}
	require.Error(t, g.validate(nil))
	require.NoError(t, g.checkGraph(nil, true))
	require.Empty(t, g.Edges)
	e.Render = "pure"
	e.Witness = &MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".a>.b"}
	e.CanonicalWitness = &MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".a > .b"}
	e.MatchedRules = []MatchedRule{*e.CanonicalWitness}
	require.True(t, e.FitsStorage())
	e.CanonicalWitness.Index = 2
	require.False(t, e.FitsStorage())
}

func TestStates_RenderPublicationFailure(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	require.NoError(t, err)
	require.NoError(t, s.Save())
	key, err := s.PutStateShot(renderPNG(t, 1))
	require.NoError(t, err)
	path := s.ShotPath(key)
	g := NewStateGraph()
	g.Version = "invalid"
	require.Error(t, s.SetStateGraph(g))
	s.ReconcileShots()
	require.NoFileExists(t, path)
	require.Empty(t, s.Shots())
	reopened, err := Open(dir)
	require.NoError(t, err)
	require.Nil(t, reopened.StateGraph())
	require.Empty(t, reopened.Shots())
}

func TestStates_RenderSaveFailure(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	require.NoError(t, err)
	s.BeginCrawl([]string{"/"}, false)
	key, err := s.PutStateShot(renderPNG(t, 1))
	require.NoError(t, err)
	shot := s.ShotPath(key)
	g := NewStateGraph()
	e := graphEvidence()
	e.Shot = key
	g.Add(e)
	require.NoError(t, s.SetStateGraph(g))
	s.EndCrawl(Crawl{StatesRendered: true})
	// Make the final atomic rename fail after every PNG has been written.
	require.NoError(t, os.Mkdir(filepath.Join(Dir(dir), "library.json"), 0700))
	require.Error(t, s.Save())
	require.Nil(t, s.StateGraph())
	require.Empty(t, s.Shots())
	require.NoFileExists(t, shot)
	require.False(t, s.Summary().Crawl.StatesRendered)
	require.Equal(t, "state graph save failed", s.Summary().Crawl.StatesSkipped)
}

func TestStates_RenderVerdictInvariants(t *testing.T) {
	key := StateShotKey(renderPNG(t, 1))
	for _, change := range []func(*Evidence){
		func(e *Evidence) { e.Shot = key; e.Render = "not_rendered: not visible" },
		func(e *Evidence) { e.Diagnostics = []string{"impure: console error"} },
		func(e *Evidence) { e.Witness = nil },
		func(e *Evidence) { e.Render = "impure: page mutated"; e.Witness = nil },
		func(e *Evidence) { e.Render = "impure: page mutated"; e.MatchedRules = nil },
		func(e *Evidence) { e.Render = "impure: page mutated"; e.PadRect = Rect{} },
	} {
		e := graphEvidence("self.class.is-on=on")
		change(&e)
		require.False(t, e.FitsStorage(), "%+v", e)
		g := NewStateGraph()
		g.Evidence = []Evidence{e}
		counts := g.counts(e.Example.Family)
		counts.Planned = 1
		switch {
		case e.Render == "pure":
			counts.RenderedPure = 1
		case strings.HasPrefix(e.Render, "impure: "):
			counts.RenderedImpure = map[string]int{"page mutated": 1}
		default:
			counts.NotRendered = map[string]int{"not visible": 1}
		}
		require.Error(t, g.checkGraph(map[string]int{key: 100}, true))
		require.Error(t, g.validate(map[string]int{key: 100}))
	}
}

func TestStates_RenderFamilyEvidenceCap(t *testing.T) {
	g := NewStateGraph()
	e := graphEvidence()
	g.SkipBudget(e.Example.Family, 3)
	for range MaxFamilyEvidence + 1 {
		g.Add(e)
	}
	require.Len(t, g.Evidence, MaxFamilyEvidence)
	require.Equal(t, 4, g.Skipped[e.Example.Family].NotRendered["budget"])
	require.NoError(t, g.validate(nil))
	g.Evidence = append(g.Evidence, e)
	require.Error(t, g.checkGraph(nil, true))
}

func TestStates_RenderFailedReplacement(t *testing.T) {
	for _, noShots := range []bool{false, true} {
		dir := t.TempDir()
		st, err := Open(dir)
		require.NoError(t, err)
		stage := func(n byte) *StateGraph {
			g := NewStateGraph()
			e := graphEvidence()
			key, err := st.PutStateShot(renderPNG(t, n))
			require.NoError(t, err)
			e.Shot = key
			g.Add(e)
			require.NoError(t, st.SetStateGraph(g))
			return g
		}
		old := stage(1)
		require.NoError(t, st.Save())
		st, err = Open(dir)
		require.NoError(t, err)
		path := st.ShotPath(old.Evidence[0].Shot)
		st.BeginCrawl(nil, noShots)
		// The daemon checkpoints every five visits, before rendering.
		require.NoError(t, st.Checkpoint())
		checkpoint, err := Open(dir)
		require.NoError(t, err)
		require.Equal(t, old, checkpoint.StateGraph())
		require.FileExists(t, path)
		var staged string
		if !noShots {
			staged = st.ShotPath(stage(2).Evidence[0].Shot)
		}
		st.ReconcileShots()
		// Inject a JSON marshal failure after staging, without touching library.json.
		st.data.Crawl.StartedAt = st.data.Crawl.StartedAt.AddDate(10000, 0, 0)
		require.Error(t, st.Save())
		require.Equal(t, old, st.StateGraph())
		if staged != "" {
			require.NoFileExists(t, staged)
		}
		reopened, err := Open(dir)
		require.NoError(t, err)
		require.Equal(t, old, reopened.StateGraph())
		for _, e := range reopened.StateGraph().Evidence {
			data, err := os.ReadFile(reopened.ShotPath(e.Shot))
			require.NoError(t, err)
			require.Equal(t, e.Shot, StateShotKey(data))
		}
		st.BeginCrawl(nil, noShots)
		require.NoError(t, st.Save())
		require.NoFileExists(t, path)
	}
}

func TestStates_RenderUnmeasuredCounts(t *testing.T) {
	g := NewStateGraph()
	e := graphEvidence()
	e.Render = "impure: container resize"
	e.Longhands = nil
	e.PadRect = Rect{}
	g.Add(e)
	g.SkipInvalid(e.Example.Family, 2)
	c := g.Skipped[e.Example.Family]
	require.Empty(t, c.RenderedImpure)
	require.Equal(t, 1, c.UnmeasuredImpure["container resize"])
	require.Equal(t, 2, c.NotRendered["invalid witness"])
	require.NoError(t, g.validate(nil))
}

func TestStates_EdgesOnlyComparable(t *testing.T) {
	graph := NewStateGraph()
	graph.Add(graphEvidence())
	graph.Add(graphEvidence("a=on"))
	graph.Add(graphEvidence("b=on", "c=on"))
	for _, change := range []func(*Evidence){
		func(record *Evidence) { record.Example.Persona = "admin" },
		func(record *Evidence) { record.Example.Fixture = "other" },
		func(record *Evidence) { record.Env.Media = map[string]string{"forced-colors": "active"} },
		func(record *Evidence) { record.Env.Chrome = "next" },
	} {
		record := graphEvidence("b=on")
		change(&record)
		graph.Add(record)
	}
	require.Equal(t, []Edge{{From: 0, To: 1}}, graph.Edges)
}

func TestStates_PlannerPublication(t *testing.T) {
	g := NewStateGraph()
	base := graphEvidence()
	family := base.Example.Family
	g.Add(base)
	focus := graphEvidence("self.keyboard-focus=on")
	focus.Witness, focus.MatchedRules = nil, nil
	focus.Intent = "probe"
	focus.Longhands = nil
	focus.Render = "impure: container resize"
	g.Add(focus)
	g.Dimensions = map[string][]Dimension{family: {
		{ID: "self.keyboard-focus", Values: []string{"base", "on"}},
		{ID: "self.pseudo.hover", Values: []string{"base", "on"}},
	}}
	capture := CompleteCapture(Evidence{
		Example: base.Example, Origin: "captured", Render: "not_rendered: captured",
		Assignment: NewAssignment("self.pseudo.hover=on"), CapturedStyle: &Style{Color: "blue"},
	}, g.Dimensions[family])
	g.Add(capture)
	counts := g.Skipped[family]
	counts.StateCoverage = &StateCoverage{Examples: 1, Raw: "4", Infeasible: "0", NotPlanned: "2"}
	require.Equal(t, 1, counts.UnmeasuredImpure["container resize"])
	require.Equal(t, 1, counts.Captured)
	require.Empty(t, g.Edges)
	dir := t.TempDir()
	store, err := Open(dir)
	require.NoError(t, err)
	require.NoError(t, store.SetStateGraph(g))
	require.NoError(t, store.Save())
	reopened, err := Open(dir)
	require.NoError(t, err)
	require.Equal(t, g, reopened.StateGraph())

	// Both identities still balance, but the saved domain has only four cells.
	loaded := reopened.StateGraph()
	loaded.Skipped[family].Raw, loaded.Skipped[family].NotPlanned = "5", "3"
	require.Error(t, loaded.checkGraph(nil, true))
}

func TestStates_CaptureBudgetShared(t *testing.T) {
	g := NewStateGraph()
	e := graphEvidence()
	capture := CompleteCapture(Evidence{
		Example: e.Example, Origin: "captured", Render: "not_rendered: captured",
		Assignment: NewAssignment("self.pseudo.hover=on"), CapturedStyle: &Style{Color: "blue"},
	}, nil)
	for range MaxFamilyEvidence + 1 {
		g.Add(capture)
		g.Add(e)
	}
	counts := g.Skipped[e.Example.Family]
	require.Equal(t, MaxFamilyEvidence/2, counts.Captured)
	require.Equal(t, MaxFamilyEvidence/2, counts.RenderedPure)
	require.Equal(t, MaxFamilyEvidence/2+1, counts.NotRendered["budget"])
	require.Equal(t, MaxFamilyEvidence/2+1, counts.CapturesCut)
	require.NoError(t, g.validate(nil))
	g.Evidence = append(g.Evidence, capture)
	require.Error(t, g.checkGraph(nil, true))
	g = NewStateGraph()
	for i := range MaxEvidence {
		e.Example.Family = fmt.Sprintf("%08x", i/MaxFamilyEvidence)
		g.Add(e)
	}
	g.Add(capture)
	require.Len(t, g.Evidence, MaxEvidence)
	require.Equal(t, 1, g.Skipped[capture.Example.Family].CapturesCut)
	require.NoError(t, g.validate(nil))
	g.Evidence = append(g.Evidence, capture)
	require.Error(t, g.checkGraph(nil, true))
}

func TestStates_PlannerPseudoImplications(t *testing.T) {
	for _, tc := range []struct{ on, off string }{
		{"self.keyboard-focus", "self.pseudo.focus-within"},
		{"self.pseudo.focus", "self.pseudo.focus-within"},
		{"self.pseudo.user-valid", "self.pseudo.valid"},
		{"ancestor(.group).pseudo.user-invalid", "ancestor(.group).pseudo.invalid"},
	} {
		a, b := StateAssignment{tc.on, "on"}, StateAssignment{tc.off, "off"}
		require.True(t, StateConflict(a, b))
		require.True(t, StateConflict(b, a))
		require.False(t, StateConflict(a, StateAssignment{"sibling(.peer, adjacent).pseudo.focus-within", "off"}))
	}
}

func TestStates_SaveRollbackCaps(t *testing.T) {
	for _, size := range []int{100, MaxShotBytes} {
		dir := t.TempDir()
		s, err := Open(dir)
		require.NoError(t, err)
		key, err := s.PutStateShot(renderPNG(t, 1))
		require.NoError(t, err)
		g := NewStateGraph()
		e := graphEvidence()
		e.Shot = key
		g.Add(e)
		require.NoError(t, s.SetStateGraph(g))
		require.NoError(t, s.Save())
		s.BeginCrawl([]string{"/"}, false)
		// Populate the live inventory at each limit without allocating
		// 48 MiB of component PNGs. gcShotsLocked retains page owners.
		n := min(MaxShots, MaxShotsTotal/size)
		for i := range n {
			fp := fmt.Sprintf("%08x", i)
			route := fmt.Sprintf("/p%d", i/MaxComponents)
			if s.data.Pages[route] == nil {
				s.data.Pages[route] = &Page{}
			}
			page := s.data.Pages[route]
			page.Obs.Components = append(page.Obs.Components, PageComponent{FP: fp})
			s.data.Shots[fp] = size
		}
		path := filepath.Join(Dir(dir), "library.json")
		require.NoError(t, os.Remove(path))
		require.NoError(t, os.Mkdir(path, 0700))
		require.Error(t, s.Save())
		require.Len(t, s.data.Shots, n)
		require.Equal(t, key, s.StateGraph().Evidence[0].Shot)
		require.Positive(t, s.data.Shots[key])
		require.FileExists(t, s.ShotPath(key))
		total := 0
		for _, bytes := range s.data.Shots {
			total += bytes
		}
		require.LessOrEqual(t, total, MaxShotsTotal)
	}
}

func TestStates_FileBudgetShedsGraph(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	require.NoError(t, err)
	g := NewStateGraph()
	g.Add(graphEvidence())
	require.NoError(t, s.SetStateGraph(g))
	s.EndCrawl(Crawl{StatesRendered: true, Notes: []string{strings.Repeat("x", MaxFileBytes-500)}})
	require.NoError(t, s.Save())
	saved, err := Open(dir)
	require.NoError(t, err)
	require.Nil(t, saved.StateGraph())
	require.False(t, saved.data.Crawl.StatesRendered)
	require.Equal(t, "state graph file budget", saved.data.Crawl.StatesSkipped)
	require.Equal(t, 1, saved.data.Crawl.Skipped["state graph file budget"])
}

func TestStates_RenderStoredWitnessProof(t *testing.T) {
	for _, change := range []func(*Evidence){
		func(e *Evidence) {
			e.Witness.RuleKey = ""
			e.CanonicalWitness.RuleKey = ""
			e.MatchedRules[0].RuleKey = ""
		},
		func(e *Evidence) {
			e.Witness.Source = ""
			e.CanonicalWitness.Source = ""
			e.MatchedRules[0].Source = ""
		},
		func(e *Evidence) { e.Witness.Selector = ".different" },
		func(e *Evidence) { e.Witness.Selector = ".a.b" },
		func(e *Evidence) { e.Witness.At = []string{"@media print"} },
		func(e *Evidence) { e.MatchedRules[0].Source = "sheet.7" },
		func(e *Evidence) { e.MatchedRules = append(e.MatchedRules, MatchedRule{Selector: ".x"}) },
	} {
		e := graphEvidence("x=1")
		e.Witness.At = []string{"@media screen"}
		e.Witness.Selector = ".a .b"
		c := *e.Witness
		e.CanonicalWitness = &c
		e.MatchedRules = []MatchedRule{c}
		require.True(t, e.FitsStorage())
		change(&e)
		require.False(t, e.FitsStorage())
	}
	require.False(t, sameWitnessText(`.foo\+ .btn`, `.foo\+.btn`))
	require.False(t, sameWitnessText(`[data-x="a > b"]`, `[data-x="a>b"]`))
}

// Pixels from a neighbouring button's rounded corner at a fractional position:
// the same page, rasterized twice, differs by up to 36 levels on the edge.
func TestStates_SurroundingsIgnoreAntialiasing(t *testing.T) {
	shot := func(pixels ...color.NRGBA) []byte {
		m := image.NewNRGBA(image.Rect(0, 0, len(pixels)*PreviewScale, 3*PreviewScale))
		for j := range 3 * PreviewScale {
			for i, p := range pixels {
				for dx := range PreviewScale {
					m.SetNRGBA(i*PreviewScale+dx, j, p)
				}
			}
		}
		var b bytes.Buffer
		require.NoError(t, png.Encode(&b, m))
		return b.Bytes()
	}
	red, white := color.NRGBA{180, 35, 24, 255}, color.NRGBA{255, 255, 255, 255}
	edge := func(r, g, b uint8) color.NRGBA { return color.NRGBA{r, g, b, 255} }
	base := shot(red, red, edge(220, 151, 146), white, white, white)
	for name, tc := range map[string]struct {
		state []byte
		want  bool
	}{
		"same":              {base, false},
		"edge resampled":    {shot(red, red, edge(210, 123, 117), white, white, white), false},
		"edge moved":        {shot(red, red, red, edge(220, 151, 146), white, white), true},
		"edge recoloured":   {shot(red, red, edge(160, 180, 170), white, white, white), true},
		"faint flat tint":   {shot(red, red, edge(220, 151, 146), white, edge(240, 240, 240), white), true},
		"neighbour repaint": {shot(edge(200, 35, 24), edge(200, 35, 24), edge(220, 151, 146), white, white, white), true},
	} {
		t.Run(name, func(t *testing.T) {
			r := Rect{W: 6, H: 3}
			got, err := SurroundingsChanged(base, tc.state, r, r)
			require.NoError(t, err)
			require.Equal(t, tc.want, got)
			// A focus indicator is judged without the allowance.
			focus, err := FocusPaintChanged(base, tc.state, r, r)
			require.NoError(t, err)
			require.Equal(t, name != "same", focus)
		})
	}
	// Text antialiasing one pixel outside the subject's box stays on screen
	// after the subject is hidden. One pixel further out it is a change.
	flat, spill := shot(white, white, white, white, white, white), shot(white, white, edge(255, 243, 243), white, white, white)
	r := Rect{X: 40, Y: 7, W: 6, H: 3}
	for x, want := range map[int]bool{43: false, 44: true, 42: true} {
		got, err := SurroundingsChanged(spill, flat, r, r, Rect{X: x, Y: 7, W: 2, H: 3})
		require.NoError(t, err)
		require.Equal(t, want, got, x)
	}
}

func TestStates_PreviewScale2x(t *testing.T) {
	const scale = PreviewScale
	encode := func(m *image.NRGBA) []byte {
		var b bytes.Buffer
		require.NoError(t, png.Encode(&b, m))
		return b.Bytes()
	}

	t.Run("SubjectPaintChanged", func(t *testing.T) {
		clip := Rect{W: 6, H: 4}
		subject := Rect{X: 2, Y: 1, W: 3, H: 2} // physical X [4,10), Y [2,6)
		blank := image.NewNRGBA(image.Rect(0, 0, clip.W*scale, clip.H*scale))
		hidden := encode(blank)

		// Paint only in the bottom-right physical pixel of the scaled subject
		// box (outside the unscaled subject coordinates [2,5)x[1,3)).
		inside := image.NewNRGBA(image.Rect(0, 0, clip.W*scale, clip.H*scale))
		inside.SetNRGBA((subject.X+subject.W)*scale-1, (subject.Y+subject.H)*scale-1, color.NRGBA{R: 255, A: 255})
		got, err := SubjectPaintChanged(encode(inside), hidden, clip, subject)
		require.NoError(t, err)
		require.True(t, got)

		// Paint just outside the left edge of the scaled subject box.
		outside := image.NewNRGBA(image.Rect(0, 0, clip.W*scale, clip.H*scale))
		outside.SetNRGBA(subject.X*scale-1, (subject.Y+subject.H)*scale-1, color.NRGBA{R: 255, A: 255})
		got, err = SubjectPaintChanged(encode(outside), hidden, clip, subject)
		require.NoError(t, err)
		require.False(t, got)
	})

	t.Run("FocusPaintChanged shift", func(t *testing.T) {
		shot := func(cssSize, px, py int) []byte {
			m := image.NewNRGBA(image.Rect(0, 0, cssSize*scale, cssSize*scale))
			m.SetNRGBA(px, py, color.NRGBA{255, 255, 255, 255})
			return encode(m)
		}
		a, b := Rect{X: 1, Y: 1, W: 3, H: 3}, Rect{W: 5, H: 5}
		// Document CSS (2,2) -> local physical (2,2) in a and (4,4) in b.
		changed, err := FocusPaintChanged(shot(3, 1*scale, 1*scale), shot(5, 2*scale, 2*scale), a, b)
		require.NoError(t, err)
		require.False(t, changed)
		// Physical (3,3) in b would wrongly match under an unscaled shift (1,1).
		changed, err = FocusPaintChanged(shot(3, 1*scale, 1*scale), shot(5, 1*scale+1, 1*scale+1), a, b)
		require.NoError(t, err)
		require.True(t, changed)
	})

	t.Run("SurroundingsChanged radius and spill ring", func(t *testing.T) {
		// Each CSS pixel occupies a scale x scale physical block.
		shot := func(pixels ...color.NRGBA) []byte {
			m := image.NewNRGBA(image.Rect(0, 0, len(pixels)*scale, 3*scale))
			for j := range 3 * scale {
				for i, p := range pixels {
					for dx := range scale {
						m.SetNRGBA(i*scale+dx, j, p)
					}
				}
			}
			return encode(m)
		}
		red, white := color.NRGBA{180, 35, 24, 255}, color.NRGBA{255, 255, 255, 255}
		edge := func(r, g, b uint8) color.NRGBA { return color.NRGBA{r, g, b, 255} }
		base := shot(red, red, edge(220, 151, 146), white, white, white)
		r := Rect{W: 6, H: 3}
		// Resampled edge spans two physical columns (4 and 5): col 4 is two
		// physical pixels from white (col 6), so unscaled +/-1 misses white.
		got, err := SurroundingsChanged(base, shot(red, red, edge(210, 123, 117), white, white, white), r, r)
		require.NoError(t, err)
		require.False(t, got)
		// Faint tint in flat white area is still caught.
		got, err = SurroundingsChanged(base, shot(red, red, edge(220, 151, 146), white, edge(240, 240, 240), white), r, r)
		require.NoError(t, err)
		require.True(t, got)
		// 1-CSS-px subpixel text spill occupies physical cols 4..5, 1 CSS px
		// left of subject at X=43 (phys [6,10)). Unscaled Inset(-1) misses col 4.
		flat, spill := shot(white, white, white, white, white, white), shot(white, white, edge(255, 243, 243), white, white, white)
		sr := Rect{X: 40, Y: 7, W: 6, H: 3}
		for x, want := range map[int]bool{43: false, 44: true, 42: true} {
			got, err := SurroundingsChanged(spill, flat, sr, sr, Rect{X: x, Y: 7, W: 2, H: 3})
			require.NoError(t, err)
			require.Equal(t, want, got, x)
		}
	})

	t.Run("decode pixel budget scales with area", func(t *testing.T) {
		// 4096 x 1025 = 4,198,400 physical px > MaxStatePixels (4,194,304)
		// but within MaxStatePixels * scale * scale (16,777,216).
		big := encode(image.NewNRGBA(image.Rect(0, 0, 4096, 1025)))
		diff, err := PixelsDiffer(big, bytes.Clone(big), 0)
		require.NoError(t, err)
		require.False(t, diff)

		// Exceeds MaxStatePixels * scale * scale (4097 x 4097 = 16,785,409).
		// Craft a minimal valid PNG IHDR so decodeStatePNG fails at DecodeConfig.
		over := make([]byte, len(big))
		copy(over, big)
		// PNG IHDR width is bytes [16:20], height is [20:24].
		over[16], over[17], over[18], over[19] = 0, 0, 0x10, 0x01 // 4097
		over[20], over[21], over[22], over[23] = 0, 0, 0x10, 0x01 // 4097
		_, err = PixelsDiffer(over, bytes.Clone(over), 0)
		require.Error(t, err)
	})
}

// publishedStore is a store on disk with a published graph and its screenshot.
func publishedStore(t *testing.T, change func(*StateGraph)) (dir string, s *Store, g *StateGraph, shot string) {
	t.Helper()
	dir = t.TempDir()
	s, err := Open(dir)
	require.NoError(t, err)
	key, err := s.PutStateShot(renderPNG(t, 7))
	require.NoError(t, err)
	g = NewStateGraph()
	e := graphEvidence()
	e.Shot = key
	g.Add(e)
	g.Report(e.Example.Family, g.Evidence, Finding{Kind: "no_match", Rule: ".btn:hover", Message: "hover", Contract: "test", Evidence: []int{0}})
	if change != nil {
		change(g)
	}
	require.NoError(t, s.SetStateGraph(g))
	require.NoError(t, s.Save())
	return dir, s, g, s.ShotPath(key)
}

func TestStates_EndCrawlKeepsAnEarlierGraph(t *testing.T) {
	family := graphEvidence().Example.Family
	done := Crawl{Stopped: "done", Start: []string{"/"}, StatesSkipped: NoEligibleStates}
	for _, tc := range []struct {
		name    string
		start   string
		noShots bool
		end     Crawl
		kept    bool
	}{
		{name: "stopped", start: "/", end: Crawl{Stopped: "canceled", StatesSkipped: "crawl interrupted"}, kept: true},
		{name: "states off", start: "/", end: Crawl{Stopped: "done", StatesSkipped: "disabled"}, kept: true},
		{name: "stopped, no screenshots", start: "/", noShots: true, end: Crawl{Stopped: "canceled", StatesSkipped: "crawl interrupted"}, kept: true},
		{name: "nothing left to render", start: "/", end: done},
		{name: "nothing on one page", start: "/a", end: Crawl{Stopped: "done", StatesSkipped: NoEligibleStates}, kept: true},
		{name: "a page failed", start: "/", end: Crawl{Stopped: "done", Failed: 1, StatesSkipped: NoEligibleStates}, kept: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, s, g, shot := publishedStore(t, nil)
			s.BeginCrawl([]string{tc.start}, tc.noShots)
			s.EndCrawl(tc.end)
			require.NoError(t, s.Save())
			back, err := Open(dir)
			require.NoError(t, err)
			require.Equal(t, tc.kept, back.data.Crawl.StatesKept)
			if !tc.kept {
				require.Nil(t, back.StateGraph(), "findings of components that are gone")
				require.NoFileExists(t, shot)
				return
			}
			require.NotNil(t, back.StateGraph())
			require.Equal(t, g.ID, back.StateGraph().ID)
			require.Len(t, back.StateGraph().Findings[family], 1)
			if tc.noShots {
				require.Empty(t, back.StateGraph().Evidence[0].Shot)
				require.NoFileExists(t, shot)
				require.NotEmpty(t, g.Evidence[0].Shot, "a published graph is read-only")
			} else {
				require.FileExists(t, shot)
			}
			doc := string(DesignMD(back.Summary(), "Demo"))
			require.Contains(t, doc, "States rendered "+g.RenderedAt.UTC().Format(time.RFC3339))
			require.Contains(t, doc, "The state results shown are from an earlier crawl.")
		})
	}
}

// An earlier graph that no longer fits does not fail the save, and is not said
// to be there.
func TestStates_AKeptGraphThatNoLongerFits(t *testing.T) {
	for name, recheck := range map[string]bool{"crawled": false, "rechecked": true} {
		t.Run(name, func(t *testing.T) {
			dir, s, _, shot := publishedStore(t, nil)
			if recheck {
				// As a recheck leaves it, in memory only: the save under test is next.
				c := *s.published
				c.Recheck = &Recheck{}
				s.published = &c
			}
			s.BeginCrawl([]string{"/"}, false)
			s.EndCrawl(Crawl{Stopped: "canceled", StatesSkipped: "crawl interrupted", Notes: []string{strings.Repeat("x", MaxFileBytes-500)}})
			require.NoError(t, s.Save())
			back, err := Open(dir)
			require.NoError(t, err)
			require.Nil(t, back.StateGraph())
			require.False(t, back.data.Crawl.StatesKept)
			require.Contains(t, back.data.Crawl.StateMessage(), "state graph file budget")
			require.NotContains(t, back.data.Crawl.StateMessage(), "earlier crawl")
			require.NoFileExists(t, shot)
		})
	}
}
