package uiinventory

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type m = map[string]any

func button(n int, comp string, style map[string]string, sel string) m {
	return m{"kind": "button", "style": style, "n": n, "comps": m{comp: n},
		"samples": []m{{"sel": sel, "comp": comp, "src": "src/" + comp + ".jsx:3", "label": "Save"}},
		"tree":    m{"t": "box", "s": style, "c": []m{{"t": "text", "x": "Save"}}}}
}

func capture(path string, width int, items ...m) m {
	return m{"v": 1, "path": path, "width": width, "elements": 10, "ms": 4.5, "slices": 1, "longest": 4.5, "items": items}
}

func recording(t *testing.T, caps ...m) *proxy.InventoryRecording {
	t.Helper()
	rec := &proxy.InventoryRecording{Name: "first", Origin: "http://localhost:4100", Start: time.Unix(1700000000, 0).UTC()}
	for _, c := range caps {
		raw, err := json.Marshal(c)
		require.NoError(t, err)
		rec.Captures = append(rec.Captures, raw)
	}
	return rec
}

func analyze(t *testing.T, caps ...m) *Inventory {
	t.Helper()
	inv, err := Analyze(recording(t, caps...))
	require.NoError(t, err)
	return inv
}

var blue = map[string]string{"background-color": "rgb(37, 99, 235)", "border-radius": "8px", "padding": "8px 14px"}

func with(base map[string]string, kv ...string) map[string]string {
	out := map[string]string{}
	for k, v := range base {
		out[k] = v
	}
	for i := 0; i < len(kv); i += 2 {
		out[kv[i]] = kv[i+1]
	}
	return out
}

// Measuring a page twice, or at two widths, does not multiply what is on it;
// the same style on two templates adds up.
func TestCountsAreTheMostSeenAtOncePerPage(t *testing.T) {
	inv := analyze(t,
		capture("/products/1", 1280, button(3, "Buy", blue, "#a")),
		capture("/products/2", 1280, button(2, "Buy", blue, "#a")),
		capture("/products/1", 400, button(3, "Buy", blue, "#a")),
		capture("/cart", 1280, button(1, "Pay", blue, "#b")),
	)
	require.Len(t, inv.Variants, 1)
	v := inv.Variants[0]
	assert.Equal(t, 4, v.Count)
	assert.Equal(t, []Use{{Page: "/cart", N: 1, Widths: []int{1200}}, {Page: "/products/:id", N: 3, Widths: []int{400, 1200}}}, v.Pages)
	assert.Equal(t, []Owner{{"Buy", "src/Buy.jsx:3", 3, []string{"/products/:id"}}, {"Pay", "src/Pay.jsx:3", 1, []string{"/cart"}}}, v.Components)
	assert.Len(t, inv.Pages, 2)
}

func TestUnnamedElementsAreUnknownNotGuessed(t *testing.T) {
	b := button(3, "Buy", blue, "#a")
	b["comps"] = m{"Buy": 1}
	inv := analyze(t, capture("/", 1280, b))
	assert.Equal(t, []Owner{{"Buy", "src/Buy.jsx:3", 1, []string{"/"}}, {"", "", 2, []string{"/"}}}, inv.Variants[0].Components)
	assert.Contains(t, strings.Join(inv.Limits, "\n"), "2 element(s) have an unknown component")
}

// A button caught hovered with no hover style of its own is a resting button;
// one whose style did change is kept apart and is not another button style.
func TestHoveredControlIsNotAnotherStyle(t *testing.T) {
	same, changed := button(1, "Buy", blue, "#a"), button(1, "Buy", with(blue, "background-color", "rgb(0, 0, 0)"), "#b")
	same["state"], changed["state"] = "hover", "hover"
	inv := analyze(t, capture("/", 1280, button(2, "Buy", blue, "#c"), same, changed))
	require.Len(t, inv.Resting("button"), 1)
	assert.Equal(t, 3, inv.Resting("button")[0].Count)
	assert.Len(t, inv.Variants, 2)
}

