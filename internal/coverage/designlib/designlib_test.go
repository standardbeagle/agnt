package designlib

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

func use(n int, ex ...string) TokenUse { return TokenUse{N: n, Ex: ex} }

// page builds a validated observation for a path.
func page(t *testing.T, path string, tokens map[string]map[string]TokenUse, comps ...PageComponent) PageObs {
	t.Helper()
	o := PageObs{V: 1, URL: path, Title: "T " + path, W: 1280, H: 800, Tokens: tokens, Components: comps}
	if err := o.Validate(); err != nil {
		t.Fatalf("validate %s: %v", path, err)
	}
	return o
}

func btn(fp, bg string, n int) PageComponent {
	return PageComponent{FP: fp, Family: "aaaa0001", Kind: "button", Name: "btn-primary", N: n, Sel: "main > button",
		Style: Style{BG: bg, Color: "#ffffff", Radius: "6px", Padding: "8px 16px 8px 16px", Font: "Inter 14px 600"}, Rect: &Rect{X: 1, Y: 2, W: 80, H: 36}}
}

// shop is a three-page app with one planted drift of each kind.
func shop(t *testing.T) []Page {
	t.Helper()
	at := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	mk := func(path string, o PageObs) Page { return Page{Route: path, Path: path, VisitedAt: at, Obs: o} }
	common := func(extra map[string]map[string]TokenUse) map[string]map[string]TokenUse {
		tk := map[string]map[string]TokenUse{
			"color_text":       {"#111827": use(20, "p"), "#6b7280": use(6, "small")},
			"color_background": {"#ffffff": use(5, "body"), "#2563eb": use(4, "main > button")},
			"color_border":     {"#e5e7eb": use(6, ".card")},
			"font_family":      {"Inter": use(26, "p")},
			"text_style":       {"Inter 16px/24px 400": use(12, "p"), "Inter 32px/40px 700": use(2, "h1")},
			"font_size":        {"16px": use(12, "p"), "32px": use(2, "h1"), "14px": use(4, "button")},
			"spacing":          {"8px": use(20, "button"), "16px": use(30, ".card"), "24px": use(6, "section")},
			"radius":           {"6px": use(8, "button"), "12px": use(8, ".card"), "9999px": use(2, ".badge")},
			"shadow":           {"0px 1px 2px rgba(0, 0, 0, 0.05)": use(3, ".card")},
		}
		for k, m := range extra {
			for v, u := range m {
				tk[k][v] = u
			}
		}
		return tk
	}
	return []Page{
		mk("/", page(t, "/", common(nil), btn("b0000001", "#2563eb", 4))),
		mk("/products", page(t, "/products", common(nil), btn("b0000001", "#2563eb", 6))),
		// /checkout drifts: a #2463eb button, 15px padding, a 5px radius, "inter".
		mk("/checkout", page(t, "/checkout", common(map[string]map[string]TokenUse{
			"color_background": {"#2463eb": use(1, "#pay")},
			"spacing":          {"15px": use(2, ".summary")},
			"radius":           {"11px": use(1, ".summary")},
			"font_family":      {"inter": use(1, ".legal")},
		}), btn("b0000001", "#2563eb", 2), btn("b0000002", "#2463eb", 1))),
	}
}

func TestSummarize_TokensCountedAcrossPages(t *testing.T) {
	s := Summarize(shop(t), nil)
	if s.Pages != 3 {
		t.Fatalf("pages %d", s.Pages)
	}
	var blue *Token
	for i := range s.Colors {
		if s.Colors[i].Value == "#2563eb" {
			blue = &s.Colors[i]
		}
	}
	if blue == nil || blue.Uses != 12 || blue.Pages != 3 || blue.Roles["background"] != 12 {
		t.Fatalf("#2563eb = %+v", blue)
	}
	if blue.Name != "primary" {
		t.Errorf("the most used saturated button background is named %q, want primary", blue.Name)
	}
	if len(blue.Examples) == 0 || blue.Examples[0].Sel != "main > button" {
		t.Errorf("examples %+v", blue.Examples)
	}
	if s.SpacingGrid.Base != 4 {
		t.Errorf("spacing grid %+v, want 4px", s.SpacingGrid)
	}
}

// An 8px system's 4px and 12px half-steps are on its grid; a value off the
// grid that the site uses a lot is a decision, not drift.
func TestSummarize_GridKeepsHalfStepsAndCommonValues(t *testing.T) {
	at := time.Now()
	pages := []Page{{Route: "/", Path: "/", VisitedAt: at, Obs: page(t, "/", map[string]map[string]TokenUse{
		"spacing": {"8px": use(40), "16px": use(40), "4px": use(6), "12px": use(30), "10px": use(12), "13px": use(1)},
	})}}
	s := Summarize(pages, nil)
	if s.SpacingGrid.Base != 4 {
		t.Fatalf("grid %+v", s.SpacingGrid)
	}
	for _, v := range []string{"4px", "12px", "10px"} {
		if o := outlierFor(s, "spacing", v); o != nil {
			t.Errorf("%s flagged: %+v", v, o)
		}
	}
	if o := outlierFor(s, "spacing", "13px"); o == nil {
		t.Error("13px, used once off the 4px grid, is not flagged")
	}
	only8 := []Page{{Route: "/", Path: "/", VisitedAt: at, Obs: page(t, "/", map[string]map[string]TokenUse{"spacing": {"8px": use(5), "16px": use(5)}})}}
	if g := Summarize(only8, nil).SpacingGrid; g.Base != 8 {
		t.Errorf("all-8px spacing grid %+v", g)
	}
}

