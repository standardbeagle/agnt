package designlib

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const (
	famA = "aaaa0001"
	famB = "bbbb0001"
	famC = "cccc0001"
)

// familyRecords is one family's base and states; the first state is the
// one whose contrast a fix changes.
func familyRecords(family string, n int, fg string) []Evidence {
	var out []Evidence
	for i := range n {
		var e Evidence
		if i == 0 {
			e = graphEvidence()
		} else {
			e = graphEvidence(fmt.Sprintf("self.attr.n==%d", i))
			e.Intent, e.Witness, e.MatchedRules = "probe", nil, nil
		}
		e.Example.Family, e.Example.BaseFP = family, family
		e.Measurement = &StateMeasurement{Width: 80, Height: 32}
		color := "#000000"
		if i == 1 {
			color = fg
		}
		e.Measurement.SetContrast(color, "#ffffff", 14, 600)
		out = append(out, e)
	}
	return out
}

type familySpec struct {
	family  string
	states  int
	fg      string
	finding bool
}

func specGraph(specs ...familySpec) *StateGraph {
	g := NewStateGraph()
	for _, s := range specs {
		for _, e := range familyRecords(s.family, s.states, s.fg) {
			g.Add(e)
		}
		if s.finding {
			rows, _ := g.FamilyEvidence(s.family)
			g.Report(s.family, rows, Finding{Kind: "contrast", Message: "low contrast", Contract: "contrast", Evidence: []int{0, 1}})
		}
	}
	return g
}

func componentPage(route string, comps ...PageComponent) Page {
	obs := PageObs{V: 1, URL: route, Title: "Shop", Components: comps, Tokens: map[string]map[string]TokenUse{"color_text": {"#111111": {N: 2}}}}
	if err := obs.Validate(); err != nil {
		panic(err)
	}
	return Page{Route: route, Path: route, VisitedAt: time.Now(), Obs: obs}
}

func comp(family, fp string) PageComponent {
	return PageComponent{FP: fp, Family: family, Kind: "button", Name: "button", N: 1, Sel: "#" + fp}
}

// libraryStore holds families A, B and C on three routes, each with a
// contrast finding, published by a whole crawl.
func libraryStore(t *testing.T) (*Store, *StateGraph) {
	t.Helper()
	st, err := Open(t.TempDir())
	require.NoError(t, err)
	for _, p := range []Page{
		componentPage("/", comp(famA, "aaaa1111"), comp(famB, "bbbb1111")),
		componentPage("/b", comp(famB, "bbbb2222")),
		componentPage("/c", comp(famC, "cccc1111")),
	} {
		st.Add(p.Obs, p.VisitedAt)
	}
	old := specGraph(familySpec{famA, 3, "#b8c2d0", true}, familySpec{famB, 3, "#b8c2d0", true}, familySpec{famC, 2, "#b8c2d0", true})
	require.NoError(t, st.SetStateGraph(old))
	return st, st.StateGraph()
}

func TestComponent_MergeKeepsOtherFamilies(t *testing.T) {
	st, old := libraryStore(t)
	require.False(t, old.RenderedAt.IsZero(), "a whole crawl's publication sets RenderedAt")
	fresh := specGraph(familySpec{famB, 4, "#3730a3", false})
	at := time.Now()
	pages := []Page{componentPage("/", comp(famB, "bbbb3333"), comp(famA, "aaaa9999"))}
	require.NoError(t, st.ApplyComponent(old, fresh, famB, pages, Refresh{At: at, Name: "button", Routes: 1, Seconds: 3}))

	next := st.StateGraph()
	require.NotSame(t, old, next)
	require.Equal(t, old.ID, next.PreviousID)
	require.NotEqual(t, old.ID, next.ID)
	require.Equal(t, old.RenderedAt, next.RenderedAt)
	for _, family := range []string{famA, famC} {
		before, beforeEdges := old.FamilyEvidence(family)
		after, afterEdges := next.FamilyEvidence(family)
		require.Equal(t, before, after, family)
		require.Equal(t, beforeEdges, afterEdges, family)
		require.Equal(t, old.Findings[family], next.Findings[family], family)
		require.Equal(t, old.Skipped[family], next.Skipped[family], family)
		at, single := next.FamilyAge(family, nil)
		require.False(t, single)
		require.Equal(t, old.RenderedAt, at)
	}
	records, _ := next.FamilyEvidence(famB)
	require.Len(t, records, 4)
	require.Equal(t, derivedEdges(next.Evidence), next.Edges, "edges are derived again over the new order")
	require.Empty(t, next.Findings[famB], "the fix removed button's finding")
	require.Len(t, next.Reviews[famB], 1)
	require.Equal(t, "resolved", next.Reviews[famB][0].Status)
	require.Equal(t, old.Findings[famB][0].ID, next.Reviews[famB][0].ID)

	r := next.Refreshed[famB]
	require.Equal(t, 2, r.RoutesWithComponent, "/ and /b hold button")
	require.Equal(t, 4, r.States)
	when, single := next.FamilyAge(famB, nil)
	require.True(t, single)
	require.True(t, at.Equal(when))

	// Only button's entries on / changed; A on / and every other route stay.
	stored := map[string]Page{}
	for _, p := range st.Pages() {
		stored[p.Route] = p
	}
	require.ElementsMatch(t, []string{"aaaa1111", "bbbb3333"}, fps(stored["/"].Obs.Components))
	require.Equal(t, []string{"bbbb2222"}, fps(stored["/b"].Obs.Components))
	require.Empty(t, stored["/"].Only)

	// The next whole crawl starts a new graph: nothing is refreshed.
	require.NoError(t, st.Save())
	reopened, err := Open(filepath.Dir(filepath.Dir(st.dir)))
	require.NoError(t, err)
	require.Equal(t, next.ID, reopened.StateGraph().ID)
	require.Equal(t, next.Refreshed[famB].Routes, reopened.StateGraph().Refreshed[famB].Routes)

	require.ErrorContains(t, st.ApplyComponent(old, specGraph(familySpec{famB, 2, "#000000", false}), famB, pages, Refresh{At: at}),
		"library changed during the component crawl, run it again")
	require.Same(t, next, st.StateGraph(), "a refused merge changes nothing")
}

