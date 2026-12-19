package provenance

import (
	"github.com/stretchr/testify/require"
	"strings"
	"testing"
)

const style = ".card { color: #AbC; }"

func request(file string) RuleRequest {
	return RuleRequest{PageOrigin: "https://wp.test", StylesheetURL: "/wp-content/themes/lorem/" + file + "?ver=1", Selector: ".card", Declarations: "color:#abc"}
}
func cssTree(t *testing.T, files map[string]string) ProjectLayout {
	t.Helper()
	files[".wp-env.json"] = `{"mappings":{"wp-content/themes/lorem":"."}}`
	return themeTree(t, files)
}
func TestRuleSearch_UniqueInPreferred(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": "/* } */\n@media (width > 1px) {\n  " + style + "\n}", "build/copy.css": style})
	r := request("a.css")
	r.AtRules = []string{"@media (width>1px)"}
	c := l.RuleSearch(r)
	require.Equal(t, Mapped, c.Status, "%+v", c)
	require.Equal(t, "a.css", c.Path)
	require.Equal(t, 3, c.Line)
	require.Equal(t, 3, c.Column)
	r.AtRules = []string{"@media print"}
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
}
func TestRuleSearch_PreferredDisagrees(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": ".card{color:red}", "b.css": style})
	c := l.RuleSearch(request("a.css"))
	require.Equal(t, Inferred, c.Status)
	require.Equal(t, "b.css", c.Path)
	require.Contains(t, c.Reason, "a.css")
}
func TestRuleSearch_GeneratedOnly(t *testing.T) {
	c := cssTree(t, map[string]string{"build/a.css": style}).RuleSearch(request("build/a.css"))
	require.Equal(t, Inferred, c.Status)
	require.Contains(t, c.Reason, "generated")
	require.Contains(t, c.Reason, "WP_DEVTOOL")
}
func TestRuleSearch_TwoCopies(t *testing.T) {
	c := cssTree(t, map[string]string{"a.css": style, "b.css": style}).RuleSearch(request("a.css"))
	require.Equal(t, Candidates, c.Status)
	require.Equal(t, 2, c.Count)
}
func TestRuleSearch_DescendantVsCompound(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": ".card .title{color:#abc}"})
	r := request("a.css")
	r.Selector = ".card.title"
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
	r.Selector = ".card   .title"
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}
func TestRuleSearch_StringWhitespaceKept(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": `.card{content:"two  }  spaces;"}`})
	r := request("a.css")
	r.Declarations = `content:"two } spaces;"`
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
	r.Declarations = `content: "two  }  spaces;";`
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}
func TestRuleSearch_SameBasenameDifferentURL(t *testing.T) {
	l := cssTree(t, map[string]string{"css/a.css": `.card{background:url('../img/ink.png')}`})
	r := request("css/a.css")
	for _, p := range []string{"/else/ink.png", "../img/ink-aabbccdd.png", "https://other.test/wp-content/themes/lorem/img/ink.png"} {
		r.Declarations = "background:url(" + p + ")"
		require.Equal(t, NotFound, l.RuleSearch(r).Status)
	}
	r.Declarations = "background:url(/wp-content/themes/lorem/img/ink.png)"
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}
func TestRuleSearch_MinifiedSibling(t *testing.T) {
	l := cssTree(t, map[string]string{"a.min.css": style, "a.css": ".card {opacity: 0.5;}"})
	c := l.RuleSearch(request("a.min.css"))
	require.Equal(t, Candidates, c.Status)
	require.Contains(t, c.Reason, "probably a.css")
}
func TestRuleSearch_CapIsPartial(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style})
	r := l.reader()
	r.limit = &limits{files: 1, bytes: 1000, entries: 10}
	idx := build(t.Context(), r, CSS, nil, projectBytes)
	indexFor(l.root).publish(l.root, CSS, idx)
	c := l.RuleSearch(request("a.css"))
	require.False(t, c.Search.Complete)
	require.Equal(t, "capped at 1 file", c.Reason)
	require.Equal(t, Candidates, c.Status)
}
func TestProvenanceReader_ForeignOriginRefused(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style})
	r := request("a.css")
	r.StylesheetURL = "https://other.test" + r.StylesheetURL
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
}
func TestRuleSearch_Layout(t *testing.T) {
	root := t.TempDir()
	put(t, root, "config/application.php", "")
	put(t, root, "web/wp/index.php", "")
	put(t, root, "web/app/plugins/lorem/a.css", style)
	l := Layout(root)
	r := request("a.css")
	for _, tc := range []struct {
		url    string
		status Status
		reason string
	}{
		{"/app/plugins/lorem/a.css", Mapped, ""},
		{"/wp-includes/a.min.css", NotFound, "SCRIPT_DEBUG"},
		{"/wp-content/plugins/absent/a.css", NotFound, "plugin absent"},
	} {
		r.StylesheetURL = tc.url
		c := l.RuleSearch(r)
		require.Equal(t, tc.status, c.Status)
		require.Contains(t, c.Reason, tc.reason)
	}
}
func TestNegativeOutcomes_NoFalseMapped(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style, "page-x.php": "", "index.php": ""})
	r := request("a.css")
	r.Declarations = "color:#abd"
	for _, c := range []Claim{l.RuleSearch(r), Hierarchy(HierarchyInput{BodyClasses: []string{"page"}}, l.Themes[0]), ThemeIdentity([]string{"/wp-content/themes/unknown/a.css"}, l)} {
		require.NotEqual(t, Mapped, c.Status)
		require.NotEmpty(t, strings.TrimSpace(c.Reason))
	}
}