// The content frame's marker is agnt's, never part of the app's path.
func TestValidate_StripsAgntFrameMarker(t *testing.T) {
	o := PageObs{V: 1, URL: "/checkout?__devtool_frame=3ff05a7ed821", Links: []string{"/a?x=1&__devtool_frame=ab", "/b?__devtool_frame=cd"}}
	if err := o.Validate(); err != nil {
		t.Fatal(err)
	}
	if o.URL != "/checkout" || o.Links[0] != "/a?x=1" || o.Links[1] != "/b" {
		t.Errorf("url %q links %v", o.URL, o.Links)
	}
}

func outlierFor(s *Summary, kind, value string) *Outlier {
	for i := range s.Outliers {
		if s.Outliers[i].Kind == kind && s.Outliers[i].Value == value {
			return &s.Outliers[i]
		}
	}
	return nil
}

func TestSummarize_FindsEachPlantedDrift(t *testing.T) {
	s := Summarize(shop(t), nil)
	for _, c := range []struct{ kind, value, nearest string }{
		{"color", "#2463eb", "#2563eb"},
		{"spacing", "15px", "16px"},
		{"radius", "11px", "12px"},
		{"font_family", "inter", "Inter"},
	} {
		o := outlierFor(s, c.kind, c.value)
		if o == nil {
			t.Errorf("no %s outlier for %s; outliers %+v", c.kind, c.value, s.Outliers)
			continue
		}
		if o.Nearest != c.nearest {
			t.Errorf("%s %s: nearest %q, want %q", c.kind, c.value, o.Nearest, c.nearest)
		}
		if len(o.Routes) != 1 || o.Routes[0] != "/checkout" {
			t.Errorf("%s %s: routes %v, want [/checkout]", c.kind, c.value, o.Routes)
		}
	}
	// The variant: a button that differs from the main one only in a near blue.
	var variant *Outlier
	for i := range s.Outliers {
		if s.Outliers[i].Kind == "variant" {
			variant = &s.Outliers[i]
		}
	}
	if variant == nil || !strings.Contains(variant.Why, "#2463eb instead of #2563eb") {
		t.Fatalf("variant outlier %+v", variant)
	}
	if variant.FP != "b0000002" {
		t.Errorf("variant outlier names fp %q", variant.FP)
	}
	html, _ := RenderView(s, "Shop", "n")
	if !strings.Contains(string(html), `<div class="flag">off-system</div><div class="dim">button `) {
		t.Error("the drifted variant is not marked on its component card")
	}
}

// Near misses: distinct values that are far apart, or used about as often,
// are system values, not drift.
func TestSummarize_NoOutlierForDistinctOrBalancedValues(t *testing.T) {
	s := Summarize(shop(t), nil)
	for _, v := range []string{"14px", "16px", "32px"} {
		if o := outlierFor(s, "font_size", v); o != nil {
			t.Errorf("font size %s flagged: %+v", v, o)
		}
	}
	at := time.Now()
	balanced := []Page{{Route: "/", Path: "/", VisitedAt: at, Obs: page(t, "/", map[string]map[string]TokenUse{
		"color_text": {"#111111": use(5), "#121212": use(4)},
	})}}
	if got := Summarize(balanced, nil).Outliers; len(got) != 0 {
		t.Errorf("two near colours used about equally are flagged: %+v", got)
	}
}

func TestSummarize_ComponentFamiliesAndVariants(t *testing.T) {
	s := Summarize(shop(t), map[string]bool{"b0000001": true})
	if len(s.Components) != 1 {
		t.Fatalf("components %+v", s.Components)
	}
	c := s.Components[0]
	if c.Name != "btn-primary" || c.Uses != 13 || c.Pages != 3 || len(c.Variants) != 2 {
		t.Fatalf("component %+v", c)
	}
	main := c.Variants[0]
	if main.FP != "b0000001" || !main.Shot || main.Uses != 12 || main.Height != 36 {
		t.Errorf("main variant %+v", main)
	}
	if main.Contrast < 4.5 {
		t.Errorf("white on #2563eb contrast %.2f", main.Contrast)
	}
}

func TestFamilyAndVariantNames(t *testing.T) {
	if got := familyName(map[string]int{"btn-primary": 9, "btn-ghost": 6, "pay-btn": 1}, "button"); got != "btn" {
		t.Errorf("family %q, want btn", got)
	}
	if got := familyName(map[string]int{"primary": 5, "ghost": 5}, "button"); got != "button" {
		t.Errorf("family %q, want the kind", got)
	}
	comps := []Component{{Name: "btn", Kind: "button", Variants: []Variant{
		{Name: "btn-primary", Style: Style{BG: "#2563eb"}}, {Name: "btn-ghost"}, {Name: "button", Style: Style{BG: "#ffffff"}}, {Name: "btn-ghost"}}}}
	nameVariants(comps, []Token{{Value: "#ffffff", Name: "background"}})
	var got []string
	for _, v := range comps[0].Variants {
		got = append(got, v.Name)
	}
	// Own names stay; a clash or a classless variant is named by what tells
	// it apart.
	if strings.Join(got, ",") != "btn-primary,btn-outline,btn-background,btn-outline-2" {
		t.Errorf("variant names %v", got)
	}
}

