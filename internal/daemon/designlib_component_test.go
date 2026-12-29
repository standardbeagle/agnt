package daemon

import (
	"context"
	"fmt"
	"html"
	"io"
	"net/http"
	"os"
	"regexp"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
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

	// The library was made with a licence: it stays readable without one.
	for _, action := range []string{"SUMMARY", "EXPORT"} {
		_, err := call(action, nil)
		require.NoError(t, err, action)
	}
	for _, action := range []string{"CLEAR", "CRAWL"} {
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
	require.Equal(t, &designlib.CrawlProgress{Running: true, Phase: "running"}, s.view(true), "nothing of what it reads")
	s.countStates(3, 64)
	s.setPhase("rendering states")
	own := s.snapshotFor(false)
	require.Equal(t, []any{3, 64, "rendering states", "button"}, []any{own["states_done"], own["states_planned"], own["phase"], own["name"]})
	s.end("", map[string]any{"states": 64})
	require.Nil(t, s.view(true), "a finished run on the other store is not shown")
	require.Equal(t, map[string]any{"states": 64}, s.snapshot()["result"])
	require.True(t, s.view(false).Succeeded())
}

func extractCrawlBtnHref(page string) (string, bool) {
	re := regexp.MustCompile(`<a class="mx-crawl-btn" href="([^"]+)"`)
	m := re.FindStringSubmatch(page)
	if len(m) != 2 {
		return "", false
	}
	return html.UnescapeString(m[1]), true
}

func extractFormInputs(page string) map[string]string {
	formRe := regexp.MustCompile(`<form method="post"[^>]*>(.*?)</form>`)
	fm := formRe.FindStringSubmatch(page)
	if len(fm) != 2 {
		return nil
	}
	inputRe := regexp.MustCompile(`<input type="hidden" name="([^"]+)" value="([^"]*)"`)
	out := map[string]string{}
	for _, m := range inputRe.FindAllStringSubmatch(fm[1], -1) {
		out[html.UnescapeString(m[1])] = html.UnescapeString(m[2])
	}
	return out
}

func httpGetBody(t *testing.T, rawURL string) (int, string) {
	t.Helper()
	resp, err := http.Get(rawURL)
	require.NoError(t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return resp.StatusCode, string(body)
}

func singleFamilyGraph(family, route string) *designlib.StateGraph {
	g := designlib.NewStateGraph()
	g.Add(designlib.Evidence{
		Assignment: designlib.NewAssignment(),
		Key:        designlib.NewAssignment().LogicalKey(),
		Example:    designlib.ExampleIdentity{Family: family, BaseFP: family, Route: route, Selector: "#b"},
		Env:        designlib.Environment{ViewportW: 1280, Chrome: "Chrome/123"},
		Render:     "pure",
		Reachable:  "unknown",
		Origin:     "rendered",
		Longhands:  map[string]string{"color": "blue"},
		PadRect:    designlib.Rect{W: 40, H: 20},
	})
	return g
}

// Finding 5: on the free tier, the matrix's "Crawl this component" link
// carries the start path the component was last crawled from, so repeating
// the crawl from the map succeeds; when no path is known, no broken form is
// offered.
func TestComponentCrawl_FreeRepeatFromMatrixLink(t *testing.T) {
	var lib, site atomic.Bool
	d, _ := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	px, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{
		ID: "px-free-repeat", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir,
	})
	require.NoError(t, err)
	d.mountDesignLibrary(px)

	free, err := d.freeDesignStore(dir)
	require.NoError(t, err)
	obs := componentObs(t, "/settings", pageComp(btnFamily, "b0000001", "btn"))
	page := designlib.Page{
		Route:     "/settings",
		Path:      "/settings",
		VisitedAt: time.Now(),
		Obs:       obs,
		States: &designlib.StatesPage{
			Version: designlib.StatesVersion,
			Variants: []designlib.VariantStates{
				{Family: btnFamily, FP: "b0000001", Examples: 1},
			},
		},
	}
	require.NoError(t, free.ApplyComponent(nil, singleFamilyGraph(btnFamily, "/settings"), btnFamily, []designlib.Page{page}, designlib.Refresh{
		At: time.Now(), Name: "btn", Routes: 1,
	}))
	require.NoError(t, free.Save())

	// Reload from disk to verify the stored start path survives persistence.
	d.designStores.Delete(dir + "\x00component-states")

	// Open the matrix page and follow its "Crawl this component" link.
	base := px.URL() + designlib.ViewPath
	code, matrixHTML := httpGetBody(t, base+"?matrix="+btnFamily)
	require.Equal(t, http.StatusOK, code)
	href, ok := extractCrawlBtnHref(matrixHTML)
	require.True(t, ok, "expected Crawl this component link on matrix page")
	require.Contains(t, href, "path=%2Fsettings", "matrix link must carry the crawled start path")

	code, crawlHTML := httpGetBody(t, base+href)
	require.Equal(t, http.StatusOK, code)
	fields := extractFormInputs(crawlHTML)
	require.NotEmpty(t, fields, "expected start form on crawl page")
	require.Equal(t, "start", fields["do"])
	require.Equal(t, btnFamily, fields["family"])
	require.Equal(t, "/settings", fields["path"])

	// Submitting the form's fields on the free tier must be accepted with the same path.
	q, err := d.pageCrawlQuery(dir, fields["family"], fields["selector"], fields["path"])
	require.NoError(t, err)
	require.False(t, q.licensed)
	cc, err := selectComponent(q.store, q, !q.licensed)
	require.NoError(t, err)
	require.Equal(t, []string{"/settings"}, cc.paths)

	// When no start path is known on the free store, neither the matrix nor the
	// crawl page may produce a form that will be refused.
	dirNoPath := normalizePath(t.TempDir())
	pxNoPath, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{
		ID: "px-free-nopath", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dirNoPath,
	})
	require.NoError(t, err)
	d.mountDesignLibrary(pxNoPath)
	freeNoPath, err := d.freeDesignStore(dirNoPath)
	require.NoError(t, err)
	freeNoPath.Add(obs, time.Now())

	baseNoPath := pxNoPath.URL() + designlib.ViewPath
	code, noPathMatrix := httpGetBody(t, baseNoPath+"?matrix="+btnFamily)
	require.Equal(t, http.StatusOK, code)
	_, hasBtn := extractCrawlBtnHref(noPathMatrix)
	require.False(t, hasBtn, "matrix must not offer a Crawl link when no start path is known on free tier")
	require.Contains(t, noPathMatrix, "Inspect")

	code, noPathCrawl := httpGetBody(t, baseNoPath+"?crawl="+btnFamily)
	require.Equal(t, http.StatusOK, code)
	require.Nil(t, extractFormInputs(noPathCrawl), "crawl page must not render a doomed submit form without a path on free tier")
	require.Contains(t, noPathCrawl, "Inspect")
}