func fps(comps []PageComponent) []string {
	var out []string
	for _, c := range comps {
		out = append(out, c.FP)
	}
	return out
}

func TestComponent_FindingsCompareWithTheFamilyOnly(t *testing.T) {
	st, old := libraryStore(t)
	fresh := specGraph(familySpec{famB, 3, "#b8c2d0", true})
	require.NoError(t, st.ApplyComponent(old, fresh, famB, nil, Refresh{At: time.Now()}))
	next := st.StateGraph()
	require.Equal(t, "persistent", next.Findings[famB][0].Status)
	require.Equal(t, old.Findings[famB][0].ID, next.Findings[famB][0].ID)
	require.Empty(t, next.Findings[famA][0].Status, "a family the crawl did not touch keeps its status")

	// A family new to the graph reads as newly checked, as in a whole crawl.
	const famD = "dddd0001"
	require.NoError(t, st.ApplyComponent(next, specGraph(familySpec{famD, 2, "#b8c2d0", true}), famD, nil, Refresh{At: time.Now()}))
	require.Equal(t, "newly_checked", st.StateGraph().Findings[famD][0].Status)
}

func TestComponent_RefusesAnotherFamily(t *testing.T) {
	st, old := libraryStore(t)
	fresh := specGraph(familySpec{famB, 2, "#000000", false}, familySpec{famC, 2, "#000000", false})
	require.ErrorContains(t, st.ApplyComponent(old, fresh, famB, nil, Refresh{At: time.Now()}), "another family")
	require.Same(t, old, st.StateGraph())
}

func TestComponent_KeepsOtherRechecksOnly(t *testing.T) {
	st, old := libraryStore(t)
	require.NoError(t, st.ApplyRecheck(old, specGraph(familySpec{famA, 3, "#3730a3", false}), old.Findings[famA][0].ID, 1))
	afterRecheck := st.StateGraph()
	require.NotNil(t, afterRecheck.Recheck)
	require.NoError(t, st.ApplyComponent(afterRecheck, specGraph(familySpec{famB, 2, "#000000", false}), famB, nil, Refresh{At: time.Now()}))
	require.Same(t, afterRecheck.Recheck, st.StateGraph().Recheck, "the recheck was about A")
	again := st.StateGraph()
	require.NoError(t, st.ApplyComponent(again, specGraph(familySpec{famA, 3, "#3730a3", false}), famA, nil, Refresh{At: time.Now()}))
	require.Nil(t, st.StateGraph().Recheck, "a crawl of A replaces A's recheck")
}

// Recheck works on both a refreshed and an untouched family afterwards.
func TestComponent_RecheckAfterMerge(t *testing.T) {
	st, old := libraryStore(t)
	require.NoError(t, st.ApplyComponent(old, specGraph(familySpec{famB, 3, "#b8c2d0", true}), famB, nil, Refresh{At: time.Now(), Routes: 1}))
	merged := st.StateGraph()
	require.NoError(t, st.ApplyRecheck(merged, specGraph(familySpec{famB, 3, "#3730a3", false}), merged.Findings[famB][0].ID, 1))
	g := st.StateGraph()
	require.Equal(t, "resolved", g.Recheck.Status)
	require.Contains(t, g.Refreshed, famB, "a recheck keeps the family's age")
	require.NoError(t, st.ApplyRecheck(g, specGraph(familySpec{famC, 2, "#3730a3", false}), g.Findings[famC][0].ID, 1))
	require.Equal(t, "resolved", st.StateGraph().Recheck.Status)
}