func TestSummarize_SiteVarNamesWin(t *testing.T) {
	pages := shop(t)
	pages[0].Obs.Vars = map[string]VarValue{"--brand-blue": {Raw: "hsl(221 83% 53%)", Color: "#2563eb"}, "--space-4": {Raw: "1rem", Length: "16px"}, "--radius-lg": {Raw: "0.5rem", Length: "8px"}}
	s := Summarize(pages, nil)
	for _, c := range s.Colors {
		if c.Value == "#2563eb" && (c.Name != "brand-blue" || c.Var != "--brand-blue") {
			t.Errorf("#2563eb named %q var %q", c.Name, c.Var)
		}
	}
	for _, sp := range s.Spacing {
		if sp.Value == "16px" && sp.Name != "space-4" {
			t.Errorf("16px named %q", sp.Name)
		}
	}
	// --radius-lg is 8px, but it does not name 8px of spacing.
	for _, sp := range s.Spacing {
		if sp.Value == "8px" && sp.Var != "" {
			t.Errorf("8px spacing took the radius property %q", sp.Var)
		}
	}
	// The fix names the site's own property.
	o := outlierFor(s, "color", "#2463eb")
	if o == nil || o.NearestVar != "--brand-blue" || o.Fix != "use var(--brand-blue) (#2563eb) instead of #2463eb" {
		t.Errorf("fix %+v", o)
	}
	if o := outlierFor(s, "radius", "11px"); o == nil || o.Fix != "use 12px instead of 11px" {
		t.Errorf("radius fix %+v", o)
	}
}

func TestValidate_RefusesAndClamps(t *testing.T) {
	bad := []PageObs{
		{V: 2, URL: "/"},
		{V: 1, URL: "https://evil.example/"},
		{V: 1, URL: "//evil.example/x"},
		{V: 1, URL: "/", W: 20000},
	}
	for _, o := range bad {
		if err := o.Validate(); err == nil {
			t.Errorf("accepted %+v", o)
		}
	}
	o := PageObs{V: 1, URL: "/x", Title: "Hi‮\x00 there" + strings.Repeat("a", 500),
		Tokens: map[string]map[string]TokenUse{"bogus": {"x": use(1)}, "spacing": {"8px": use(2, strings.Repeat("s", 900))}},
		Vars:   map[string]VarValue{"--ok": {Raw: "1px", Length: "1px"}, "bad name": {Raw: "x"}, "--agnt-x": {Raw: "1px", Length: "1px;}"}},
		Components: []PageComponent{
			{FP: "zzzz", Family: "aaaa0001", Kind: "button", N: 1},
			{FP: "aaaa0002", Family: "aaaa0001", Kind: "script", N: 1},
			{FP: "aaaa0003", Family: "aaaa0001", Kind: "button", N: 1, Name: "<img onerror>"},
		},
		Links: []string{"/ok", "https://x/", "//x/y"}}
	if err := o.Validate(); err != nil {
		t.Fatal(err)
	}
	if strings.ContainsAny(o.Title, "‮\x00") || len(o.Title) > MaxTitleLen {
		t.Errorf("title %q", o.Title)
	}
	if _, ok := o.Tokens["bogus"]; ok {
		t.Error("unknown token kind kept")
	}
	if len(o.Tokens["spacing"]["8px"].Ex[0]) > MaxSelectorLen {
		t.Error("selector not capped")
	}
	if len(o.Components) != 1 || o.Components[0].Name != "button" {
		t.Errorf("components %+v", o.Components)
	}
	if len(o.Links) != 1 || len(o.Vars) != 2 {
		t.Errorf("links %v vars %v", o.Links, o.Vars)
	}
}

func TestStore_PersistsReplacesAndCaps(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	st.Add(page(t, "/orders/17", nil), at)
	st.Add(page(t, "/orders/18", nil), at.Add(time.Second)) // same route: replaces
	if ps := st.Pages(); len(ps) != 1 || ps[0].Route != "/orders/:id" || ps[0].Path != "/orders/18" {
		t.Fatalf("pages %+v", ps)
	}
	for i := 0; i < MaxPages+5; i++ {
		st.Add(page(t, "/p"+string(rune('a'+i%26))+"/x"+strings.Repeat("y", i/26), nil), at.Add(time.Duration(i+2)*time.Second))
	}
	if n := len(st.Pages()); n != MaxPages {
		t.Fatalf("kept %d pages, cap %d", n, MaxPages)
	}
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(filepath.Join(Dir(dir), "library.json"))
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("library.json %v %v", fi, err)
	}
	if gi, _ := os.ReadFile(filepath.Join(Dir(dir), ".gitignore")); string(gi) != "*\n" {
		t.Errorf(".gitignore %q", gi)
	}
	again, err := Open(dir)
	if err != nil || len(again.Pages()) != MaxPages {
		t.Fatalf("reopen: %v, %d pages", err, len(again.Pages()))
	}
}

func TestStore_ShotsArePNGAndBudgeted(t *testing.T) {
	st, _ := Open(t.TempDir())
	png := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, 100)...)
	if err := st.PutShot("0123abcd", png); err != nil {
		t.Fatal(err)
	}
	if st.ShotFile("0123abcd.png") == "" || st.ShotFile("../x.png") != "" || st.ShotFile("0123abcd.png/../../x") != "" {
		t.Error("ShotFile resolution")
	}
	if err := st.PutShot("0123abce", []byte("<svg>")); err == nil {
		t.Error("accepted a non-PNG")
	}
	if err := st.PutShot("../../etc", png); err == nil {
		t.Error("accepted a bad fingerprint")
	}
	big := append([]byte("\x89PNG\r\n\x1a\n"), make([]byte, MaxShotBytes)...)
	if err := st.PutShot("0123abcf", big); !errors.Is(err, ErrShotBudget) {
		t.Errorf("oversized shot: %v", err)
	}
}

