package designlib

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

func box(keys, values, sel string, n int) Box {
	return Box{Keys: strings.Split(keys, ","), Values: strings.Fields(values), FontSize: 16, N: n, Sel: sel}
}

func spacingPage(route string, boxes ...Box) Page {
	return Page{Route: route, Path: route, Obs: PageObs{Boxes: boxes}}
}

const (
	pad24 = "24px 24px 24px 24px 0px 0px 0px 0px - -"
	pad20 = "20px 20px 20px 20px 0px 0px 0px 0px - -"
)

func TestSpacingDifferences_AKindAgainstItself(t *testing.T) {
	groups, varied := spacingDifferences([]Page{
		spacingPage("/a", box(".card", pad24, "#a", 6)),
		// 20px is a common value on the site, so only comparing cards with
		// cards can see it.
		spacingPage("/b", box(".card,.price-card", pad20, "#b", 3), box(".panel", pad20, "#p", 30)),
	})
	if varied != 0 || len(groups) != 1 {
		t.Fatalf("want one difference, said once: %+v", groups)
	}
	g := groups[0]
	if g.Selector != ".card" || g.Prop != "padding" || g.Split || len(g.Versions) != 1 {
		t.Fatalf("%+v", g)
	}
	v := g.Versions[0]
	if v.Value != "20px" || v.Instead != "24px" || v.Sides != "all sides" || v.Uses != 3 || v.Routes[0] != "/b" ||
		len(v.Classes) != 1 || v.Classes[0] != ".price-card" || v.Examples[0].Sel != "#b" {
		t.Errorf("%+v", v)
	}
	if g.Usual == nil || g.Usual.Value != "24px" || g.Usual.Uses != 6 || g.Usual.FP == v.FP {
		t.Errorf("usual: %+v", g.Usual)
	}
}

func TestSpacingDifferences_WhatIsNotOne(t *testing.T) {
	small := box(".btn,.btn-sm", "4px 8px 4px 8px - - - - - -", "#s", 4)
	small.Mods = []string{"btn-sm"}
	em := box(".badge", "4px 8px 4px 8px - - - - - -", "#e", 1)
	em.FontSize = 32
	for name, boxes := range map[string][]Box{
		"a size class":         {box(".btn", "8px 16px 8px 16px - - - - - -", "#b", 9), small},
		"padding set in em":    {box(".badge", "2px 4px 2px 4px - - - - - -", "#d", 9), em},
		"auto margins":         {box(".wrap", "0px 0px 0px 0px 0px 0px 0px 0px - -", "#w", 5), box(".wrap", "0px 0px 0px 0px 0px - 0px - - -", "#v", 1)},
		"too few to say usual": {box(".x", pad24, "#1", 1), box(".x", pad20, "#2", 1)},
	} {
		if g, _ := spacingDifferences([]Page{spacingPage("/", boxes...)}); len(g) != 0 {
			t.Errorf("%s: %+v", name, g)
		}
	}
}

func TestSpacingDifferences_SplitHasNoUsual(t *testing.T) {
	groups, _ := spacingDifferences([]Page{
		spacingPage("/a", box(".field", "- - - - 0px 0px 16px 0px - -", "#a", 3)),
		spacingPage("/b", box(".field", "- - - - 0px 0px 14px 0px - -", "#b", 3)),
	})
	if len(groups) != 1 || !groups[0].Split || groups[0].Usual != nil || len(groups[0].Versions) != 2 {
		t.Fatalf("%+v", groups)
	}
	s := Summary{Differences: groups}
	if s.DifferenceCount() != 1 {
		t.Errorf("a split counts once, got %d", s.DifferenceCount())
	}
	// Five values: nothing to merge towards, and it is said, not dropped.
	var many []Box
	for _, v := range []string{"1px", "2px", "3px", "4px", "5px"} {
		many = append(many, box(".m", "- - - - - - "+v+" - - -", "#m"+v, 2))
	}
	if g, varied := spacingDifferences([]Page{spacingPage("/", many...)}); len(g) != 0 || varied != 1 {
		t.Errorf("%+v varied %d", g, varied)
	}
}

func TestSpacingDifferences_OneSide(t *testing.T) {
	groups, _ := spacingDifferences([]Page{spacingPage("/",
		box(".card", pad24, "#a", 6), box(".card", "24px 24px 32px 24px 0px 0px 0px 0px - -", "#b", 1))})
	if len(groups) != 1 || groups[0].Versions[0].Sides != "bottom" || groups[0].Usual.Value != "24px" || groups[0].Usual.Sides != "bottom" {
		t.Fatalf("%+v", groups)
	}
}

