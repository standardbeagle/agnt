//go:build chromee2e

package daemon

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/require"
)

// A served stylesheet built from project sources with a hand-built map.
// Each generated rule sits on its own line; the map points its selector,
// and unless rulesOnly each declaration, at a position in one source.
type srcRule struct {
	selector  string
	line, col int
	decls     []srcDecl
}

type srcDecl struct {
	text      string
	line, col int
}

const vlqDigits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

func vlq(n int) string {
	v := n << 1
	if n < 0 {
		v = -n<<1 | 1
	}
	var b strings.Builder
	for {
		d := v & 31
		v >>= 5
		if v > 0 {
			d |= 32
		}
		b.WriteByte(vlqDigits[d])
		if v == 0 {
			return b.String()
		}
	}
}

func buildMapped(rules []srcRule, rulesOnly bool) (css, mappings string) {
	var out, maps strings.Builder
	line, col := 0, 0
	for i, r := range rules {
		if i > 0 {
			out.WriteString("\n")
			maps.WriteString(";")
		}
		segments := [][3]int{{0, r.line, r.col}}
		text := r.selector + "{"
		for j, d := range r.decls {
			if j > 0 {
				text += ";"
			}
			if !rulesOnly {
				segments = append(segments, [3]int{len(text), d.line, d.col})
			}
			text += d.text
		}
		out.WriteString(text + "}")
		x := 0
		for k, s := range segments {
			if k > 0 {
				maps.WriteString(",")
			}
			maps.WriteString(vlq(s[0]-x) + vlq(0) + vlq(s[1]-line) + vlq(s[2]-col))
			x, line, col = s[0], s[1], s[2]
		}
	}
	return out.String(), maps.String()
}

// srcAt finds needle on a source line, zero based, for the map's positions.
func srcAt(t *testing.T, source string, line int, needle string) srcDecl {
	t.Helper()
	rows := strings.Split(source, "\n")
	col := strings.Index(rows[line], needle)
	require.GreaterOrEqual(t, col, 0, "%q not on line %d", needle, line)
	return srcDecl{line: line, col: col}
}

func rule(selector string, pos srcDecl, decls ...srcDecl) srcRule {
	return srcRule{selector: selector, line: pos.line, col: pos.col, decls: decls}
}

func decl(text string, pos srcDecl) srcDecl {
	pos.text = text
	return pos
}

const buttonSCSS = `button:disabled { opacity: .5; }
body { margin: 100px; }
.btn {
  background: white;
  color: black;
  width: 100px;
  height: 40px;
  &:focus {
    outline: none;
  }
}
`

func buttonRules(t *testing.T, source string) []srcRule {
	return []srcRule{
		rule("button:disabled", srcAt(t, source, 0, "button:disabled"), decl("opacity:.5", srcAt(t, source, 0, "opacity"))),
		rule("body", srcAt(t, source, 1, "body"), decl("margin:100px", srcAt(t, source, 1, "margin"))),
		rule(".btn", srcAt(t, source, 2, ".btn"), decl("background:white", srcAt(t, source, 3, "background")), decl("color:black", srcAt(t, source, 4, "color")),
			decl("width:100px", srcAt(t, source, 5, "width")), decl("height:40px", srcAt(t, source, 6, "height"))),
		rule(".btn:focus", srcAt(t, source, 7, "&:focus"), decl("outline:none", srcAt(t, source, 8, "outline"))),
	}
}

type sourceSite struct {
	css     string
	mapJSON string
	inline  bool // serve css in <style> elements, as a dev server does
	files   map[string]string
}

// sourceCrawl serves / with a linked /app.css and its map, from a project
// directory holding the sources, and crawls it with states enabled.
func sourceCrawl(t *testing.T, s sourceSite) (renderFixture, *designlib.StateGraph) {
	t.Helper()
	designSkipIfNoBrowser(t)
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			style := `<link rel="stylesheet" href="/app.css">`
			if s.inline {
				style = "<style>.unrelated{color:red}</style>\n\n<style>" + s.css + "</style>"
			}
			fmt.Fprint(w, `<!doctype html><html><head><link rel="icon" href="data:,">`+style+`</head><body>`+renderButton+`</body></html>`)
		case "/app.css":
			w.Header().Set("Content-Type", "text/css")
			fmt.Fprint(w, s.css)
		case "/app.css.map":
			if s.mapJSON == "" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, s.mapJSON)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(site.Close)
	project := t.TempDir()
	for name, body := range s.files {
		p := filepath.Join(project, filepath.FromSlash(name))
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
		require.NoError(t, os.WriteFile(p, []byte(body), 0o644))
	}
	f := renderProxyIn(t, site, project)
	return f, f.crawl(t)
}

