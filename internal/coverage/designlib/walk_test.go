package designlib

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// walked is a reading of path at a window width.
func walked(t *testing.T, path string, width int, edit func(*PageObs)) WalkReading {
	t.Helper()
	obs := PageObs{V: 1, URL: path, W: width, H: 900, Title: "Ann Smith", Links: []string{"/u/ann"}, BoxesRead: true,
		Tokens: map[string]map[string]TokenUse{"color_text": {"#111827": {N: 5, Ex: []string{"p"}}}}}
	if edit != nil {
		edit(&obs)
	}
	raw, err := json.Marshal(obs)
	require.NoError(t, err)
	return WalkReading{Obs: raw, At: time.Now()}
}

func walkButton(fp, name string, n int, style *Style) PageComponent {
	if style == nil {
		style = &Style{BG: "#2563eb", Radius: "8px"}
	}
	return PageComponent{FP: fp, Family: "fa000001", Kind: "button", Name: name, N: n, Sel: "#" + name, Style: *style}
}

func saveWalk(t *testing.T, project, name string, readings ...WalkReading) *Store {
	t.Helper()
	_, st, err := SaveWalk(project, name, time.Now(), readings, Walk{})
	require.NoError(t, err)
	return st
}

// The same page is read several times; a value counts as often as the reading
// that shows it most, not as the sum.
func TestWalkCountsAreTheMostSeenAtOnce(t *testing.T) {
	button := func(n int) func(*PageObs) {
		return func(o *PageObs) {
			o.Components = []PageComponent{walkButton("aaaa0001", "buy", n, nil)}
			o.Tokens["color_text"]["#111827"] = TokenUse{N: n}
		}
	}
	st := saveWalk(t, t.TempDir(), "one", walked(t, "/orders/1", 1280, button(2)), walked(t, "/orders/2", 1280, button(7)), walked(t, "/orders/2", 1280, button(3)), walked(t, "/", 1280, button(1)))
	sum := st.Summary()
	assert.Equal(t, 2, sum.Pages, "one page per route")
	require.Len(t, sum.Components, 1)
	assert.Equal(t, 8, sum.Components[0].Variants[0].Uses)
	assert.False(t, sum.Complete, "a walk never says it saw every page")
	raw, err := os.ReadFile(filepath.Join(st.dir, "library.json"))
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "Ann Smith")
	assert.NotContains(t, string(raw), "/u/ann")
	assert.Len(t, sum.Gaps, 1, "a walk follows no links, so it misses none: %v", sum.Gaps)
}

func TestWalkRoutes(t *testing.T) {
	for path, want := range map[string]string{
		"/orders/17": "/orders/:id", "/#/orders/17": "/#/orders/:id", "/app#!/x": "/app/#/x", "/docs#intro": "/docs",
	} {
		assert.Equal(t, want, WalkRoute(path), path)
	}
}

// A style only the phone width shows is the responsive form of the other, not
// a near-duplicate of it. Two at one width are.
func TestResponsiveStyleIsNotANearDuplicate(t *testing.T) {
	near := &Style{BG: "#2563eb", Radius: "7px"}
	variants := func(narrow int) int {
		st := saveWalk(t, t.TempDir(), "one",
			walked(t, "/", 1280, func(o *PageObs) {
				o.Components = []PageComponent{walkButton("aaaa0001", "wide", 9, nil)}
			}),
			walked(t, "/", narrow, func(o *PageObs) {
				o.Components = []PageComponent{walkButton("aaaa0002", "narrow", 1, near)}
			}))
		n := 0
		for _, o := range st.Summary().Outliers {
			if o.Kind == "variant" {
				n++
			}
		}
		return n
	}
	assert.Equal(t, 1, variants(1290), "premise: at one width they are near-duplicates")
	assert.Equal(t, 0, variants(390))
}

func TestWalkComparesSpacingAtOneWidth(t *testing.T) {
	var walk Walk
	pages := mergeWalk([]WalkReading{walked(t, "/a", 390, nil), walked(t, "/b", 1280, nil), walked(t, "/c", 1280, nil)}, &walk)
	assert.Equal(t, 1200, walk.SpacingWidth)
	for _, p := range pages {
		assert.Equal(t, p.Route != "/a", p.Obs.BoxesRead, p.Route)
	}
}