func TestBoxes_PageCannotInjectSelectorsOrValues(t *testing.T) {
	o := PageObs{V: 1, URL: "/", Boxes: []Box{
		box(".ok", pad24, "#a", 1),
		box(".x{color:red}", pad24, "#a", 1),
		box(".y", "url(x) 1px 1px 1px 1px 1px 1px 1px 1px 1px", "#a", 1),
		box(".z", "1px", "#a", 1),
		box("</style>", pad24, "#a", 1),
	}}
	if err := o.Validate(); err != nil {
		t.Fatal(err)
	}
	if len(o.Boxes) != 1 || o.Boxes[0].Keys[0] != ".ok" {
		t.Errorf("%+v", o.Boxes)
	}
}

// spacingStore holds one difference with both of its copies.
func spacingStore(t *testing.T) (*Store, SpacingGroup) {
	t.Helper()
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []PageObs{
		{V: 1, URL: "/a", Boxes: []Box{box(".card", pad24, "#a", 6)}},
		{V: 1, URL: "/b", Boxes: []Box{box(".card,.price-card", pad20, "#b", 3)}},
	} {
		if err := p.Validate(); err != nil {
			t.Fatal(err)
		}
		st.Add(p, time.Now())
	}
	g := st.Summary().Differences[0]
	copyOf := func(tag, pad string, rules ...SnapshotRule) Snapshot {
		return Snapshot{HTML: tag + "Hi</div>", CSS: ".card{color:red}</style><script>alert(1)</script>", Tag: tag, W: 300, H: 100,
			Display: "block", Rules: append([]SnapshotRule{{Sel: ".card", CSS: "color: red; padding: 24px;"}}, rules...),
			Padding: [4]float64{px(pad), px(pad), px(pad), px(pad)}}
	}
	if _, err := st.ReplaceSnapshots(map[string]Snapshot{
		g.Usual.FP:       copyOf(`<div class="card">`, "24px"),
		g.Versions[0].FP: copyOf(`<div class="card price-card">`, "20px", SnapshotRule{Sel: ".price-card", CSS: "padding: 20px; border: 0;"}),
	}); err != nil {
		t.Fatal(err)
	}
	return st, st.Summary().Differences[0]
}

func TestSnapshots_SayWhichRuleMakesTheDifference(t *testing.T) {
	st, g := spacingStore(t)
	v := g.Versions[0]
	if v.Fix != "Remove padding: 20px from .price-card" {
		t.Errorf("fix %q", v.Fix)
	}
	if len(v.CSS) != 2 || v.CSS[0] != (DiffLine{" ", ".card { padding: 24px; }"}) || v.CSS[1] != (DiffLine{"+", ".price-card { padding: 20px; }"}) {
		t.Errorf("css %+v", v.CSS)
	}
	if len(v.Tag) != 2 || v.Tag[0].Op != "-" || v.Tag[1].Op != "+" {
		t.Errorf("tag %+v", v.Tag)
	}
	// They survive a restart, and a new crawl's set replaces them.
	if err := st.Checkpoint(); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Snapshot(v.FP); err != nil {
		t.Error(err)
	}
	if _, err := st.ReplaceSnapshots(nil); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Snapshot(v.FP); err == nil || st.Summary().Differences[0].Versions[0].HasCopy {
		t.Error("an earlier crawl's copy is still served")
	}
	for _, bad := range []string{"../library", "", "ABCDEF12"} {
		if _, err := st.Snapshot(bad); err == nil {
			t.Errorf("%q was read", bad)
		}
	}
}

func TestRenderSnapshot_MergedAndContained(t *testing.T) {
	st, g := spacingStore(t)
	v := g.Versions[0]
	sn, err := st.Snapshot(v.FP)
	if err != nil {
		t.Fatal(err)
	}
	asIs, merged := string(RenderSnapshot(sn, g.Prop, v.Changes, false)), string(RenderSnapshot(sn, g.Prop, v.Changes, true))
	if !strings.Contains(asIs, "padding-top:20px!important") || !strings.Contains(merged, "padding-top:24px!important") {
		t.Errorf("as it is:\n%s\nmerged:\n%s", asIs, merged)
	}
	if strings.Count(asIs, "</style>") != 3 {
		t.Errorf("the app's CSS closed its style element:\n%s", asIs)
	}
	for _, want := range []string{"default-src 'none'", "sandbox allow-same-origin;"} {
		if !strings.Contains(SnapshotCSP+";", want) {
			t.Errorf("SnapshotCSP lacks %q", want)
		}
	}
	if strings.Contains(SnapshotCSP, "script") {
		t.Error("a saved copy may run script")
	}
}