func sourceMap(t *testing.T, file, content, mappings string) string {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"version": 3, "file": "app.css", "sources": []string{file}, "sourcesContent": []string{content}, "names": []string{}, "mappings": mappings})
	require.NoError(t, err)
	return string(raw)
}

// Both MCP forms for the button family, fix and full.
func sourceResults(t *testing.T, f renderFixture, g *designlib.StateGraph) (edits []map[string]any, unavailable []string, findings []map[string]any) {
	t.Helper()
	st, err := designlib.Open(f.dir)
	require.NoError(t, err)
	family := renderFind(t, g).Example.Family
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for k, value := range x {
				if edit, ok := value.(map[string]any); ok && k == "edit" {
					edits = append(edits, edit)
				}
				if reason, ok := value.(string); ok && k == "edit_unavailable" {
					unavailable = append(unavailable, reason)
				}
				walk(value)
			}
		case []any:
			for _, item := range x {
				walk(item)
			}
		}
	}
	for _, detail := range []string{"fix", "full"} {
		result, err := designStates(st, designQuery{Family: family, Detail: detail})
		require.NoError(t, err)
		raw, err := designlib.StatesJSON(result.(map[string]any))
		require.NoError(t, err)
		var data map[string]any
		require.NoError(t, json.Unmarshal(raw, &data))
		walk(data)
		for _, row := range data["findings"].([]any) {
			findings = append(findings, row.(map[string]any))
		}
	}
	return edits, unavailable, findings
}

func focusFinding(t *testing.T, findings []map[string]any) map[string]any {
	t.Helper()
	for _, f := range findings {
		if f["kind"] == "no_visible_focus" {
			return f
		}
	}
	t.Fatalf("no no_visible_focus finding in %v", findings)
	return nil
}

// A bad map, a missing one or a changed file must never produce a line.
func requireNoSourceLine(t *testing.T, f renderFixture, g *designlib.StateGraph, reason string) {
	t.Helper()
	edits, unavailable, findings := sourceResults(t, f, g)
	require.Empty(t, edits, "no edit location may appear")
	require.NotEmpty(t, unavailable)
	for _, why := range unavailable {
		require.Contains(t, why, reason)
	}
	focus := focusFinding(t, findings)
	require.Equal(t, "/app.css", focus["source"])
	require.NotContains(t, focus["next"], "Edit ")
	for _, e := range g.Evidence {
		for _, r := range e.MatchedRules {
			require.Empty(t, r.Edit.Path(), r.Selector)
			for _, d := range r.Declarations {
				require.Empty(t, d.Edit.Path(), r.Selector)
			}
		}
	}
}

func TestSourceLines_CorrectMap(t *testing.T) {
	css, mappings := buildMapped(buttonRules(t, buttonSCSS), false)
	f, g := sourceCrawl(t, sourceSite{
		css:     css + "\n/*# sourceMappingURL=app.css.map */",
		mapJSON: sourceMap(t, "../src/button.scss", buttonSCSS, mappings),
		files:   map[string]string{"src/button.scss": buttonSCSS},
	})
	focus := renderFind(t, g, "self.keyboard-focus=on")
	var seen bool
	for _, r := range focus.MatchedRules {
		if r.Selector == ".btn:focus" {
			seen = true
			require.Equal(t, "/app.css:4", r.Location(), "the served location is unchanged")
			require.Equal(t, "src/button.scss:8", r.Edit.Path())
			require.Equal(t, "rule", r.Edit.Scope)
			require.Equal(t, "src/button.scss:9", r.Declarations[0].Edit.Path())
		}
		if r.Selector == ".btn" {
			require.Equal(t, "src/button.scss:3", r.Edit.Path())
			require.Equal(t, "src/button.scss:4", r.Declarations[0].Edit.Path())
		}
	}
	require.True(t, seen)
	edits, unavailable, findings := sourceResults(t, f, g)
	require.NotEmpty(t, edits)
	require.Empty(t, unavailable)
	finding := focusFinding(t, findings)
	require.Equal(t, "/app.css", finding["source"])
	require.EqualValues(t, 4, finding["line"])
	require.Equal(t, map[string]any{"file": "src/button.scss", "line": float64(9), "scope": "declaration"}, finding["edit"])
	require.Contains(t, finding["next"], "Edit src/button.scss:9.")
}