func TestComponent_BudgetBesideOtherFamilies(t *testing.T) {
	st, err := Open(t.TempDir())
	require.NoError(t, err)
	var specs []familySpec
	for i := range 10 {
		specs = append(specs, familySpec{fmt.Sprintf("%08x", i+1), 59, "#000000", false})
	}
	old := specGraph(specs...)
	require.Len(t, old.Evidence, 590)
	require.NoError(t, st.SetStateGraph(old))
	old = st.StateGraph()
	const family = "ffff0001"
	require.Equal(t, 10, ComponentBudget(old, family))
	require.Equal(t, 69, ComponentBudget(old, specs[0].family), "a family's own records are its to replace")

	over := specGraph(familySpec{family, 11, "#000000", false})
	require.ErrorContains(t, st.ApplyComponent(old, over, family, nil, Refresh{At: time.Now()}), "do not fit")
	require.Same(t, old, st.StateGraph())

	fresh := specGraph(familySpec{family, 10, "#000000", false})
	for _, pair := range []string{"self.pseudo.hover=on", "self.pseudo.focus=on", "self.pseudo.active=on"} {
		c := Evidence{Example: fresh.Evidence[0].Example, Origin: "captured", Reachable: "captured", Render: "not_rendered: captured",
			CapturedStyle: &Style{Color: "#000000"}, Assignment: NewAssignment(pair)}
		c.Key = c.Assignment.LogicalKey()
		fresh.Add(c)
	}
	require.Equal(t, 3, fresh.Skipped[family].Captured)
	require.NoError(t, st.ApplyComponent(old, fresh, family, nil, Refresh{At: time.Now()}))
	next := st.StateGraph()
	require.Len(t, next.Evidence, MaxEvidence)
	require.Equal(t, 3, next.Skipped[family].CapturesCut, "captures beyond the library budget are counted as cut")
	require.Zero(t, next.Skipped[family].Captured)
}

func TestComponent_RuleKeysRemap(t *testing.T) {
	record := func(rule int) StateRecord {
		return StateRecord{StateWitness: StateWitness{Rule: rule, Selector: ".x:hover"}, Matched: 1}
	}
	stored := &StatesPage{Version: StatesVersion, RuleKeys: []string{"k1", "k2"}, Variants: []VariantStates{
		{Family: famA, FP: "aaaa1111", Examples: 1, Records: []StateRecord{record(1)}},
		{Family: famB, FP: "bbbb1111", Examples: 1, Records: []StateRecord{record(0)}},
	}}
	fresh := &StatesPage{Version: StatesVersion, RuleKeys: []string{"k3", "k2"}, Variants: []VariantStates{
		{Family: famA, FP: "aaaa9999", Examples: 1, Records: []StateRecord{record(0)}},
		{Family: famB, FP: "bbbb3333", Examples: 1, Records: []StateRecord{record(0), record(1)}},
	}}
	merged, err := mergeFamilyStates(stored, fresh, famB)
	require.NoError(t, err)
	require.Equal(t, []string{"k1", "k2", "k3"}, merged.RuleKeys)
	require.Len(t, merged.Variants, 2)
	require.Equal(t, stored.Variants[0], merged.Variants[0], "A's reading stays as stored")
	require.Equal(t, "bbbb3333", merged.Variants[1].FP)
	require.Equal(t, []int{2, 1}, []int{merged.Variants[1].Records[0].Rule, merged.Variants[1].Records[1].Rule})
	require.Equal(t, []string{"k1", "k2"}, stored.RuleKeys, "the stored page is not modified in place")

	full := &StatesPage{Version: StatesVersion, RuleKeys: make([]string, MaxStateRules)}
	for i := range full.RuleKeys {
		full.RuleKeys[i] = fmt.Sprintf("r%d", i)
	}
	_, err = mergeFamilyStates(full, fresh, famB)
	require.ErrorContains(t, err, "rule table is full")
}

func TestComponent_NewRouteIsReadForOneComponentOnly(t *testing.T) {
	st, old := libraryStore(t)
	before := st.Summary()
	require.NotContains(t, strings.Join(before.Gaps, "\n"), "one component only")
	page := componentPage("/story", comp(famB, "bbbb4444"), comp(famC, "cccc4444"))
	require.NoError(t, st.ApplyComponent(old, specGraph(familySpec{famB, 2, "#000000", false}), famB, []Page{page}, Refresh{At: time.Now(), Routes: 1}))
	var story Page
	for _, p := range st.Pages() {
		if p.Route == "/story" {
			story = p
		}
	}
	require.Equal(t, famB, story.Only)
	require.Equal(t, []string{"bbbb4444"}, fps(story.Obs.Components), "only the crawled component is added")
	require.Empty(t, story.Obs.Tokens["color_text"], "a page read for one component adds no tokens")
	sum := st.Summary()
	require.False(t, sum.Complete)
	require.Contains(t, strings.Join(sum.Gaps, "\n"), "1 page was read for one component only")
	require.Equal(t, 3, st.StateGraph().Refreshed[famB].RoutesWithComponent)
}

