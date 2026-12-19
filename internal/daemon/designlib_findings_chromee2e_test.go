//go:build chromee2e

package daemon

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/require"
)

func findingKinds(t *testing.T, g *designlib.StateGraph) []string {
	t.Helper()
	var kinds []string
	for id, c := range g.Skipped {
		t.Logf("%s planned %d pure %d refused %v impure %v checks %+v", id, c.Planned, c.RenderedPure, c.NotRendered, c.RenderedImpure, c.Checks)
		for _, f := range g.Findings[id] {
			t.Logf("%s %s %s %v", id, f.Kind, f.Message, f.Evidence)
			require.NotEmpty(t, f.Contract)
			kinds = append(kinds, f.Kind)
		}
	}
	slices.Sort(kinds)
	return kinds
}

func kilnSite(t *testing.T) (renderFixture, *atomic.Bool) {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := "../coverage/designlib/testdata/kiln"
	var fixed atomic.Bool
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := map[string]string{"/": "index.html", "/settings": "settings.html", "/billing": "billing.html", "/kiln.css": "kiln.css"}[r.URL.Path]
		if name == "" {
			http.NotFound(w, r)
			return
		}
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		if name == "kiln.css" {
			w.Header().Set("Content-Type", "text/css")
			if fixed.Load() {
				data = []byte(strings.Replace(string(data), ".btn:focus{outline:none}", ".btn:focus-visible{outline:2px solid var(--brand);outline-offset:2px}", 1))
			}
		}
		w.Write(data)
	}))
	t.Cleanup(site.Close)
	fixture := renderProxy(t, site)
	fixture.ctx = t.Context()
	kdl, err := os.ReadFile(filepath.Join(dir, config.AgntConfigFileName))
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(fixture.dir, config.AgntConfigFileName), kdl, 0600))
	require.NoError(t, config.SetProjectAllowed(fixture.dir, true))
	return fixture, &fixed
}

func checkKilnKinds(t *testing.T, g *designlib.StateGraph, repaired bool) {
	t.Helper()
	want := []string{"contrast", "declaration_no_effect", "declaration_no_effect", "no_match", "target_size"}
	if repaired {
		// The focus-visible rule shares the keyboard probe, freeing one
		// of the 64 button slots for a declaration removal on the link.
		want = append(want, "declaration_no_effect")
	} else {
		want = append(want, "no_visible_focus")
	}
	require.ElementsMatch(t, want, findingKinds(t, g))
}