func TestRuleSearch_DescendantPseudo(t *testing.T) {
	checkDescendant(t, ":hover")
}

func TestRuleSearch_DescendantPseudoElement(t *testing.T) {
	checkDescendant(t, "::before")
}

func checkDescendant(t *testing.T, pseudo string) {
	t.Helper()
	l := cssTree(t, map[string]string{"a.css": ".card " + pseudo + " {color : #abc;}"})
	r := request("a.css")
	r.Selector = ".card" + pseudo
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
	r.Selector = ".card   " + pseudo
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}

func TestRuleSearch_SkippedSources(t *testing.T) {
	l := cssTree(t, map[string]string{
		"a.css": style, "b.scss": "// don't parse this {", "c.sass": "a\n  color: red", "d.less": style,
		"broken.css": style + ".incomplete {",
	})
	c := l.RuleSearch(request("a.css"))
	require.Equal(t, Candidates, c.Status)
	require.False(t, c.Search.Complete)
	require.Equal(t, 2, c.Search.Searched) // style.css and a.css
	require.Equal(t, 3, *c.Search.Total)
	require.Contains(t, c.Notes, "not compared (preprocessor source): 3")
	require.Contains(t, c.Notes, "not compared (CSS locator failed): 1")
}

func TestRuleSearch_MinifiedAmbiguity(t *testing.T) {
	for _, tc := range []struct {
		name   string
		files  map[string]string
		status Status
		count  int
		path   string
	}{
		{"copies", map[string]string{"a.min.css": style, "a.css": style, "b.css": style}, Candidates, 3, ""},
		{"other", map[string]string{"a.min.css": "", "a.css": "", "b.css": style}, Inferred, 0, "b.css"},
		{"same file twice", map[string]string{"a.min.css": style + style, "a.css": ""}, Candidates, 2, ""},
		{"sibling matched", map[string]string{"a.min.css": "", "a.css": style}, Inferred, 0, "a.css"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := cssTree(t, tc.files).RuleSearch(request("a.min.css"))
			require.Equal(t, tc.status, c.Status)
			require.Equal(t, tc.count, c.Count)
			require.Equal(t, tc.path, c.Path)
			require.NotContains(t, c.Reason, "probably")
		})
	}
}