func TestComponent_ReplaceKeepsOneComponent(t *testing.T) {
	st, old := libraryStore(t)
	page := componentPage("/only", comp(famB, "bbbb5555"), comp(famA, "aaaa5555"))
	require.NoError(t, st.ReplaceComponent(old, specGraph(familySpec{famB, 2, "#000000", false}), famB, []Page{page}, Refresh{At: time.Now(), Routes: 1}))
	g := st.StateGraph()
	require.Equal(t, []string{famB}, slices.Collect(maps.Keys(g.Skipped)))
	pages := st.Pages()
	require.Len(t, pages, 1)
	require.Equal(t, "/only", pages[0].Route)
	require.Equal(t, []string{"bbbb5555"}, fps(pages[0].Obs.Components))
}

func TestComponent_NeedsFullCrawl(t *testing.T) {
	st, old := libraryStore(t)
	require.NoError(t, st.ApplyComponent(old, specGraph(familySpec{famB, 2, "#000000", false}), famB, nil, Refresh{At: time.Now(), Name: "button", Routes: 1}))
	g := st.StateGraph()
	require.Equal(t, "This crawl read 1 of the 2 pages that show button. Run a full crawl to look for a match on the others.", g.NeedsFullCrawl(famB, Finding{Kind: "no_match"}))
	require.Equal(t, "System values come from the full crawl of "+g.RenderedAt.UTC().Format(time.RFC3339)+". Run a full crawl to compare again.", g.NeedsFullCrawl(famB, Finding{Kind: "off_system"}))
	require.Empty(t, g.NeedsFullCrawl(famB, Finding{Kind: "contrast"}))
	require.Empty(t, g.NeedsFullCrawl(famA, Finding{Kind: "no_match"}), "only for refreshed families")

	r := g.Refreshed[famB]
	r.Routes = r.RoutesWithComponent
	g2 := *g
	g2.Refreshed = map[string]Refresh{famB: r}
	require.Empty(t, g2.NeedsFullCrawl(famB, Finding{Kind: "no_match"}), "every page that shows it was read")
}

func TestComponent_WholeCrawlStartsUnrefreshed(t *testing.T) {
	st, old := libraryStore(t)
	require.NoError(t, st.ApplyComponent(old, specGraph(familySpec{famB, 2, "#000000", false}), famB, nil, Refresh{At: time.Now()}))
	require.NotEmpty(t, st.StateGraph().Refreshed)
	st.BeginCrawl([]string{"/"}, false)
	require.NoError(t, st.SetStateGraph(specGraph(familySpec{famA, 2, "#000000", false})))
	require.Empty(t, st.StateGraph().Refreshed)
	require.False(t, st.StateGraph().RenderedAt.IsZero())
}

// A library written before the component crawl loads; its families take
// their age from the crawl's end.
func TestComponent_OldLibraryLoads(t *testing.T) {
	dir := t.TempDir()
	ended := time.Date(2026, 12, 20, 9, 10, 0, 0, time.UTC)
	g := specGraph(familySpec{famA, 2, "#b8c2d0", true})
	raw, err := json.Marshal(file{Version: schemaVersion, StateGraph: g, Pages: map[string]*Page{}, Shots: map[string]int{}, Crawl: &Crawl{EndedAt: ended, Stopped: "done"}})
	require.NoError(t, err)
	require.NotContains(t, string(raw), "rendered_at")
	require.NotContains(t, string(raw), "refreshed")
	require.NoError(t, os.MkdirAll(Dir(dir), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(Dir(dir), "library.json"), raw, 0o600))
	st, err := Open(dir)
	require.NoError(t, err)
	at, single := st.StateGraph().FamilyAge(famA, st.Summary().Crawl)
	require.False(t, single)
	require.Equal(t, ended, at)
}

func TestComponent_RefreshedIsValidated(t *testing.T) {
	g := specGraph(familySpec{famA, 2, "#000000", false})
	g.Refreshed = map[string]Refresh{famC: {At: time.Now()}}
	require.Error(t, g.validate(nil), "an unknown family")
	g.Refreshed = map[string]Refresh{famA: {}}
	require.Error(t, g.validate(nil), "no time")
	g.Refreshed = map[string]Refresh{famA: {At: time.Now(), States: MaxEvidence + 1}}
	require.Error(t, g.validate(nil), "counts are bounded")
	g.Refreshed = map[string]Refresh{famA: {At: time.Now(), States: MaxFamilyEvidence + 1}}
	require.NoError(t, g.validate(nil), "component crawl counts may exceed the full-crawl family cap")
	g.Refreshed = map[string]Refresh{famA: {At: time.Now(), StartPath: "//evil.example/x"}}
	require.Error(t, g.validate(nil), "protocol-relative start path")
	g.Refreshed = map[string]Refresh{famA: {At: time.Now(), StartPath: "http://evil.example/x"}}
	require.Error(t, g.validate(nil), "absolute URL start path")
	g.Refreshed = map[string]Refresh{famA: {At: time.Now(), StartPath: "/settings", Routes: 2, RoutesWithComponent: 3, States: 2}}
	require.NoError(t, g.validate(nil))
}

