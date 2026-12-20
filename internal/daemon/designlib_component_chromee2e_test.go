//go:build chromee2e

package daemon

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// componentCrawl runs a DESIGNLIB CRAWL through the socket and returns the
// start answer and the final status's crawl.
func (f renderFixture) componentCrawl(t *testing.T, params map[string]any) (started, ended map[string]any) {
	t.Helper()
	scope := protocol.DirectoryFilter{Directory: f.dir}
	started, err := f.client.DesignLibrary("CRAWL", scope, params)
	require.NoError(t, err)
	return started, f.awaitCrawl(t)
}

func (f renderFixture) awaitCrawl(t *testing.T) map[string]any {
	t.Helper()
	return wait.Value(t, "the crawl to end", func() (map[string]any, bool) {
		status, err := f.client.DesignLibrary("STATUS", protocol.DirectoryFilter{Directory: f.dir}, nil)
		require.NoError(t, err)
		crawl := status["crawl"].(map[string]any)
		return crawl, crawl["running"] == false
	}, wait.Within(4*time.Minute))
}

func familyNamed(t *testing.T, st *designlib.Store, name string) string {
	t.Helper()
	for _, c := range st.Summary().Components {
		if c.Name == name {
			return c.Family
		}
	}
	t.Fatalf("no component %q", name)
	return ""
}

// A fix to button is checked by crawling button alone: its finding
// resolves, and every other component keeps results and age.
func TestComponentCrawl_KilnButton(t *testing.T) {
	var contrast atomic.Bool
	f, _ := kilnSite(t, &contrast)
	begun := time.Now()
	old := f.crawlQuery(t, designQuery{})
	whole := time.Since(begun)
	old = f.store.StateGraph()
	button := familyNamed(t, f.store, "button")

	contrast.Store(true)
	scope := protocol.DirectoryFilter{Directory: f.dir}
	plan, err := f.client.DesignLibrary("CRAWL", scope, map[string]any{"family": "button", "plan": true})
	require.NoError(t, err)
	require.Equal(t, "last crawl", plan["basis"])
	require.Same(t, old, f.store.StateGraph(), "a plan changes nothing")

	// From the map, as a reader does it: the plan, Start, progress, the map.
	tab := libraryTab(t)
	tab.goTo(f.base + designlib.ViewPath + "?matrix=" + button + "#matrix")
	tab.shot("20-map-header")
	tab.click(".mx-crawl-btn")
	tab.await("the plan", fmt.Sprintf(`document.querySelector(".cr-headline")?.textContent === "%v states on %d page%s"`, plan["states"], len(plan["routes"].([]any)), map[bool]string{false: "s"}[len(plan["routes"].([]any)) == 1]))
	tab.shot("21-crawl-plan")
	begun = time.Now()
	tab.click(`.cr-btn`)
	tab.await("progress", `document.querySelector("progress")?.value > 0`)
	tab.shot("22-crawl-running")
	tab.await("the refreshed map", `location.search === "?matrix=`+button+`" && document.querySelector(".mx-age")?.textContent.includes("component crawl")`)
	tab.shot("23-map-refreshed")
	ended := f.awaitCrawl(t)
	t.Logf("Kiln whole crawl %s, button alone %s; plan %v", whole, time.Since(begun), plan)
	require.Nil(t, ended["error"], "%v", ended)
	result := ended["result"].(map[string]any)
	require.Equal(t, plan["states"], result["states"], "the count shown before is the count rendered")
	require.Equal(t, result["states"], result["pure"])
	require.Equal(t, ended["states_planned"], ended["states_done"])
	require.Equal(t, "component", ended["kind"])

	next := f.store.StateGraph()
	require.Equal(t, old.RenderedAt, next.RenderedAt)
	require.Len(t, next.Refreshed, 1)
	require.Contains(t, next.Refreshed, button)
	require.Equal(t, len(old.Skipped), len(next.Skipped))
	for family := range old.Skipped {
		if family == button {
			continue
		}
		before, beforeEdges := old.FamilyEvidence(family)
		after, afterEdges := next.FamilyEvidence(family)
		require.Equal(t, before, after)
		require.Equal(t, beforeEdges, afterEdges)
		require.Equal(t, old.Findings[family], next.Findings[family])
		require.Equal(t, old.Skipped[family], next.Skipped[family])
	}
	resolved := slices.ContainsFunc(next.Reviews[button], func(r designlib.Review) bool { return r.Kind == "contrast" && r.Status == "resolved" })
	require.True(t, resolved, "%+v", next.Reviews[button])
	require.Equal(t, []string{"no_visible_focus", "no_match"}, kindsOf(next.Findings[button]))

	states, err := f.client.DesignLibrary("STATES", scope, map[string]any{"family": "button", "detail": "fix"})
	require.NoError(t, err)
	require.Equal(t, "component crawl", states["rendered_by"])
	require.NotEmpty(t, states["others_rendered_at"])
	r := next.Refreshed[button]
	for _, raw := range states["findings"].([]any) {
		finding := raw.(map[string]any)
		_, needs := finding["needs_full_crawl"]
		require.Equal(t, finding["kind"] == "no_match" && r.Routes < r.RoutesWithComponent, needs, "%v", finding)
	}
	for route, page := range pagesByRoute(f.store) {
		require.Empty(t, page.Only, route)
	}
}