func TestWalkLossesAreReported(t *testing.T) {
	bad := WalkReading{Obs: json.RawMessage(`{"v":1,"url":"//evil.example/"}`)}
	_, st, err := SaveWalk(t.TempDir(), "one", time.Now(), []WalkReading{walked(t, "/", 1280, nil), bad}, Walk{Dropped: 3, TooLarge: 1, Skipped: 2})
	require.NoError(t, err)
	gaps := strings.Join(st.Summary().Gaps, "\n")
	for _, want := range []string{"3 readings did not fit", "1 reading was too large", "2 page views went on changing", "1 reading could not be used"} {
		assert.Contains(t, gaps, want)
	}
	project := t.TempDir()
	_, _, err = SaveWalk(project, "one", time.Now(), []WalkReading{bad}, Walk{})
	assert.ErrorIs(t, err, ErrWalkUnreadable)
	assert.NoDirExists(t, filepath.Join(Dir(project), "saved", "one"))
}

func TestSavedLibraries(t *testing.T) {
	project := t.TempDir()
	list, err := ListSaved(project)
	require.NoError(t, err)
	assert.Empty(t, list)
	for _, bad := range []string{"", "..", "a/b", "../x", "a..b", "x.", ".hidden", "current", "Current", strings.Repeat("a", 65)} {
		assert.Error(t, CheckSavedName(project, bad), bad)
	}
	saveWalk(t, project, "before", walked(t, "/", 1280, nil))
	assert.ErrorContains(t, CheckSavedName(project, "before"), "already exists")
	// A name taken since the recording started: neither overwritten nor lost.
	name, _, err := SaveWalk(project, "before", time.Now(), []WalkReading{walked(t, "/new", 1280, nil)}, Walk{})
	require.NoError(t, err)
	assert.Equal(t, "before-2", name)

	st, err := OpenSaved(project, "before")
	require.NoError(t, err)
	require.Len(t, st.Summary().Routes, 1)
	assert.Equal(t, "/", st.Summary().Routes[0].Route)
	list, err = ListSaved(project)
	require.NoError(t, err)
	assert.Len(t, list, 2)
	_, err = OpenSaved(project, "gone")
	assert.ErrorIs(t, err, os.ErrNotExist)
	require.NoError(t, os.WriteFile(filepath.Join(st.dir, "library.json"), []byte("{"), 0o600))
	_, err = OpenSaved(project, "before")
	assert.ErrorContains(t, err, "cannot be read", "an unreadable library is not an empty one")

	// Clearing the project's library leaves the saved ones.
	own, err := Open(project)
	require.NoError(t, err)
	require.NoError(t, own.Clear())
	_, err = OpenSaved(project, "before-2")
	assert.NoError(t, err)
}

// All or nothing: a save that cannot finish leaves no library and no rest.
func TestSaveWalkIsAllOrNothing(t *testing.T) {
	project := t.TempDir()
	root := savedRoot(project)
	require.NoError(t, os.MkdirAll(root, 0o700))
	big := func(o *PageObs) {
		for i := range 2000 {
			o.Tokens["color_text"][fmt.Sprintf("#%06x", i)] = TokenUse{N: 1, Ex: []string{strings.Repeat("a", 280)}}
		}
	}
	var readings []WalkReading
	for i := range 40 {
		readings = append(readings, walked(t, "/p"+strings.Repeat("x", i+1), 1280, big))
	}
	_, _, err := SaveWalk(project, "huge", time.Now(), readings, Walk{})
	if err == nil {
		t.Skip("premise: values are capped below the file limit")
	}
	ents, err := os.ReadDir(root)
	require.NoError(t, err)
	assert.Empty(t, ents)
}

