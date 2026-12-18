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

func TestFinding_KilnRealFindings(t *testing.T) {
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
	defer site.Close()
	fixture := renderProxy(t, site)
	fixture.ctx = t.Context()
	for _, repair := range []bool{false, true} {
		fixed.Store(repair)
		g := fixture.crawl(t)
		require.Equal(t, 3, fixture.store.Summary().Pages)
		kinds := findingKinds(t, g)
		t.Logf("fixed=%t %s", repair, g.StateGap())
		// S3 probes ARIA even without an authored disabled rule and
		// deliberately combines modifiers unless an exclusive group is declared.
		// Check the brief's three cases by their actual selector evidence. Log and
		// account for the additional independently measured outcomes too.
		var focus, ghost, missing, rendered int
		for id, c := range g.Skipped {
			rendered += c.RenderedPure
			for _, count := range c.RenderedImpure {
				rendered += count
			}
			records, _ := g.FamilyEvidence(id)
			for _, finding := range g.Findings[id] {
				switch finding.Kind {
				case "no_visible_focus":
					focus++
					for _, i := range finding.Evidence {
						e := records[i]
						if e.Assignment.Value(keyboardID) == "on" {
							require.True(t, slices.ContainsFunc(e.MatchedRules, func(r designlib.MatchedRule) bool { return r.Selector == ".btn:focus" }))
						}
					}
				case "contrast":
					for _, i := range finding.Evidence {
						e := records[i]
						if slices.Equal(e.Assignment, designlib.NewAssignment("self.pseudo.hover=on")) && slices.ContainsFunc(e.MatchedRules, func(r designlib.MatchedRule) bool { return r.Selector == ".btn--ghost:hover" }) {
							ghost++
							t.Logf("Ghost hover %.4f:1, threshold %.1f:1", e.Measurement.Ratio, e.Measurement.Threshold)
							require.Less(t, e.Measurement.Ratio, e.Measurement.Threshold)
						}
					}
				case "no_match":
					require.Equal(t, ".card .btn--link:hover", finding.Rule)
					missing++
				case "rule_no_effect", "declaration_no_effect":
					require.Contains(t, []string{".btn--ghost", ".btn--danger", ".badge--ok", ".btn:focus"}, finding.Rule)
				case "disabled_looks_enabled":
					require.Contains(t, finding.Message, "aria-disabled")
				default:
					t.Errorf("additional finding %+v", finding)
				}
			}
		}
		t.Logf("Kiln rendered %d, findings %d", rendered, len(kinds))
		require.Equal(t, 1, ghost)
		require.Equal(t, 1, missing)
		require.Equal(t, map[bool]int{false: 1, true: 0}[repair], focus)
		var ring bool
		for _, e := range g.Evidence {
			if repair && e.Render == "pure" && e.Assignment.Value(keyboardID) == "on" && e.Longhands["outline-width"] == "2px" && e.Longhands["outline-offset"] == "2px" && slices.ContainsFunc(e.MatchedRules, func(m designlib.MatchedRule) bool { return m.Selector == ".btn:focus-visible" }) {
				html, err := designlib.RenderLibraryView(fixture.store, "Kiln", "nonce", url.Values{"matrix": {e.Example.Family}})
				require.NoError(t, err)
				require.Contains(t, string(html), "outline-offset")
				require.NotEmpty(t, e.Shot)
				require.Contains(t, string(html), e.Shot)
				ring = true
			}
		}
		if repair {
			require.True(t, ring)
		}

	}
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
				require.Contains(t, item.Message, "/ #save")
				require.Contains(t, item.Message, "/other #second")
				require.Contains(t, item.Message, "not tested")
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
		if value == "pseudo" && strings.HasPrefix(e.Render, "not_rendered: covered by ") {
			continue
		}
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
