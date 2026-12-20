package designlib

import (
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestCrawlView_EachPhase(t *testing.T) {
	now := time.Date(2026, 12, 20, 15, 0, 0, 0, time.UTC)
	plan := &CrawlPlan{Family: famB, Name: "button", States: 64, Variants: 7, Routes: []string{"/", "/settings"}, RoutesWithComponent: 7,
		Basis: "last crawl", BasisAt: now, OtherComponents: 4, NotPlanned: "18446744073709551616"}
	before := CrawlView{Family: famB, Name: "button", Plan: plan, RenderedAt: now.Add(-time.Hour), RenderedBy: "full crawl", OthersAt: now.Add(-24 * time.Hour), Now: now}
	with := func(change func(*CrawlView)) CrawlView {
		v := before
		change(&v)
		return v
	}
	for name, c := range map[string]struct {
		view      CrawlView
		want, not []string
	}{
		"before": {before, []string{"64 states on 2 pages", "7 variants", "7 pages show it", "14:00 today by a full crawl", "Replaces button's results only.", "4 other components keep theirs", "19 Dec 15:00", "18,446,744,073,709,551,616 further combinations are not planned", `value="start"`, "Crawl button", "Back to the map", "?matrix=" + famB}, []string{"http-equiv", `value="stop"`}},
		"free":   {with(func(v *CrawlView) { v.Free = true }), []string{"one component at a time"}, []string{"other components keep"}},
		"read":   {CrawlView{Selector: ".btn", Path: "/settings", Now: now}, []string{`value="plan"`, "/settings", ".btn"}, []string{"http-equiv", `value="start"`}},
		"reading": {CrawlView{Selector: ".btn", Path: "/settings", Now: now, Progress: &CrawlProgress{Running: true, Kind: "plan", Path: "/settings"}},
			[]string{`http-equiv="refresh"`, "/settings", `value="stop"`}, []string{`value="start"`}},
		"running": {with(func(v *CrawlView) {
			v.Progress = &CrawlProgress{Running: true, Kind: "component", Phase: "rendering states", PagesRead: 2, PagesTotal: 2, StatesDone: 9, StatesPlanned: 64, Elapsed: 12 * time.Second}
		}), []string{`http-equiv="refresh"`, "rendering states", "12s", `value="9" max="64"`, "9 of 64 states", `value="stop"`, "tabular-nums"}, []string{`value="start"`}},
		"stopped": {with(func(v *CrawlView) { v.Progress = &CrawlProgress{Kind: "component", Error: "the crawl was stopped <b>"} }),
			[]string{"the crawl was stopped &lt;b&gt;", `data-tone="stopped"`, "Stopped", "Nothing was changed.", "Try again"}, []string{"http-equiv"}},
		"failed": {with(func(v *CrawlView) { v.Progress = &CrawlProgress{Kind: "component", Error: "the crawl ran out of time"} }),
			[]string{"the crawl ran out of time", `data-tone="failed"`, "Failed", "Nothing was changed.", "Try again"}, []string{"http-equiv"}},
	} {
		t.Run(name, func(t *testing.T) {
			raw, err := RenderCrawlView(c.view, "Shop", "n0")
			require.NoError(t, err)
			page := string(raw)
			require.NotContains(t, page, "<script")
			require.NotContains(t, page, "ZgotmplZ")
			require.Contains(t, page, "@container")
			require.Equal(t, 1, strings.Count(page, "<h1>"))
			for _, want := range c.want {
				require.Contains(t, page, want)
			}
			for _, not := range c.not {
				require.NotContains(t, page, not)
			}
		})
	}
}

// The map says which component was refreshed, when, and that the others
// keep their own age.
func TestCrawlView_MatrixAgeLine(t *testing.T) {
	st, old := libraryStore(t)
	now := old.RenderedAt.Add(2 * time.Hour)
	matrix := func(family string) string {
		raw, err := RenderLibraryViewAt(st, "Shop", "n0", url.Values{"matrix": {family}}, now)
		require.NoError(t, err)
		return strings.Join(strings.Fields(string(raw)), " ")
	}
	mBefore := matrix(famB)
	require.Contains(t, mBefore, "by a full crawl")
	require.Contains(t, mBefore, `class="mx-crawl-btn" href="?crawl=`+famB+`"`)
	fresh := specGraph(familySpec{famB, 3, "#b8c2d0", true})
	rows, _ := fresh.FamilyEvidence(famB)
	fresh.Report(famB, rows, Finding{Kind: "no_match", Rule: ".card .btn:hover", Message: "no context", Contract: "context", Evidence: []int{1}})
	require.NoError(t, st.ApplyComponent(old, fresh, famB, nil, Refresh{At: now, Name: "button", Routes: 1}))
	mAfter := matrix(famB)
	require.Contains(t, mAfter, "by a component crawl")
	require.Contains(t, mAfter, "1 of 2 pages")
	require.Contains(t, mAfter, "full crawl, "+When(old.RenderedAt, now))
	require.Contains(t, mAfter, `<span class="mx-note-label">Needs a full crawl</span>`)
	require.Contains(t, mAfter, "This crawl read 1 of the 2 pages that show button.")
	require.Contains(t, matrix(famA), When(old.RenderedAt, now))
	require.NotContains(t, matrix(famA), "by a component crawl", "an untouched component keeps its own age")
}