func TestNearDuplicates(t *testing.T) {
	cases := []struct {
		name string
		b    map[string]string
		want []Diff
	}{
		{"radius 2px", with(blue, "border-radius", "6px"), []Diff{{"border-radius", "8px", "6px"}}},
		{"radius 3px is a choice", with(blue, "border-radius", "5px"), nil},
		{"close colour", with(blue, "background-color", "rgb(38, 101, 236)"), []Diff{{"background-color", "rgb(37, 99, 235)", "rgb(38, 101, 236)"}}},
		{"other colour", with(blue, "background-color", "rgb(16, 185, 129)"), nil},
		{"folded padding", with(blue, "padding", "8px 14px 9px 14px"), []Diff{{"padding", "8px 14px", "8px 14px 9px 14px"}}},
		{"a shadow the other lacks", with(blue, "box-shadow", "rgba(0, 0, 0, 0.1) 0px 1px 2px 0px"), nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			inv := analyze(t, capture("/", 1280, button(2, "A", blue, "#a"), button(1, "B", tc.b, "#b")))
			if tc.want == nil {
				assert.Empty(t, inv.Near)
				return
			}
			require.Len(t, inv.Near, 1)
			assert.Equal(t, tc.want, inv.Near[0].Diffs)
		})
	}
}

// One element that changes with the window is a breakpoint, not a duplicate.
func TestResponsiveStyleIsNotANearDuplicate(t *testing.T) {
	small := with(blue, "padding", "8px 12px")
	inv := analyze(t, capture("/", 1280, button(1, "A", blue, "#a")), capture("/", 390, button(1, "A", small, "#a")))
	assert.Empty(t, inv.Near)
	// Near-miss: different elements at the same widths are duplicates.
	inv = analyze(t, capture("/", 1280, button(1, "A", blue, "#a"), button(1, "A", small, "#b")))
	assert.Len(t, inv.Near, 1)
}

func font(family, how, declared string, missing ...string) m {
	return m{"family": family, "how": how, "declared": declared, "missing": missing, "size": "16px", "weight": "400", "lh": "24px", "style": "normal", "n": 2, "sel": []string{"p"}}
}

func TestFontFallback(t *testing.T) {
	c := capture("/checkout", 1280)
	c["fonts"] = []m{font("Arial", "measured", "Inter, Arial", "Inter")}
	inv := analyze(t, c)
	require.NotEmpty(t, inv.Findings)
	assert.Equal(t, "Inter falls back to Arial on /checkout", inv.Findings[0].Title)

	// A system stack is meant to skip the other systems' fonts.
	c["fonts"] = []m{font("Arial", "measured", "-apple-system, Segoe UI, Arial", "-apple-system", "Segoe UI"), font("", "unknown", "Inter", "Inter")}
	for _, f := range analyze(t, c).Findings {
		assert.NotEqual(t, FindingFallback, f.Kind, f.Title)
	}
}

func TestTemplateOf(t *testing.T) {
	for path, want := range map[string][2]string{
		"/orders/1234": {"/orders/:id", "/orders/1234"},
		"/o/3f2504e0-4f89-11d3-9a0c-0305e82c3301": {"/o/:id", "/o/3f2504e0-4f89-11d3-9a0c-0305e82c3301"},
		"/reset/a8f5f167f44f4964e6c998dee827110c": {"/reset/:id", ""}, // may be a token: no example kept
		"/app#/orders/7": {"/app#/orders/:id", "/app#/orders/7"},
	} {
		tpl, ex, err := templateOf(path)
		require.NoError(t, err)
		assert.Equal(t, want, [2]string{tpl, ex}, path)
	}
	for _, bad := range []string{"", "x", "//evil.test/", `/\evil.test`, "/a?token=1", "/a\nb", "https://evil.test/"} {
		_, _, err := templateOf(bad)
		assert.Error(t, err, bad)
	}
}