func TestSourceLines_MissingMap(t *testing.T) {
	css, _ := buildMapped(buttonRules(t, buttonSCSS), false)
	f, g := sourceCrawl(t, sourceSite{css: css, files: map[string]string{"src/button.scss": buttonSCSS}})
	requireNoSourceLine(t, f, g, "no source map")
	require.Equal(t, "Turn on CSS source maps in your build tool.", sourceHint(t, f))
	// No map keeps the served location exactly as before.
	for _, r := range renderFind(t, g, "self.keyboard-focus=on").MatchedRules {
		if r.Selector == ".btn:focus" {
			require.Equal(t, "/app.css:4", r.Location())
		}
	}
}

func sourceHint(t *testing.T, f renderFixture) any {
	t.Helper()
	st, err := designlib.Open(f.dir)
	require.NoError(t, err)
	result, err := designStates(st, designQuery{Detail: "fix"})
	require.NoError(t, err)
	return result.(map[string]any)["source_map_hint"]
}

// Vite and webpack dev servers put each stylesheet in a <style> element
// that ends with a data: URL map.
func TestSourceLines_StyleElement(t *testing.T) {
	css, mappings := buildMapped(buttonRules(t, buttonSCSS), false)
	inline := func(source string) string {
		return css + "\n/*# sourceMappingURL=data:application/json;base64," + base64.StdEncoding.EncodeToString([]byte(sourceMap(t, "/src/button.scss", source, mappings))) + " */"
	}
	t.Run("map", func(t *testing.T) {
		f, g := sourceCrawl(t, sourceSite{css: inline(buttonSCSS), inline: true, files: map[string]string{"src/button.scss": buttonSCSS}})
		_, _, findings := sourceResults(t, f, g)
		require.Equal(t, map[string]any{"file": "src/button.scss", "line": float64(9), "scope": "declaration"}, focusFinding(t, findings)["edit"])
		require.Nil(t, sourceHint(t, f))
	})
	t.Run("no map", func(t *testing.T) {
		f, g := sourceCrawl(t, sourceSite{css: css, inline: true, files: map[string]string{"src/button.scss": buttonSCSS}})
		edits, unavailable, _ := sourceResults(t, f, g)
		require.Empty(t, edits)
		require.Contains(t, unavailable, "no source map in this <style> block")
		require.Equal(t, "Turn on CSS source maps in your build tool.", sourceHint(t, f))
	})
	t.Run("stale", func(t *testing.T) {
		f, g := sourceCrawl(t, sourceSite{css: inline(buttonSCSS), inline: true, files: map[string]string{"src/button.scss": "// edited\n" + buttonSCSS}})
		edits, unavailable, _ := sourceResults(t, f, g)
		require.Empty(t, edits)
		require.Contains(t, unavailable[0], "the file changed after this CSS was built")
	})
}

func TestSourceLines_MapForAnotherFile(t *testing.T) {
	const other = ".card { padding: 4px; }\n.card__title { color: red; }\n"
	rules := buttonRules(t, buttonSCSS)
	for i := range rules {
		rules[i].line, rules[i].col = 0, 0
		for j := range rules[i].decls {
			rules[i].decls[j].line, rules[i].decls[j].col = 0, strings.Index(other, "padding")
		}
	}
	css, mappings := buildMapped(rules, false)
	f, g := sourceCrawl(t, sourceSite{
		css:     css + "\n/*# sourceMappingURL=app.css.map */",
		mapJSON: sourceMap(t, "../src/other.scss", other, mappings),
		files:   map[string]string{"src/button.scss": buttonSCSS, "src/other.scss": other},
	})
	requireNoSourceLine(t, f, g, "the source map points at text that is not this rule")
}

