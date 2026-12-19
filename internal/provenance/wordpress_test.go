package provenance

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func put(t testing.TB, root, name, body string) {
	t.Helper()
	p := filepath.Join(root, name)
	require.NoError(t, os.MkdirAll(filepath.Dir(p), 0755))
	require.NoError(t, os.WriteFile(p, []byte(body), 0600))
}
func themeTree(t testing.TB, files map[string]string) ProjectLayout {
	t.Helper()
	root := t.TempDir()
	put(t, root, "style.css", "/* Theme Name: Lorem */")
	for f, v := range files {
		put(t, root, f, v)
	}
	l := Layout(root)
	require.Equal(t, "theme", l.Kind)
	return l
}
func TestWP_Hierarchy(t *testing.T) {
	for _, tc := range []struct{ classes, slug, template, hit string }{
		{"home blog", "", "", "front-page"},
		{"home page page-id-4", "lorem", "", "front-page"},
		{"blog page page-id-4", "", "", "home"},
		{"page page-id-4", "lorem", "default", "page-lorem"},
		{"page page-id-4", "absent", "", "page-4"},
		{"page page-id-5", "absent", "", "page"},
		{"single single-post postid-2", "lorem", "", "single-post-lorem"},
		{"single single-post", "absent", "", "single-post"},
		{"single single-book", "lorem", "", "single-book"},
		{"attachment single-attachment", "lorem", "", "attachment"},
		{"archive category category-lorem category-3", "", "", "category-lorem"},
		{"archive category category-other category-3", "", "", "category-3"},
		{"archive tag tag-lorem tag-3", "", "", "tag-lorem"},
		{"archive tax-topic term-lorem", "", "", "taxonomy-topic-lorem"},
		{"archive author author-lorem author-2", "", "", "author-lorem"},
		{"date archive", "", "", "date"},
		{"post-type-archive post-type-archive-book archive", "", "", "archive-book"},
		{"archive", "", "", "archive"},
		{"search search-no-results", "", "", "search"},
		{"error404", "", "", "404"},
		{"index", "", "", "index"},
	} {
		for _, block := range []bool{false, true} {
			prefix, ext := "", ".php"
			if block {
				prefix = "templates/"
				ext = ".html"
			}
			t.Run(tc.classes+ext, func(t *testing.T) {
				files := map[string]string{}
				for _, name := range strings.Fields("front-page home page-lorem page-4 page single-post-lorem single-post single-book attachment category-lorem category-3 tag-lorem taxonomy-topic-lorem author-lorem date archive-book archive search 404 index singular single") {
					files[prefix+name+ext] = ""
				}
				l := themeTree(t, files)
				got := Hierarchy(HierarchyInput{BodyClasses: strings.Fields(tc.classes), Slug: tc.slug, Template: tc.template, TemplateKnown: true}, l.Themes[0])
				require.Equal(t, Inferred, got.Status, "%+v", got)
				require.Equal(t, []string{prefix + tc.hit + ext}, got.Chain)
				require.Contains(t, got.Reason, "template_include")
				require.Equal(t, block, len(got.Notes) > 0)
			})
		}
	}
}
func TestWP_HierarchyInputs(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": "", "page.php": "", "page-lorem.php": "", "page-ipsum.php": "", "templates/full-width.php": "/* Template Name: Full Width */", "single.php": "", "home.php": ""})
	for _, tc := range []struct {
		input HierarchyInput
		hit   string
	}{
		{HierarchyInput{BodyClasses: []string{"page"}, Template: "templates/full-width.php", TemplateKnown: true}, "templates/full-width.php"},
		{HierarchyInput{IsFrontPage: true, IsPostsPage: true}, "home.php"},
		{HierarchyInput{IsFrontPage: true, BodyClasses: []string{"page", "page-template-default"}, Slug: "lorem", SlugInferred: true}, "page-lorem.php"},
		{HierarchyInput{BodyClasses: []string{"attachment"}, TemplateKnown: true}, "single.php"},
	} {
		c := Hierarchy(tc.input, l.Themes[0])
		require.Equal(t, []string{tc.hit}, c.Chain, "%+v", c)
		if tc.input.SlugInferred {
			require.Contains(t, strings.Join(c.Notes, " "), "canonical")
		}
	}
	missing := Hierarchy(HierarchyInput{BodyClasses: []string{"page", "page-id-3"}, TemplateKnown: true}, l.Themes[0])
	require.Equal(t, Candidates, missing.Status)
	require.Equal(t, 3, missing.Count)
	require.Contains(t, missing.Reason, "slug")
	unknown := Hierarchy(HierarchyInput{BodyClasses: []string{"lorem"}}, l.Themes[0])
	require.Equal(t, NotFound, unknown.Status)
	require.Contains(t, unknown.Reason, "lorem")
	sanitized := Hierarchy(HierarchyInput{BodyClasses: []string{"page", "page-template-templatesfull-width-php"}, Slug: "lorem"}, l.Themes[0])
	require.Equal(t, Candidates, sanitized.Status)
	require.Equal(t, "templates/full-width.php", sanitized.Items[0].Path)
	block := themeTree(t, map[string]string{"templates/index.html": "", "templates/wide.html": ""})
	require.Equal(t, []string{"templates/wide.html"}, Hierarchy(HierarchyInput{BodyClasses: []string{"page"}, Template: "wide", TemplateKnown: true}, block.Themes[0]).Chain)
}
func TestWP_ThemeIdentity(t *testing.T) {
	root := t.TempDir()
	const prefix = "wp-content/themes/"
	put(t, root, "wp-config.php", "")
	for _, n := range []string{"parent", "other", "child"} {
		header := "Theme Name: " + n
		if n == "child" {
			header += "\nTemplate: parent"
		}
		put(t, root, prefix+n+"/style.css", header)
		put(t, root, prefix+n+"/index.php", "")
	}
	put(t, root, prefix+"parent/single-post.php", "")
	l := Layout(root)
	child := l.Themes[0]
	assets := []string{"/" + prefix + "child/a.js", "/" + prefix + "parent/style.css"}
	require.Equal(t, NotFound, ThemeIdentity(nil, l).Status)
	require.Equal(t, child.Dir, ThemeIdentity(assets, l).Path)
	require.Equal(t, Candidates, ThemeIdentity(append(assets, "/"+prefix+"other/b.png"), l).Status)
	in := HierarchyInput{BodyClasses: []string{"single-post"}, Slug: "lorem", TemplateKnown: true}
	require.Equal(t, []string{prefix + "parent/single-post.php"}, Hierarchy(in, child).Chain)
	put(t, root, prefix+"child/single-post.php", "")
	require.Equal(t, []string{prefix + "child/single-post.php"}, Hierarchy(in, child).Chain)
	put(t, root, prefix+"parent/block-templates/index.html", "")
	require.True(t, Layout(root).Themes[0].Block)
	repo := themeTree(t, map[string]string{"style.css": "Theme Name: Ipsum\nTemplate: absent", "index.php": ""})
	c := ThemeIdentity(nil, repo)
	require.Equal(t, Inferred, c.Status)
	require.Contains(t, c.Reason, "assumed")
	require.Contains(t, c.Reason, "absent")
	require.Equal(t, NotFound, ThemeIdentity(assets, repo).Status)
	require.Equal(t, Candidates, Hierarchy(in, repo.Themes[0]).Status)
}
func TestWP_ThemeJSONTokens(t *testing.T) {
	l := themeTree(t, map[string]string{
		"theme.json": `{"settings":{
 "color":{"palette":[
 {"slug":"ink","color":"#abc"}],"gradients":[{"slug":"fade","gradient":"linear-gradient(red, blue)"}]},
 "typography":{"fontSizes":[{"slug":"big","size":"2rem"}],"fontFamilies":[{"slug":"body","fontFamily":"serif"}]},
 "spacing":{"spacingSizes":[{"slug":"gap","size":"1rem"}]},
 "shadow":{"presets":[{"slug":"soft","shadow":"0 0 2px"}]},
 "custom":{"card":{"lineHeight":1.5,"border-color":"red"}}}}`,
		"styles/dark.json": `{"settings":{"color":{"palette":[{"slug":"ink","color":"#def"}]}}}`,
	})
	for suffix, want := range map[string]string{"preset--color--ink": "#abc", "preset--gradient--fade": "linear-gradient(red, blue)", "preset--font-size--big": "2rem", "preset--font-family--body": "serif", "preset--spacing--gap": "1rem", "preset--shadow--soft": "0 0 2px", "custom--card--line-height": "1.5", "custom--card--border-color": "red"} {
		c, v := ThemeToken("--wp--"+suffix, l.Themes[0])
		require.Equal(t, want, v)
		require.Equal(t, Inferred, c.Status)
		require.NotEmpty(t, c.Pointer)
		if want == "#abc" {
			require.Equal(t, 3, c.Line)
			require.Equal(t, "/settings/color/palette/0", c.Pointer)
			require.Equal(t, []Variation{{"styles/dark.json", c.Pointer, 1, "#def"}}, c.Variations)
		}
		if v == "1.5" {
			require.Equal(t, 7, c.Line)
			require.Equal(t, "/settings/custom/card/lineHeight", c.Pointer)
		}
	}
	c, v := ThemeToken("--wp--preset--color--missing", l.Themes[0])
	require.Empty(t, v)
	require.Equal(t, NotFound, c.Status)
	require.Contains(t, c.Reason, "WordPress default or generated preset")
}

