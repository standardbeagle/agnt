package daemon

import (
	"fmt"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/require"
)

const (
	btnFamily  = "abcdef12"
	cardFamily = "abcdef34"
)

func componentObs(t *testing.T, url string, comps ...designlib.PageComponent) designlib.PageObs {
	t.Helper()
	obs := designlib.PageObs{V: 1, URL: url, Title: "Shop", Components: comps}
	require.NoError(t, obs.Validate())
	return obs
}

func pageComp(family, fp, class string) designlib.PageComponent {
	return designlib.PageComponent{FP: fp, Family: family, Kind: "button", Name: class, Classes: []string{class}, N: 1, Sel: "#" + fp}
}

// componentLibrary holds button (three variants) and card on four routes,
// with rendered states for both.
func componentLibrary(t *testing.T, st *designlib.Store) *designlib.StateGraph {
	t.Helper()
	for _, obs := range []designlib.PageObs{
		componentObs(t, "/", pageComp(btnFamily, "b0000001", "btn"), pageComp(cardFamily, "c0000001", "card")),
		componentObs(t, "/a", pageComp(btnFamily, "b0000002", "btn")),
		componentObs(t, "/b", pageComp(btnFamily, "b0000002", "btn"), pageComp(btnFamily, "b0000003", "btn")),
		componentObs(t, "/c", pageComp(cardFamily, "c0000001", "card")),
	} {
		st.Add(obs, time.Now())
	}
	g := designlib.NewStateGraph()
	for _, family := range []string{btnFamily, cardFamily} {
		g.Add(designlib.Evidence{Assignment: designlib.NewAssignment(), Key: designlib.NewAssignment().LogicalKey(),
			Example: designlib.ExampleIdentity{Family: family, BaseFP: family, Route: "/", Selector: "#x"},
			Env:     designlib.Environment{ViewportW: 1280, Chrome: "Chrome/123"}, Render: "pure", Reachable: "unknown", Origin: "rendered",
			Longhands: map[string]string{"color": "blue"}, PadRect: designlib.Rect{W: 40, H: 20}})
	}
	require.NoError(t, st.SetStateGraph(g))
	return st.StateGraph()
}

func TestComponentCrawl_ReadsTheFewestRoutes(t *testing.T) {
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	componentLibrary(t, st)
	cc, err := selectComponent(st, designQuery{Family: btnFamily}, false)
	require.NoError(t, err)
	require.Equal(t, []string{"/", "/b"}, cc.paths, "/a shows only a variant /b has too")

	cc, err = selectComponent(st, designQuery{Family: btnFamily, Start: []string{"/story", "/"}}, false)
	require.NoError(t, err)
	require.Equal(t, []string{"/", "/b", "/story"}, cc.paths, "start adds pages")

	for _, c := range []struct {
		q    designQuery
		free bool
		want string
	}{
		{designQuery{Family: "nope"}, false, "name a page that shows it"},
		{designQuery{Family: btnFamily, MaxPages: 3}, false, "max_pages"},
		{designQuery{Family: btnFamily, States: new(false)}, false, "states: false"},
		{designQuery{Selector: ".btn"}, false, "exactly one start path"},
		{designQuery{Selector: ".a\n.b", Start: []string{"/"}}, false, "one CSS selector"},
		{designQuery{Family: btnFamily}, true, "exactly one start path"},
	} {
		_, err := selectComponent(st, c.q, c.free)
		require.ErrorContains(t, err, c.want)
	}

	cc, err = selectComponent(st, designQuery{Family: btnFamily, Start: []string{"/story"}}, true)
	require.NoError(t, err)
	require.Equal(t, []string{"/story"}, cc.paths, "without the library only the named page is read")
}

func TestComponentCrawl_AmbiguousName(t *testing.T) {
	comps := []designlib.Component{{Family: btnFamily, Name: "Chip"}, {Family: cardFamily, Name: "chip"}}
	matches := matchComponents(comps, "chip")
	require.Len(t, matches, 2)
	err := ambiguousComponent("chip", matches)
	require.ErrorContains(t, err, "names 2 components")
	require.ErrorContains(t, err, btnFamily)
	require.ErrorContains(t, err, cardFamily)
	require.Len(t, matchComponents(comps, cardFamily), 1, "a fingerprint names one")
}