func TestComponent_NeedsFullCrawlChecksRouteSetMembership(t *testing.T) {
	validStates := func() *StatesPage { return &StatesPage{Version: StatesVersion} }
	pageWithStates := func(route string, comps ...PageComponent) Page {
		p := componentPage(route, comps...)
		p.States = validStates()
		return p
	}

	st, err := Open(t.TempDir())
	require.NoError(t, err)
	for _, p := range []Page{
		pageWithStates("/a", comp(famB, "bbbb1111")),
		pageWithStates("/b", comp(famB, "bbbb2222")),
		pageWithStates("/c", comp(famC, "cccc1111")),
	} {
		st.AddWithStates(p.Obs, p.VisitedAt, p.States)
	}
	old := specGraph(familySpec{famB, 2, "#000000", false}, familySpec{famC, 2, "#000000", false})
	require.NoError(t, st.SetStateGraph(old))
	old = st.StateGraph()

	// Crawl reads /a (has famB) plus explicit start page /c (no famB); /b is unchecked.
	readAC := []Page{
		pageWithStates("/a", comp(famB, "bbbb1111")),
		pageWithStates("/c", comp(famC, "cccc1111")),
	}
	require.NoError(t, st.ApplyComponent(old, specGraph(familySpec{famB, 2, "#000000", false}), famB, readAC, Refresh{
		At: time.Now(), Name: "button", Routes: len(readAC),
	}))
	g := st.StateGraph()
	require.Equal(t,
		"This crawl read 1 of the 2 pages that show button. Run a full crawl to look for a match on the others.",
		g.NeedsFullCrawl(famB, Finding{Kind: "no_match"}),
		"B was never checked even though 2 pages (A and C) were read",
	)

	// Matrix header must also report 1 of 2 pages, not 2 of 2 pages.
	mv := &matrixView{Family: famB}
	mv.age(g, st.Summary(), time.Now(), false)
	require.Equal(t, "1 of 2 pages", mv.RefreshedPages)

	// Persistence round-trip keeps the warning intact.
	require.NoError(t, st.Save())
	reopened, err := Open(filepath.Dir(filepath.Dir(st.dir)))
	require.NoError(t, err)
	require.Equal(t,
		"This crawl read 1 of the 2 pages that show button. Run a full crawl to look for a match on the others.",
		reopened.StateGraph().NeedsFullCrawl(famB, Finding{Kind: "no_match"}),
	)

	// Reading A and a brand-new start page /d without famB still warns because B is unchecked.
	mid := st.StateGraph()
	readAD := []Page{
		pageWithStates("/a", comp(famB, "bbbb1111")),
		pageWithStates("/d", comp(famC, "cccc2222")),
	}
	require.NoError(t, st.ApplyComponent(mid, specGraph(familySpec{famB, 2, "#000000", false}), famB, readAD, Refresh{
		At: time.Now(), Name: "button", Routes: len(readAD),
	}))
	require.Equal(t,
		"This crawl read 1 of the 2 pages that show button. Run a full crawl to look for a match on the others.",
		st.StateGraph().NeedsFullCrawl(famB, Finding{Kind: "no_match"}),
	)

	// Once every known page containing famB (/a and /b) is checked (even alongside /c),
	// the warning clears and the matrix shows 2 of 2 pages (never 3 of 2).
	prev := st.StateGraph()
	readABC := []Page{
		pageWithStates("/a", comp(famB, "bbbb1111")),
		pageWithStates("/b", comp(famB, "bbbb2222")),
		pageWithStates("/c", comp(famC, "cccc1111")),
	}
	require.NoError(t, st.ApplyComponent(prev, specGraph(familySpec{famB, 2, "#000000", false}), famB, readABC, Refresh{
		At: time.Now(), Name: "button", Routes: len(readABC),
	}))
	gAll := st.StateGraph()
	require.Empty(t, gAll.NeedsFullCrawl(famB, Finding{Kind: "no_match"}))
	mvAll := &matrixView{Family: famB}
	mvAll.age(gAll, st.Summary(), time.Now(), false)
	require.Equal(t, "2 of 2 pages", mvAll.RefreshedPages)
}