func TestWP_ParentThemeTokens(t *testing.T) {
	l := themeTree(t, map[string]string{
		"style.css": "Theme Name: Child\nTemplate: parent", "parent/style.css": "Theme Name: Parent",
		"parent/theme.json": `{"settings":{"custom":{"size":2,"gap":3}}}`,
		"theme.json":        `{"settings":{"custom":{"size":1}}}`,
	})
	for _, tc := range []struct{ name, file, value string }{{"size", "theme.json", "1"}, {"gap", "parent/theme.json", "3"}} {
		c, v := ThemeToken("--wp--custom--"+tc.name, l.Themes[0])
		require.Equal(t, tc.file, c.Path)
		require.Equal(t, tc.value, v)
	}
	put(t, l.root, "theme.json", "{")
	c, v := ThemeToken("--wp--custom--size", l.Themes[0])
	require.Equal(t, Candidates, c.Status)
	require.Empty(t, v)
	require.False(t, c.Search.Complete)
}

func TestWP_ClassicAssignedOutsideTextRoots(t *testing.T) {
	l := themeTree(t, map[string]string{"layouts/wide.php": "", "index.php": ""})
	in := HierarchyInput{BodyClasses: []string{"page"}, TemplateKnown: true, Template: "layouts/wide.php"}
	c := Hierarchy(in, l.Themes[0])
	require.Equal(t, []string{in.Template}, c.Chain)
	_, err := l.reader().Stat(in.Template, Template)
	require.ErrorIs(t, err, ErrNotEligible)
	in.Template = "../wide.php"
	require.Equal(t, Candidates, Hierarchy(in, l.Themes[0]).Status)
}

