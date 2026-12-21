//go:build chromee2e

package daemon

import (
	"encoding/json"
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
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/protocol"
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

// kilnSources is Kiln before its build: one file per section of kiln.css,
// and the map a bundler would write, with a segment at every rule and
// declaration.
func kilnSources(t *testing.T, css string) (files map[string]string, sourceMap []byte) {
	t.Helper()
	names := map[string]string{"/* Buttons */": "src/buttons.css", "/* Fields */": "src/fields.css", "/* Badges and toggles */": "src/controls.css"}
	files = map[string]string{}
	order := []string{"src/base.css"}
	var mappings strings.Builder
	source, line, col, at := 0, 0, 0, 0
	for _, row := range strings.SplitAfter(css, "\n") {
		if name := names[strings.TrimSpace(row)]; name != "" {
			order, at = append(order, name), 0
		}
		files[order[len(order)-1]] += row
		generated := 0
		for i := range row {
			if i > 0 && row[i-1] != '{' && row[i-1] != ';' || row[i] == '}' || row[i] == '\n' {
				continue
			}
			if i > 0 {
				mappings.WriteByte(',')
			}
			mappings.WriteString(vlq(i-generated) + vlq(len(order)-1-source) + vlq(at-line) + vlq(i-col))
			generated, source, line, col = i, len(order)-1, at, i
		}
		mappings.WriteByte(';')
		at++
	}
	var contents []string
	for _, name := range order {
		contents = append(contents, files[name])
	}
	raw, err := json.Marshal(map[string]any{"version": 3, "file": "kiln.css", "sources": order, "sourcesContent": contents, "names": []string{}, "mappings": mappings.String()})
	require.NoError(t, err)
	return files, raw
}

func kilnSite(t *testing.T, contrast ...*atomic.Bool) (renderFixture, *atomic.Bool) {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := "../coverage/designlib/testdata/kiln"
	project := filepath.Join(t.TempDir(), "Kiln")
	require.NoError(t, os.MkdirAll(filepath.Join(project, "src"), 0700))
	var fixed atomic.Bool
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := map[string]string{"/": "index.html", "/settings": "settings.html", "/billing": "billing.html", "/kiln.css": "kiln.css", "/kiln.css.map": "kiln.css"}[r.URL.Path]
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
			if len(contrast) > 0 && contrast[0].Load() {
				data = []byte(strings.Replace(string(data), "color:#b8c2d0", "color:#3730a3", 1))
			}
			if fixed.Load() {
				data = []byte(strings.Replace(string(data), ".btn:focus{outline:none}", ".btn:focus-visible{outline:2px solid var(--brand);outline-offset:2px}", 1))
			}
			files, sourceMap := kilnSources(t, string(data))
			for name, body := range files {
				if err := os.WriteFile(filepath.Join(project, name), []byte(body), 0600); err != nil {
					http.Error(w, err.Error(), 500)
					return
				}
			}
			data = append(data, "\n/*# sourceMappingURL=kiln.css.map */\n"...)
			if r.URL.Path == "/kiln.css.map" {
				w.Header().Set("Content-Type", "application/json")
				data = sourceMap
			}
		}
		w.Write(data)
	}))
	t.Cleanup(site.Close)
	fixture := renderProxyIn(t, site, project)
	fixture.ctx = t.Context()
	kdl, err := os.ReadFile(filepath.Join(dir, config.AgntConfigFileName))
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(fixture.dir, config.AgntConfigFileName), kdl, 0600))
	require.NoError(t, config.SetProjectAllowed(fixture.dir, true))
	return fixture, &fixed
}

func checkKilnKinds(t *testing.T, g *designlib.StateGraph, repaired bool) {
	t.Helper()
	want := []string{"contrast", "no_match"}
	if !repaired {
		want = append(want, "no_visible_focus")
	}
	require.ElementsMatch(t, want, findingKinds(t, g))
}

