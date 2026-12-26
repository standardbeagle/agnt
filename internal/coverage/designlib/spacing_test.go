package designlib

import (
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
	if strings.Count(asIs, "</style>") != 2 {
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