func TestWP_AttachmentOrder(t *testing.T) {
	order := []string{"image-jpeg", "jpeg", "image", "attachment", "single-attachment", "single", "singular", "index"}
	for i, want := range order {
		files := map[string]string{}
		for _, name := range order[i:] {
			files[name+".php"] = ""
		}
		l := themeTree(t, files)
		c := Hierarchy(HierarchyInput{BodyClasses: []string{"attachment", "attachment-template-default", "attachment-jpeg"}, MimeType: "image/jpeg", TemplateKnown: true}, l.Themes[0])
		require.Equal(t, []string{want + ".php"}, c.Chain)
	}
}

func TestWP_SingleFormatIsNotPostType(t *testing.T) {
	l := themeTree(t, map[string]string{"single-format-video.php": "", "single-book.php": ""})
	c := Hierarchy(HierarchyInput{BodyClasses: []string{"single", "single-format-video", "single-book"}, Slug: "lorem", TemplateKnown: true}, l.Themes[0])
	require.Equal(t, []string{"single-book.php"}, c.Chain)
}

func TestWP_UnknownAssignment(t *testing.T) {
	const header = "/* Template Name: Wide */"
	l := themeTree(t, map[string]string{
		"functions.php": header, "header.php": header, "template-parts/card.php": header,
		"other.php": "", "templates/plain.php": "", "templates/late.php": strings.Repeat("\n", 8192) + header,
		"layouts/wide.php": header, "page.php": "", "index.php": "",
	})
	in := HierarchyInput{BodyClasses: []string{"page"}, Slug: "lorem"}
	c := Hierarchy(in, l.Themes[0])
	require.Equal(t, Candidates, c.Status)
	require.Equal(t, []Candidate{{Path: "layouts/wide.php"}, {Path: "page.php"}}, c.Items)
	require.True(t, c.Search.Complete)
	l = themeTree(t, map[string]string{"header.php": "", "functions.php": "", "template-parts/card.php": "", "page.php": ""})
	require.Equal(t, []string{"page.php"}, Hierarchy(in, l.Themes[0]).Chain)
	l = themeTree(t, map[string]string{"templates/index.html": "", "templates/wide.html": "", "parts/header.html": "", "functions.php": header})
	c = Hierarchy(in, l.Themes[0])
	require.ElementsMatch(t, []Candidate{{Path: "templates/wide.html"}, {Path: "templates/index.html"}}, c.Items)
}

