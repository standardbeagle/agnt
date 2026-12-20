package daemon

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

func TestKeepStyleText_SharesAndRefuses(t *testing.T) {
	v := &designVisitor{}
	text, ok := v.keepStyleText(".a{}")
	require.True(t, ok)
	require.Equal(t, ".a{}", text)
	_, ok = v.keepStyleText(".a{}")
	require.True(t, ok)
	require.Equal(t, 4, v.styleTextBytes, "one copy for every page that shows it")
	v.styleTextBytes = maxStyleTexts
	_, ok = v.keepStyleText(".b{}")
	require.False(t, ok)
	_, ok = v.keepStyleText(".a{}")
	require.True(t, ok)
}

func writeSources(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for name, body := range files {
		p := filepath.Join(root, filepath.FromSlash(name))
		require.NoError(t, os.MkdirAll(filepath.Dir(p), 0o755))
		require.NoError(t, os.WriteFile(p, []byte(body), 0o644))
	}
}

func TestSourceResolver_Names(t *testing.T) {
	root := t.TempDir()
	writeSources(t, root, map[string]string{
		"src/button.scss":     ".btn {\n  color: red;\n}\n",
		"src/crlf.scss":       ".a {\r\n  color: red;\r\n}\r\n",
		"a/src/dup.scss":      ".dup {}\n",
		"b/src/dup.scss":      ".dup {}\n",
		"pkg/ui/src/one.scss": ".one {}\n",
		"src/Button.vue":      "<style>.b {}</style>\n",
	})
	button, dup, one := ".btn {\n  color: red;\n}\n", ".dup {}\n", ".one {}\n"
	str := func(s string) *string { return &s }
	r := newSourceResolver(root)
	for _, tc := range []struct {
		name, source, sourceRoot, mapURL string
		content                          *string
		file, reason                     string
		disk                             bool
	}{
		{name: "sourceRoot", source: "button.scss", sourceRoot: "src/", content: &button, file: "src/button.scss"},
		{name: "webpack namespace", source: "webpack://app/./src/button.scss", content: &button, file: "src/button.scss"},
		{name: "webpack sourceRoot", source: "./src/button.scss", sourceRoot: "webpack://app", content: &button, file: "src/button.scss"},
		{name: "relative to the map URL", source: "../src/button.scss", mapURL: "http://app.test/css/app.css.map", content: &button, file: "src/button.scss"},
		{name: "absolute inside", source: filepath.Join(root, "src", "button.scss"), content: &button, file: "src/button.scss"},
		{name: "file URL inside", source: (&url.URL{Scheme: "file", Path: "/" + strings.TrimPrefix(filepath.ToSlash(filepath.Join(root, "src", "button.scss")), "/")}).String(), content: &button, file: "src/button.scss"},
		{name: "absolute outside", source: "/nonexistent-agnt-root/button.scss", content: &button, reason: "outside the project"},
		{name: "dot-dot escape", source: "../../../../button.scss", content: &button, reason: "outside the project"},
		{name: "stale", source: "src/button.scss", content: str(".btn { color: blue }\n"), file: "src/button.scss", reason: "the file changed after this CSS was built; rebuild and crawl again"},
		{name: "CRLF and BOM", source: "src/crlf.scss", content: str("\ufeff.a {\n  color: red;\n}\n"), file: "src/crlf.scss"},
		{name: "no sourcesContent verifies the file", source: "src/button.scss", file: "src/button.scss", disk: true},
		{name: "not found", source: "src/missing.scss", content: str(".m {}"), reason: "the map names src/missing.scss, which is not in this project"},
		{name: "not found without content", source: "src/missing.scss", reason: "the map names src/missing.scss, which is not in this project"},
		{name: "ambiguous suffix", source: "src/dup.scss", content: &dup, reason: "ambiguous: 2 files match src/dup.scss"},
		{name: "unique suffix from another machine", source: "/home/ci/build/src/one.scss", content: &one, file: "pkg/ui/src/one.scss"},
		{name: "dependency", source: "../node_modules/bootstrap/scss/_buttons.scss", content: &button, reason: "the style comes from a dependency"},
		{name: "component file", source: "src/Button.vue?vue&type=style&index=0&lang.scss", content: &button, file: "src/Button.vue", reason: "component file"},
		{name: "missing component file", source: "src/Gone.vue", content: &button, reason: "not in this project"},
		{name: "other scheme", source: "vite:css/x.scss", content: &button, reason: "not in this project"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v := r.resolve(mapSource{Name: tc.source, Root: tc.sourceRoot, Content: tc.content}, tc.mapURL)
			require.Equal(t, tc.file, v.file)
			if tc.reason == "" {
				require.Empty(t, v.reason)
			} else {
				require.Contains(t, v.reason, tc.reason)
			}
			require.Equal(t, tc.disk, v.disk != nil)
			if v.file != "" {
				require.True(t, designlib.SourceRelative(v.file), v.file)
			}
		})
	}
}