// A stack whose first and last elements drop their outer margin, two to a
// form: every element leaves one side unset.
func TestSpacingDifferences_NoElementHasEverySide(t *testing.T) {
	first, last := "0px 0px 0px 0px - 0px 8px 0px - -", "0px 0px 0px 0px 8px 0px - 0px - -"
	odd := func(v string) string { return strings.ReplaceAll(v, "8px", "12px") }
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []PageObs{
		{V: 1, URL: "/a", Boxes: []Box{box(".field", first, "#a", 6), box(".field", last, "#b", 6)}},
		{V: 1, URL: "/b", Boxes: []Box{box(".field", odd(first), "#c", 1), box(".field", odd(last), "#d", 1)}},
	} {
		if err := p.Validate(); err != nil {
			t.Fatal(err)
		}
		st.Add(p, time.Now())
	}
	sum := st.Summary()
	if len(sum.Differences) != 1 {
		t.Fatalf("%+v", sum.Differences)
	}
	g := sum.Differences[0]
	if g.UsualValue != "8px" || g.UsualSides != "top and bottom" || g.Usual == nil || len(g.Usual.Changes) != 1 || len(g.Versions) != 2 {
		t.Errorf("%+v usual %+v", g, g.Usual)
	}
	// Even with no element to show for it, the page says the usual value.
	sum.Differences[0].Usual = nil
	html, err := RenderView(sum, "app", "n")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(html), "usually <b>8px</b> on top and bottom") {
		t.Error("the usual value is not on the page")
	}
}