func TestWP_ChildBlockPrecedence(t *testing.T) {
	for _, tc := range []struct{ parent, child, want string }{
		{"absent", "", "unknown"}, {"absent", "templates", "true"}, {"classic", "templates", "true"},
		{"classic", "", "false"}, {"block-templates", "templates", "true"}, {"templates", "", "true"},
	} {
		files := map[string]string{"style.css": "Theme Name: Child\nTemplate: ipsum"}
		if tc.parent != "absent" {
			files["ipsum/style.css"] = "Theme Name: Parent"
		}
		if tc.parent != "classic" && tc.parent != "absent" {
			files["ipsum/"+tc.parent+"/index.html"] = ""
		}
		if tc.child != "" {
			files[tc.child+"/index.html"] = ""
		}
		l := themeTree(t, files)
		child := l.Themes[0]
		require.Equal(t, tc.want, child.BlockStatus())
		if tc.child != "" {
			require.False(t, child.legacy)
		}
		b, err := json.Marshal(child)
		require.NoError(t, err)
		var data map[string]any
		require.NoError(t, json.Unmarshal(b, &data))
		if tc.want == "unknown" {
			require.Equal(t, "unknown", data["block"])
		} else {
			require.Equal(t, tc.want == "true", data["block"])
		}
	}
}

func TestWP_ThemeRepoAssumption(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": ""})
	c := ThemeIdentity([]string{}, l)
	require.Equal(t, Inferred, c.Status)
	require.Equal(t, "no theme asset on this page; assumed this repository's theme", c.Reason)
}

func TestWP_CustomKebabCase(t *testing.T) {
	for key, want := range map[string]string{"fontSize": "font-size", "h2": "h-2", "lineHeight": "line-height", "XMLHttp": "xml-http", "snake_case": "snake-case", "abc12XYZ": "abc-12-xyz"} {
		require.Equal(t, want, kebab(key))
		l := themeTree(t, map[string]string{"theme.json": `{"settings":{"custom":{"` + key + `":"2rem"}}}`})
		c, v := ThemeToken("--wp--custom--"+want, l.Themes[0])
		require.Equal(t, "2rem", v)
		require.Equal(t, "/settings/custom/"+key, c.Pointer)
	}
}

func TestWP_AttachmentBodySubtype(t *testing.T) {
	in := HierarchyInput{BodyClasses: []string{"attachment", "attachment-template-default", "attachment-jpeg", "single-attachment"}}
	for _, tc := range []struct {
		files string
		want  []string
	}{
		{"image-jpeg jpeg image attachment", []string{"image-jpeg.php", "jpeg.php"}},
		{"jpeg image attachment", []string{"jpeg.php"}},
		{"image video attachment", []string{"image.php", "video.php", "attachment.php"}},
		{"template-default template default attachment", []string{"attachment.php"}},
	} {
		files := map[string]string{}
		for _, name := range strings.Fields(tc.files) {
			files[name+".php"] = ""
		}
		l := themeTree(t, files)
		c := Hierarchy(in, l.Themes[0])
		if len(tc.want) == 1 {
			require.Equal(t, tc.want, c.Chain)
			continue
		}
		require.Equal(t, Candidates, c.Status)
		require.Contains(t, c.Reason, "MIME major type")
		var paths []string
		for _, item := range c.Items {
			paths = append(paths, item.Path)
		}
		require.Equal(t, tc.want, paths)
	}
}

func TestWP_LocalStackLayout(t *testing.T) {
	for name, body := range map[string]string{".wp-env.json": "{}", ".lando.yml": "recipe: wordpress\nname: lorem", ".ddev/config.yaml": "type: wordpress\nname: lorem"} {
		root := t.TempDir()
		put(t, root, name, body)
		l := Layout(root)
		require.Equal(t, "wordpress", l.Stack, name)
		require.Empty(t, l.Kind)
	}
}