func TestStore_VariantShotSize2xAndLegacy1x(t *testing.T) {
	encode := func(w, h int) []byte {
		var buf bytes.Buffer
		if err := png.Encode(&buf, image.NewNRGBA(image.Rect(0, 0, w, h))); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}

	// New 2x crawl: a 100x40 CSS px preview captured at PreviewScale has
	// physical PNG bounds 200x80 and renders with width="100" height="40".
	dir2x := t.TempDir()
	st, err := Open(dir2x)
	if err != nil {
		t.Fatal(err)
	}
	obs := page(t, "/", map[string]map[string]TokenUse{}, btn("b0000001", "#2563eb", 2))
	st.Add(obs, time.Now())
	if err := st.PutShot("b0000001", encode(100*PreviewScale, 40*PreviewScale)); err != nil {
		t.Fatal(err)
	}
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir2x)
	if err != nil {
		t.Fatal(err)
	}
	sum := reopened.Summary()
	v := sum.Components[0].Variants[0]
	if v.ShotWidth != 100 || v.ShotHeight != 40 {
		t.Fatalf("variant shot CSS size = %dx%d, want 100x40", v.ShotWidth, v.ShotHeight)
	}
	html, err := RenderView(sum, "App", "nonce")
	if err != nil {
		t.Fatal(err)
	}
	wantImg := `<img src="` + ShotsPath + `b0000001.png" width="100" height="40"`
	if !strings.Contains(string(html), wantImg) {
		t.Fatalf("rendered page missing CSS-sized 2x img %q", wantImg)
	}

	// Legacy 1x library: no shot_size field on disk, 1x variant PNG and 1x
	// state PNG in StateGraph. Opening succeeds; variant img omits width/height
	// (displays at natural 1x CSS size) and Matrix still sizes from CSS PadRect.
	dir1x := t.TempDir()
	legacy, err := Open(dir1x)
	if err != nil {
		t.Fatal(err)
	}
	legacy.Add(obs, time.Now())
	variant1x := encode(100, 40)
	if err := legacy.PutShot("b0000001", variant1x); err != nil {
		t.Fatal(err)
	}
	state1x := encode(112, 52)
	stateKey, err := legacy.PutStateShot(state1x)
	if err != nil {
		t.Fatal(err)
	}
	g := NewStateGraph()
	e := Evidence{
		Example:   ExampleIdentity{Route: "/", Selector: "main > button", Family: "aaaa0001", BaseFP: "b0000001"},
		Key:       NewAssignment().LogicalKey(),
		Env:       Environment{ViewportW: 1280, Chrome: "Chrome/123"},
		Render:    "pure",
		Origin:    "rendered",
		Reachable: "unknown",
		Longhands: map[string]string{"color": "#ffffff"},
		PadRect:   Rect{X: 0, Y: 0, W: 112, H: 52},
		Subject:   Rect{X: 6, Y: 6, W: 100, H: 40},
		Shot:      stateKey,
	}
	g.Add(e)
	if err := legacy.SetStateGraph(g); err != nil {
		t.Fatal(err)
	}
	// Strip shot_size to simulate a library written before 2x previews.
	legacy.data.ShotSize = nil
	if err := legacy.Save(); err != nil {
		t.Fatal(err)
	}
	readLegacy, err := Open(dir1x)
	if err != nil {
		t.Fatalf("opening legacy 1x library failed: %v", err)
	}
	legacySum := readLegacy.Summary()
	lv := legacySum.Components[0].Variants[0]
	if lv.ShotWidth != 0 || lv.ShotHeight != 0 {
		t.Fatalf("legacy 1x variant got unexpected shot size %dx%d", lv.ShotWidth, lv.ShotHeight)
	}
	legacyHTML, err := RenderView(legacySum, "App", "nonce")
	if err != nil {
		t.Fatal(err)
	}
	wantLegacyImg := `<img src="` + ShotsPath + `b0000001.png" alt=`
	if !strings.Contains(string(legacyHTML), wantLegacyImg) {
		t.Fatalf("legacy 1x variant img should omit width/height, want %q", wantLegacyImg)
	}
	matrixHTML, err := RenderLibraryView(readLegacy, "App", "nonce", url.Values{"matrix": {"aaaa0001"}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(matrixHTML), ".shot-1{width:110px;aspect-ratio:110/50;") {
		t.Fatalf("legacy 1x matrix preview missing CSS-pixel crop rule")
	}
}

func TestDesignMD_FrontMatterAndSections(t *testing.T) {
	s := Summarize(shop(t), nil)
	md := string(DesignMD(s, `Shop "beta"`))
	if !strings.HasPrefix(md, "---\nversion: alpha\nname: \"Shop \\\"beta\\\"\"\n") {
		t.Fatalf("front matter start:\n%s", md[:120])
	}
	for _, want := range []string{
		"colors:\n", "  \"primary\": \"#2563eb\"", "typography:\n", "fontFamily: \"Inter\"", "Observed corner radii", "Observed spacing",
		"components:\n", "backgroundColor: \"{colors.primary}\"", "rounded: \"",
		"## Overview", "## Colors", "## Typography", "## Layout", "## Shapes", "## Components", "## Do's and Don'ts",
		"Don't (color, high): #2463eb is a near-duplicate", GeneratedMarker,
	} {
		if !strings.Contains(md, want) {
			t.Errorf("DESIGN.md lacks %q", want)
		}
	}
	// Off-system values never become tokens.
	front := md[:strings.Index(md[4:], "---\n")+4]
	for _, off := range []string{"#2463eb", "15px", "11px"} {
		if strings.Contains(front, off) {
			t.Errorf("off-system %s is in the token block", off)
		}
	}
	// Section order follows the spec.
	order := []string{"## Overview", "## Colors", "## Typography", "## Layout", "## Shapes", "## Components", "## Do's and Don'ts"}
	last := -1
	for _, h := range order {
		i := strings.Index(md, h)
		if i < last {
			t.Errorf("%s out of order", h)
		}
		last = i
	}
}