func TestComponentCrawl_SmallestCover(t *testing.T) {
	set := func(names ...string) map[string]bool {
		m := map[string]bool{}
		for _, n := range names {
			m[n] = true
		}
		return m
	}
	// Greedy takes the four-member set first and then needs two more.
	require.Equal(t, []int{1, 2}, smallestCover([]map[string]bool{set("a", "b", "d", "e"), set("a", "b", "c"), set("d", "e", "f")}, 6))
	var many []map[string]bool
	for i := range 30 {
		many = append(many, set(fmt.Sprint(i), fmt.Sprint(i+1)))
	}
	seen := map[string]bool{}
	for _, i := range smallestCover(many, 31) {
		for k := range many[i] {
			seen[k] = true
		}
	}
	require.Len(t, seen, 31)
}

// The split: the library and app-wide crawls are Pro; one component and
// its states are free, on a store that never shows the library.
func TestComponentCrawl_LicenceMatrix(t *testing.T) {
	var lib, site atomic.Bool
	d, client := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	library, err := d.designStore(dir)
	require.NoError(t, err)
	componentLibrary(t, library)
	require.NoError(t, library.Save())
	onDisk, err := os.ReadFile(designlib.Dir(dir) + "/library.json")
	require.NoError(t, err)
	scope := protocol.DirectoryFilter{Directory: dir}
	call := func(action string, params map[string]any) (map[string]any, error) {
		return client.DesignLibrary(action, scope, params)
	}
	one := map[string]any{"selector": ".btn", "start": []string{"/"}}
	const started = "no proxy is running" // past every gate

	for _, action := range []string{"SUMMARY", "EXPORT", "CLEAR", "CRAWL"} {
		_, err := call(action, nil)
		require.ErrorContains(t, err, "component_extract", action)
		require.ErrorContains(t, err, "One component and its states are free", action)
	}
	_, err = call("CRAWL", one)
	require.ErrorContains(t, err, started)
	_, err = call("CRAWL", map[string]any{"family": "btn"})
	require.ErrorContains(t, err, "exactly one start path")
	status, err := call("STATUS", nil)
	require.NoError(t, err)
	require.Equal(t, "one component", status["holds"])
	require.EqualValues(t, 0, status["pages"], "the library on disk is not revealed")
	_, err = call("STATES", map[string]any{"family": btnFamily})
	require.Error(t, err, "the library's component is not revealed")

	lib.Store(true)
	_, err = call("CRAWL", nil)
	require.ErrorContains(t, err, "whole_site")
	_, err = call("CRAWL", map[string]any{"family": btnFamily})
	require.ErrorContains(t, err, started, "one component is not a whole-site crawl")
	states, err := call("STATES", map[string]any{"family": btnFamily})
	require.NoError(t, err)
	require.Equal(t, "full crawl", states["rendered_by"])

	site.Store(true)
	_, err = call("CRAWL", nil)
	require.ErrorContains(t, err, started)
	_, err = call("CRAWL", map[string]any{"plan": true})
	require.ErrorContains(t, err, "plan applies to a crawl of one component")

	after, err := os.ReadFile(designlib.Dir(dir) + "/library.json")
	require.NoError(t, err)
	require.Equal(t, onDisk, after)
	_, err = os.Stat(designlib.FreeDir(dir))
	require.ErrorIs(t, err, os.ErrNotExist)
}

// A run on the other store is reported only as running.
func TestComponentCrawl_StatusHidesTheOtherStore(t *testing.T) {
	s := &designCrawlState{running: true, startedAt: time.Now(), kind: "app", family: btnFamily, name: "button", current: "/secret"}
	require.Equal(t, map[string]any{"running": true, "visited": 0, "failed": 0, "shots": 0}, s.snapshotFor(true))
	require.Nil(t, s.view(true))
	s.countStates(3, 64)
	s.setPhase("rendering states")
	own := s.snapshotFor(false)
	require.Equal(t, []any{3, 64, "rendering states", "button"}, []any{own["states_done"], own["states_planned"], own["phase"], own["name"]})
	s.end("", map[string]any{"states": 64})
	require.Equal(t, map[string]any{"states": 64}, s.snapshot()["result"])
	require.True(t, s.view(false).Succeeded())
}