// Every value a page could use to leave the stylesheet or fetch something is
// refused by cleanValue itself.
func TestCleanValueRefusesHostileCSS(t *testing.T) {
	for _, bad := range []string{
		"red;position:fixed", "red}body{display:none", "</style><script>", "url(http://evil.test/x)", "URL (x)", "image-set('x')",
		"u\\72l(x)", "expression(alert(1))", "attr(data-x)", "rgb(1,2,3", "red)", `"a`, "a\nb", "/* */<", strings.Repeat("a", 301), "",
	} {
		assert.Equal(t, "", cleanValue(bad), bad)
	}
	for _, ok := range []string{"rgba(0, 0, 0, 0.1) 0px 1px 2px 0px", "linear-gradient(90deg, rgb(1, 2, 3) 0%, rgb(4, 5, 6) 100%)", "var(--brand)", "1px solid rgb(0, 0, 0)", "Open Sans"} {
		assert.Equal(t, ok, cleanValue(ok))
	}
}

// A hostile page controls every string in a capture. The catalogue must hold
// none of it as markup, must authorise no script, and must style itself only
// through the hashed sheet.
func TestCatalogueHoldsNoPageMarkup(t *testing.T) {
	const x = `"><img src=x onerror=alert(1)><script>alert(2)</script></style>`
	evil := with(blue, "color", "red;}</style><script>alert(3)</script>", "onclick", "alert(4)", "font-family", `x";background:url(//evil.test)`)
	b := button(1, x, evil, x)
	b["samples"] = []m{{"sel": x, "comp": x, "src": "javascript:alert(5)", "label": x}}
	b["declared"] = m{"hover": m{"color": "</style>", "onclick": "x"}, x: m{"color": "red"}}
	b["tree"] = m{"t": "box", "s": evil, "c": []m{{"t": "text", "x": x}, {"t": "script", "x": x}}}
	c := capture("/"+`<script>alert(6)</script>`, 1280, b)
	c["fonts"] = []m{font(x, "measured", x, x)}
	c["tokens"] = []m{{"role": "text", "value": "red;}</style>", "n": 1, "sel": x}, {"role": "text", "value": "rgb(1, 2, 3)", "n": 1, "sel": x}}

	for _, mode := range []Mode{Served, OnDisk} {
		cat, err := Render(analyze(t, c), mode)
		require.NoError(t, err)
		styles := regexp.MustCompile(`(?s)<style>(.*?)</style>`)
		for name, f := range cat {
			body := string(f.Body)
			assert.NotRegexp(t, `(?i)<(script|img|iframe|object|embed|link|base|form)\b`, body, name)
			assert.NotRegexp(t, `<[^>]*\son[a-z]+=`, body, name)
			assert.NotRegexp(t, `<[^>]*\sstyle=`, body, name)
			assert.NotRegexp(t, `(?i)(href|src)="\s*(javascript|data|//)`, body, name)
			found := styles.FindAllStringSubmatch(body, -1)
			require.Len(t, found, 1, name)
			assert.NotContains(t, found[0][1], "evil.test", name)
			sum := sha256.Sum256([]byte(found[0][1]))
			// Literal policy: a weaker default must fail here.
			want := "default-src 'none'; style-src 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
			assert.Equal(t, want, f.CSP, name)
		}
	}
}

// The data file can be edited on disk, so rendering checks values again.
func TestRenderRechecksStoredValues(t *testing.T) {
	inv := analyze(t, capture("/", 1280, button(1, "A", blue, "#a")))
	inv.Variants[0].Picture.Style["color"] = "red}body{display:none"
	inv.Variants[0].Samples[0].Path = "//evil.test/"
	inv.Origin = "javascript:alert(1)"
	cat, err := Render(inv, OnDisk)
	require.NoError(t, err)
	for name, f := range cat {
		assert.NotContains(t, string(f.Body), "display:none", name)
		assert.NotContains(t, string(f.Body), "evil.test", name)
		assert.NotContains(t, string(f.Body), "javascript:", name)
	}
}