// tab is a browser tab on the proxy, for what a reader clicks.
type tab struct {
	t   *testing.T
	ctx context.Context
}

func libraryTab(t *testing.T) tab {
	t.Helper()
	opts := append(chromedp.DefaultExecAllocatorOptions[:], chromedp.WindowSize(1440, 900))
	if os.Getenv("AGNT_CHROME_NO_SANDBOX") == "1" {
		opts = append(opts, chromedp.NoSandbox)
	}
	alloc, stop := chromedp.NewExecAllocator(t.Context(), opts...)
	t.Cleanup(stop)
	ctx, cancel := chromedp.NewContext(alloc)
	t.Cleanup(cancel)
	b := tab{t, ctx}
	b.run(chromedp.EmulateViewport(1440, 900))
	return b
}

func (b tab) run(actions ...chromedp.Action) {
	b.t.Helper()
	require.NoError(b.t, chromedp.Run(b.ctx, actions...))
}

func (b tab) goTo(url string) { b.t.Helper(); b.run(chromedp.Navigate(url)) }

func (b tab) click(sel string) { b.t.Helper(); b.run(chromedp.Click(sel, chromedp.ByQuery)) }

// await polls across the page's own reloads, which end a polled script.
func (b tab) await(what, js string) {
	b.t.Helper()
	wait.Until(b.t, what, func() bool {
		var ok bool
		return chromedp.Run(b.ctx, chromedp.Evaluate("!!("+js+")", &ok)) == nil && ok
	}, wait.Within(2*time.Minute), wait.Show(func() string {
		var text string
		_ = chromedp.Run(b.ctx, chromedp.Evaluate(`location.href + "\n" + document.body.innerText.slice(0, 600)`, &text))
		return text
	}))
}

// opens runs js as a user gesture and returns the tab it opened.
func (b tab) opens(js string) tab {
	b.t.Helper()
	opened := chromedp.WaitNewTarget(b.ctx, func(info *target.Info) bool { return info.Type == "page" })
	b.run(chromedp.Evaluate(js, nil, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithUserGesture(true) }))
	ctx, cancel := chromedp.NewContext(b.ctx, chromedp.WithTargetID(wait.For(b.t, "the new tab", opened)))
	b.t.Cleanup(cancel)
	return tab{b.t, ctx}
}

// shot saves the page at both widths when AGNT_CAPTURE_DIR is set, and
// checks that nothing overflows sideways.
func (b tab) shot(name string) {
	b.t.Helper()
	for _, width := range []int64{390, 1440} {
		var png []byte
		var fits bool
		b.run(chromedp.EmulateViewport(width, 900), chromedp.Evaluate(`document.documentElement.scrollWidth <= innerWidth`, &fits), chromedp.CaptureScreenshot(&png))
		require.True(b.t, fits, "%s fits at %d px", name, width)
		if out := os.Getenv("AGNT_CAPTURE_DIR"); out != "" {
			require.NoError(b.t, os.MkdirAll(out, 0755))
			require.NoError(b.t, os.WriteFile(filepath.Join(out, fmt.Sprintf("%s-%d.png", name, width)), png, 0644))
		}
	}
}

func kindsOf(findings []designlib.Finding) []string {
	var out []string
	for _, f := range findings {
		out = append(out, f.Kind)
	}
	return out
}

func pagesByRoute(st *designlib.Store) map[string]designlib.Page {
	out := map[string]designlib.Page{}
	for _, p := range st.Pages() {
		out[p.Route] = p
	}
	return out
}