func TestFinding_KilnRealFindings(t *testing.T) {
	fixture, fixed := kilnSite(t)
	var previousFocus, persistentContrast string
	for _, repair := range []bool{false, true} {
		fixed.Store(repair)
		g := fixture.crawlQuery(t, designQuery{})
		require.Equal(t, [][]string{{"btn--ghost", "btn--danger", "btn--link"}, {"btn--sm", "btn--lg"}, {"badge--ok", "badge--warn"}}, fixture.store.States().Exclusive)
		require.Equal(t, 3, fixture.store.Summary().Pages)
		t.Logf("fixed=%t %s", repair, g.StateGap())
		checkKilnKinds(t, g, repair)
		for id, counts := range g.Skipped {
			require.Zero(t, counts.Checks.FindingsCut)
			records, _ := g.FamilyEvidence(id)
			for _, finding := range g.Findings[id] {
				switch finding.Kind {
				case "declaration_no_effect":
					if finding.Rule == ".btn:hover" {
						require.True(t, repair)
						require.Equal(t, 1, counts.Checks.Removals)
						require.Equal(t, "background:var(--brand-dark)", finding.Declaration)
						require.Contains(t, finding.AlsoSetBy, ".btn--link:hover")
						require.True(t, kilnMatches(records[finding.Evidence[0]], ".btn--link:hover"))
						continue
					}
					require.Equal(t, ".nav__link:hover", finding.Rule)
					require.True(t, kilnMatches(records[finding.Evidence[0]], ".nav__link:hover"))
					// The removal experiment retains the authored competing selector.
					// A matched CDP selector can have quotes added to its attribute.
					require.Contains(t, finding.AlsoSetBy, ".nav__link[aria-current=page]")
				case "target_size":
					require.Equal(t, ".btn--link", finding.Rule)
					require.Contains(t, finding.Message, "simulated")
					for _, i := range finding.Evidence {
						e := records[i]
						if len(e.Assignment) != 0 {
							require.Equal(t, "on", e.Assignment.Value("self.class.btn--link"))
							require.Less(t, e.Measurement.Height, 24.0)
						}
					}
				case "no_visible_focus":
					previousFocus = finding.ID
					require.NotEmpty(t, previousFocus)
					require.Equal(t, ".btn:focus", finding.Rule)
					require.Equal(t, "outline: none", finding.Declaration)
					require.Equal(t, "kiln.css:19", finding.Location())
					require.Contains(t, finding.Next, ":focus-visible")
					var focused int
					for _, i := range finding.Evidence {
						e := records[i]
						if len(e.Assignment) == 0 {
							continue
						}
						require.Equal(t, designlib.NewAssignment("self.keyboard-focus=on"), e.Assignment)
						require.True(t, kilnMatches(e, ".btn:focus"))
						// Chrome can report a nonzero computed medium width with style none.
						require.Equal(t, "none", e.Longhands["outline-style"])
						focused++
					}
					require.Positive(t, focused)
				case "contrast":
					require.Equal(t, ".btn--ghost:hover", finding.Rule)
					require.Contains(t, finding.Declaration, "color:")
					require.Equal(t, "kiln.css:21", finding.Location())
					if repair {
						require.Equal(t, persistentContrast, finding.ID)
						require.Equal(t, "persistent", finding.Status)
						require.Len(t, g.Reviews[id], 1)
						review := g.Reviews[id][0]
						require.Equal(t, previousFocus, review.ID)
						require.Positive(t, review.Previous)
						require.Equal(t, review.Previous, review.Rechecked)
						require.Equal(t, "resolved", review.Status)
					} else {
						persistentContrast = finding.ID
					}
					for _, record := range records {
						require.NotContains(t, record.Render, "exclusive classes")
						require.False(t, kilnMatches(record, ".nav__link"))
					}
					var direct, synthetic bool
					for _, i := range finding.Evidence {
						e := records[i]
						if e.Assignment.Value("self.pseudo.hover") != "on" {
							continue
						}
						require.True(t, kilnMatches(e, ".btn--ghost:hover"))
						require.InDelta(t, 1.8002, e.Measurement.Ratio, .00005)
						require.Equal(t, 4.5, e.Measurement.Threshold)
						t.Logf("Ghost %v %.4f:1, threshold %.1f:1", e.Assignment, e.Measurement.Ratio, e.Measurement.Threshold)
						direct = direct || len(e.Assignment) == 1
						synthetic = synthetic || e.Assignment.Value("self.class.btn--ghost") == "on"
					}
					require.True(t, direct, "the existing ghost button's own hover is measured")
					_ = synthetic // a forced ghost modifier is refused where an exclusive sibling class is present
					if repair {
						checkKilnRing(t, fixture.store, id, records)
					}
				case "no_match":
					require.Len(t, finding.Evidence, 1)
					checkKilnExamples(t, finding, records[finding.Evidence[0]])
				}
			}
		}
	}
}

func kilnMatches(e designlib.Evidence, selector string) bool {
	return slices.ContainsFunc(e.MatchedRules, func(m designlib.MatchedRule) bool { return m.Selector == selector })
}

func checkKilnRing(t *testing.T, store *designlib.Store, id string, records []designlib.Evidence) {
	t.Helper()
	html, err := designlib.RenderLibraryView(store, "Kiln", "nonce", url.Values{"matrix": {id}})
	require.NoError(t, err)
	for i, e := range records {
		if e.Render != "pure" || !slices.Equal(e.Assignment, designlib.NewAssignment("self.keyboard-focus=on")) || !kilnMatches(e, ".btn") {
			continue
		}
		if slices.ContainsFunc(e.MatchedRules, func(r designlib.MatchedRule) bool { return strings.HasPrefix(r.Selector, ".btn--") }) {
			continue
		}
		require.True(t, kilnMatches(e, ".btn:focus-visible"))
		require.Equal(t, "solid", e.Longhands["outline-style"])
		require.Equal(t, "2px", e.Longhands["outline-width"])
		require.Equal(t, "2px", e.Longhands["outline-offset"])
		require.NotEmpty(t, e.Shot)
		_, tail, ok := strings.Cut(string(html), fmt.Sprintf(`<tr id="record-%d">`, i+1))
		require.True(t, ok)
		row, _, ok := strings.Cut(tail, "</tr>")
		require.True(t, ok)
		require.Contains(t, row, "self.keyboard-focus=on")
		require.Contains(t, row, ".btn:focus-visible")
		require.Contains(t, row, "outline-style   none → solid")
		require.Regexp(t, `outline-width\s+[^<]+ → 2px`, row)
		require.Contains(t, row, "outline-offset   0px → 2px")
		require.Contains(t, row, e.Shot)
		t.Logf("Matrix #%d %s %s keyboard-focus: %s %s, offset %s", i+1, e.Example.Route, e.Example.Selector, e.Longhands["outline-width"], e.Longhands["outline-style"], e.Longhands["outline-offset"])
		return
	}
	t.Fatal("no pure .btn keyboard-focus row in the Matrix")
}