// The front matter is valid YAML, every token reference resolves, and
// selectors are copyable (no HTML entities in code spans).
func TestDesignMD_ParsesAndResolves(t *testing.T) {
	s := Summarize(shop(t), nil)
	md := string(DesignMD(s, "Shop"))
	end := strings.Index(md[4:], "\n---\n") + 4
	var fm map[string]any
	if err := yaml.Unmarshal([]byte(md[4:end]), &fm); err != nil {
		t.Fatalf("front matter is not YAML: %v\n%s", err, md[:end])
	}
	for _, sec := range []string{"colors", "typography", "components"} {
		if _, ok := fm[sec].(map[string]any); !ok {
			t.Errorf("section %s missing or not a map", sec)
		}
	}
	refRe := regexp.MustCompile(`^\{(colors|rounded|spacing|typography)\.([^}]+)\}$`)
	for name, c := range fm["components"].(map[string]any) {
		for prop, v := range c.(map[string]any) {
			str, _ := v.(string)
			if m := refRe.FindStringSubmatch(str); m != nil {
				if _, ok := fm[m[1]].(map[string]any)[m[2]]; !ok {
					t.Errorf("components.%s.%s refers to missing %s", name, prop, str)
				}
			}
		}
	}
	if strings.Contains(md, "&gt;") || strings.Contains(md, "\\_") {
		t.Error("selectors are escaped inside code spans")
	}
	if !strings.Contains(md, "`main > button`") {
		t.Error("a selector is not written verbatim")
	}
}

func TestWriteDesignMD_KeepsAHandWrittenFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "DESIGN.md")
	os.WriteFile(p, []byte("# mine\n"), 0o644)
	if err := WriteDesignMD(p, []byte("new"), false); !errors.Is(err, ErrExists) {
		t.Fatalf("overwrote a hand-written DESIGN.md: %v", err)
	}
	if err := WriteDesignMD(p, []byte("new"), true); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(p, []byte(GeneratedMarker+"\nold"), 0o644)
	if err := WriteDesignMD(p, []byte("newer"), false); err != nil {
		t.Fatalf("refused to refresh its own export: %v", err)
	}
}

func TestRenderView_NoPageValueEscapesIntoCSSOrHTML(t *testing.T) {
	pages := shop(t)
	evil := `red;}</style><script>alert(1)</script>`
	pages[0].Obs.Tokens["color_text"][evil] = use(50)
	pages[0].Obs.Tokens["font_family"][`x";}body{visibility:hidden`] = use(9)
	pages[0].Obs.Tokens["shadow"]["0 0 0 url(https://evil.example/x)"] = use(9)
	pages[0].Obs.Title = `<img src=x onerror=alert(1)>`
	s := Summarize(pages, map[string]bool{"b0000001": true})
	out, err := RenderView(s, "Shop", "n0nce")
	if err != nil {
		t.Fatal(err)
	}
	html := string(out)
	i, j := strings.Index(html, "<style"), strings.Index(html, "</style>")
	css := html[i:j]
	for _, bad := range []string{"<script", "visibility:hidden", "url(", "evil.example"} {
		if strings.Contains(css, bad) {
			t.Errorf("stylesheet carries %q", bad)
		}
	}
	if strings.Count(html, "</style>") != 1 || strings.Contains(html, "<script") || strings.Contains(html, "<img src=x") {
		t.Error("page-authored markup reached the HTML")
	}
	if !strings.Contains(html, `<style nonce="n0nce">`) || !strings.Contains(html, `src="/__agnt/design-library/shot/b0000001.png"`) {
		t.Error("nonce or shot missing")
	}
	if !strings.Contains(ViewCSP("n0nce"), "script-src") && !strings.Contains(ViewCSP("n0nce"), "default-src 'none'") {
		t.Error("CSP must default to none")
	}
	for _, sec := range []string{`id="colors"`, `id="type"`, `id="components"`, `id="offsystem"`, "#2463eb"} {
		if !strings.Contains(html, sec) {
			t.Errorf("view lacks %s", sec)
		}
	}
}

// The nonce must read the same in the header and the attribute: an
// html/template-escaped character (+) would differ.
func TestNewNonce_SurvivesTheTemplate(t *testing.T) {
	for i := 0; i < 200; i++ {
		n := NewNonce()
		out, err := RenderView(Summarize(nil, nil), "x", n)
		if err != nil || !strings.Contains(string(out), `<style nonce="`+n+`">`) {
			t.Fatalf("nonce %q not verbatim in the page", n)
		}
	}
}

func TestRenderView_EmptyLibrary(t *testing.T) {
	out, err := RenderView(Summarize(nil, nil), "Shop", "n")
	if err != nil || !bytes.Contains(out, []byte("No pages yet")) {
		t.Fatalf("empty view: %v\n%s", err, out)
	}
}

func TestSummary_JSONRoundTrip(t *testing.T) {
	raw, err := json.Marshal(Summarize(shop(t), nil))
	if err != nil {
		t.Fatal(err)
	}
	var back Summary
	if err := json.Unmarshal(raw, &back); err != nil || back.Pages != 3 {
		t.Fatalf("%v %+v", err, back.Pages)
	}
}