// Every link inside a catalogue resolves to a file in it, and pages, styles
// and components link both ways.
func TestCatalogueLinksResolveBothWays(t *testing.T) {
	inv := analyze(t,
		capture("/cart", 1280, button(1, "Buy", blue, "#a"), button(1, "Pay", with(blue, "border-radius", "6px"), "#b")),
		capture("/", 1280, button(1, "Buy", blue, "#a")))
	cat, err := Render(inv, Served)
	require.NoError(t, err)
	href := regexp.MustCompile(`href="([^"]*)"`)
	ids := regexp.MustCompile(`id="([^"]*)"`)
	for name, f := range cat {
		for _, l := range href.FindAllStringSubmatch(string(f.Body), -1) {
			file, frag, _ := strings.Cut(l[1], "#")
			if strings.HasPrefix(file, "/") {
				continue // the app's own page
			}
			if id, ok := strings.CutPrefix(file, "goto?e="); ok {
				_, found := inv.FindSample(id)
				assert.True(t, found, "%s: %s", name, l[1])
				continue
			}
			require.Contains(t, cat, file, name)
			if frag != "" {
				var all []string
				for _, i := range ids.FindAllStringSubmatch(string(cat[file].Body), -1) {
					all = append(all, i[1])
				}
				assert.Contains(t, all, frag, name)
			}
		}
	}
	buy, cart := hashID("component", "Buy")+".html", hashID("page", "/cart")+".html"
	assert.Contains(t, string(cat["buttons.html"].Body), buy)
	assert.Contains(t, string(cat["buttons.html"].Body), cart)
	assert.Contains(t, string(cat[buy].Body), cart)
	assert.Contains(t, string(cat[cart].Body), buy)
	assert.Contains(t, string(cat[buy].Body), "buttons.html#"+inv.Variants[0].ID)
}

// A page or component file shows only what is there, and its share of the
// catalogue is bounded: past the bound the files say so, and links still work.
func TestPageAndComponentFilesAreBounded(t *testing.T) {
	inv := analyze(t,
		capture("/cart", 1280, button(1, "Buy", blue, "#in-cart"), button(1, "Pay", with(blue, "padding", "30px"), "#pay")),
		capture("/", 1280, button(1, "Buy", blue, "#at-home")))
	cat, err := Render(inv, Served)
	require.NoError(t, err)
	cart, buy := string(cat[hashID("page", "/cart")+".html"].Body), string(cat[hashID("component", "Buy")+".html"].Body)
	assert.Contains(t, cart, "#in-cart")
	assert.NotContains(t, cart, "#at-home")
	assert.NotContains(t, cart, "Measured values")
	assert.NotContains(t, buy, "#pay")

	small, err := render(inv, Served, 1)
	require.NoError(t, err)
	assert.Len(t, small, len(cat))
	short := 0
	for _, f := range small {
		if strings.Contains(string(f.Body), "Not repeated here") {
			short++
		}
	}
	assert.Equal(t, 3, short, "two components and two pages, the first of them whole")
	assert.Contains(t, string(small["index.html"].Body), "3 page or component file(s)")
	assert.NotContains(t, string(cat["index.html"].Body), "page or component file(s)")
}

func TestComponentsAreCapped(t *testing.T) {
	var items []m
	for i := range maxItemsPerCap {
		items = append(items, button(1, fmt.Sprintf("Rare%d", i), with(blue, "padding", fmt.Sprintf("%dpx", i)), "#a"))
	}
	inv := analyze(t, capture("/", 1280, items...), capture("/two", 1280, button(9, "Common", blue, "#c"), button(1, "ZLast", blue, "#z")))
	names := map[string]bool{}
	for _, c := range inv.Components() {
		names[c.Name] = true
	}
	assert.Len(t, names, maxComponents)
	assert.True(t, names["Common"], "the most used are kept")
	assert.False(t, names["ZLast"])
	assert.Contains(t, strings.Join(inv.Limits, "\n"), "2 component(s) listed as others")
}