func TestMergeAdvice_NamesARuleOnlyWhenRemovingItIsRight(t *testing.T) {
	pad := []SpacingChange{{"padding-top", "20px", "24px"}, {"padding-right", "20px", "24px"}, {"padding-bottom", "20px", "24px"}, {"padding-left", "20px", "24px"}}
	bottom := []SpacingChange{{"margin-bottom", "20px", "24px"}}
	own := map[string]bool{".price-card": true, ".x": true, ".m-card": true, ".event-section h2": true}
	line := func(op, s string) DiffLine { return DiffLine{op, s} }
	for name, c := range map[string]struct {
		changes []SpacingChange
		css     []DiffLine
		own     map[string]bool
		want    string
	}{
		"its own rule":             {pad, []DiffLine{line("+", ".price-card { padding: 20px; }")}, own, "Remove padding: 20px from .price-card"},
		"a heading in its section": {bottom, []DiffLine{line("+", ".event-section h2 { margin-bottom: 20px; }")}, own, "Set it to 24px (bottom). It is set by .event-section h2, which may style other elements too"},
		"a utility":                {pad, []DiffLine{line("+", ".p-5 { padding: 20px; }")}, own, "Take the class p-5 off this element"},
		"a shared rule":            {pad, []DiffLine{line("+", ".promo, .hero { padding: 20px; }")}, own, "Set it to 24px. It is set by .promo, .hero, which may style other elements too"},
		"a class elsewhere":        {pad, []DiffLine{line("+", ".promo { padding: 20px; }")}, own, "Set it to 24px. It is set by .promo, which may style other elements too"},
		"a tag":                    {bottom, []DiffLine{line("+", "article { margin-bottom: 20px; }")}, own, "Set it to 24px (bottom). It is set by article, which may style other elements too"},
		"any child":                {bottom, []DiffLine{line("+", ".stack > * { margin-bottom: 20px; }")}, own, "Set it to 24px (bottom). It is set by .stack > *, which may style other elements too"},
		"centred":                  {bottom, []DiffLine{line("+", ".x { margin: 0px auto 20px; }")}, own, "Set it to 24px (bottom) in .x"},
		"about another side":       {bottom, []DiffLine{line("+", ".x { margin-top: 0px; }")}, own, "Set it to 24px (bottom)"},
		"another value":            {bottom, []DiffLine{line("+", ".x { margin: 0px; }")}, own, "Set it to 24px (bottom)"},
		"one side of it":           {pad, []DiffLine{line("+", ".x { padding-top: 20px; }")}, own, "Set it to 24px"},
		"a variable":               {bottom, []DiffLine{line("+", ".x { margin-block: var(--s); }")}, own, "Remove margin-block: var(--s) from .x"},
		"a class like a utility":   {pad, []DiffLine{line("+", ".m-card { padding: 20px; }")}, own, "Remove padding: 20px from .m-card"},
		"another utility":          {pad, []DiffLine{line("-", ".p-6 { padding: 24px; }"), line("+", `.md\:p-5 { padding: 20px; }`)}, own, "Use the class p-6 here instead of md:p-5"},
	} {
		v := SpacingVersion{Changes: c.changes, CSS: c.css, own: c.own}
		v.Value, v.Instead, v.Sides = describeChanges(c.changes)
		if got := mergeAdvice(v, "", true); got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

func TestSnapshots_AnInterruptedCrawlKeepsThemMarkedOld(t *testing.T) {
	st, g := spacingStore(t)
	fp, usual := g.Versions[0].FP, g.Usual.FP
	missing, err := st.ReplaceSnapshots(map[string]Snapshot{usual: {HTML: "<div></div>", Tag: "<div>", W: 1, H: 1}}, usual, fp, "0badf00d")
	if err != nil || missing != 1 {
		t.Fatalf("missing %d, %v", missing, err)
	}
	g = st.Summary().Differences[0]
	if v := g.Versions[0]; !v.HasCopy || !strings.Contains(v.Partial, "earlier crawl") || g.Usual.Partial != "" {
		t.Errorf("version %+v usual %+v", v, g.Usual)
	}
	if _, err := st.Snapshot(fp); err != nil {
		t.Error(err)
	}
	if _, err := st.ReplaceSnapshots(nil, usual); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(st.snapshotFile(fp)); !os.IsNotExist(err) {
		t.Error("a copy nothing wants is still on disk")
	}
}

func TestPruneGone_BeforeChoosingCopies(t *testing.T) {
	st, _ := spacingStore(t)
	st.BeginCrawl([]string{"/"}, false)
	for _, u := range []string{"/c", "/d"} {
		p := PageObs{V: 1, URL: u, Boxes: []Box{box(".card", pad24, "#a", 6)}}
		if err := p.Validate(); err != nil {
			t.Fatal(err)
		}
		st.Add(p, time.Now())
	}
	done := Crawl{Start: []string{"/"}, Stopped: "done"}
	st.PruneGone(done)
	if byPath, _ := st.Summary().SnapshotsWanted(); len(byPath) != 0 {
		t.Errorf("copies wanted from pages that are gone: %v", byPath)
	}
	st.EndCrawl(done)
	if p := st.Summary().Crawl.Pruned; len(p) != 2 {
		t.Errorf("pruned %v", p)
	}
}

func TestRenderView_SaysWhenSpacingWasNotCompared(t *testing.T) {
	old := Page{Route: "/a", Path: "/a", Obs: PageObs{V: 1, URL: "/a"}}
	fresh := Page{Route: "/b", Path: "/b", Obs: PageObs{V: 1, URL: "/b", Boxes: []Box{box(".card", pad24, "#a", 6)}}}
	plain := Page{Route: "/c", Path: "/c", Obs: PageObs{V: 1, URL: "/c", BoxesRead: true}} // no classes at all
	for _, c := range []struct {
		pages []Page
		want  string
	}{
		{[]Page{old}, "Not compared yet"},
		{[]Page{old, fresh}, "Spacing was read on 1 of 2 pages"},
		{[]Page{fresh, plain}, "No differences: every kind"},
	} {
		html, err := RenderView(Summarize(c.pages, nil), "app", "n")
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(html), c.want) || strings.Contains(string(html), "No differences: every kind") != strings.HasPrefix(c.want, "No differences") {
			t.Errorf("%d pages: want only %q", len(c.pages), c.want)
		}
	}
}

func TestOwnSelectors(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p := PageObs{V: 1, URL: "/a", Boxes: []Box{box(".card,.price", pad24, "#a", 1), box(".card,.wide", pad24, "#b", 1), box(".hero,.wide", pad24, "#c", 1)}}
	if err := p.Validate(); err != nil {
		t.Fatal(err)
	}
	st.Add(p, time.Now())
	kindsOf := func(pages []Page) map[string][]placedBox {
		kinds, id := map[string][]placedBox{}, 0
		for i := range pages {
			for _, b := range pages[i].Obs.Boxes {
				for _, k := range b.Keys {
					kinds[k] = append(kinds[k], placedBox{Box: b, id: id, page: &pages[i]})
				}
				id++
			}
		}
		return kinds
	}
	pages := st.Pages()
	own := ownSelectors(kindsOf(pages), ".card")
	if !own[".price"] || !own[".card"] || own[".wide"] || own[".hero"] {
		t.Errorf("own %v", own)
	}
	pages[0].Obs.BoxesTotal = 9 // some were left out: nothing is certain
	if own := ownSelectors(kindsOf(pages), ".card"); len(own) != 0 {
		t.Errorf("own of a capped page %v", own)
	}
}

// The largest library: 200 pages of 200 elements.
func BenchmarkSpacingDifferences_Largest(b *testing.B) {
	pages := make([]Page, 200)
	for i := range pages {
		boxes := make([]Box, 200)
		for j := range boxes {
			v := pad24
			if (i+j)%50 == 0 {
				v = pad20
			}
			boxes[j] = box(fmt.Sprintf(".k%d,.p%d-%d", j, i, j), v, "#x", 1)
		}
		pages[i] = spacingPage(fmt.Sprintf("/p%d", i), boxes...)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		spacingDifferences(pages)
	}
}