// A library is complete only when the crawl finished with nothing left out;
// otherwise every surface says what is missing (the user's rule: never pass
// partial data off as complete).
func TestSummary_PartialIsSaidEverywhere(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range shop(t) {
		st.Add(p.Obs, p.VisitedAt)
	}
	st.SetCrawl(Crawl{Stopped: "done", Visited: 3})
	if s := st.Summary(); !s.Complete || len(s.Gaps) != 0 {
		t.Fatalf("a finished crawl with whole pages is complete: %v %v", s.Complete, s.Gaps)
	}

	st.SetCrawl(Crawl{Stopped: "max_pages", Visited: 3, Unvisited: []string{"/about", "/blog"}, UnvisitedCount: 2, ShotsSkipped: 4})
	big := page(t, "/pricing", map[string]map[string]TokenUse{"spacing": {"8px": use(3)}})
	big.Nodes, big.Elements, big.Truncated = 15000, 23410, []string{"nodes"}
	big.CompTotal = 120
	big.Settle = "low"
	st.Add(big, time.Now())
	s := st.Summary()
	if s.Complete {
		t.Fatal("a crawl stopped at its page limit is reported complete")
	}
	all := strings.Join(s.Gaps, "\n")
	for _, want := range []string{"page limit (3 pages read)", "2 routes found but not visited", "/about, /blog",
		"/pricing: read 15000 of 23410 elements", "4 component variants have no screenshot", "/pricing: still changing"} {
		if !strings.Contains(all, want) {
			t.Errorf("gaps lack %q:\n%s", want, all)
		}
	}
	md := string(DesignMD(s, "Shop"))
	if !strings.Contains(md, "PARTIAL: read from part of the app only") || !strings.Contains(md, "**This system is partial.**") {
		t.Error("DESIGN.md does not say it is partial")
	}
	html, _ := RenderView(s, "Shop", "n")
	if !strings.Contains(string(html), "Partial library.") || !strings.Contains(string(html), "2 routes found but not visited") {
		t.Error("the library page does not say it is partial")
	}
}

func TestSummary_EvictionIsAGap(t *testing.T) {
	st, _ := Open(t.TempDir())
	at := time.Now()
	for i := 0; i < MaxPages+2; i++ {
		st.Add(page(t, fmt.Sprintf("/p%d/x", i), nil), at.Add(time.Duration(i)*time.Second))
	}
	st.SetCrawl(Crawl{Stopped: "done"})
	s := st.Summary()
	if s.Complete || !strings.Contains(strings.Join(s.Gaps, " "), "2 older routes were dropped") {
		t.Errorf("eviction not reported: %v", s.Gaps)
	}
}

// Reference pairs from Sharma, Wu and Dalal, "The CIEDE2000 colour-difference
// formula" (2005), table 1.
func TestCIEDE2000_ReferenceData(t *testing.T) {
	for _, c := range []struct{ l1, a1, b1, l2, a2, b2, want float64 }{
		{50, 2.6772, -79.7751, 50, 0, -82.7485, 2.0425},
		{50, 3.1571, -77.2803, 50, 0, -82.7485, 2.8615},
		{50, 2.5, 0, 50, 0, -2.5, 4.3065},
		{60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644},
		{90.8027, -2.0831, 1.441, 91.1528, -1.6435, 0.0447, 1.4441},
	} {
		if got := ciede2000(c.l1, c.a1, c.b1, c.l2, c.a2, c.b2); math.Abs(got-c.want) > 0.0001 {
			t.Errorf("ΔE00 = %.4f, want %.4f", got, c.want)
		}
	}
}

// Near misses that a design system makes on purpose are not drift: a
// declared token, a type scale step, a small radius scale, a colour used
// in another role.
func TestSummarize_NoFalseDrift(t *testing.T) {
	at := time.Now()
	o := page(t, "/", map[string]map[string]TokenUse{
		"color_background": {"#ffffff": use(40), "#f8fafc": use(5)},
		"color_text":       {"#111827": use(30), "#121928": use(2)},
		"color_border":     {"#e5e7eb": use(20)},
		"font_size":        {"14px": use(40), "13px": use(4), "12px": use(3)},
		"radius":           {"4px": use(20), "3px": use(2)},
		"spacing":          {"16px": use(50), "8px": use(40)},
	})
	o.Vars = map[string]VarValue{"--surface": {Raw: "#f8fafc"}}
	s := Summarize([]Page{{Route: "/", Path: "/", VisitedAt: at, Obs: o}}, nil)
	for _, c := range []struct{ kind, value string }{{"color", "#f8fafc"}, {"font_size", "13px"}, {"radius", "3px"}} {
		if o := outlierFor(s, c.kind, c.value); o != nil {
			t.Errorf("%s %s flagged: %s", c.kind, c.value, o.Why)
		}
	}
	// #121928 beside #111827 in the same role is drift, high confidence.
	if o := outlierFor(s, "color", "#121928"); o == nil || o.Confidence != "high" {
		t.Errorf("text #121928: %+v", o)
	}
	// The same pair in different roles is not compared.
	o2 := page(t, "/", map[string]map[string]TokenUse{
		"color_text": {"#111827": use(30)}, "color_border": {"#121928": use(2)},
	})
	if got := Summarize([]Page{{Route: "/", Path: "/", VisitedAt: at, Obs: o2}}, nil).Outliers; len(got) != 0 {
		t.Errorf("colours in different roles compared: %+v", got)
	}
}