// Finding 6: in a Pro library with variants of a family on two routes,
// previewing a selector on route 1 then Starting from the preview form must
// keep the selector and crawl route 1 only, matching what the preview showed.
func TestComponentCrawl_ProSelectorPreviewMatchesStart(t *testing.T) {
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	d, _ := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	px, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{
		ID: "px-pro-sel", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir,
	})
	require.NoError(t, err)
	d.mountDesignLibrary(px)

	pro, err := d.designStore(dir)
	require.NoError(t, err)
	pro.Add(componentObs(t, "/route1", pageComp(btnFamily, "b0000001", "btn")), time.Now())
	pro.Add(componentObs(t, "/route2", pageComp(btnFamily, "b0000002", "btn")), time.Now())
	require.NoError(t, pro.SetStateGraph(singleFamilyGraph(btnFamily, "/route1")))

	// Premise: crawling the family without a selector reads both routes.
	ccAll, err := selectComponent(pro, designQuery{Family: btnFamily}, false)
	require.NoError(t, err)
	require.Equal(t, []string{"/route1", "/route2"}, ccAll.paths)

	// Record a completed Inspect preview (plan run) for selector #b0000001 on /route1.
	c := d.designCrawl(dir)
	c.mu.Lock()
	c.startedAt = time.Now().Add(-time.Second)
	c.endedAt = time.Now()
	c.running = false
	c.free = false
	c.runID = "plan1"
	c.kind = "plan"
	c.family = btnFamily
	c.name = "btn"
	c.selector = "#b0000001"
	c.path = "/route1"
	c.plan = &designlib.CrawlPlan{
		Family: btnFamily, Name: "btn", States: 4, Variants: 1,
		Routes: []string{"/route1"}, RoutesWithComponent: 2,
		Basis: "page", NotPlanned: "0",
	}
	c.mu.Unlock()

	// Render the preview page and read the exact Start form it produces.
	base := px.URL() + designlib.ViewPath
	code, crawlHTML := httpGetBody(t, base+"?crawl=1&selector=%23b0000001&path=%2Froute1&run=plan1")
	require.Equal(t, http.StatusOK, code)
	require.Contains(t, crawlHTML, "4 states on 1 page")
	require.Contains(t, crawlHTML, "/route1")
	require.NotContains(t, crawlHTML, "/route2")

	fields := extractFormInputs(crawlHTML)
	require.NotEmpty(t, fields, "expected Start form on preview page")
	require.Equal(t, "start", fields["do"])
	require.Equal(t, "#b0000001", fields["selector"])
	require.Equal(t, "/route1", fields["path"])

	// Starting with the form's fields must honour selector + path and crawl /route1 only.
	q, err := d.pageCrawlQuery(dir, fields["family"], fields["selector"], fields["path"])
	require.NoError(t, err)
	require.True(t, q.licensed)
	cc, err := selectComponent(q.store, q, !q.licensed)
	require.NoError(t, err)
	require.Equal(t, []string{"/route1"}, cc.paths, "Start must crawl only the route the preview showed")
	require.Equal(t, "#b0000001", cc.selector)
}