func TestComponent_OverFullCapValidatesAndRoundTrips(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	require.NoError(t, err)
	// Seed another family so the library has 50 records taken (room = 550).
	old := specGraph(familySpec{famB, 50, "#000000", false})
	require.NoError(t, st.SetStateGraph(old))
	old = st.StateGraph()
	require.Equal(t, MaxEvidence-50, ComponentBudget(old, famA))

	// Build a one-component crawl graph for famA with 150 rendered states
	// (> 128 full-crawl cap) plus 20 removal checks across two bounded
	// dimensions (16 * 16 = 256 modelled states).
	const states = 150
	const removals = 20
	vals := []string{"base"}
	for i := 1; i < 16; i++ {
		vals = append(vals, fmt.Sprintf("=%d", i))
	}
	dims := []Dimension{
		{ID: "self.attr.a", Kind: "attr-value", Anchor: "self", Values: vals},
		{ID: "self.attr.b", Kind: "attr-value", Anchor: "self", Values: vals},
	}
	var recs []Evidence
	for i := range states {
		a, b := i/16, i%16
		var pairs []string
		if a > 0 {
			pairs = append(pairs, fmt.Sprintf("self.attr.a==%d", a))
		}
		if b > 0 {
			pairs = append(pairs, fmt.Sprintf("self.attr.b==%d", b))
		}
		e := graphEvidence(pairs...)
		if len(pairs) > 0 {
			e.Intent, e.Witness, e.MatchedRules = "probe", nil, nil
		}
		e.Example.Family, e.Example.BaseFP = famA, famA
		e.Measurement = &StateMeasurement{Width: 80, Height: 32}
		color := "#000000"
		if i == 1 {
			color = "#b8c2d0"
			e.Measurement.Removals = []Removal{{Rule: ".btn", Property: "color", Declaration: "color: red", Render: "pure"}}
		}
		e.Measurement.SetContrast(color, "#ffffff", 14, 600)
		recs = append(recs, e)
	}
	fresh := &StateGraph{
		ID:         "g-one-big",
		Version:    StatesVersion,
		Evidence:   recs,
		Edges:      derivedEdges(recs),
		Dimensions: map[string][]Dimension{famA: dims},
		Skipped: map[string]*StateCounts{
			famA: {
				Planned:      states,
				RenderedPure: states,
				StateCoverage: &StateCoverage{
					Examples:    1,
					Raw:         "256",
					Infeasible:  "0",
					NotPlanned:  fmt.Sprint(256 - states),
					CheckBudget: MaxEvidence - 50,
					Checks:      &StateChecks{Removals: removals},
				},
			},
		},
	}
	fresh.Report(famA, recs, Finding{Kind: "contrast", Message: "low contrast", Contract: "contrast", Evidence: []int{0, 1}})

	require.NoError(t, st.ApplyComponent(old, fresh, famA, nil, Refresh{At: time.Now(), Name: "button", Routes: 1}))
	require.NoError(t, st.Save())

	reopened, err := Open(dir)
	require.NoError(t, err)
	g := reopened.StateGraph()
	want := *st.StateGraph()
	want.Reviews = nil
	require.Equal(t, &want, g)
	famRecs, _ := g.FamilyEvidence(famA)
	require.Len(t, famRecs, states)
	require.Equal(t, states, g.Refreshed[famA].States)
	require.Equal(t, removals, g.Skipped[famA].Checks.Removals)
	require.Equal(t, MaxEvidence-50, g.Skipped[famA].Budget())
	require.False(t, g.Skipped[famA].Exhausted())

	// Truthful budget rendering on the matrix page for a one-component crawl.
	component := Component{Family: famA, Name: "button", Variants: []Variant{{FP: famA, Name: "btn"}}}
	pageHTML, err := renderLibrary(&Summary{Pages: 1, Graph: g, Components: []Component{component}}, "demo", "nonce", buildMatrix(component, StatesSummary{}, g, nil))
	require.NoError(t, err)
	require.Contains(t, string(pageHTML), "budget of 550 checks")
	require.Contains(t, string(pageHTML), "150 reached measurement · budget 550")
	require.NotContains(t, string(pageHTML), "budget reached")

	// When Planned+Removals reaches the applied budget, Exhausted reports true.
	g.Skipped[famA].CheckBudget = states + removals
	require.True(t, g.Skipped[famA].Exhausted())
}