func TestWP_ContentBase(t *testing.T) {
	root := t.TempDir()
	put(t, root, ".wp-env.json", `{"themes":["./src/parent"],"mappings":{"wp-content/themes/alias":"./src/child","wp-content/themes/out":"../other"}}`)
	put(t, root, "src/parent/style.css", "Theme Name: Parent")
	put(t, root, "src/child/style.css", "Theme Name: Child\nTemplate: parent")
	l := Layout(root)
	require.Len(t, l.Themes, 2)
	urls := []string{"https://wp.test/blog/content/themes/alias/a.css"}
	require.Equal(t, NotFound, ThemeIdentity(urls, l).Status)
	require.Equal(t, "src/child", ThemeIdentity(urls, l, "/blog/content/").Path)
	require.Equal(t, NotFound, ThemeIdentity(urls, l, "/content").Status)
	require.Equal(t, "src/parent", ThemeIdentity([]string{"/wp-content/themes/parent/a.css"}, l, "/content").Path)
}

func TestWP_VariationOnly(t *testing.T) {
	l := themeTree(t, map[string]string{"styles/dark.json": `{"settings":{"custom":{"ink":"red"}}}`})
	c, v := ThemeToken("--wp--custom--ink", l.Themes[0])
	require.Equal(t, "red", v)
	require.Equal(t, "styles/dark.json", c.Path)
	require.Empty(t, c.Variations)
}

func TestWP_CandidateLimit(t *testing.T) {
	files := map[string]string{}
	var assets []string
	root := t.TempDir()
	put(t, root, "wp-config.php", "")
	for _, letter := range "abcdef" {
		name := string(letter)
		files[name+".php"] = "/* Template Name: " + name + " */"
		files[name+".css"] = style
		files["styles/"+name+".json"] = `{"settings":{"custom":{"ink":"red"}}}`
		put(t, root, "wp-content/themes/"+name+"/style.css", "Theme Name: "+name)
		assets = append(assets, "/wp-content/themes/"+name+"/style.css")
	}
	l := themeTree(t, files)
	token, _ := ThemeToken("--wp--custom--ink", l.Themes[0])
	for _, c := range []Claim{
		Hierarchy(HierarchyInput{BodyClasses: []string{"page"}}, l.Themes[0]),
		ThemeIdentity(assets, Layout(root)), token, l.RuleSearch(request("a.css")),
	} {
		require.NoError(t, c.Validate(), c.Method)
		require.Equal(t, Candidates, c.Status, c.Method)
		require.Equal(t, 6, c.Count, c.Method)
		require.Len(t, c.Items, 5, c.Method)
	}
}

func TestWP_MissingParentModes(t *testing.T) {
	for _, folder := range []string{"templates", "block-templates"} {
		files := map[string]string{"style.css": "Theme Name: Child\nTemplate: missing", "page.php": "", folder + "/page.html": ""}
		if folder == "templates" {
			files["block-templates/page.html"] = ""
		}
		l := themeTree(t, files)
		c := Hierarchy(HierarchyInput{BodyClasses: []string{"page"}}, l.Themes[0])
		require.Equal(t, Candidates, c.Status)
		require.Equal(t, "parent theme missing is not in this project; block or classic unknown", c.Reason)
		require.ElementsMatch(t, []Candidate{{Path: "page.php"}, {Path: folder + "/page.html"}}, c.Items)
		require.Contains(t, c.Notes, "a Site Editor customisation, if any, overrides this file")
	}
}

func TestWP_IndependentBlockFolders(t *testing.T) {
	l := themeTree(t, map[string]string{"style.css": "Theme Name: Child\nTemplate: base", "base/style.css": "Theme Name: Base",
		"base/block-templates/index.html": "", "base/block-templates/page.html": "", "templates/page.html": ""})
	for kind, want := range map[string]string{"page": "templates/page.html", "index": "base/block-templates/index.html"} {
		c := Hierarchy(HierarchyInput{BodyClasses: []string{kind}, TemplateKnown: true}, l.Themes[0])
		require.Equal(t, []string{want}, c.Chain)
	}
}