// One-component crawl has no per-component cap: it plans past 64 and 128 up to
// the library room (MaxEvidence minus other families' records).
// A full crawl caps each component at 128.
func TestComponentCrawl_UsesLibraryRoomWhileFullCrawlCapsAt128(t *testing.T) {
	// Build a component with 50 variants (50 * 7 = 350 probe checks, > 300 room).
	var pageComps []designlib.PageComponent
	var varStates []designlib.VariantStates
	for v := range 50 {
		fp := fmt.Sprintf("b000%04x", v+1)
		pageComps = append(pageComps, pageComp(btnFamily, fp, "btn"))
		varStates = append(varStates, designlib.VariantStates{Family: btnFamily, FP: fp, Examples: 1})
	}

	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	obs := componentObs(t, "/", pageComps...)
	st.AddWithStates(obs, time.Now(), &designlib.StatesPage{
		Version:  designlib.StatesVersion,
		Variants: varStates,
	})

	// Seed 6 other families with 50 records each (300 taken -> room = 300).
	g := designlib.NewStateGraph()
	for famIdx := range 6 {
		fam := fmt.Sprintf("cccc%04x", famIdx+1)
		for i := range 50 {
			assign := designlib.NewAssignment(fmt.Sprintf("self.attr.k==%d", i))
			if i == 0 {
				assign = designlib.NewAssignment()
			}
			g.Add(designlib.Evidence{
				Assignment: assign, Key: assign.LogicalKey(),
				Example: designlib.ExampleIdentity{Family: fam, BaseFP: fam, Route: "/", Selector: "#x"},
				Env:     designlib.Environment{ViewportW: 1280, Chrome: "Chrome/123"},
				Render:  "pure", Reachable: "unknown", Origin: "rendered", Intent: "probe",
				Longhands: map[string]string{"color": "blue"}, PadRect: designlib.Rect{W: 40, H: 20},
			})
		}
	}
	require.Len(t, g.Evidence, 300)
	require.NoError(t, st.SetStateGraph(g))

	// (a) One-component crawl plan uses the full library room (300), past 64 and 128.
	cc, err := selectComponent(st, designQuery{Family: btnFamily}, false)
	require.NoError(t, err)
	onePlan, err := storedComponentPlan(st, cc)
	require.NoError(t, err)
	require.Equal(t, designlib.MaxEvidence-300, onePlan.States, "one-component crawl must plan up to the library room")

	// (b) Full crawl plan caps the same family at 128 and records Budget == 128.
	states, components := st.RenderInputs()
	fullPlan, _ := reserveStates(renderSummary{states, components}, nil)
	require.Len(t, fullPlan.families, 1)
	require.Equal(t, 128, fullPlan.families[0].used, "full crawl must cap a family at 128")
	require.Equal(t, 128, fullPlan.families[0].coverage.CheckBudget)

	// Pairwise generation also plans past 128 up to room on a one-component crawl,
	// while a full crawl stops pairwise at 128.
	var pairDims []designlib.Dimension
	for d := range 6 {
		dim := designlib.Dimension{ID: fmt.Sprintf("self.attr.d%d", d), Kind: "attr-value", Anchor: "self", Confidence: "high"}
		for v := range 15 {
			dim.Values = append(dim.Values, fmt.Sprintf("=%d", v))
		}
		pairDims = append(pairDims, dim)
	}
	pairInput := plannerInput(pairDims...)
	onePair, _ := reserveStatesWithin(pairInput, nil, 200, 200)
	require.Equal(t, 200, onePair.families[0].used, "one-component pairwise must fill library room")
	require.Equal(t, 200, onePair.families[0].coverage.CheckBudget)
	fullPair, _ := reserveStates(pairInput, nil)
	require.Equal(t, 128, fullPair.families[0].used, "full-crawl pairwise must stop at 128")
	require.Equal(t, 128, fullPair.families[0].coverage.CheckBudget)
}