// A re-read whose CSS state extraction is nil or failed must not
// keep the family's previous States under a fresh refresh timestamp; it must
// clear the family's stale States (preserving other families on shared routes)
// and mark coverage incomplete so a later stored plan cannot reuse removed rules.
func TestComponent_FailedStateReadClearsStaleStates(t *testing.T) {
	hoverRec := func(rule int, sel string) StateRecord {
		return StateRecord{
			StateWitness: StateWitness{Rule: rule, Selector: sel},
			Matched:      1,
			Templates:    []StateTemplate{{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}},
		}
	}
	focusRec := func(rule int, sel string) StateRecord {
		return StateRecord{
			StateWitness: StateWitness{Rule: rule, Selector: sel},
			Matched:      1,
			Templates:    []StateTemplate{{ID: "self.pseudo.focus", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}},
		}
	}

	for _, tc := range []struct {
		name   string
		states *StatesPage
	}{
		{name: "nil states", states: nil},
		{name: "failed states", states: &StatesPage{Version: StatesVersion, Failure: "css timeout"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Open(t.TempDir())
			require.NoError(t, err)
			oldTime := time.Now().Add(-time.Hour).UTC().Round(time.Second)

			// Shared route "/" holds famA and famB (with a rule that will be removed).
			// Route "/b" holds famB (with a kept rule).
			pRoot := componentPage("/", comp(famA, "aaaa1111"), comp(famB, "bbbb1111"))
			st.AddWithStates(pRoot.Obs, oldTime, &StatesPage{
				Version:  StatesVersion,
				RuleKeys: []string{"rule-a", "rule-b-removed"},
				Counts:   map[string]int{"rules": 2},
				Variants: []VariantStates{
					{Family: famA, FP: "aaaa1111", Examples: 1, Records: []StateRecord{hoverRec(0, ".a:hover")}},
					{Family: famB, FP: "bbbb1111", Examples: 1, Records: []StateRecord{hoverRec(1, ".b-removed:hover")}},
				},
			})
			pB := componentPage("/b", comp(famB, "bbbb2222"))
			st.AddWithStates(pB.Obs, oldTime, &StatesPage{
				Version:  StatesVersion,
				RuleKeys: []string{"rule-b-kept"},
				Variants: []VariantStates{
					{Family: famB, FP: "bbbb2222", Examples: 1, Records: []StateRecord{focusRec(0, ".b-kept:focus")}},
				},
			})
			old := specGraph(familySpec{famA, 2, "#000000", false}, familySpec{famB, 2, "#000000", false})
			require.NoError(t, st.SetStateGraph(old))
			old = st.StateGraph()

			// Component crawl re-reads "/" (CSS states failed/nil) and "/b" (CSS states OK).
			rereadRoot := componentPage("/", comp(famB, "bbbb3333"))
			rereadRoot.States = tc.states
			rereadB := componentPage("/b", comp(famB, "bbbb2222"))
			rereadB.States = &StatesPage{
				Version:  StatesVersion,
				RuleKeys: []string{"rule-b-kept"},
				Variants: []VariantStates{
					{Family: famB, FP: "bbbb2222", Examples: 1, Records: []StateRecord{focusRec(0, ".b-kept:focus")}},
				},
			}

			freshTime := time.Now().UTC().Round(time.Second)
			fresh := specGraph(familySpec{famB, 2, "#000000", false})
			require.NoError(t, st.ApplyComponent(old, fresh, famB, []Page{rereadRoot, rereadB}, Refresh{
				At: freshTime, Name: "button", Routes: 2,
			}))

			// The failed route "/" must no longer hold famB's old CSS states,
			// while famA's CSS states on "/" stay untouched.
			stored := map[string]Page{}
			for _, p := range st.Pages() {
				stored[p.Route] = p
			}
			require.NotNil(t, stored["/"].States, "shared page keeps other families' states")
			var rootFamilies []string
			for _, v := range stored["/"].States.Variants {
				rootFamilies = append(rootFamilies, v.Family)
			}
			require.Equal(t, []string{famA}, rootFamilies, "famB's stale states must be cleared on failed re-read")
			require.Equal(t, 1, stored["/"].States.Counts["rules"], "a cleared rule is not counted")

			// A subsequent stored plan (RenderInputsFor) must not see the removed rule from "/".
			statesSum, _ := st.RenderInputsFor([]string{"/", "/b"})
			require.NotContains(t, statesSum.RuleKeys, "rule-b-removed", "stored plan must not reuse rules from failed route")
			require.Contains(t, statesSum.RuleKeys, "rule-b-kept")
			dimIDs := func(family string) []string {
				var out []string
				for _, f := range statesSum.Families {
					if f.Family != family {
						continue
					}
					for _, v := range f.Variants {
						for _, d := range v.Dims {
							out = append(out, d.ID)
						}
					}
				}
				return out
			}
			require.Equal(t, []string{"self.pseudo.focus"}, dimIDs(famB), "famB plan sees only rules from the route that succeeded")
			require.Equal(t, []string{"self.pseudo.hover"}, dimIDs(famA), "famA on the shared route stays intact")

			// Coverage metadata must reflect that the failed route was not checked for states.
			g := st.StateGraph()
			require.NotEmpty(t, g.NeedsFullCrawl(famB, Finding{Kind: "no_match"}), "failed CSS route must be flagged as unchecked/stale")
		})
	}

	t.Run("only-family page records missing or failed states", func(t *testing.T) {
		st, old := libraryStore(t)
		pStory := componentPage("/story", comp(famB, "bbbb4444"))
		pStory.States = &StatesPage{
			Version:  StatesVersion,
			RuleKeys: []string{"rule-story"},
			Variants: []VariantStates{
				{Family: famB, FP: "bbbb4444", Examples: 1, Records: []StateRecord{hoverRec(0, ".story:hover")}},
			},
		}
		require.NoError(t, st.ApplyComponent(old, specGraph(familySpec{famB, 2, "#000000", false}), famB, []Page{pStory}, Refresh{At: time.Now(), Name: "button", Routes: 1}))
		mid := st.StateGraph()

		// Re-read /story with a CSS failure.
		failedStory := componentPage("/story", comp(famB, "bbbb4444"))
		failedStory.States = &StatesPage{Version: StatesVersion, Failure: "sheet blocked"}
		require.NoError(t, st.ApplyComponent(mid, specGraph(familySpec{famB, 2, "#000000", false}), famB, []Page{failedStory}, Refresh{At: time.Now(), Name: "button", Routes: 1}))

		var story Page
		for _, p := range st.Pages() {
			if p.Route == "/story" {
				story = p
			}
		}
		require.Equal(t, famB, story.Only)
		require.NotNil(t, story.States)
		require.Equal(t, "sheet blocked", story.States.Failure)
		require.Empty(t, story.States.Variants)
		statesSum, _ := st.RenderInputsFor([]string{"/story"})
		require.NotContains(t, statesSum.RuleKeys, "rule-story")
	})
}