func TestSavedLibrariesDoNotFollowALink(t *testing.T) {
	outside := t.TempDir()
	for _, link := range []string{".agnt", ".agnt/design-library", ".agnt/design-library/saved"} {
		project := t.TempDir()
		require.NoError(t, os.MkdirAll(filepath.Dir(filepath.Join(project, link)), 0o700))
		if err := os.Symlink(outside, filepath.Join(project, link)); err != nil {
			t.Skip("no symlinks here")
		}
		_, _, err := SaveWalk(project, "one", time.Now(), []WalkReading{walked(t, "/", 1280, nil)}, Walk{})
		assert.ErrorContains(t, err, "does not follow a link", link)
		_, err = ListSaved(project)
		assert.Error(t, err, link)
	}
	ents, err := os.ReadDir(outside)
	require.NoError(t, err)
	assert.Empty(t, ents)

	project := t.TempDir()
	saveWalk(t, project, "real", walked(t, "/", 1280, nil))
	require.NoError(t, os.Symlink(filepath.Join(savedRoot(project), "real"), filepath.Join(savedRoot(project), "linked")))
	_, err = OpenSaved(project, "linked")
	assert.ErrorContains(t, err, "is a link")
}

func gone(o *PageObs) {
	o.Fonts = []FontUse{{Asked: "Gone Sans, serif", Drawn: "serif", How: "measured", Missing: []string{"Gone Sans"}, N: 4, Sel: "h1"}}
}

func TestFontsAsDrawn(t *testing.T) {
	st := saveWalk(t, t.TempDir(), "one", walked(t, "/", 1280, gone), walked(t, "/ok", 1280, func(o *PageObs) {
		o.Fonts = []FontUse{{Asked: "Real Sans, serif", Drawn: "Real Sans", How: "measured", N: 9, Sel: "p"}}
	}))
	sum := st.Summary()
	assert.Equal(t, 1, sum.FontFallbacks())
	page, err := RenderView(sum, "Shop", "n")
	require.NoError(t, err)
	for _, want := range []string{"Fonts as drawn", "Gone Sans is missing", "Real Sans", "recorded by walking the app"} {
		assert.Contains(t, string(page), want)
	}
	assert.Contains(t, sum.Report(), "Gone Sans is asked for and serif is drawn")
}

// The free library holds one component of one page. It shows that page's fonts
// as drawn, as the whole library does.
func TestComponentPageShowsFontsAsDrawn(t *testing.T) {
	st, err := OpenFree(t.TempDir())
	require.NoError(t, err)
	for path, font := range map[string]string{"/": "Gone Sans", "/other": "Other Sans"} {
		obs := PageObs{V: 1, URL: path, W: 1280, Fonts: []FontUse{{Asked: font, Drawn: "serif", How: "generic", Missing: []string{font}, N: 1, Sel: "p"}}}
		if path == "/" {
			obs.Components = []PageComponent{walkButton("aaaa0001", "buy", 1, nil)}
		}
		require.NoError(t, obs.Validate())
		st.Add(obs, time.Now())
	}
	page, err := RenderLibraryView(st, "Shop", "n", url.Values{"matrix": {"fa000001"}})
	require.NoError(t, err)
	assert.Contains(t, string(page), "Gone Sans is missing")
	assert.NotContains(t, string(page), "Other Sans", "a page that does not show the component")
}

func TestReportNamesStylesAndDrawers(t *testing.T) {
	owned := func(c PageComponent, name string) PageComponent {
		c.Owners = []Owner{{Name: name, N: c.N}}
		return c
	}
	st := saveWalk(t, t.TempDir(), "one", walked(t, "/", 1280, func(o *PageObs) {
		o.Components = []PageComponent{owned(walkButton("aaaa0001", "buy", 9, nil), "BuyButton"), owned(walkButton("aaaa0002", "cart", 1, &Style{BG: "#ff0000"}), "CartBar")}
	}))
	sum := st.Summary()
	require.Len(t, sum.KindStyles, 1)
	assert.Equal(t, "2 button styles, 1 used once, drawn separately by 2 components: BuyButton, CartBar", sum.KindStyles[0].String())
	assert.Contains(t, sum.Report(), "use one shared button component")
	require.NotNil(t, sum.OnPage("/"))
	assert.Len(t, sum.OnPage("/").Components, 2)
	assert.Nil(t, sum.OnPage("/other"))
}