func TestFinding_KilnRealFindings(t *testing.T) {
	fixture, fixed := kilnSite(t)
	var previousFocus, persistentContrast string
	planned := map[string]int{}
	var contrastIDs []string
	for _, repair := range []bool{false, true} {
		fixed.Store(repair)
		g := fixture.crawlQuery(t, designQuery{})
		require.Equal(t, [][]string{{"btn--ghost", "btn--danger", "btn--link"}, {"btn--sm", "btn--lg"}, {"badge--ok", "badge--warn"}}, fixture.store.States().Exclusive)
		require.Equal(t, 3, fixture.store.Summary().Pages)
		t.Logf("fixed=%t %s", repair, g.StateGap())
		checkKilnKinds(t, g, repair)
		for id, counts := range g.Skipped {
			require.Zero(t, counts.Checks.FindingsCut)
			if repair && counts.SpaceChange != "" {
				// The fix removed a state axis (plain :focus), so the space
				// shrank; under no cap the plan shrinks with it.
				require.Less(t, counts.Planned, planned[id], id)
			} else if repair {
				require.Equal(t, planned[id], counts.Planned, id)
			} else {
				planned[id] = counts.Planned
			}
			if counts.NotApplicable > 0 {
				require.Empty(t, counts.NotRendered, id)
			}
			records, _ := g.FamilyEvidence(id)
			for _, finding := range g.Findings[id] {
				switch finding.Kind {
				case "no_visible_focus":
					previousFocus = finding.ID
					require.NotEmpty(t, previousFocus)
					require.Equal(t, ".btn:focus", finding.Rule)
					require.Equal(t, "outline: none", finding.Declaration)
					require.Equal(t, "/kiln.css:19", finding.Location())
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
					require.Zero(t, counts.SinglesOmitted)
					require.NotEmpty(t, counts.SyntheticOmitted)
					hovers := map[string]bool{}
					for _, e := range records {
						if e.Origin == "rendered" && slices.Equal(e.Assignment, designlib.NewAssignment("self.pseudo.hover=on")) {
							hovers[e.Example.BaseFP] = true
						}
					}
					require.Len(t, hovers, 7)
					// 76 under the 128 cap; the repair drops the plain :focus
					// axis, leaving 69.
					want := 76
					if repair {
						want = 69
					}
					require.Equal(t, want, counts.Planned)
					require.Equal(t, want, counts.RenderedPure)
					require.Equal(t, ".btn--ghost:hover", finding.Rule)
					require.Contains(t, finding.Declaration, "color:")
					require.Equal(t, "/kiln.css:21", finding.Location())
					if repair {
						require.Contains(t, counts.SpaceChange, "plain :focus axis removed")
						require.Equal(t, persistentContrast, finding.ID)
						require.ElementsMatch(t, contrastIDs, designlib.EvidenceIDs(records, finding.Evidence))
						require.Equal(t, "persistent", finding.Status)
						require.Len(t, g.Reviews[id], 1)
						review := g.Reviews[id][0]
						require.Equal(t, previousFocus, review.ID)
						require.Positive(t, review.Previous)
						require.Equal(t, review.Previous, review.Rechecked)
						require.Equal(t, "resolved", review.Status)
					} else {
						persistentContrast = finding.ID
						contrastIDs = designlib.EvidenceIDs(records, finding.Evidence)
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
	for _, e := range records {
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
		_, tail, ok := strings.Cut(string(html), fmt.Sprintf(`<tr id="%s">`, e.StableID()))
		require.True(t, ok)
		row, _, ok := strings.Cut(tail, "</tr>")
		require.True(t, ok)
		require.Contains(t, row, "self.keyboard-focus=on")
		require.Contains(t, row, ".btn:focus-visible")
		require.Contains(t, row, "outline-style   none → solid")
		require.Regexp(t, `outline-width\s+[^<]+ → 2px`, row)
		require.Contains(t, row, "outline-offset   — → 2px")
		require.Contains(t, row, e.Shot)
		t.Logf("Matrix #%s %s %s keyboard-focus: %s %s, offset %s", e.StableID(), e.Example.Route, e.Example.Selector, e.Longhands["outline-width"], e.Longhands["outline-style"], e.Longhands["outline-offset"])
		return
	}
	t.Fatal("no pure .btn keyboard-focus row in the Matrix")
}

func checkKilnExamples(t *testing.T, finding designlib.Finding, e designlib.Evidence) {
	t.Helper()
	const link = " html > body > div > main > div > button"
	require.Equal(t, ".card .btn--link:hover", finding.Rule)
	require.Equal(t, "/"+link, e.Example.Route+" "+e.Example.Selector)
	require.Equal(t, "pure", e.Render)
	require.Contains(t, finding.Contract, "hover state rendered")
	require.NotContains(t, finding.Contract, "not_rendered")
	require.Contains(t, finding.Contract, "needs ancestor .card")
	require.NotNil(t, finding.Untested)
	require.Zero(t, finding.Untested.Count)
	require.Contains(t, finding.Message, ".card elements")
	require.NotContains(t, finding.Next, "Add")
	require.Contains(t, finding.Declaration, "underline")
	require.Equal(t, "/kiln.css:29", finding.Location())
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
			require.Equal(t, "#save", hover.Measurement.Removals[0].AlsoSetBy[0])
			require.Equal(t, "#save", hover.Measurement.Removals[0].Winner)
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
		require.Equal(t, fixed, focus.Measurement.FocusPaintChanged)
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
		const css = findingBase + ".card .btn:hover{color:navy}a{display:inline-block;padding:6px}a[aria-disabled=true]{opacity:.5}"
		f := renderSite(t, css, body+` <a href="/other">Other</a>`, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/other" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, `<!doctype html><style>body{margin:100px}.btn{background:white;color:black;width:100px;height:40px}`+css+`</style><div class=card><button class=btn id=second>Other</button></div>`)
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
				require.Contains(t, item.Message, "1 .card element on 1 route")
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
	g := renderSite(t, css, `<input id="save" class="field__input" placeholder="Location" value="North Wing">`, nil).crawl(t)
	wire, err := json.Marshal(g)
	require.NoError(t, err)
	require.NotContains(t, string(wire), "North Wing")
	for _, pair := range [][]string{nil, {"self.attr.aria-invalid==true"}, {"media.forced-colors=active"}} {
		e := renderFind(t, g, pair...)
		require.Equal(t, "pure", e.Render)
		require.Positive(t, e.Measurement.Ratio, "%v: %s", pair, e.Measurement.ContrastReason)
	}
	require.InDelta(t, 1.8002, renderFind(t, g, "self.attr.aria-invalid==true").Measurement.Ratio, .00005)
}

func recheckFinding(t *testing.T, f renderFixture, id any) *designlib.StateGraph {
	t.Helper()
	return runDesignRecheck(t, f, map[string]any{"finding": id})
}

func runDesignRecheck(t *testing.T, f renderFixture, params map[string]any) *designlib.StateGraph {
	t.Helper()
	scope := protocol.DirectoryFilter{Directory: f.dir}
	_, err := f.client.DesignLibrary("RECHECK", scope, params)
	require.NoError(t, err)
	require.Eventually(t, func() bool { return !f.d.designCrawl(f.dir).snapshot()["running"].(bool) }, 3*time.Minute, 100*time.Millisecond)
	require.Empty(t, f.d.designCrawl(f.dir).snapshot()["error"])
	st, err := designlib.Open(f.dir)
	require.NoError(t, err)
	g := st.StateGraph()
	require.NotNil(t, g)
	require.NotNil(t, g.Recheck)
	return g
}

func TestFinding_RecheckAffectedRoutes(t *testing.T) {
	var fixed atomic.Bool
	var other atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		switch r.URL.Path {
		case "/":
			css := ".btn:focus{outline:none}"
			if fixed.Load() {
				css = ".btn:focus-visible{outline:3px solid red}"
			}
			fmt.Fprint(w, "<!doctype html><style>body{margin:80px}.btn{width:100px;height:40px}"+css+"</style>"+renderButton+`<a href="/other">Other</a>`)
		case "/other":
			other.Add(1)
			fmt.Fprint(w, "<!doctype html><p>Elsewhere</p>")
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	fixture := renderProxy(t, server)
	old := fixture.crawl(t)
	var id string
	for _, fs := range old.Findings {
		for _, f := range fs {
			if f.Kind == "no_visible_focus" {
				id = f.ID
			}
		}
	}
	require.NotEmpty(t, id)
	require.Positive(t, other.Load())
	other.Store(0)
	for _, status := range []string{"persistent", "resolved"} {
		fixed.Store(status == "resolved")
		g := recheckFinding(t, fixture, id)
		require.Equal(t, old.ID, g.PreviousID)
		require.NotEqual(t, old.ID, g.ID)
		require.Equal(t, status, g.Recheck.Status)
		require.Equal(t, 1, g.Recheck.Routes)
		require.Equal(t, 2, g.Recheck.Planned)
		require.Len(t, g.Evidence, len(old.Evidence))
		require.Equal(t, 2, fixture.store.Summary().Pages)
		require.Zero(t, other.Load())
		old = g
	}
}

func TestFinding_RecheckListSharesBaseline(t *testing.T) {
	fixture := renderSite(t, `.btn:focus{outline:none}.btn:hover{color:#b8c2d0}`, renderButton, nil)
	old := fixture.crawl(t)
	var ids []string
	for _, list := range old.Findings {
		for _, f := range list {
			// Pairwise probes can independently fail contrast. Recheck
			// only the standalone hover and keyboard focus findings.
			if (f.Kind == "contrast" && f.Condition == "hover") || f.Kind == "no_visible_focus" {
				ids = append(ids, f.ID)
			}
		}
	}
	require.Len(t, ids, 2)
	g := recheckFinding(t, fixture, ids)
	require.Equal(t, old.ID, g.PreviousID)
	require.Len(t, g.Recheck.Results, 2)
	require.Equal(t, "persistent", g.Recheck.Status)
	require.Equal(t, 3, g.Recheck.StatesRendered)
	require.Len(t, g.Recheck.BaselineIDs, 1)
	scope := protocol.DirectoryFilter{Directory: fixture.dir}
	result, err := fixture.client.DesignLibrary("STATES", scope, map[string]any{"finding": ids})
	require.NoError(t, err)
	require.Len(t, result["findings"], old.Total().Findings)
	require.Equal(t, "family-wide", result["summary"].(map[string]any)["scope"])
	require.Len(t, result["evidence"], 3)
}