func TestStoreDoesNotFollowALink(t *testing.T) {
	dir, outside := t.TempDir(), t.TempDir()
	require.NoError(t, os.Mkdir(filepath.Join(dir, ".agnt"), 0o700))
	if err := os.Symlink(outside, Dir(dir)); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	assert.ErrorContains(t, CheckName(dir, "x"), "does not follow a link")
	_, _, err := Save(dir, recording(t, capture("/", 1280, button(1, "A", blue, "#a"))))
	assert.Error(t, err)
	ents, err := os.ReadDir(outside)
	require.NoError(t, err)
	assert.Empty(t, ents)
}

func TestFindingsNameStylesAndDrawers(t *testing.T) {
	inv := analyze(t, capture("/", 1280,
		button(5, "Button", blue, "#a"), button(1, "Cart", with(blue, "border-radius", "0px"), "#b"), button(1, "Login", with(blue, "padding", "20px"), "#c")))
	var titles []string
	for _, f := range inv.Findings {
		titles = append(titles, f.Title)
	}
	assert.Equal(t, []string{"3 button styles, 2 used once", "3 components draw their own button: Button, Cart, Login"}, titles)
}

func TestCompare(t *testing.T) {
	other := with(blue, "border-radius", "6px")
	before := analyze(t, capture("/", 1280, button(2, "A", blue, "#a"), button(1, "B", other, "#b")), capture("/old", 1280))
	after := analyze(t, capture("/", 1280, button(3, "A", blue, "#a")))
	c := Compare(before, after)
	assert.Contains(t, c.Counts, Count{"button styles", 2, 1})
	assert.Contains(t, c.Counts, Count{"near-duplicate pairs", 1, 0})
	assert.Len(t, c.Removed, 1)
	assert.Empty(t, c.Added)
	require.Len(t, c.Warnings, 1)
	assert.Contains(t, c.Warnings[0], "/old")
	for _, f := range c.Findings {
		assert.Equal(t, "fixed", f.Status, f.Title)
	}
	assert.NotEmpty(t, c.Findings)
}

func TestLimitsAreReported(t *testing.T) {
	c := capture("/", 1280, button(1, "A", blue, "#a"), m{"kind": "nope", "n": 1})
	c["missed"] = m{"frames": 2, "elements": 7, "made_up": 9}
	rec := recording(t, c)
	rec.Dropped, rec.TooLarge, rec.Skipped = 3, 1, 4
	rec.Captures = append(rec.Captures, json.RawMessage(`{"v":9}`))
	inv, err := Analyze(rec)
	require.NoError(t, err)
	all := strings.Join(inv.Limits, "\n")
	for _, want := range []string{"3 measurement(s) dropped", "1 measurement(s) dropped: the page's", "4 later state(s)", "1 measurement(s) could not be read",
		"1 value(s) refused", "2 cross-origin frame(s) agnt cannot see into on /", "7 element(s) not measured (over 5000) on /"} {
		assert.Contains(t, all, want)
	}
	assert.NotContains(t, all, "made_up")
}