// A finished crawl holds only what the app is now: a route it no longer
// reached is dropped, with the screenshots only it used. A partial crawl
// keeps older routes and says they are older.
func TestStore_CrawlGenerations(t *testing.T) {
	st, _ := Open(t.TempDir())
	png := append([]byte("\x89PNG\r\n\x1a\n"), 1)
	old := page(t, "/old", nil, btn("0000aaaa", "#2563eb", 1))
	keep := page(t, "/keep", nil, btn("0000bbbb", "#2563eb", 1))
	st.BeginCrawl([]string{"/"}, false)
	st.Add(old, time.Now())
	st.Add(keep, time.Now())
	st.PutShot("0000aaaa", png)
	st.PutShot("0000bbbb", png)
	st.EndCrawl(Crawl{Stopped: "done", Visited: 2})

	st.BeginCrawl([]string{"/"}, false)
	st.Add(keep, time.Now())
	st.EndCrawl(Crawl{Stopped: "max_pages", Visited: 1})
	s := st.Summary()
	if s.Pages != 2 || !strings.Contains(strings.Join(s.Gaps, " "), "1 route is from an earlier crawl") {
		t.Fatalf("partial crawl: pages %d gaps %v", s.Pages, s.Gaps)
	}

	st.BeginCrawl([]string{"/"}, false)
	st.Add(keep, time.Now())
	st.EndCrawl(Crawl{Stopped: "done", Visited: 1})
	s = st.Summary()
	if s.Pages != 1 || s.Routes[0].Route != "/keep" || !s.Complete {
		t.Fatalf("finished crawl kept a route the app no longer has: %+v %v", s.Routes, s.Gaps)
	}
	if !reflect.DeepEqual(s.Crawl.Pruned, []string{"/old"}) {
		t.Errorf("pruned %v", s.Crawl.Pruned)
	}
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	if st.HasShot("0000aaaa") || !st.HasShot("0000bbbb") {
		t.Error("the dropped route's screenshot was kept, or the live one lost")
	}
	// A crawl from somewhere else, or one where a route failed, prunes
	// nothing it could not judge.
	st.BeginCrawl([]string{"/leaf"}, false)
	st.EndCrawl(Crawl{Stopped: "done"})
	if s := st.Summary(); s.Pages != 1 || s.Complete {
		t.Errorf("a crawl from /leaf pruned or called itself complete: %d %v", s.Pages, s.Gaps)
	}
	st.BeginCrawl([]string{"/"}, false)
	st.EndCrawl(Crawl{Stopped: "done", FailedRoutes: []string{"/keep"}})
	if s := st.Summary(); s.Pages != 1 || !strings.Contains(strings.Join(s.Gaps, " "), "keeps the last good reading") {
		t.Errorf("a failed route lost its reading: %d %v", s.Pages, s.Gaps)
	}
	// A crawl in progress is never complete, and no_shots keeps no images.
	st.BeginCrawl([]string{"/"}, true)
	if s := st.Summary(); s.Complete || !strings.Contains(strings.Join(s.Gaps, " "), "a crawl is running") {
		t.Errorf("running crawl: %v %v", s.Complete, s.Gaps)
	}
	if st.HasShot("0000bbbb") {
		t.Error("a no_shots crawl kept a screenshot")
	}
}

// The summary is cached until the library changes, and only until then.
func TestStore_SummaryCache(t *testing.T) {
	st, _ := Open(t.TempDir())
	st.Add(page(t, "/", nil), time.Now())
	a := st.Summary()
	if b := st.Summary(); a != b {
		t.Error("an unchanged library was summarised twice")
	}
	st.Add(page(t, "/two", nil), time.Now())
	if c := st.Summary(); c == a || c.Pages != 2 {
		t.Errorf("a changed library returned the old summary (pages %d)", c.Pages)
	}
}

// A colour's uses are elements: an element using it for text and border is
// one use. Each token says which CSS properties used it.
func TestSummarize_ColourUsesAreElements(t *testing.T) {
	o := page(t, "/", map[string]map[string]TokenUse{
		"color_text":   {"#2563eb": {N: 3, Props: []string{"color"}}},
		"color_border": {"#2563eb": {N: 3, Props: []string{"border-top-color"}}},
		"color_all":    {"#2563eb": {N: 3}},
		"spacing":      {"16px": {N: 4, Props: []string{"padding-top", "gap"}}},
	})
	s := Summarize([]Page{{Route: "/", Path: "/", VisitedAt: time.Now(), Obs: o}}, nil)
	if c := s.Colors[0]; c.Uses != 3 || c.Roles["text"] != 3 || c.Roles["border"] != 3 || strings.Join(c.Props, ",") != "border-top-color,color" {
		t.Errorf("colour %+v", c)
	}
	if sp := s.Spacing[0]; strings.Join(sp.Props, ",") != "gap,padding-top" {
		t.Errorf("spacing props %v", sp.Props)
	}
}

// Custom properties past the cap are a gap: tokens they hold go unnamed.
func TestSummary_VarCapIsAGap(t *testing.T) {
	o := page(t, "/", nil)
	o.VarsTotal = 950
	o.Truncated = append(o.Truncated, "vars")
	s := Summarize([]Page{{Route: "/", Path: "/", VisitedAt: time.Now(), Obs: o}}, nil)
	if !strings.Contains(strings.Join(s.Gaps, " "), "custom properties") {
		t.Errorf("gaps %v", s.Gaps)
	}
}

// Summary is read while a crawl writes screenshots (status polling):
// under -race this fails if the summary reads the store's maps unlocked.
func TestStore_SummaryWhileShotsAreWritten(t *testing.T) {
	st, _ := Open(t.TempDir())
	st.BeginCrawl([]string{"/"}, false)
	st.Add(page(t, "/", nil, btn("0000cccc", "#2563eb", 1)), time.Now())
	png := append([]byte("\x89PNG\r\n\x1a\n"), 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 200; i++ {
			st.PutShot(fmt.Sprintf("%08x", i), png)
		}
	}()
	for i := 0; i < 200; i++ {
		_ = st.Summary()
	}
	<-done
}