func TestRuleSearch_PseudoInAtRulePrelude(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": "@supports selector(.card :hover) { .card { color : #abc } }"})
	r := request("a.css")
	r.AtRules = []string{"@supports selector(.card:hover)"}
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
	r.AtRules = []string{"@supports selector(.card :hover)"}
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}

func TestRuleSearch_PreprocessorsDoNotUseReadBudget(t *testing.T) {
	l := cssTree(t, map[string]string{"a.scss": strings.Repeat("x", 4096), "b.css": style})
	r := l.reader()
	r.limit = &limits{files: 2, bytes: 128, entries: 10}
	s := build(t.Context(), r, CSS, nil, projectBytes)
	require.True(t, s.search.Complete)
	require.Equal(t, 1, s.preprocessors)
	require.Equal(t, 2, s.search.Searched)
	// A memory stop during rule emission must not be treated as a parse failure.
	s = build(t.Context(), r, CSS, nil, 150)
	require.False(t, s.search.Complete)
	require.Zero(t, s.unparsed)
}

func TestRuleSearch_UnparsableDuplicate(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style, "b.css": style + "}"})
	c := l.RuleSearch(request("a.css"))
	require.False(t, c.Search.Complete)
	require.Equal(t, Candidates, c.Status)
	require.Equal(t, 1, c.Count)
	require.Equal(t, "a.css", c.Items[0].Path)
	require.Contains(t, c.Notes, "not compared (CSS locator failed): 1")
}

func TestRuleSearch_EscapedDelimiter(t *testing.T) {
	for _, symbol := range []string{"+", ">", "~", ":"} {
		t.Run(symbol, func(t *testing.T) {
			prefix := ".card\\" + symbol
			l := cssTree(t, map[string]string{"a.css": prefix + " .title { color:#abc }"})
			r := request("a.css")
			r.Selector = prefix + ".title"
			require.Equal(t, NotFound, l.RuleSearch(r).Status)
			r.Selector = prefix + "  .title"
			require.Equal(t, Mapped, l.RuleSearch(r).Status)
		})
	}
}