func TestSaveLoadListAndNoOverwrite(t *testing.T) {
	dir := t.TempDir()
	rec := recording(t, capture("/", 1280, button(1, "A", blue, "#a")))
	_, out, err := Save(dir, rec)
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(dir, ".agnt", "inventory", "first"), out)
	ignore, err := os.ReadFile(filepath.Join(dir, ".agnt", "inventory", ".gitignore"))
	require.NoError(t, err)
	assert.Contains(t, string(ignore), "\n*\n")
	page, err := os.ReadFile(filepath.Join(out, "index.html"))
	require.NoError(t, err)
	assert.Contains(t, string(page), "UI inventory: first")

	assert.ErrorContains(t, CheckName(dir, "first"), "already exists", "nothing starts under a taken name")
	// Two proxies of one project can record under one name: the later stop
	// keeps both.
	again, out1, err := Save(dir, rec)
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(dir, ".agnt", "inventory", "first-2"), out1)
	assert.Equal(t, "first-2", again.Name)
	assert.Equal(t, "first", rec.Name)
	require.NoError(t, os.RemoveAll(out1))
	rec.Name = "second"
	_, out2, err := Save(dir, rec)
	require.NoError(t, err)
	require.NoError(t, os.Chtimes(filepath.Join(out2, dataFile), time.Now(), time.Now().Add(time.Minute)))
	names, err := List(dir)
	require.NoError(t, err)
	assert.Equal(t, []string{"second", "first"}, names)
	inv, err := Load(dir, "first")
	require.NoError(t, err)
	assert.Equal(t, "Save", inv.Variants[0].Samples[0].Label)

	for _, bad := range []string{"", "../x", "a/b", "a..b", ".hidden", "a.", strings.Repeat("a", 65)} {
		assert.False(t, ValidName(bad), bad)
	}
	// No leftovers of the atomic write.
	ents, err := os.ReadDir(Dir(dir))
	require.NoError(t, err)
	assert.Len(t, ents, 3)
}

func TestNothingMeasuredIsAnError(t *testing.T) {
	_, err := Analyze(recording(t))
	assert.ErrorContains(t, err, "open a page of your app")
	rec := recording(t)
	rec.Captures = []json.RawMessage{json.RawMessage(`{"v":9}`)}
	_, err = Analyze(rec)
	assert.ErrorIs(t, err, proxy.ErrInventoryUnreadable, "no later stop could save it")
}

func TestBackend(t *testing.T) {
	dir := t.TempDir()
	free := NewBackend(dir, license.NewManagerForTest(license.Status{State: license.StateMissing}))
	assert.ErrorIs(t, free.Authorize(), ErrLicense)
	grant := func(c license.Capability) *license.Manager {
		return license.NewManagerForTest(license.Evaluate(&license.Payload{Email: "t@example.com", IssuedAt: time.Now(), Expiry: time.Now().Add(time.Hour), Capabilities: []string{string(c)}}, time.Now()))
	}
	assert.ErrorIs(t, NewBackend(dir, grant(license.CapAdvancedTesting)).Authorize(), ErrLicense, "another capability does not grant it")
	b := NewBackend(dir, grant(license.CapWholeSite))
	require.NoError(t, b.Authorize())

	sum, err := b.Save(recording(t, capture("/reset/a8f5f167f44f4964e6c998dee827110c", 1280, button(1, "A", blue, "#t")), capture("/cart", 1280, button(1, "B", with(blue, "padding", "30px"), "#a"))))
	require.NoError(t, err)
	assert.Equal(t, "http://localhost:4100/__agnt/inventory/first/", sum.(Summary).URL)

	page, csp, err := b.Page("first", "")
	require.NoError(t, err)
	assert.Contains(t, string(page), "UI inventory: first")
	assert.Contains(t, csp, "default-src 'none'")
	for _, bad := range [][2]string{{"first", "inventory.json"}, {"first", "../first/index.html"}, {"..", "index.html"}, {"gone", ""}} {
		_, _, err := b.Page(bad[0], bad[1])
		assert.Error(t, err, fmt.Sprint(bad))
	}

	inv, err := Load(dir, "first")
	require.NoError(t, err)
	found := 0
	for _, v := range inv.Variants {
		path, sel, err := b.Locate("first", v.Samples[0].ID)
		if v.Samples[0].Page == "/cart" {
			require.NoError(t, err)
			assert.Equal(t, [2]string{"/cart", "#a"}, [2]string{path, sel})
			found++
		} else {
			assert.Error(t, err, "a page whose address may hold a token has no link")
			found++
		}
	}
	assert.Equal(t, 2, found)
	res, err := b.Request("findings", map[string]any{"name": "first"})
	require.NoError(t, err)
	assert.Contains(t, res.(map[string]string)["text"], "2 button styles")
}