func checkKilnExamples(t *testing.T, finding designlib.Finding, e designlib.Evidence) {
	t.Helper()
	const link = " html > body > div > main > div > button"
	require.Equal(t, ".card .btn--link:hover", finding.Rule)
	require.Equal(t, "/"+link, e.Example.Route+" "+e.Example.Selector)
	require.Contains(t, finding.Contract, "needs ancestor .card")
	require.NotNil(t, finding.Untested)
	require.Equal(t, 2, finding.Untested.Count)
	require.ElementsMatch(t, []string{"Reset to defaults (/settings)", "Billing history (/billing)"}, finding.Untested.Names)
	require.Contains(t, finding.Declaration, "underline")
	require.Equal(t, "kiln.css:29", finding.Location())
}

func TestFinding_NoVisibleFocus_GlobalReset(t *testing.T) {
	const reset = findingBase + "*:focus{outline:none}"
	findingTwins(t, reset, reset+"*:focus{box-shadow:0 0 0 2px blue}@media(forced-colors:active){*:focus{outline:2px solid}}", "no_visible_focus", nil)
}

const findingBase = "button:disabled,button[aria-disabled=true]{opacity:.5}"

func findingTwins(t *testing.T, broken, clean, kind string, check func(*testing.T, *designlib.StateGraph, bool)) {
	t.Helper()
	for _, fixed := range []bool{false, true} {
		css := broken
		if fixed {
			css = clean
		}
		t.Run(map[bool]string{true: "clean", false: "broken"}[fixed], func(t *testing.T) {
			body := renderButton
			if kind == "off_system" {
				body += "<p>Black</p><p>Black</p><p>Black</p>"
			}
			f := renderSite(t, css, body, nil)
			g := f.crawl(t)
			got := findingKinds(t, g)
			for _, e := range g.Evidence {
				if e.Origin == "rendered" {
					t.Logf("%v %s %+v", e.Assignment, e.Render, e.Measurement)
				}
			}
			if check != nil {
				check(t, g, fixed)
			}
			if fixed || kind == "" {
				require.Empty(t, got)
			} else {
				require.Equal(t, []string{kind}, got)
			}
		})
	}
}

func TestFinding_DisabledLooksEnabled(t *testing.T) {
	findingTwins(t, "button:disabled{opacity:.5}", findingBase, "disabled_looks_enabled", nil)
}

func TestFinding_RuleNoVisibleEffect(t *testing.T) {
	findingTwins(t, findingBase+"button:hover{color:navy}.btn:hover{color:black}", findingBase+".btn:hover{color:navy}", "rule_no_effect", nil)
}

func TestFinding_DeclarationNoEffect_Removal(t *testing.T) {
	const css = findingBase + ".btn{--pad:2px;padding:2px}button:hover{padding:0}.btn:hover{color:navy;padding:var(--pad)}"
	findingTwins(t, css+"#save{padding:2px}", css, "declaration_no_effect", func(t *testing.T, g *designlib.StateGraph, fixed bool) {
		hover := renderFind(t, g, "self.pseudo.hover=on")
		require.Equal(t, "pure", hover.Render)
		require.NotEmpty(t, hover.Measurement.Removals)
		require.Equal(t, "pure", hover.Measurement.Removals[0].Render)
		if !fixed {
			require.Contains(t, hover.Measurement.Removals[0].AlsoSetBy, "#save")
		}
	})
}