// Stopping mid-run leaves the library as it was.
func TestComponentCrawl_StopChangesNothing(t *testing.T) {
	f, _ := kilnSite(t)
	f.crawlQuery(t, designQuery{})
	old, pages := f.store.StateGraph(), f.store.Pages()
	scope := protocol.DirectoryFilter{Directory: f.dir}
	_, err := f.client.DesignLibrary("CRAWL", scope, map[string]any{"family": "button"})
	require.NoError(t, err)
	state := f.d.designCrawl(f.dir)
	wait.Until(t, "a first state", func() bool { return state.view(false).StatesDone > 0 }, wait.Within(2*time.Minute))
	_, err = f.client.DesignLibrary("STOP", scope, nil)
	require.NoError(t, err)
	ended := f.awaitCrawl(t)
	require.Equal(t, "the crawl was stopped before it finished", ended["error"])
	require.Nil(t, ended["result"])
	require.Same(t, old, f.store.StateGraph())
	require.Equal(t, pages, f.store.Pages())
}

// Without a licence one element on one page is crawled into its own store.
func TestComponentCrawl_FreeFromASelector(t *testing.T) {
	var contrast, licensed atomic.Bool
	f, _ := kilnSite(t, &contrast)
	f.d.config.DesignLibrary, f.d.config.WholeSite = licensed.Load, licensed.Load
	params := map[string]any{"selector": ".btn--ghost", "start": []string{"/settings"}, "plan": true}

	// Inspect's "Check its states" opens the page that reads and plans.
	app := libraryTab(t)
	app.goTo(f.base + "/settings")
	app.await("Inspect", `(() => { const e = window.__devtool_style_editor, el = window.__devtool_page?.query(".btn--ghost");
		if (!e || !el) return false;
		if (!window.__opened) { window.__opened = true; e.open(el); }
		return !!window.__devtoolGetMountRoot().querySelector("#__devtool-style-states-btn"); })()`)
	states := app.opens(`window.__devtoolGetMountRoot().querySelector("#__devtool-style-states-btn").click()`)
	states.await("a plan read from the page", `/^\d+ states on 1 page$/.test(document.querySelector(".cr-headline")?.textContent || "") && !!document.querySelector('[value="start"]')`)
	states.shot("24-inspect-plan-free")
	require.Nil(t, f.awaitCrawl(t)["error"])

	_, ended := f.componentCrawl(t, params)
	require.Nil(t, ended["error"], "%v", ended)
	plan := ended["result"].(map[string]any)
	require.Equal(t, "button", plan["name"])
	require.Equal(t, "page", plan["basis"])
	free, err := f.d.freeDesignStore(f.dir)
	require.NoError(t, err)
	require.Nil(t, free.StateGraph(), "a plan renders nothing")

	delete(params, "plan")
	started, ended := f.componentCrawl(t, params)
	require.Equal(t, "one component", started["holds"])
	require.Nil(t, ended["error"], "%v", ended)
	result := ended["result"].(map[string]any)
	require.Equal(t, plan["states"], result["states"])
	button := result["family"].(string)
	require.Len(t, free.Pages(), 1)
	require.Len(t, free.StateGraph().Skipped, 1)
	require.Nil(t, f.store.StateGraph(), "the library is not written")
	require.Contains(t, kindsOf(free.StateGraph().Findings[button]), "contrast")

	contrast.Store(true)
	scope := protocol.DirectoryFilter{Directory: f.dir}
	_, err = f.client.DesignLibrary("RECHECK", scope, map[string]any{"family": button})
	require.NoError(t, err)
	require.Nil(t, f.awaitCrawl(t)["error"])
	require.NotContains(t, kindsOf(free.StateGraph().Findings[button]), "contrast")

	_, ended = f.componentCrawl(t, map[string]any{"selector": "#no-such-element", "start": []string{"/settings"}})
	require.Contains(t, ended["error"], "#no-such-element")
	require.Contains(t, free.StateGraph().Skipped, button, "a failed crawl keeps the component held")

	_, ended = f.componentCrawl(t, map[string]any{"selector": ".badge", "start": []string{"/"}})
	require.Nil(t, ended["error"], "%v", ended)
	require.Len(t, free.StateGraph().Skipped, 1)
	require.NotContains(t, free.StateGraph().Skipped, button, "another component takes its place")
}
