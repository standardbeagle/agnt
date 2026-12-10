package replaytest

import (
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// homePage renders a signed-in home page: a header with nav buttons, a main
// with a heading, a "recent" list of cards and a create form. cards are the
// list's items, in the order given.
func homePage(nav, cards, form string) string {
	return `<body><div><header><div><nav aria-label="Primary"><ul>` + nav + `</ul></nav></div></header>
<main data-testid="home-page"><h1>Welcome back</h1><p>Last visit 3 minutes ago</p>
<section><h2>Your worlds</h2><div class="grid">` + cards + `</div></section>` + form + `</main>
<script>self.__next_f.push([1,"` + cards + `"])</script>
<div hidden><h2>prefetched</h2></div>
<footer><a href="/about">About</a></footer></div></body>`
}

const (
	navButtons = `<li class="i"><button>Play</button></li><li class="i"><button>Build</button></li><li class="i"><a href="/worlds">Worlds</a></li>`
	createForm = `<form><input name="title"><textarea name="description"></textarea><button type="submit">Create</button></form>`
)

func card(title, when string) string {
	return `<div class="card" data-testid="world-card"><h3>` + title + `</h3><p>` + when + `</p><button>Open</button></div>`
}

func TestDOMSkeleton_ToleratesListsOrderTimestampsAndHidden(t *testing.T) {
	base := DOMSkeleton(homePage(navButtons, card("Noir", "2m ago")+card("Space", "1h ago")+card("Sea", "3d ago"), createForm))
	require.NotEmpty(t, base)
	t.Logf("skeleton: %q", base)
	assert.Contains(t, base, `L header>nav[primary]`)
	assert.Contains(t, base, `H1 main "welcome back"`)
	assert.Contains(t, base, `C main>form textarea[description]`)
	assert.Contains(t, base, `T main home-page`)
	for _, tok := range base {
		assert.NotContains(t, tok, "noir", "a list item's text is data, not structure")
		assert.NotContains(t, tok, "prefetched", "a hidden subtree is not structure")
	}

	variants := map[string]string{
		"reordered and longer, new timestamps": homePage(navButtons, card("Sea", "5m ago")+card("Noir", "4m ago")+card("Space", "2h ago")+card("New", "just now")+card("Newer", "just now"), createForm),
		"two items":                            homePage(navButtons, card("Space", "1h ago")+card("Sea", "3d ago"), createForm),
	}
	for name, v := range variants {
		d := CompareSkeleton(base, DOMSkeleton(v))
		assert.True(t, d.OK(DefaultDOMSimilarity), "%s: %s", name, d.String(DefaultDOMSimilarity))
		assert.Equal(t, 1.0, d.Similarity, name)
	}

	// Digits fold: "Step 3 of 5" and "Step 4 of 5" are one heading.
	a := DOMSkeleton(`<main><h2>Step 3 of 5</h2></main>`)
	b := DOMSkeleton(`<main><h2>Step 4 of 5</h2></main>`)
	assert.Equal(t, a, b)
}

func TestDOMSkeleton_LayoutRegressionsFail(t *testing.T) {
	cards := card("Noir", "2m ago") + card("Space", "1h ago")
	base := DOMSkeleton(homePage(navButtons, cards, createForm))
	th := DefaultDOMSimilarity
	cases := map[string]string{
		"nav gone":            strings.Replace(homePage(navButtons, cards, createForm), `<nav aria-label="Primary"><ul>`+navButtons+`</ul></nav>`, "", 1),
		"form gone":           homePage(navButtons, cards, ""),
		"field gone":          homePage(navButtons, cards, `<form><input name="title"><button type="submit">Create</button></form>`),
		"main became a div":   strings.NewReplacer("<main ", "<div ", "</main>", "</div>").Replace(homePage(navButtons, cards, createForm)),
		"headings rewritten":  strings.NewReplacer("Welcome back", "Error", "Your worlds", "Something went wrong").Replace(homePage(navButtons, cards, createForm)),
		"error page":          `<body><main><h1>500</h1><p>Internal error</p></main></body>`,
		"list became a table": homePage(navButtons, `<table><tr><td>Noir</td></tr></table>`, createForm),
	}
	for name, page := range cases {
		d := CompareSkeleton(base, DOMSkeleton(page))
		assert.False(t, d.OK(th), "%s must fail: %s", name, d.String(th))
		t.Logf("%s: %s", name, d.String(th))
	}
	d := CompareSkeleton(base, DOMSkeleton(homePage(navButtons, cards, "")))
	assert.Contains(t, d.Required, "L main>form", "a vanished landmark is named")
}

func TestCompareSkeleton_Threshold(t *testing.T) {
	want := []string{"A", "B", "C", "D", "E", "F", "G", "H", "I", "J"}
	got := []string{"A", "B", "C", "D", "E", "F", "G", "H", "I", "X"}
	d := CompareSkeleton(want, got)
	assert.InDelta(t, 0.9, d.Similarity, 1e-9)
	assert.True(t, d.OK(0.9))
	assert.True(t, d.OK(0.95), "one token replaced is tolerated")
	assert.Equal(t, 1, d.MissingCount)
	assert.Equal(t, 1, d.AddedCount)

	two := CompareSkeleton(want, []string{"A", "B", "C", "D", "E", "F", "G", "H", "X", "Y"})
	assert.InDelta(t, 0.8, two.Similarity, 1e-9)
	assert.False(t, two.OK(0.9), "two tokens replaced fail below the threshold")
	assert.True(t, two.OK(0.8))
	assert.Equal(t, []string{"J"}, d.Missing)
	assert.Equal(t, []string{"X"}, d.Added)
	assert.Contains(t, two.String(0.9), "similarity 0.80 (needs 0.90)")

	// A small page: one heading with client-only random text passes.
	small := []string{"L main", `H1 main "your worlds"`, `H4 main "tip: a"`, "H3 main* *"}
	assert.True(t, CompareSkeleton(small, []string{"L main", `H1 main "your worlds"`, `H4 main "tip: b"`, "H3 main* *"}).OK(0.9))
	// Its landmark gone fails however small the change.
	assert.False(t, CompareSkeleton(small, []string{`H1 main "your worlds"`, `H4 main "tip: a"`, "H3 main* *"}).OK(0.5))
	assert.Equal(t, 1.0, CompareSkeleton(nil, nil).Similarity)
}

func TestStableSkeleton_KeepsWhatBothReadsShare(t *testing.T) {
	a := []string{"A", "B", "B", "toast"}
	b := []string{"A", "B", "B", "spinner"}
	assert.Equal(t, []string{"A", "B", "B"}, stableSkeleton(a, b))
	assert.True(t, equalSkeleton([]string{"A"}, []string{"A"}))
	assert.False(t, equalSkeleton([]string{"A"}, []string{"B"}))
}

func TestScenario_DOMThreshold(t *testing.T) {
	assert.Equal(t, DefaultDOMSimilarity, (&Scenario{}).domThreshold())
	assert.Equal(t, 0.7, (&Scenario{DOMSimilarity: 0.7}).domThreshold())
	assert.Equal(t, DefaultDOMSimilarity, (&Scenario{DOMSimilarity: 3}).domThreshold())
}

// Synthetic documents (testdata/editorsave): a sign-in page and a home page
// with a list of notes. Framework noise around the sign-in page (a dev
// overlay, script payloads, hidden boundaries) changes nothing, and the home
// page reordered, regrown and re-timestamped has the same skeleton.
func TestDOMSkeleton_FixtureDocuments(t *testing.T) {
	data, err := os.ReadFile("testdata/editorsave/notes.json")
	require.NoError(t, err)
	sc, err := UnmarshalScenario(data)
	require.NoError(t, err)
	signin := sc.Blobs[sc.Recordings[0].BodyRef]
	require.Contains(t, signin, "login-page")
	base := DOMSkeleton(signin)
	t.Logf("sign-in skeleton: %q", base)
	assert.Contains(t, base, `L main`)
	assert.Contains(t, base, `T main login-page`)
	assert.Contains(t, base, `H1 main "sign in to notes demo"`)
	assert.Contains(t, base, `C main>form input[email][email]`)
	noisy := strings.Replace(signin, "</body>", `<nextjs-portal><h1>1 issue</h1></nextjs-portal><script>self.__next_f.push([1,"x"])</script><div aria-hidden="true"><button>Toast</button></div></body>`, 1)
	d := CompareSkeleton(base, DOMSkeleton(noisy))
	assert.Equal(t, 1.0, d.Similarity, d.String(DefaultDOMSimilarity))

	home := sc.Blobs[sc.Recordings[1].BodyRef]
	hb := DOMSkeleton(home)
	assert.Contains(t, hb, `L header>nav[main]`)
	assert.Contains(t, hb, `H3 main* *`)
	reloaded := strings.NewReplacer(
		`<h3>Groceries</h3><p>edited 2 minutes ago</p>`, `<h3>Trip ideas</h3><p>edited 5 minutes ago</p>`,
		`<h3>Trip ideas</h3><p>edited 3 days ago</p>`, `<h3>Groceries</h3><p>edited 9 seconds ago</p>`,
		`</div></section>`, `<div class="note-card"><h3>New note</h3><p>edited just now</p><button>Open</button></div></div></section>`,
	).Replace(home)
	require.NotEqual(t, home, reloaded)
	d = CompareSkeleton(hb, DOMSkeleton(reloaded))
	assert.Equal(t, 1.0, d.Similarity, d.String(DefaultDOMSimilarity))
	// Sibling fields with no classes are a form, not a list: a field gone
	// fails on its own.
	assert.Contains(t, base, `C main>form input[text][name]`)
	noName := strings.Replace(signin, `<input type="text" name="name" value="Test User">`, "", 1)
	assert.Equal(t, []string{"C main>form input[text][name]"}, CompareSkeleton(base, DOMSkeleton(noName)).Required)

	gone := strings.Replace(home, `<form data-testid="quick-note"><textarea name="content"></textarea><button type="submit">Save note</button></form>`, "", 1)
	assert.False(t, CompareSkeleton(hb, DOMSkeleton(gone)).OK(DefaultDOMSimilarity), "the form gone fails")
}

// A test id that embeds a row's id is one token whatever the id: adding a
// row, or rows with other ids, leaves the skeleton as it was.
func TestDOMSkeleton_TestIDsWithEmbeddedIDs(t *testing.T) {
	row := func(id string) string {
		return `<tr class="r" data-testid="widget-row-` + id + `"><td>w</td></tr>`
	}
	page := func(rows ...string) string {
		return `<main><table><tbody>` + strings.Join(rows, "") + `</tbody></table>` +
			`<section data-testid="widget-` + "cmxhn5oh7001xh9c7h5c2xz4b" + `-detail"><h2>Detail</h2></section></main>`
	}
	two := DOMSkeleton(page(row("3f2a6c1e-8b4d-4e0f-9a7b-1c2d3e4f5a6b"), row("9d8c7b6a-5f4e-4d3c-8b2a-0f1e2d3c4b5a")))
	three := DOMSkeleton(page(row("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"), row("42"), row("ckq8x7z0a0001ab12cd34ef56"), row("3f2a6c1e-8b4d-4e0f-9a7b-1c2d3e4f5a6b")))
	assert.Equal(t, two, three)
	assert.Contains(t, two, "T main>table* widget-row-:id")
	assert.Contains(t, strings.Join(two, "\n"), "T main widget-:id-detail")

	// A test id that is a word stays as it is.
	assert.Equal(t, "save-button", normalizeTestID("save-button"))
	assert.Equal(t, "step-v2", normalizeTestID("step-v2"))
	assert.Equal(t, "row-:id", normalizeTestID("row-123"))
}

// A similarity just under the threshold never prints as equal to it.
func TestSkeletonDiffStringPrecision(t *testing.T) {
	d := SkeletonDiff{Similarity: 0.8996, MissingCount: 3, AddedCount: 3}
	require.False(t, d.OK(0.9))
	assert.Contains(t, d.String(0.9), "similarity 0.8996 (needs 0.9000)")
	assert.Contains(t, SkeletonDiff{Similarity: 0.5}.String(0.9), "similarity 0.50 (needs 0.90)")
	assert.Contains(t, SkeletonDiff{Similarity: 0.95, Required: []string{"L main"}}.String(0.9), "similarity 0.95 (needs 0.90)")
}