func TestFinding_StateBreaksContrast(t *testing.T) {
	const css = findingBase + ".btn:hover{color:#aaa}"
	findingTwins(t, css, css+".btn:hover{filter:brightness(.8)}", "contrast", func(t *testing.T, g *designlib.StateGraph, fixed bool) {
		hover := renderFind(t, g, "self.pseudo.hover=on")
		require.Equal(t, "pure", hover.Render)
		require.Equal(t, fixed, hover.Measurement.Ratio == 0)
	})
}

func TestFinding_TargetSize(t *testing.T) {
	findingTwins(t, findingBase+".btn:hover{height:22px}", findingBase+".btn:hover{height:24px}", "target_size", nil)
}

func TestFinding_ForcedColoursIndistinct(t *testing.T) {
	const css = findingBase + "button{forced-color-adjust:none;outline:0 none black}@media(forced-colors:none){button:focus-visible{box-shadow:0 0 0 3px blue}}"
	findingTwins(t, css, css+"@media(forced-colors:active){button:focus-visible{outline:2px solid}}", "forced_colours", func(t *testing.T, g *designlib.StateGraph, fixed bool) {
		plain := renderFind(t, g, "media.forced-colors=active")
		focus := renderFind(t, g, "media.forced-colors=active", "self.keyboard-focus=on")
		require.Equal(t, "pure", plain.Render)
		require.Equal(t, "pure", focus.Render)
		require.Equal(t, "active", focus.Env.Media["forced-colors"])
		if !fixed {
			require.Equal(t, plain.Longhands, focus.Longhands)
			require.Equal(t, plain.Shot, focus.Shot)
		}
	})
}

func TestFinding_OffSystemHover(t *testing.T) {
	const css = findingBase + "body{color:black} .btn:hover{color:#010101}"
	findingTwins(t, css, css+":root{--hover:#010101}", "off_system", nil)
}

func TestFinding_LowConfidencePossibleOnly(t *testing.T) {
	const css = findingBase + ".btn--quiet:hover{color:#bbb}"
	findingTwins(t, css, findingBase, "", func(t *testing.T, g *designlib.StateGraph, fixed bool) {
		if fixed {
			return
		}
		hover := renderFind(t, g, "self.class.btn--quiet=on", "self.pseudo.hover=on")
		require.Equal(t, "pure", hover.Render)
		require.Positive(t, hover.Measurement.Ratio)
		require.Less(t, hover.Measurement.Ratio, hover.Measurement.Threshold)
		require.False(t, g.Eligible(hover))
	})
}

func TestFinding_TextOverlap(t *testing.T) {
	// Cover the left end of "Save" without covering any of the five S2
	// hit points on the button. The text-specific hit test must catch it.
	const css = findingBase + `
.btn:hover{color:#aaa}
#blocker{display:none;position:absolute;left:130px;top:110px;width:12px;height:20px;background:white;pointer-events:none}
.btn:hover + #blocker{display:block}`
	g := renderSite(t, css, renderButton+`<div id="blocker"></div>`, nil).crawl(t)
	require.Empty(t, findingKinds(t, g))
	base := renderFind(t, g)
	hover := renderFind(t, g, "self.pseudo.hover=on")
	require.Positive(t, base.Measurement.Ratio)
	require.Equal(t, "pure", hover.Render)
	require.Zero(t, hover.Measurement.Ratio)
}

func TestFinding_NoMatchNamesUntested(t *testing.T) {
	for _, fixed := range []bool{false, true} {
		body := renderButton
		if fixed {
			body = "<div class=card>" + body + "</div>"
		}
		const css = findingBase + ".card .btn:hover{color:navy}a[aria-disabled=true]{opacity:.5}"
		f := renderSite(t, css, body+` <a href="/other">Other</a>`, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/other" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, `<!doctype html><style>body{margin:100px}.btn{background:white;color:black;width:100px;height:40px}`+css+`</style><button class=btn id=second>Other</button>`)
		})
		g := f.crawl(t)
		kinds := findingKinds(t, g)
		if fixed {
			require.Empty(t, kinds)
			continue
		}
		require.Equal(t, []string{"no_match"}, kinds)
		for _, list := range g.Findings {
			for _, item := range list {
				require.Equal(t, 1, item.Affected.Count)
				require.Contains(t, item.Untested.Names, "Other (/other)")
				require.Equal(t, 1, item.Untested.Count)
				require.Contains(t, item.Contract, "needs ancestor .card")
			}
		}
	}
}