// A component crawl that would take the library over its file limit is refused.
// It used to report success and drop every component's states to make room.
func TestComponent_PublishOverBudgetChangesNothing(t *testing.T) {
	st, old := libraryStore(t)
	require.NoError(t, st.SetStateGraph(old))
	fill := func(n int) string {
		st.EndCrawl(Crawl{StatesRendered: true, Stopped: "done", Notes: []string{strings.Repeat("x", n)}})
		raw, err := json.Marshal(st.data)
		require.NoError(t, err)
		return string(raw)
	}
	before := fill(MaxFileBytes - len(fill(0)) - 20)
	require.NoError(t, st.Save())
	old = st.StateGraph()
	require.NotNil(t, old)

	page := componentPage("/new", comp(famB, "bbbb1111"), comp(famB, "bbbb4444"))
	page.States = &StatesPage{Version: StatesVersion}
	err := st.PublishComponent(old, specGraph(familySpec{famB, 4, "#3730a3", false}), famB, []Page{page},
		Refresh{At: time.Now(), Name: "button", Routes: 1}, nil, false)
	require.ErrorContains(t, err, "limit of 16 MB")
	require.Same(t, old, st.StateGraph())
	raw, err := json.Marshal(st.data)
	require.NoError(t, err)
	require.True(t, before == string(raw), "the library changed")
}

// A component crawl whose save fails must leave the library as it was, in
// memory and on disk: its pages used to stay changed until a restart, and
// in the free store the shown component was gone.
func TestComponent_PublishFailedSaveChangesNothing(t *testing.T) {
	for _, replace := range []bool{false, true} {
		t.Run(fmt.Sprintf("replace=%v", replace), func(t *testing.T) {
			st, old := libraryStore(t)
			shotA, shotB := renderPNG(t, 1), renderPNG(t, 2)
			require.NoError(t, st.PutShot("aaaa1111", shotA))
			require.NoError(t, st.PutShot("bbbb1111", shotB))
			st.EndCrawl(Crawl{StatesRendered: true, Stopped: "done", Skipped: map[string]int{"other": 2}})
			require.NoError(t, st.SetStateGraph(old))
			require.NoError(t, st.Save())
			old = st.StateGraph()
			raw, err := json.Marshal(st.data)
			require.NoError(t, err)
			before := string(raw)

			// A directory in its place makes replacing library.json fail.
			library := filepath.Join(st.dir, "library.json")
			require.NoError(t, os.Rename(library, library+".kept"))
			require.NoError(t, os.MkdirAll(filepath.Join(library, "x"), 0o700))

			publish := func() error {
				page := componentPage("/", comp(famB, "bbbb1111"), comp(famB, "bbbb4444"))
				page.States = &StatesPage{Version: StatesVersion}
				return st.PublishComponent(old, specGraph(familySpec{famB, 4, "#3730a3", false}), famB, []Page{page},
					Refresh{At: time.Now(), Name: "button", Routes: 1},
					map[string][]byte{"bbbb1111": renderPNG(t, 9), "bbbb4444": renderPNG(t, 7)}, replace)
			}
			require.Error(t, publish())
			raw, err = json.Marshal(st.data)
			require.NoError(t, err)
			require.JSONEq(t, before, string(raw))
			require.Same(t, old, st.StateGraph())
			for fp, want := range map[string][]byte{"aaaa1111": shotA, "bbbb1111": shotB} {
				got, err := os.ReadFile(st.ShotPath(fp))
				require.NoError(t, err, fp)
				require.Equal(t, want, got, fp)
			}
			require.NoFileExists(t, filepath.Join(st.dir, "shots", "bbbb4444.png"))

			// The same publish works once the disk does.
			require.NoError(t, os.RemoveAll(library))
			require.NoError(t, os.Rename(library+".kept", library))
			require.NoError(t, publish())
			require.True(t, st.HasShot("bbbb4444"))
			require.Equal(t, !replace, st.HasShot("aaaa1111"))
			_, statErr := os.Stat(filepath.Join(st.dir, "shots", "aaaa1111.png"))
			require.Equal(t, replace, os.IsNotExist(statErr), "a dropped screenshot's file goes with the save")
			reopened, err := Open(filepath.Dir(filepath.Dir(st.dir)))
			require.NoError(t, err)
			require.Equal(t, st.StateGraph().ID, reopened.StateGraph().ID)
			require.Len(t, reopened.Pages(), len(st.Pages()))
		})
	}
}