func TestWP_PluginAssetOwnership(t *testing.T) {
	root := t.TempDir()
	put(t, root, "wp-config.php", "")
	put(t, root, "wp-content/themes/skin/style.css", "Theme Name: Skin")
	put(t, root, "wp-content/plugins/x/themes/skin/style.css", style)
	l := Layout(root)
	r := request("")
	r.StylesheetURL = "/wp-content/plugins/x/themes/skin/style.css"
	require.Equal(t, Mapped, l.RuleSearch(r).Status)
	for _, raw := range []string{r.StylesheetURL, "/content/themes/unknown/a.css"} {
		c := ThemeIdentity([]string{raw}, l, strings.Split(raw, "/themes/")[0])
		require.Equal(t, NotFound, c.Status)
		require.Contains(t, c.Notes, "ignored content_base: no asset under it names a known theme directory")
	}
	c := ThemeIdentity([]string{"/content/themes/skin/style.css"}, l, "/content")
	require.Empty(t, c.Notes)
	require.Equal(t, "wp-content/themes/skin", c.Path)
}

func TestWP_PluginMounts(t *testing.T) {
	root := t.TempDir()
	put(t, root, ".wp-env.json", `{"plugins":["./src/one","./nested","./late","../outside"],"mappings":{"wp-content/plugins/two":"./src/alias"}}`)
	put(t, root, "nested/lib/main.php", "Plugin Name: Nested")
	put(t, root, "late/main.php", strings.Repeat(" ", 8192)+"Plugin Name: Late")
	for _, d := range []string{"src/one", "src/alias"} {
		put(t, root, d+"/main.php", "<?php\n/* Plugin Name: Example */")
		put(t, root, d+"/a.css", "."+filepath.Base(d)+"{color:#abc}")
	}
	l := Layout(root)
	require.ElementsMatch(t, []string{"src/one", "src/alias"}, l.Plugins)
	for slug, dir := range map[string]string{"one": "one", "two": "alias"} {
		r := request("")
		r.StylesheetURL = "/wp-content/plugins/" + slug + "/a.css"
		r.Selector = "." + dir
		c := l.RuleSearch(r)
		require.Equal(t, Mapped, c.Status)
		require.Equal(t, "src/"+dir+"/a.css", c.Path)
	}
}

func TestWP_PartialMounts(t *testing.T) {
	for body, why := range map[string]string{"{": "malformed .wp-env.json", "dir": ".wp-env.json unreadable", "large": ".wp-env.json exceeds 1 MiB"} {
		root := t.TempDir()
		put(t, root, "wp-config.php", "")
		switch body {
		case "dir":
			put(t, root, ".wp-env.json/file", "")
		case "large":
			put(t, root, ".wp-env.json", strings.Repeat(" ", 1<<20+1))
		default:
			put(t, root, ".wp-env.json", body)
		}
		l := Layout(root)
		require.True(t, l.partial)
		require.Contains(t, l.Notes, why)
		r := request("")
		r.StylesheetURL = "/wp-content/plugins/x/a.css"
		c := l.RuleSearch(r)
		require.Equal(t, NotFound, c.Status)
		require.Equal(t, why, c.Reason)
		require.NotNil(t, c.Search)
		require.False(t, c.Search.Complete)
		require.Nil(t, c.Search.Total)
	}
}

func TestWP_PartialPluginWithMatch(t *testing.T) {
	l := themeTree(t, map[string]string{".wp-env.json": "{", "a.css": style})
	r := request("")
	r.StylesheetURL = "/wp-content/plugins/unknown/a.css"
	c := l.RuleSearch(r)
	require.Equal(t, Candidates, c.Status)
	require.False(t, c.Search.Complete)
	require.Equal(t, "malformed .wp-env.json", c.Reason)
	require.Equal(t, "a.css", c.Items[0].Path)
}

func TestWP_UnknownAttachmentMIME(t *testing.T) {
	for _, ext := range []string{".php", ".html"} {
		prefix := ""
		if ext == ".html" {
			prefix = "templates/"
		}
		files := map[string]string{}
		for _, name := range []string{"index", "attachment", "jpeg", "music", "other-thing"} {
			files[prefix+name+ext] = ""
		}
		in := HierarchyInput{BodyClasses: []string{"attachment", "attachment-template-default"}}
		c := Hierarchy(in, themeTree(t, files).Themes[0])
		require.Equal(t, Inferred, c.Status)
		require.Equal(t, []string{prefix + "attachment" + ext}, c.Chain)
		for _, name := range []string{"image-jpeg", "video", "audio-mpeg", "text", "application-pdf", "font", "model-gltf-binary"} {
			file := prefix + name + ext
			files[file] = ""
			c = Hierarchy(in, themeTree(t, files).Themes[0])
			require.Equal(t, Candidates, c.Status, name)
			require.Equal(t, []Candidate{{Path: file}, {Path: prefix + "attachment" + ext}}, c.Items)
			delete(files, file)
		}
	}
}

