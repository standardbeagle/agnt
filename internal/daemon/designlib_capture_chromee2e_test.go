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

	"github.com/chromedp/cdproto/emulation"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestDesignLib_CaptureKilnTour_RealChrome(t *testing.T) {
	out := os.Getenv("AGNT_CAPTURE_DIR")
	if out == "" {
		t.Skip("set AGNT_CAPTURE_DIR to save the Kiln tour")
	}
	require.NoError(t, os.MkdirAll(filepath.Join(out, "viewport"), 0755))
	var contrast atomic.Bool
	f, fixed := kilnSite(t, &contrast)
	started := time.Now()
	g := f.crawlQuery(t, designQuery{})
	t.Logf("Kiln crawl %d pages, %s in %s", f.store.Summary().Pages, g.StateGap(), time.Since(started))
	require.Equal(t, 3, f.store.Summary().Pages)
	planned, pure := 0, 0
	for _, counts := range g.Skipped {
		planned += counts.Planned
		pure += counts.RenderedPure
	}
	for _, e := range g.Evidence {
		if e.Origin == "rendered" && e.Render != "pure" {
			t.Logf("Kiln %s %s %v: %s %v", e.Example.Route, e.Example.Selector, e.Assignment, e.Render, e.Diagnostics)
		}
	}
	require.Equal(t, 137, planned)
	require.Equal(t, planned, pure)
	var family string
	for id, list := range g.Findings {
		for _, finding := range list {
			if finding.Kind == "no_visible_focus" {
				family = id
			}
		}
	}
	require.NotEmpty(t, family)
	checkKilnKinds(t, g, false)
	for kind, want := range map[string]string{"no_visible_focus": "src/buttons.css:4", "contrast": "src/buttons.css:6", "no_match": "src/buttons.css:14"} {
		at := slices.IndexFunc(g.Findings[family], func(f designlib.Finding) bool { return f.Kind == kind })
		require.Equal(t, want, g.Findings[family][at].Edit.Path(), kind)
	}
	scope := protocol.DirectoryFilter{Directory: f.dir}
	states, err := f.client.DesignLibrary("STATES", scope, map[string]any{"family": "button"})
	require.NoError(t, err)
	require.Equal(t, "button", states["name"])
	require.Equal(t, "No visible keyboard focus", states["findings"].([]any)[0].(map[string]any)["title"])
	require.Contains(t, states["plan"].(map[string]any)["attainment"], "7 of 7 variants")
	require.Contains(t, states["plan"].(map[string]any)["synthetic_omitted_by_category"], "state + media")
	require.Contains(t, states["findings"].([]any)[2].(map[string]any)["message"], "5 .card elements on 3 routes; none of the tested examples is inside one")
	mismatch := states["findings"].([]any)[2].(map[string]any)
	require.Contains(t, mismatch["next"], "meant to apply? If so, render a link-style button inside a .card in a test page or story")
	require.NotContains(t, mismatch["next"], "unused")
	require.Equal(t, []any{}, states["exclusive_suggestions"])
	require.Equal(t, true, states["plan"].(map[string]any)["plan_sample_complete"])
	data, err := designlib.StatesJSON(states)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(out, "08-states.json"), data, 0644))
	_, err = f.client.DesignLibrary("EXPORT", scope, map[string]any{"name": "Kiln"})
	require.NoError(t, err)
	md, err := os.ReadFile(filepath.Join(f.dir, "DESIGN.md"))
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(out, "09-DESIGN.md"), md, 0644))
	records, _ := g.FamilyEvidence(family)
	var detail, primary string
	for _, c := range f.store.Summary().Components {
		if c.Family == family {
			primary = c.Variants[0].FP
		}
	}
	for _, e := range records {
		if e.Example.BaseFP == primary && e.Render == "pure" && len(e.Assignment) == 1 && e.Assignment.Value(keyboardID) == "on" && kilnMatches(e, ".btn:focus") {
			detail = "#" + e.StableID()
			break
		}
	}
	require.NotEmpty(t, detail)
	for id := range g.Skipped {
		rows, _ := g.FamilyEvidence(id)
		for i, e := range rows {
			if g.Eligible(e) && e.Measurement.Ratio == 0 {
				allowed := []string{"opacity below 1", "no single direct text node"}
				require.Contains(t, allowed, e.Measurement.ContrastReason, "unexpected contrast refusal for %s #%d", id, i+1)
				t.Logf("contrast %s #%d %s %s %v: %s", id, i+1, e.Example.Route, e.Example.Selector, e.Assignment, e.Measurement.ContrastReason)
			}
		}
	}
	captureKiln(t, f.base+designlib.ViewPath, out, family, detail)
	fixed.Store(true)
	repaired := f.crawlQuery(t, designQuery{})
	after, err := f.client.DesignLibrary("STATES", scope, map[string]any{"family": "button"})
	require.NoError(t, err)
	open := map[any]bool{}
	for _, item := range after["findings"].([]any) {
		for _, field := range []string{"state_ids", "baseline_ids"} {
			refs, _ := item.(map[string]any)[field].([]any)
			for _, ref := range refs {
				open[ref] = true
			}
		}
	}
	require.NotEmpty(t, open)
	for i, item := range after["evidence"].([]any) {
		require.Equal(t, i < len(open), open[item.(map[string]any)["id"]], "open evidence first, row %d", i)
	}
	data, err = designlib.StatesJSON(after)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(out, "11-states-after-fix.json"), data, 0644))
	_, err = f.client.DesignLibrary("EXPORT", scope, map[string]any{"name": "Kiln"})
	require.NoError(t, err)
	md, err = os.ReadFile(filepath.Join(f.dir, "DESIGN.md"))
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(out, "13-DESIGN-after-fix.md"), md, 0644))
	captureKiln(t, f.base+designlib.ViewPath, out, family, "")
	checkKilnKinds(t, repaired, true)
	require.Len(t, repaired.Reviews[family], 1)
	require.Equal(t, "resolved", repaired.Reviews[family][0].Status)
	require.Equal(t, g.ID, repaired.PreviousID)
	var id string
	for _, finding := range repaired.Findings[family] {
		if finding.Kind == "contrast" {
			id = finding.ID
		}
	}
	require.NotEmpty(t, id)
	save := func(name string) {
		result, err := f.client.DesignLibrary("STATES", scope, map[string]any{"family": "button", "finding": id, "recheck_only": name == "15-recheck-after"})
		require.NoError(t, err)
		if name == "15-recheck-after" {
			require.Equal(t, "targeted recheck", result["scope"])
			require.NotContains(t, result, "summary")
			require.NotContains(t, result, "plan")
			require.EqualValues(t, 1, result["open_findings_remaining"])
			require.EqualValues(t, 1, result["findings_total"])
			require.Contains(t, result["findings_scope"], "open findings")
			require.Equal(t, "no_match", result["findings"].([]any)[0].(map[string]any)["kind"])
			require.Len(t, result["evidence"], 4)
			var statuses []any
			for _, row := range result["recheck"].(map[string]any)["not_rechecked"].([]any) {
				r := row.(map[string]any)
				require.Equal(t, "button", r["family_name"])
				statuses = append(statuses, r["status"])
			}
			require.ElementsMatch(t, []any{designlib.OpenNotRechecked}, statuses)
			require.EqualValues(t, 1, result["recheck"].(map[string]any)["resolved_earlier"])
			require.NotContains(t, result, "since_last_crawl")
			require.Equal(t, "1 of 1 requested finding resolved; 1 button finding still open.", result["verification"].(map[string]any)["summary"])
		}
		data, err := designlib.StatesJSON(result)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(filepath.Join(out, name+".json"), data, 0644))
	}
	save("14-recheck-before")
	contrast.Store(true)
	started = time.Now()
	checked := recheckFinding(t, f, id)
	t.Logf("Kiln targeted recheck in %.2f seconds, %+v", time.Since(started).Seconds(), checked.Recheck)
	require.Equal(t, repaired.ID, checked.PreviousID)
	require.Equal(t, 1, checked.Recheck.Routes)
	require.Equal(t, 4, checked.Recheck.Planned)
	require.Equal(t, "resolved", checked.Recheck.Status)
	require.Equal(t, 2, checked.Reviews[family][0].Rechecked)
	require.Len(t, checked.Findings[family], 1)
	require.Equal(t, "not rechecked", checked.Findings[family][0].Status)
	save("15-recheck-after")
	result, err := f.client.DesignLibrary("STATES", scope, map[string]any{"finding": []string{id}})
	require.NoError(t, err)
	require.Len(t, result["findings"], 1)
	require.NotContains(t, result, "family_findings")
	require.Len(t, result["evidence"], 4)
	require.Len(t, checked.Recheck.NotRechecked, 2)
	require.Len(t, checked.Recheck.Results[0].Measurements, 2)
	for _, change := range checked.Recheck.Results[0].Measurements {
		require.Equal(t, "1.80:1", change.Previous)
		require.Equal(t, "9.93:1", change.Current)
		require.True(t, change.Passed)
	}
	require.Equal(t, checked.Reviews[family][0].Measurements, checked.Recheck.Results[0].Measurements)
	require.Len(t, checked.Recheck.EvidenceIDs, 4)
	require.Len(t, checked.Recheck.BaselineIDs, 2)
	// The remaining selector finding is independent of the contrast fix.
	remaining := runDesignRecheck(t, f, map[string]any{"family": "button"})
	require.Len(t, remaining.Recheck.Results, 1)
	row := remaining.Recheck.Results[0]
	require.Equal(t, checked.Findings[family][0].ID, row.Finding)
	require.Equal(t, "persistent", row.Status)
	require.Len(t, row.Measurements, 1)
	require.Equal(t, "Rule not tested inside .card", row.Measurements[0].Current)
}