// Page-derived text reaches the page escaped, and the saved copy offers no
// link that needs agnt running.
func TestWalkPageHoldsNoPageMarkup(t *testing.T) {
	project := t.TempDir()
	st := saveWalk(t, project, "one", walked(t, "/", 1280, func(o *PageObs) {
		c := walkButton("aaaa0001", "buy", 1, nil)
		c.Name, c.Sel = `<script>alert(1)</script>`, `"><img src=x onerror=alert(1)>`
		c.Owners = []Owner{{Name: `<b>x</b>`, Source: "src/ui/<i>Buy.tsx", N: 1}}
		o.Components = []PageComponent{c}
		gone(o)
		o.Fonts[0].Missing = []string{`<i>Gone</i>`}
	}))
	live, err := RenderView(st.Summary(), "Shop", "n")
	require.NoError(t, err)
	disk, err := os.ReadFile(filepath.Join(savedRoot(project), "one", "index.html"))
	require.NoError(t, err)
	for _, page := range [][]byte{live, disk} {
		for _, bad := range []string{"<script>alert", "<img src=x", "<b>x</b>", "<i>Gone", "<i>Buy"} {
			assert.NotContains(t, string(page), bad)
		}
	}
	assert.Contains(t, string(live), "src/<wbr>ui/<wbr>&lt;i&gt;Buy.tsx", "a path breaks after a slash")
	assert.Contains(t, string(live), LivePath+"aaaa0001?library=one")
	assert.NotContains(t, string(disk), LivePath)
}

func TestShowOnTheLivePage(t *testing.T) {
	st := saveWalk(t, t.TempDir(), "one", walked(t, "/#/cart", 1440, func(o *PageObs) {
		c := walkButton("aaaa0001", "buy", 1, nil)
		c.Sel = "#card >>> button"
		o.Components = []PageComponent{c}
	}))
	asked := ""
	page, err := RenderLive(st.Summary(), "aaaa0001", "Shop", "n", func(p string) string { asked = p; return "/frame" })
	require.NoError(t, err)
	assert.Equal(t, "/#/cart", asked)
	assert.Contains(t, string(page), `["#card","button"]`)
	assert.Contains(t, string(page), "width:1400px")
	assert.Contains(t, string(page), "?library=one#v-aaaa0001")
	_, err = RenderLive(st.Summary(), "ffff0001", "Shop", "n", func(string) string { return "" })
	assert.ErrorIs(t, err, ErrNoSnapshot)
}

func TestCompareLibraries(t *testing.T) {
	project := t.TempDir()
	near := walkButton("aaaa0002", "near", 1, &Style{BG: "#2563eb", Radius: "7px"})
	saveWalk(t, project, "before", walked(t, "/", 1280, func(o *PageObs) {
		o.Components = []PageComponent{walkButton("aaaa0001", "buy", 9, nil), near}
	}), walked(t, "/checkout", 1280, gone))
	saveWalk(t, project, "after", walked(t, "/", 1280, func(o *PageObs) {
		o.Components = []PageComponent{walkButton("aaaa0001", "buy", 10, nil)}
	}))
	open := func(name string) (*Store, error) {
		if name == CurrentLibrary {
			return Open(project)
		}
		return OpenSaved(project, name)
	}
	c, err := CompareNamed(open, "before", "after")
	require.NoError(t, err)
	assert.Contains(t, c.Counts, CompareCount{Label: "button styles", Before: 2, After: 1})
	status := map[string]int{}
	for _, f := range c.Findings {
		status[f.Status]++
	}
	assert.Equal(t, 1, status["fixed"], "%+v", c.Findings)
	assert.Equal(t, 1, status["not_checked"], "a page the second library does not hold proves nothing fixed: %+v", c.Findings)
	assert.NotEmpty(t, c.Warnings)
	assert.Contains(t, c.Text(), "button styles")

	_, err = CompareNamed(open, "before", "before")
	assert.ErrorContains(t, err, "two different")
	_, err = CompareNamed(open, "before", "")
	assert.ErrorContains(t, err, "empty")
	_, err = CompareNamed(open, "before", "gone")
	assert.True(t, errors.Is(err, os.ErrNotExist))
}