func TestSourceResolver_SymlinkEscape(t *testing.T) {
	root, outside := t.TempDir(), t.TempDir()
	body := ".secret {}\n"
	writeSources(t, outside, map[string]string{"real.scss": body})
	require.NoError(t, os.MkdirAll(filepath.Join(root, "src"), 0o755))
	if err := os.Symlink(filepath.Join(outside, "real.scss"), filepath.Join(root, "src", "link.scss")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	v := newSourceResolver(root).resolve(mapSource{Name: "src/link.scss", Content: &body}, "")
	require.Empty(t, v.file)
	require.Nil(t, v.disk)
	require.Contains(t, v.reason, "outside the project")
}

// Every reason and line that leaves Go must pass the stored-location
// validation, or the whole graph would be refused.
func TestSourceLocations_FromVerdicts(t *testing.T) {
	verdicts := map[string]sourceVerdict{
		"0:0": {file: "src/button.scss"},
		"0:1": {file: "src/old.scss", reason: "the file changed after this CSS was built; rebuild and crawl again"},
		"0:2": {reason: "the map names x, which is not in this project"},
	}
	for _, tc := range []struct {
		at   verifiedAt
		want designlib.SourceLocation
	}{
		{verifiedAt{Key: "0:0", Line: 14}, designlib.SourceLocation{File: "src/button.scss", Line: 14, Scope: "rule"}},
		{verifiedAt{Key: "0:0", Reason: "the source map points at text that is not this rule; it may be stale or wrong"}, designlib.SourceLocation{File: "src/button.scss", Reason: "the source map points at text that is not this rule; it may be stale or wrong"}},
		{verifiedAt{Key: "0:1"}, designlib.SourceLocation{File: "src/old.scss", Reason: "the file changed after this CSS was built; rebuild and crawl again"}},
		{verifiedAt{Key: "0:2"}, designlib.SourceLocation{Reason: "the map names x, which is not in this project"}},
		{verifiedAt{Reason: "no source mapping at this rule"}, designlib.SourceLocation{Reason: "no source mapping at this rule"}},
		{verifiedAt{}, designlib.SourceLocation{Reason: "source lookup failed"}},
	} {
		got := verifiedLocation(tc.at, verdicts, "rule")
		require.Equal(t, tc.want, *got)
		rule := designlib.MatchedRule{RuleKey: "k", Source: "s", Selector: ".btn", Edit: got}
		require.True(t, rule.ValidSelector(), "%+v", got)
	}
	require.Nil(t, lineLocation("../x.scss", 3, "declaration"))
	require.Equal(t, "the style is in a <style> block in the page", reasonLocation("/abs", "the style is in a <style> block in the page").Unavailable())
}

// The MCP rows keep source and line as the served location and add the
// verified edit location, or the reason there is none.
func TestStates_SourceLocationsInMCP(t *testing.T) {
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	const id = "abcdef12"
	obs := designlib.PageObs{V: 1, URL: "/", Components: []designlib.PageComponent{{Kind: "button", Name: "button", Family: id, FP: id, Sel: "#save", N: 1}}}
	require.NoError(t, obs.Validate())
	st.Add(obs, time.Now())
	g := designlib.NewStateGraph()
	edits := []*designlib.SourceLocation{{File: "src/button.scss", Line: 14, Scope: "declaration"}, {Reason: "no source map"}}
	for i, label := range []string{"Save", "Share"} {
		for _, a := range []designlib.Assignment{designlib.NewAssignment(), designlib.NewAssignment("self.keyboard-focus=on")} {
			rule := designlib.MatchedRule{RuleKey: "rule" + label, Source: "inline:fixture:0." + label, Selector: ".btn-" + label + ":focus", SourceFile: "http://localhost:4953/app.css", Line: 37,
				Declarations: []designlib.Declaration{{Property: "outline", Value: "none", Line: 38}}}
			if i == 0 {
				rule.Edit = &designlib.SourceLocation{File: "src/button.scss", Line: 13, Scope: "rule"}
				rule.Declarations[0].Edit = edits[0]
			} else {
				rule.Edit = edits[1]
			}
			g.Add(designlib.Evidence{Env: designlib.Environment{Chrome: "Chrome", ViewportW: 1280}, Intent: "probe", Label: label, MatchedRules: []designlib.MatchedRule{rule},
				Example: designlib.ExampleIdentity{Family: id, BaseFP: id, Selector: "#" + label, Route: "/"}, Assignment: a, Key: a.LogicalKey(), Origin: "rendered", Render: "pure",
				Reachable: "unknown", Longhands: map[string]string{"color": "red", "outline-style": "none"}, PadRect: designlib.Rect{W: 50, H: 30}})
		}
		g.Report(id, g.Evidence, designlib.Finding{Kind: "no_visible_focus", Message: "focus " + label, Contract: "focus", Evidence: []int{2 * i, 2*i + 1}})
	}
	require.NoError(t, st.SetStateGraph(g))
	for _, detail := range []string{"fix", "compact", "full"} {
		result, err := designStates(st, designQuery{Family: id, Detail: detail})
		require.NoError(t, err, detail)
		raw, err := designlib.StatesJSON(result.(map[string]any))
		require.NoError(t, err)
		var data struct {
			Findings []map[string]any `json:"findings"`
			Evidence []map[string]any `json:"evidence"`
		}
		require.NoError(t, json.Unmarshal(raw, &data))
		require.Len(t, data.Findings, 2, detail)
		byRule := map[string]map[string]any{}
		for _, f := range data.Findings {
			byRule[f["rule"].(string)] = f
		}
		verified, missing := byRule[".btn-Save:focus"], byRule[".btn-Share:focus"]
		require.Equal(t, "/app.css", verified["source"], detail)
		require.EqualValues(t, 38, verified["line"], detail)
		require.Equal(t, map[string]any{"file": "src/button.scss", "line": float64(14), "scope": "declaration"}, verified["edit"], detail)
		require.NotContains(t, verified, "edit_unavailable")
		require.Contains(t, verified["next"], "Edit src/button.scss:14.")
		require.Equal(t, "no source map", missing["edit_unavailable"], detail)
		require.NotContains(t, missing, "edit")
		require.EqualValues(t, 38, missing["line"])
		if detail != "full" {
			continue
		}
		rows := map[string]map[string]any{}
		for _, e := range data.Evidence {
			for _, r := range e["matched_rules"].([]any) {
				rule := r.(map[string]any)
				rows[rule["selector"].(string)] = rule
			}
		}
		saved, shared := rows[".btn-Save:focus"], rows[".btn-Share:focus"]
		require.Equal(t, map[string]any{"file": "src/button.scss", "line": float64(13), "scope": "rule"}, saved["edit"])
		decl := saved["declarations"].([]any)[0].(map[string]any)
		require.Equal(t, map[string]any{"file": "src/button.scss", "line": float64(14), "scope": "declaration"}, decl["edit"])
		require.Equal(t, "no source map", shared["edit_unavailable"])
		require.NotContains(t, shared["declarations"].([]any)[0].(map[string]any), "edit")
	}
}