func TestRuleSearch_ContentBase(t *testing.T) {
	for _, tc := range []struct{ name, base, dir, slug, env string }{
		{"subdirectory", "/blog/wp-content", "wp-content/themes/lorem", "lorem", ""},
		{"bedrock", "/blog/app", "web/app/themes/lorem", "lorem", ""},
		{"custom", "/blog/content", "wp-content/themes/lorem", "lorem", ""},
		{"renamed", "/blog/wp-content", "src/local", "renamed", `{"mappings":{"wp-content/themes/renamed":"./src/local"}}`},
		{"themes", "/wp-content", "src/local", "local", `{"themes":["./src/local"]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			switch {
			case tc.env != "":
				put(t, root, ".wp-env.json", tc.env)
			case tc.name == "bedrock":
				put(t, root, "config/application.php", "")
				put(t, root, "web/wp/index.php", "")
			default:
				put(t, root, "wp-config.php", "")
			}
			put(t, root, tc.dir+"/style.css", "Theme Name: Lorem")
			r := request("a.css")
			r.StylesheetURL = tc.base + "/themes/" + tc.slug + "/css/a.css"
			if tc.name == "custom" {
				r.ContentBase = tc.base
				r.AssetURLs = []string{r.StylesheetURL}
			}
			r.Declarations = "background:url(../img/icon.svg)"
			body := ".card{" + r.Declarations + "}"
			put(t, root, tc.dir+"/css/a.css", body)
			c := Layout(root).RuleSearch(r)
			require.Equal(t, Mapped, c.Status, "%+v", c)
			require.Equal(t, tc.dir+"/css/a.css", c.Path)
			put(t, root, tc.dir+"/css/b.css", body)
			l := Layout(root)
			expire(l, CSS)
			c = l.RuleSearch(r)
			require.Equal(t, Candidates, c.Status, "%+v", c)
			require.Equal(t, 2, c.Count)
		})
	}
}

func TestRuleSearch_NestedThemeMount(t *testing.T) {
	l := themeTree(t, map[string]string{
		".wp-env.json":         `{"mappings":{"wp-content/themes/lorem":".","wp-content/themes/other":"./src/parent"}}`,
		"src/parent/style.css": "/* Theme Name: Parent */",
		"css/a.css":            ".card{background:url(../img/icon.svg)}",
		"src/parent/css/b.css": ".card{background:url(../../lorem/img/icon.svg)}",
	})
	r := request("css/a.css")
	r.StylesheetURL = "/blog" + r.StylesheetURL
	r.Declarations = "background:url(../img/icon.svg)"
	c := l.RuleSearch(r)
	require.Equal(t, Candidates, c.Status, "%+v", c)
	require.Equal(t, 2, c.Count)
}

func TestRuleSearch_HexEscape(t *testing.T) {
	for _, esc := range []string{"\\31 ", "\\000031 ", "\\31\r\n", "\\31\t"} {
		l := cssTree(t, map[string]string{"a.css": "." + esc + "a{color:#abc}"})
		r := request("a.css")
		r.Selector = "." + esc + "a"
		require.Equal(t, Mapped, l.RuleSearch(r).Status)
		r.Selector = "." + esc + " a"
		require.Equal(t, NotFound, l.RuleSearch(r).Status)
	}
}

func TestRuleSearch_NativeNesting(t *testing.T) {
	for _, sel := range []string{"&:hover", "& .x", ".x &", ".x"} {
		l := cssTree(t, map[string]string{"a.css": ".card {\n @media print {\n  " + sel + " { color:#abc }\n }\n}", "b.css": ".other { @media print {" + sel + "{color:#abc}}}"})
		r := request("a.css")
		r.Selector = sel
		r.AtRules = []string{".card", "@media print"}
		c := l.RuleSearch(r)
		require.Equal(t, Mapped, c.Status, "%+v", c)
		require.Equal(t, 3, c.Line)
		require.Equal(t, 3, c.Column)
		for _, chain := range [][]string{nil, {"@media print"}, {".card"}, {"@media print", ".card"}, {".card", "@media screen"}} {
			r.AtRules = chain
			require.Equal(t, NotFound, l.RuleSearch(r).Status)
		}
	}
}

func TestRuleSearch_NestedDeclarations(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": ".card { color:#abc; @media print { color:red; &:hover {color:blue} } }"})
	r := request("a.css")
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
	r.Selector = "&"
	r.AtRules = []string{".card", "@media print"}
	r.Declarations = "color:red"
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
	r.AtRules = []string{".card"}
	require.Equal(t, NotFound, l.RuleSearch(r).Status)
}

func TestRuleSearch_UnsupportedNesting(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style, "deep.css": strings.Repeat(".x{", 65) + style + strings.Repeat("}", 65)})
	c := l.RuleSearch(request("a.css"))
	require.Equal(t, Candidates, c.Status)
	require.False(t, c.Search.Complete)
	require.Equal(t, "CSS locator failed", c.Reason)
	require.Contains(t, c.Notes, "nested rules skipped before CSS locator stopped: 64")
	require.Contains(t, c.Notes, "not compared (CSS locator failed): 1")
}

func TestRuleSearch_UnverifiedPrefix(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": style})
	r := request("a.css")
	r.StylesheetURL = "/preview/themes/lorem/a.css"
	require.Equal(t, Inferred, l.RuleSearch(r).Status)
	r.ContentBase = "/preview"
	r.AssetURLs = []string{"/preview/themes/unknown/a.css"}
	require.Equal(t, Inferred, l.RuleSearch(r).Status)
	r.AssetURLs = []string{r.StylesheetURL}
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
}

func TestRuleSearch_MalformedBlock(t *testing.T) {
	l := cssTree(t, map[string]string{"a.css": "{ .bad { content:'}'; } /* } */ " + style + " }\n" + style})
	for range 2 {
		c := l.RuleSearch(request("a.css"))
		require.Equal(t, Candidates, c.Status)
		require.False(t, c.Search.Complete)
		require.Equal(t, "1 malformed block skipped", c.Reason)
		require.Equal(t, []Candidate{{Path: "a.css", Line: 2}}, c.Items)
		expire(l, CSS)
	}
	for _, n := range []int{32, 33} {
		l := cssTree(t, map[string]string{"a.css": strings.Repeat("{}", n) + style})
		c := l.RuleSearch(request("a.css"))
		require.False(t, c.Search.Complete)
		require.Equal(t, n == 32, len(c.Items) == 1)
	}
}