// The fix for a drifted value is never another drifted value.
func TestSummarize_AnchorIsNeverOffSystem(t *testing.T) {
	o := page(t, "/", map[string]map[string]TokenUse{"font_size": {"14px": use(100), "14.5px": use(30), "14.75px": use(8)}})
	s := Summarize([]Page{{Route: "/", Path: "/", VisitedAt: time.Now(), Obs: o}}, nil)
	for _, x := range s.Outliers {
		if x.Nearest == "14.5px" {
			t.Errorf("%s is told to become %s, itself off-system", x.Value, x.Nearest)
		}
	}
}

func TestUsageNamesAndGradientStates(t *testing.T) {
	const gradient = "linear-gradient(red, blue)"
	c := btn("abcd0001", "#123456", 3)
	c.State = "open"
	c.Style.BGImage = gradient
	c.Style.Border = "1px solid red"
	c.Style.Shadow = "0px 1px 2px black"
	c.States = map[string]Style{"hover": {BG: " #abcdef ", BGImage: "none"}, "active": {}}
	c.Sel = strings.Repeat("a", 301)
	o := page(t, "/", map[string]map[string]TokenUse{
		"spacing": {"16px": use(4), "8px": use(2)}, "radius": {"16px": use(3)},
		"color_text": {"#123456": use(2)}, "color_background": {"#123456": use(5)},
		"gradient": {gradient: use(3), "none": use(1), gradient + strings.Repeat("x", 300): use(1)},
	}, c)
	o.Vars = map[string]VarValue{
		"--abstand-m": {Length: "16px", Uses: []string{"spacing", "bad", "spacing"}},
		"--space-s":   {Length: "8px"},
		"--radius":    {Length: "16px", Uses: []string{"font_size"}},
		"--a":         {Color: "#123456", Uses: []string{"color"}},
		"--z":         {Color: "#123456", Uses: []string{"background"}},
		"--b":         {Color: "#123456", Uses: []string{"background"}},
	}
	if err := o.Validate(); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(o.Vars["--abstand-m"].Uses, []string{"spacing"}) {
		t.Fatal(o.Vars)
	}
	s := Summarize([]Page{{Route: "/", Path: "/", Obs: o}}, nil)
	if s.Spacing[0].Var != "--abstand-m" || s.Spacing[1].Var != "--space-s" || s.Radii[0].Var != "" {
		t.Fatalf("spacing %v radii %v", s.Spacing, s.Radii)
	}
	if v := s.Colors[0]; v.Var != "--b" || !reflect.DeepEqual(v.Aliases, []string{"--a", "--z"}) {
		t.Fatal(v)
	}
	if len(s.Gradients) != 1 || s.Gradients[0].Name != "gradient-1" || s.Gradients[0].Value != gradient {
		t.Fatal(s.Gradients)
	}
	if !strings.Contains(strings.Join(s.Gaps, " "), "selectors") {
		t.Fatal(s.Gaps)
	}
	v := s.Components[0].Variants[0]
	if v.State != "open" || len(v.States) != 1 || v.States["hover"] != (Style{BG: "#abcdef"}) {
		t.Fatal(v)
	}
	md := string(DesignMD(s, "Test"))
	for _, want := range []string{`border: "1px solid red"`, `shadow: "0px 1px 2px black"`, `backgroundImage: "linear-gradient(red, blue)"`} {
		if !strings.Contains(md, want) {
			t.Errorf("missing %s in %s", want, md)
		}
	}
}

func TestVariantConfidence(t *testing.T) {
	if got := fmt.Sprintf("%.1f", DeltaE("#808080", "#848484")); got != "1.5" {
		t.Fatal(got)
	}
	for _, tc := range []struct {
		style Style
		uses  int
		want  string
	}{
		{Style{BG: "#848484", Radius: "8px"}, 12, "review"},
		{Style{BG: "#808080", Radius: "9px"}, 9, "review"},
		{Style{BG: "#808080", Radius: "9px"}, 10, "high"},
	} {
		s := &Summary{Components: []Component{{Variants: []Variant{
			{Style: Style{BG: "#808080", Radius: "8px"}, Uses: tc.uses},
			{Style: tc.style, Uses: 1},
		}}}}
		if out := variantOutliers(s); len(out) != 1 || out[0].Confidence != tc.want {
			t.Errorf("%+v: %+v", tc, out)
		}
	}
}

func TestStore_UnvisitedRoutes(t *testing.T) {
	for _, count := range []int{1, 2} {
		st, err := Open(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		st.BeginCrawl([]string{"/"}, false)
		for _, path := range []string{"/keep", "/other"} {
			st.Add(page(t, path, nil), time.Now())
		}
		st.EndCrawl(Crawl{Stopped: "done"})
		st.BeginCrawl([]string{"/"}, false)
		st.EndCrawl(Crawl{Stopped: "done", Unvisited: []string{"/keep"}, UnvisitedCount: count})
		if pages := st.Pages(); len(pages) != count || pages[0].Route != "/keep" {
			t.Errorf("count %d: %v", count, pages)
		}
	}
}

func TestDesignMD_OmittedFamiliesAndStyles(t *testing.T) {
	s := &Summary{Components: []Component{{Kind: "button", Uses: 2, Variants: []Variant{{Uses: 1}, {Uses: 1}}}}}
	for i := 0; i <= exportTextStyles; i++ {
		s.TextStyles = append(s.TextStyles, TextStyle{Name: fmt.Sprint(i), Uses: 2})
	}
	md := string(DesignMD(s, "Test"))
	if !strings.Contains(md, "0 of 1 component.") || !strings.Contains(md, "24 of 25 text styles") {
		t.Fatal(md)
	}
}