func TestFinding_ContrastPaint(t *testing.T) {
	const css = findingBase + `
 .btn{position:relative}
 .btn[data-look=alpha]{color:rgba(200,200,200,.9)}
 .btn[data-look=opacity]{color:#aaa;opacity:.9}
 .btn[data-look=blend]{color:#aaa;mix-blend-mode:multiply}
 .btn[data-look=image]{color:#aaa;background-image:linear-gradient(white,white)}
 .btn[data-look=backdrop]{color:#aaa;backdrop-filter:blur(1px)}
 .btn[data-look=pseudo]{color:#aaa}
 .btn[data-look=pseudo]::after{content:"";position:absolute;inset:25%;background:white}
 .btn[data-look=large]{color:#888;font-size:24px}
 `
	g := renderSite(t, css, renderButton, nil).crawl(t)
	require.Empty(t, findingKinds(t, g))
	base := renderFind(t, g)
	require.Positive(t, base.Measurement.Ratio)
	for _, value := range []string{"alpha", "opacity", "blend", "image", "backdrop", "pseudo", "large"} {
		e := renderFind(t, g, "self.attr.data-look=="+value)
		require.Equal(t, "pure", e.Render, value)
		require.NotNil(t, e.Measurement)
		if value == "large" {
			require.Equal(t, 3.0, e.Measurement.Threshold)
			require.Greater(t, e.Measurement.Ratio, e.Measurement.Threshold)
		} else {
			require.Zero(t, e.Measurement.Ratio, value)
		}
	}
	require.GreaterOrEqual(t, g.Skipped[base.Example.Family].Checks.Undetermined, 5)
}

func TestFinding_FocusReset(t *testing.T) {
	const css = findingBase + ".btn:focus{outline:none}"
	findingTwins(t, css, findingBase+".btn:focus-visible{outline:2px solid blue}", "no_visible_focus", nil)
}

// CSS Backgrounds §2.11 paints the root (or propagated body) on the
// canvas, even when the text is outside that element's own border box.
func TestFinding_ContrastCanvas(t *testing.T) {
	for _, tc := range []struct{ name, css, bg string }{
		{"root", ":root{--wash:#f4f6fa;background:var(--wash)}", "#f4f6fa"},
		{"body", "body{background:#ffeedd}", "#ffeedd"},
		{"card", ":root{background:black} .card{background:white}", "#ffffff"},
		{"image", ":root{background:linear-gradient(red,blue)}", ""},
		{"unpropagated", ":root{background:white} body{background:black}", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			css := findingBase + `
    html,body{margin:0;height:10px}
    .card{margin-top:0;padding:100px;color:#1f2430}
    .btn{background:rgba(255,255,255,0);color:inherit;transition:background 10s}
    .btn:hover{background:#4338ca;color:white}
    ` + tc.css
			g := renderSite(t, css, `<div class="card"><div>`+renderButton+`</div></div>`, nil).crawl(t)
			base := renderFind(t, g)
			require.Equal(t, "pure", base.Render)
			require.Equal(t, tc.bg, base.Measurement.Background)
			if tc.bg == "" {
				require.Zero(t, base.Measurement.Ratio)
				require.NotEmpty(t, base.Measurement.ContrastReason)
			} else {
				require.Equal(t, "#1f2430", base.Measurement.Foreground)
				require.Positive(t, base.Measurement.Ratio)
			}
			hover := renderFind(t, g, "self.pseudo.hover=on")
			require.Equal(t, "#4338ca", hover.Measurement.Background)
			require.Equal(t, "#ffffff", hover.Measurement.Foreground)
		})
	}
}

func TestFinding_ContrastNativeText(t *testing.T) {
	const css = `:root{background:#f4f6fa}
 input{background:white;color:#1f2430;padding:10px;width:180px}
 .field__input[aria-invalid=true]{color:#b8c2d0}
 input:disabled,input[aria-disabled=true]{color:#5b6474}`
	g := renderSite(t, css, `<input id="save" class="field__input" value="North Wing">`, nil).crawl(t)
	for _, pair := range [][]string{nil, {"self.attr.aria-invalid==true"}, {"media.forced-colors=active"}} {
		e := renderFind(t, g, pair...)
		require.Equal(t, "pure", e.Render)
		require.Positive(t, e.Measurement.Ratio, "%v: %s", pair, e.Measurement.ContrastReason)
	}
	require.InDelta(t, 1.8002, renderFind(t, g, "self.attr.aria-invalid==true").Measurement.Ratio, .00005)
}