func TestSourceLines_SourceEditedAfterBuild(t *testing.T) {
	css, mappings := buildMapped(buttonRules(t, buttonSCSS), false)
	f, g := sourceCrawl(t, sourceSite{
		css:     css + "\n/*# sourceMappingURL=app.css.map */",
		mapJSON: sourceMap(t, "../src/button.scss", buttonSCSS, mappings),
		files:   map[string]string{"src/button.scss": "// edited\n" + buttonSCSS},
	})
	requireNoSourceLine(t, f, g, "the file changed after this CSS was built")
	_, unavailable, _ := sourceResults(t, f, g)
	require.Contains(t, unavailable[0], "src/button.scss", "a stale file is still named")
}

func TestSourceLines_TwoRulesFromOneLine(t *testing.T) {
	const source = "button:disabled { opacity: .5; }\nbody { margin: 100px; }\n" +
		".btn { background: white; color: black; width: 100px; height: 40px; }\n.btn:focus, .btn:active { outline: none; }\n"
	shared, outline := srcAt(t, source, 3, ".btn:focus"), decl("outline:none", srcAt(t, source, 3, "outline"))
	rules := []srcRule{
		rule("button:disabled", srcAt(t, source, 0, "button:disabled"), decl("opacity:.5", srcAt(t, source, 0, "opacity"))),
		rule("body", srcAt(t, source, 1, "body"), decl("margin:100px", srcAt(t, source, 1, "margin"))),
		rule(".btn", srcAt(t, source, 2, ".btn"), decl("background:white", srcAt(t, source, 2, "background")), decl("color:black", srcAt(t, source, 2, "color")),
			decl("width:100px", srcAt(t, source, 2, "width")), decl("height:40px", srcAt(t, source, 2, "height"))),
		// One source rule written out as two generated rules.
		rule(".btn:focus", shared, outline),
		rule(".btn:active", shared, outline),
	}
	css, mappings := buildMapped(rules, false)
	f, g := sourceCrawl(t, sourceSite{
		css:     css + "\n/*# sourceMappingURL=app.css.map */",
		mapJSON: sourceMap(t, "../src/button.css", source, mappings),
		files:   map[string]string{"src/button.css": source},
	})
	seen := map[string]bool{}
	for _, e := range g.Evidence {
		for _, r := range e.MatchedRules {
			if r.Selector == ".btn:focus" || r.Selector == ".btn:active" {
				seen[r.Selector] = true
				require.Equal(t, "src/button.css:4", r.Edit.Path(), r.Selector)
				require.Equal(t, "src/button.css:4", r.Declarations[0].Edit.Path(), r.Selector)
			}
		}
	}
	require.True(t, seen[".btn:focus"])
	_, _, findings := sourceResults(t, f, g)
	require.Equal(t, map[string]any{"file": "src/button.css", "line": float64(4), "scope": "declaration"}, focusFinding(t, findings)["edit"])
}

func TestSourceLines_RuleOnlyMap(t *testing.T) {
	css, mappings := buildMapped(buttonRules(t, buttonSCSS), true)
	f, g := sourceCrawl(t, sourceSite{
		css:     css + "\n/*# sourceMappingURL=app.css.map */",
		mapJSON: sourceMap(t, "../src/button.scss", buttonSCSS, mappings),
		files:   map[string]string{"src/button.scss": buttonSCSS},
	})
	for _, r := range renderFind(t, g, "self.keyboard-focus=on").MatchedRules {
		if r.Selector == ".btn:focus" {
			require.Equal(t, "src/button.scss:8", r.Edit.Path())
			require.Nil(t, r.Declarations[0].Edit, "a rule-only map never yields a declaration line")
		}
	}
	_, _, findings := sourceResults(t, f, g)
	require.Equal(t, map[string]any{"file": "src/button.scss", "line": float64(8), "scope": "rule"}, focusFinding(t, findings)["edit"])
}

func TestSourceLines_MapOnAnotherOrigin(t *testing.T) {
	css, mappings := buildMapped(buttonRules(t, buttonSCSS), false)
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, sourceMap(t, "../src/button.scss", buttonSCSS, mappings))
	}))
	t.Cleanup(other.Close)
	f, g := sourceCrawl(t, sourceSite{
		css:   css + "\n/*# sourceMappingURL=" + other.URL + "/app.css.map */",
		files: map[string]string{"src/button.scss": buttonSCSS},
	})
	requireNoSourceLine(t, f, g, "another origin")
}