// Save the full document and a video frame at the actual scroll position.
// Chrome's full-page capture always starts at the document origin.
func captureKiln(t *testing.T, view, out, family, detail string) {
	t.Helper()
	opts := append(chromedp.DefaultExecAllocatorOptions[:], chromedp.WindowSize(1440, 900))
	if os.Getenv("AGNT_CHROME_NO_SANDBOX") == "1" {
		opts = append(opts, chromedp.NoSandbox)
	}
	alloc, stop := chromedp.NewExecAllocator(t.Context(), opts...)
	defer stop()
	browser, closeBrowser := chromedp.NewContext(alloc)
	defer closeBrowser()
	ctx, cancel := context.WithTimeout(browser, 90*time.Second)
	defer cancel()
	run := func(actions ...chromedp.Action) {
		t.Helper()
		require.NoError(t, chromedp.Run(ctx, actions...))
	}
	run(chromedp.EmulateViewport(1440, 900))
	shot := func(name, sel string) {
		t.Helper()
		var frame, full []byte
		run(chromedp.WaitReady(sel, chromedp.ByQuery),
			chromedp.Evaluate(fmt.Sprintf(`(async()=>{
                await document.fonts.ready;
                await Promise.all([...document.images].map(img => {
                    img.loading = "eager";
                    return img.decode();
                }));
                const target = document.querySelector(%q);
                target.scrollIntoView({block:"start"});
                const bar = document.querySelector("#matrix>header");
                if (bar && target.id !== "matrix" && target.getBoundingClientRect().top < bar.getBoundingClientRect().bottom - 1)
                    throw new Error("Target under navigation: " + target.id);
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            })()`, sel), nil, func(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }),
			chromedp.CaptureScreenshot(&frame),
			// Reset sticky headers and navigation before the full-page shot.
			chromedp.Evaluate("window.scrollTo(0,0)", nil),
			chromedp.FullScreenshot(&full, 100))
		require.NoError(t, os.WriteFile(filepath.Join(out, "viewport", name+".png"), frame, 0644))
		require.NoError(t, os.WriteFile(filepath.Join(out, name+".png"), full, 0644))
	}
	if detail == "" {
		run(chromedp.Navigate(view + "?matrix=" + family))
		for _, width := range []int64{390, 1440} {
			run(chromedp.EmulateViewport(width, 900))
			name := "10-matrix-after-fix"
			if width == 390 {
				name += "-390"
			}
			shot(name, "#matrix")
			var above bool
			run(chromedp.Evaluate(`document.querySelector(".mx-review").getBoundingClientRect().bottom <= document.querySelector("#compare").getBoundingClientRect().top && document.documentElement.scrollWidth <= innerWidth`, &above))
			assert.True(t, above, "review above grid at %dpx", width)
		}
		run(chromedp.Click(".mx-review summary", chromedp.ByQuery))
		shot("12-focus-rechecked", ".mx-review")
		var tops []float64
		run(chromedp.Evaluate(`(()=>{
            const tops=[...document.querySelectorAll(".mx-rechecked a")].map(a=>{
                const r=document.createRange();r.selectNodeContents(a.lastChild);return r.getBoundingClientRect().top;
            });
            return tops;
        })()`, &tops))
		require.Len(t, tops, 7)
		assert.Less(t, slices.Max(tops)-slices.Min(tops), 1.0, "the resolved labels share a baseline: tops %v", tops)
		var explains bool
		run(chromedp.Click(".mx-accounting summary", chromedp.ByQuery), chromedp.Evaluate(`document.querySelector('.mx-report').innerText.includes('5,376 to 2,688') && document.querySelector('.mx-report').innerText.includes('plain :focus axis removed')`, &explains))
		assert.True(t, explains, "the disclosure explains the denominator change")
		return
	}
	run(chromedp.Navigate(view))
	shot("01-library", "body")
	component := "#component-" + family
	shot("02-components", "#components")
	var stageSized bool
	run(chromedp.Evaluate(fmt.Sprintf(`(()=>{
		const imgs = [...document.querySelectorAll(".stage img")];
		return imgs.length > 0 && imgs.every(img => img.naturalWidth > 0 && img.getBoundingClientRect().width <= Math.ceil(img.naturalWidth/%d)+1);
	})()`, designlib.PreviewScale), &stageSized))
	assert.True(t, stageSized, "variant previews render at CSS size, not 2x")
	var matrixURL string
	var overview bool
	run(chromedp.Evaluate(fmt.Sprintf(`document.querySelector(%q).href`, component+" header a"), &matrixURL),
		chromedp.Evaluate(`/\d+ states checked in isolation/.test(document.querySelector("#states").innerText) &&
			[...document.querySelectorAll(".plan")].some(p =>
				p.innerText.includes("7 of 7 variants · 42 of 42 core checks") &&
				p.innerText.includes("34 of 5,334 other combinations sampled — why?") &&
				!p.querySelector("details").open && !p.innerText.includes("Untested by category"))`, &overview))
	assert.True(t, overview, "overview shows core checks with accounting folded")
	require.Equal(t, view+"?matrix="+family+"#matrix", matrixURL)
	run(chromedp.Click(`a[href="?matrix=`+family+`#matrix"]`, chromedp.ByQuery))
	shot("03-matrix-top", "#matrix")
	var matrixSized bool
	run(chromedp.Evaluate(fmt.Sprintf(`(()=>{
		const imgs = [...document.querySelectorAll("#compare .mx-shot img")];
		return imgs.length > 0 && imgs.every(img => img.naturalWidth > 0 && img.getBoundingClientRect().width <= Math.ceil(img.naturalWidth/%d)+1);
	})()`, designlib.PreviewScale), &matrixSized))
	assert.True(t, matrixSized, "matrix state previews render at CSS size, not 2x")
	var headers, kinds []string
	run(chromedp.Evaluate(`[...document.querySelectorAll("#compare thead th")].map(th => th.textContent)`, &headers),
		chromedp.Evaluate(`[...document.querySelectorAll('section[aria-labelledby="findings"] .mx-card')].map(c => c.dataset.kind)`, &kinds))
	assert.Equal(t, []string{"Variant", "base", "hover", "keyboard focus", "disabled", "aria-disabled: true", "forced-colors: active"}, headers)
	assert.Equal(t, []string{"no_visible_focus", "contrast", "no_match"}, kinds)
	var accounting struct {
		Summary, Headline       string
		Open, CategoriesVisible bool
		CategoryRects           int
	}
	// Chrome can return layout rectangles for content inside closed details.
	// Check which text a reader sees in the report before and after the click.
	run(chromedp.Evaluate(`({
		summary: document.querySelector(".mx-accounting summary").innerText,
		open: document.querySelector(".mx-accounting").open,
		headline: document.querySelector(".mx-summary").textContent,
		categoryRects: document.querySelector(".mx-categories").getClientRects().length,
		categoriesVisible: document.querySelector(".mx-report").innerText.includes("Untested by category")
	})`, &accounting))
	t.Logf("Matrix summary=%q open=%t .mx-summary=%q category rects=%d categories visible=%t",
		accounting.Summary, accounting.Open, accounting.Headline, accounting.CategoryRects, accounting.CategoriesVisible)
	assert.Equal(t, "34 of 5,334 other combinations sampled — why?", accounting.Summary)
	assert.Equal(t, "7 of 7 variants · 42 of 42 core checks · 3 findings", accounting.Headline)
	assert.False(t, accounting.Open, "matrix accounting starts collapsed")
	assert.False(t, accounting.CategoriesVisible, "categories hidden until expanded")
	var revealed bool
	run(chromedp.Click(".mx-accounting summary", chromedp.ByQuery),
		chromedp.Evaluate(`document.querySelector(".mx-report").innerText.includes("Untested by category") &&
 document.querySelector(".mx-report").innerText.includes('exclusive "btn--sm" "btn--lg"') &&
 !document.querySelector(".mx-report").innerText.includes('badge--warn')`, &revealed),
		chromedp.Click(".mx-accounting summary", chromedp.ByQuery))
	assert.True(t, revealed, "the disclosure reveals categories and active exclusions")
	var labels bool
	run(chromedp.Evaluate(`(()=>{
 const names=[...document.querySelectorAll("#compare td a")];
 return document.querySelector(".mx-title a").hash.startsWith("#component-") &&
 document.querySelectorAll(".mx-switch a").length===7 &&
 ["Contrast 7.90:1, passes","WCAG has no contrast minimum for inactive controls"].every(text=>names.some(a=>a.title.includes(text)&&a.ariaLabel.includes(text))) &&
 getComputedStyle(document.querySelector(".mx-shot")).clipPath.includes("inset")
 })()`, &labels))
	assert.True(t, labels, "component navigation, measured labels and light preview crop")
	var extras bool
	run(chromedp.Evaluate(`document.querySelector(".mx-rendered").innerText==="42 core + 34 more = 76 states rendered"`, &extras))
	require.True(t, extras)
	run(chromedp.Click(".mx-rendered a", chromedp.ByQuery),
		chromedp.WaitReady("#records:target .mx-group", chromedp.ByQuery),
		chromedp.Evaluate(`document.querySelectorAll("#records tbody tr[id]").length===34 &&
 document.querySelectorAll("#records .mx-group").length>1`, &extras))
	assert.True(t, extras, "extra checks link leads to grouped evidence")
	run(chromedp.Navigate(matrixURL))
	// Follow the same in-page links as a reader. Scrolling alone would
	// leave the previous fragment selected in the sticky navigation.
	selectTab := func(fragment string) {
		t.Helper()
		link := fmt.Sprintf(`#matrix nav a[href$="%s"]`, fragment)
		var active bool
		run(chromedp.Click(link, chromedp.ByQuery),
			chromedp.WaitReady(fragment+":target", chromedp.ByQuery),
			chromedp.Evaluate(fmt.Sprintf(`getComputedStyle(document.querySelector(%q)).borderBottomWidth === "3px"`, link), &active))
		assert.True(t, active, "selected tab for %s", fragment)
		run(chromedp.Evaluate(`[...document.querySelectorAll("#records,#graph,#compare")].filter(s=>s.getClientRects().length).length===1`, &active))
		assert.True(t, active, "one panel for %s", fragment)
	}
	selectTab("#records")
	shot("04-matrix-evidence", "#records")
	var inline bool
	run(chromedp.Evaluate(`!document.querySelector('#records [data-status="Isolated"]') &&
		[...document.querySelectorAll('#records .mx-tag small')].some(e=>e.textContent==="Synthetic") &&
		[...document.querySelectorAll('#records .mx-ev-measure code, #records .mx-diff code')].some(e=>e.innerText.includes("color") && e.innerText.includes("→"))`, &inline))
	assert.True(t, inline, "synthetic tags and inline CSS")
	run(chromedp.Evaluate(fmt.Sprintf(`document.querySelector(%q).click()`, detail+" summary"), nil))
	run(chromedp.WaitReady(detail+" details[open]", chromedp.ByQuery))
	shot("05-node-detail", detail)
	var ordered bool
	run(chromedp.Evaluate(`(()=>{
 const detail=document.querySelector("#records details[open] .mx-detail")
 return detail.closest("tr").querySelectorAll(".mx-ev-pair .mx-shot").length===2 &&
 [...detail.querySelectorAll(":scope > details > summary")].map(s=>s.innerText).join("|")==="Related examples|Reachability|Matched rules|All longhand changes|Selector and assignment" &&
 !detail.querySelector("details[open]")
 })()`, &ordered))
	assert.True(t, ordered, "one finding and its pair above closed disclosures")
	run(chromedp.Evaluate(fmt.Sprintf(`document.querySelector(%q).click()`, detail+" summary"), nil))
	run(chromedp.Click("#matrix nav a:nth-child(2)", chromedp.ByQuery), chromedp.WaitReady(".mx-grid-title details[open]", chromedp.ByQuery))
	shot("06-compare", "#compare")
	var skipped bool
	run(chromedp.Evaluate(`!document.querySelector("#compare caption").innerText.includes("opacity") && document.querySelector("#compare").innerText.includes("Focus loss check skipped") && document.querySelector("#compare .mx-controls details summary").innerText.includes(document.querySelector('.mx-card .mx-subject').innerText)`, &skipped))
	assert.True(t, skipped, "forced colors needs a visible normal focus indicator")
	var axis string
	run(chromedp.Evaluate(`(()=>{
 const form=document.querySelector(".mx-controls form"), x=form.elements.x,y=form.elements.y;
 const disabled=(select,value)=>[...select.options].some(o=>o.value===value && o.disabled);
 if(!disabled(x,y.value)||!disabled(y,x.value)) return "";
 const hover=[...x.options].find(o=>o.text==="hover");
 x.value=hover.value;
 return x.value;
 })()`, &axis))
	require.NotEmpty(t, axis)
	run(chromedp.Click(".mx-controls button", chromedp.ByQuery),
		chromedp.WaitReady(`#compare select[name=x] option[value="`+axis+`"][selected]`, chromedp.ByQuery))
	run(chromedp.Navigate(matrixURL))
	selectTab("#graph")
	shot("07-graph", "#graph")
	var aligned bool
	run(chromedp.Evaluate(`(()=>{
		document.querySelector("#graph").scrollIntoView();
 const frames=[...document.querySelectorAll("#graph article")].map(card=>{
 const frame=card.querySelector(".mx-frame").getBoundingClientRect();
 return [frame.left,frame.top-card.getBoundingClientRect().top];
 });
 if(!frames.every(([x,y])=>Math.abs(x-frames[0][0])<1 && Math.abs(y-frames[0][1])<1)) return false;
 const aligned = cells => {
			const tops=[...cells].map(cell=>cell.getBoundingClientRect().top);
			return !tops.length || Math.max(...tops)-Math.min(...tops)<1;
		};
		return [...document.querySelectorAll('#graph .mx-pair, #compare tbody tr')].every(row=>aligned(row.querySelectorAll('.mx-frame')))
			&& document.querySelector('#graph').innerText.includes("Keyboard focus → with forced colors")
 && document.querySelector('#graph').innerText.includes("Already in the starting state: no visible focus")
 && document.querySelector('#graph').innerText.includes("measured pairs across all 7 variants")
 && document.querySelector('.mx-space').textContent.includes('5,300 untested synthetic combinations')
			&& document.querySelector('.mx-categories').textContent.includes('state + media')
			&& document.querySelectorAll('#compare [data-outcome="exempt"]').length===14
			&& document.querySelector('#matrix>header').getBoundingClientRect().top===0
			&& document.querySelector('#graph article[data-severity="High"]') && document.querySelector("#graph .mx-counts").textContent.includes("forced-colors")
			&& !document.querySelector('#matrix .mx-highlights')
            && document.querySelector('#compare').textContent.includes("Not tested inside .card")
            && document.querySelector('#compare .mx-grid-title h2').textContent.startsWith("Matrix");
	})()`, &aligned))
	assert.True(t, aligned, "aligned previews, practical coverage and outcome labels")

	selectTab("#matrix")
	run(chromedp.EmulateViewport(390, 900))
	shot("03-matrix-390", "#matrix")
	var accessible bool
	run(chromedp.Evaluate(`document.querySelectorAll(".mx-jumps li").length===3 &&
		document.querySelector(".mx-jumps").getBoundingClientRect().bottom < document.querySelector("#compare tbody").getBoundingClientRect().top &&
		document.querySelector("#compare tbody").getBoundingClientRect().top < 440`, &accessible))
	assert.True(t, accessible, "findings and grid on the first mobile screen")
	run(chromedp.Evaluate("window.scrollTo(0,0);document.querySelector('.mx-skip').focus()", nil), chromedp.KeyEvent(kb.Enter),
		chromedp.Evaluate("document.activeElement.id==='records'", &accessible))
	assert.True(t, accessible, "keyboard skip link")
	selectTab("#matrix")
	run(chromedp.Focus("#compare .mx-scroll", chromedp.ByQuery), chromedp.KeyEvent(kb.Tab),
		chromedp.Evaluate(`(()=>{let a=document.activeElement;return a===document.querySelector('#compare td a') && getComputedStyle(a).outlineStyle==='solid' && [...document.querySelectorAll('#compare td')].every(c=>c.getBoundingClientRect().right<=innerWidth)})()`, &accessible))
	assert.True(t, accessible, "visible keyboard focus and narrow grid")
	// Check both layouts without changing the dimensions of the tour files.
	selectTab("#matrix")
	run(emulation.SetEmulatedMedia().WithFeatures([]*emulation.MediaFeature{{Name: "prefers-color-scheme", Value: "dark"}}))
	for _, width := range []int64{1440, 390} {
		var fits bool
		var contrast float64
		var frame []byte
		run(chromedp.EmulateViewport(width, 900), chromedp.Evaluate(`document.activeElement.blur();window.scrollTo(0,0)`, nil),
			chromedp.Evaluate(`document.documentElement.scrollWidth <= innerWidth &&
      document.querySelector("#compare caption").getBoundingClientRect().height < 72 &&
      getComputedStyle(document.querySelector("#compare .mx-shot")).clipPath.includes("inset") &&
      [...document.querySelectorAll("#compare .mx-frame")].every(e=>getComputedStyle(e).backgroundImage==="none" && getComputedStyle(e).backgroundColor!=="rgb(255, 255, 255)") &&
      document.querySelector("#compare tbody").getBoundingClientRect().top < 440 &&
      matchMedia("(prefers-color-scheme: dark)").matches`, &fits),
			chromedp.Evaluate(`(()=>{
 const luminance = color => {
   const [r,g,b] = color.match(/[0-9.]+/g).map(v => {
     const c = Number(v)/255;
     return c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4;
   });
   return .2126*r+.7152*g+.0722*b;
 };
 return Math.min(...[...document.querySelectorAll('#matrix a, #matrix summary')].filter(a => a.getClientRects().length).map(a=>{
   let bg = a;
   while(bg.parentElement && getComputedStyle(bg).backgroundColor==='rgba(0, 0, 0, 0)') bg=bg.parentElement;
   const x=luminance(getComputedStyle(a).color), y=luminance(getComputedStyle(bg).backgroundColor);
   return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
 }));
 })()`, &contrast), chromedp.CaptureScreenshot(&frame))
		require.NoError(t, os.WriteFile(filepath.Join(out, "viewport", fmt.Sprintf("dark-%d.png", width)), frame, 0644))
		assert.True(t, fits, "Matrix layout at %d pixels", width)
		t.Logf("Dark Matrix minimum link contrast at %dpx: %.2f:1", width, contrast)
		require.GreaterOrEqual(t, contrast, 4.5)
	}
}