func TestWP_BlockParentClassicChild(t *testing.T) {
	// wp-includes/class-wp-theme.php is_block_theme() uses get_file_path(),
	// which checks the child and then the parent for templates/index.html.
	l := themeTree(t, map[string]string{"style.css": "Theme Name: Child\nTemplate: base", "index.php": "", "base/style.css": "Theme Name: Base", "base/templates/index.html": ""})
	require.True(t, l.Themes[0].Block)
	require.Equal(t, []string{"base/templates/index.html"}, Hierarchy(HierarchyInput{BodyClasses: []string{"index"}}, l.Themes[0]).Chain)
}

func TestWP_MixedMountsAndSlugs(t *testing.T) {
	l := themeTree(t, map[string]string{".wp-env.json": `{"themes":[{"ref":"remote"},"src/theme"],"plugins":["src/plugin",{}],"mappings":{"wp-content/themes/alias":"."}}`, "src/theme/style.css": "Theme Name: Other", "src/plugin/main.php": "Plugin Name: Demo"})
	require.False(t, l.partial)
	require.NotEmpty(t, l.Notes)
	require.Equal(t, []string{"src/plugin"}, l.Plugins)
	require.Len(t, l.Themes, 2)
	require.Equal(t, []string{"theme"}, l.Themes[1].Slugs)
	require.Equal(t, []string{filepath.Base(l.root), "alias"}, l.Themes[0].Slugs)
	for _, slug := range l.Themes[0].Slugs {
		require.Equal(t, "/custom", l.acceptedContentBase("/custom", []string{"/custom/themes/" + slug + "/a.css"}))
	}
}

func TestWP_InstallationRootMount(t *testing.T) {
	for _, marker := range []string{"wp-config.php", "config/application.php"} {
		root := t.TempDir()
		put(t, root, marker, "<div id='private-marker'>")
		put(t, root, "web/wp/index.php", "")
		put(t, root, "style.css", "Theme Name: Demo")
		put(t, root, "main.php", "Plugin Name: Demo")
		put(t, root, ".wp-env.json", `{"plugins":["."],"themes":["./"]}`)
		l := Layout(root)
		require.NotEmpty(t, l.Notes)
		require.Empty(t, l.Themes)
		require.Empty(t, l.Plugins)
		c := l.TextMatch(Tokens{ID: "private-marker"}, nil)
		require.Equal(t, NotFound, c.Status)
		require.Zero(t, c.Search.Searched)
	}
}

func TestWP_PrivatePaths(t *testing.T) {
	l := ProjectLayout{root: t.TempDir(), Themes: []ThemeRef{{Dir: "."}}, Plugins: []string{"."}}
	for _, name := range []string{"wp-config.php", "config/application.php", ".env.php", "nested/.env.local.css", "wp-content/uploads/example.php"} {
		put(t, l.root, name, "")
		for op := Template; op <= pluginHeader; op++ {
			require.False(t, l.eligible(name, op), name)
		}
	}
	require.NoError(t, os.Symlink("wp-config.php", filepath.Join(l.root, "alias.php")))
	_, err := l.reader().Stat("alias.php", Template)
	require.ErrorIs(t, err, ErrNotEligible)
}

func TestWP_DiscoveryFailureCauses(t *testing.T) {
	root := t.TempDir()
	put(t, root, "wp-config.php", "")
	put(t, root, "wp-content/plugins", "")
	put(t, root, "wp-content/themes/theme/style.css", "Theme Name: Theme")
	for _, file := range []string{"theme/templates/index.html", "theme/block-templates/index.html", "broken/style.css"} {
		put(t, root, "wp-content/themes/"+file+"/child", "")
	}
	if err := os.Symlink("theme", filepath.Join(root, "wp-content/themes/link")); err != nil {
		t.Skip(err)
	}
	l := Layout(root)
	require.True(t, l.partial)
	require.Len(t, l.Themes, 1)
	require.True(t, l.Themes[0].partial)
	notes := strings.Join(l.Notes, "\n")
	require.NotContains(t, notes, root)
	for _, part := range []string{"theme/templates/index.html: ", "theme/block-templates/index.html: ", "broken/style.css: ", "wp-content/plugins: ", "skipped symlink: wp-content/themes/link"} {
		require.Contains(t, notes, part)
	}
}