// An address can name a person or hold a token, so a page whose address held
// an id keeps its route only, and offers no link to a page it cannot name.
func TestWalkKeepsNoIDOfAnAddress(t *testing.T) {
	buy := func(o *PageObs) { o.Components = []PageComponent{walkButton("aaaa0001", "buy", 1, nil)} }
	st := saveWalk(t, t.TempDir(), "one", walked(t, "/users/jane.doe@example.com", 1280, buy), walked(t, "/reset/abcdefgh", 1280, nil),
		walked(t, "/#/id_token=eyJhbGciOi", 1280, nil), walked(t, "/#/orders/17", 1280, nil), walked(t, "/settings", 1280, nil))
	var routes []string
	for _, r := range st.Summary().Routes {
		routes = append(routes, r.Path)
	}
	assert.ElementsMatch(t, []string{"/users/:id", "/reset/:id", "/", "/#/orders/:id", "/settings"}, routes)
	for _, name := range []string{"library.json", "index.html"} {
		raw, err := os.ReadFile(filepath.Join(st.dir, name))
		require.NoError(t, err)
		for _, secret := range []string{"jane.doe", "abcdefgh", "eyJhb", "orders/17"} {
			assert.NotContains(t, string(raw), secret, name)
		}
	}
	page, err := RenderView(st.Summary(), "Shop", "n")
	require.NoError(t, err)
	assert.NotContains(t, string(page), LivePath+"aaaa0001")
}

func TestSavedNamesAreFilesOnEverySystem(t *testing.T) {
	for _, name := range []string{"con", "NUL", "aux.txt", "com1", "Lpt9.a.b"} {
		assert.Error(t, CheckSavedName(t.TempDir(), name), name)
	}
	for _, name := range []string{"console", "com10", "null", "my-con"} { // near misses
		assert.NoError(t, CheckSavedName(t.TempDir(), name), name)
	}
}

// The page limits alone let a broken app bring tens of thousands of values, and
// comparing them all would hold a save for minutes.
func TestComparingValuesIsBounded(t *testing.T) {
	var readings []WalkReading
	for p := range 40 {
		readings = append(readings, walked(t, fmt.Sprintf("/p%c%c", 'a'+p/26, 'a'+p%26), 1280, func(o *PageObs) {
			colors := map[string]TokenUse{}
			for i := range 200 {
				colors[fmt.Sprintf("#%06x", 1+p*200+i)] = TokenUse{N: 1 + i%2*4}
			}
			o.Tokens["color_text"] = colors
			o.Components = []PageComponent{walkButton("aaaa0001", "buy", 1<<40, nil)}
		}))
	}
	sum := saveWalk(t, t.TempDir(), "one", readings...).Summary()
	require.Greater(t, len(sum.Colors), maxCompared)
	assert.Contains(t, strings.Join(sum.Gaps, "\n"), "2000 most used of")
	assert.LessOrEqual(t, sum.Components[0].Uses, 40*maxUses)
}

func TestGradientKeepsNoAddress(t *testing.T) {
	assert.Empty(t, cleanGradient(`linear-gradient(red, blue), url("/a.png?sig=x")`))
	assert.Equal(t, "linear-gradient(red, blue)", cleanGradient("linear-gradient(red, blue)"))
}

func TestExampleIsAPageThatOpens(t *testing.T) {
	at := func(path, sel string) WalkReading {
		return walked(t, path, 1280, func(o *PageObs) {
			c := walkButton("aaaa0001", "buy", 1, nil)
			c.Sel = sel
			o.Components = []PageComponent{c}
		})
	}
	sum := saveWalk(t, t.TempDir(), "one", at("/orders/17", "body > p > button"), at("/cart", "body > button"), at("/later", "main > button")).Summary()
	assert.Equal(t, Example{Route: "/cart", Path: "/cart", Sel: "body > button"}, sum.Components[0].Variants[0].Example)
}
