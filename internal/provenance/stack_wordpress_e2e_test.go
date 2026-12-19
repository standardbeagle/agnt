//go:build stacke2e

package provenance

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"golang.org/x/net/html"
)

const wpFixture = "../../testdata/stacks/wordpress"

type wpPageWant struct {
	Enclosing     Claim
	Elements      map[string]int
	Content       Claim
	TemplateClass string
}

type wpPluginWant struct {
	Header, Footer, Card, SkippedTitle string
	Versions                           struct{ InferredBefore string }
	Pages                              map[string]struct {
		Template, Title string
		Posts           []int
	}
}

type wpThemeWant struct {
	Plugin      wpPluginWant
	Theme, Rule Claim
	Files       map[string]Claim
	Pages       map[string]wpPageWant
	Tokens      map[string]struct {
		Claim
		Declared string
	}
}

func TestStack_WordPressPlayground(t *testing.T) {
	checkWPStack(t, "golden")
}

func TestStack_WordPressPluginPlayground(t *testing.T) {
	checkWPStack(t, "golden-plugin")
	base := strings.TrimRight(os.Getenv("AGNT_STACK_WP_URL"), "/")
	for _, route := range []string{"/wp-json/wp/v2/posts/103?_fields=content", "/feed/", "/lorem/embed/", "/robots.txt"} {
		t.Run(route, func(t *testing.T) {
			body, err := exec.Command("curl", "-q", "--noproxy", "*", "-fsS", "--max-time", "30", base+route).Output()
			if err != nil || len(body) == 0 {
				t.Fatalf("empty response or request failed for %s: %v", route, err)
			}
			for _, marker := range []string{"agnt-template ", "agnt-skipped ", "BEGIN db:", "BEGIN theme:", "BEGIN parent-theme:", "BEGIN core:", "BEGIN plugin:"} {
				if strings.Contains(string(body), marker) {
					t.Errorf("unexpected %q on %s", marker, route)
				}
			}
		})
	}
}

func TestStack_WordPressApache(t *testing.T) {
	_, docker := exec.LookPath("docker")
	_, podman := exec.LookPath("podman")
	if docker != nil && podman != nil {
		t.Skip("SKIPPED Apache requires Docker or Podman")
	}
	checkWPStack(t, "golden/apache")
}

func wpRead(t *testing.T, dir, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func wpMajorMinor(t *testing.T, v string) []int {
	t.Helper()
	var major, minor int
	if _, err := fmt.Sscanf(v, "%d.%d", &major, &minor); err != nil {
		t.Fatalf("invalid WordPress version %q", v)
	}
	return []int{major, minor}
}

func checkWPStack(t *testing.T, golden string) {
	if os.Getenv("AGNT_STACK_WP_URL") == "" {
		t.Skip("SKIPPED set AGNT_STACK_WP_URL or run make test-stacks")
	}
	var cases map[string]wpThemeWant
	if err := json.Unmarshal([]byte(wpRead(t, wpFixture, "expected.json")), &cases); err != nil {
		t.Fatal(err)
	}
	theme := os.Getenv("AGNT_STACK_WP_THEME")
	if theme == "" {
		theme = "agnt-fixture-block"
		t.Setenv("AGNT_STACK_WP_THEME", theme)
	}
	want, ok := cases[theme]
	if !ok || len(want.Pages) != 9 {
		t.Fatalf("missing WordPress expectations for %q", theme)
	}
	live := t.TempDir()
	cmd := exec.Command(filepath.Join(wpFixture, "capture.sh"), "--fetch", live)
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("capture %s: %v\n%s", theme, err, output)
	}
	generator := regexp.MustCompile(`<meta name="generator" content="WordPress ([0-9]+[.][0-9]+)`).FindStringSubmatch(wpRead(t, live, "front.html"))
	if len(generator) != 2 {
		t.Fatal("missing WordPress generator")
	}
	if v := os.Getenv("WP_VERSION"); v != "" && v != "latest" && v != generator[1] && !strings.HasPrefix(v, generator[1]+".") {
		t.Fatalf("requested WP %s, got %s", v, generator[1])
	}
	if slices.Compare(wpMajorMinor(t, generator[1]), wpMajorMinor(t, want.Plugin.Versions.InferredBefore)) < 0 {
		for page, record := range want.Plugin.Pages {
			record.Template = "inferred:" + record.Template
			want.Plugin.Pages[page] = record
		}
	}
	if os.Getenv("AGNT_WP_MODE") != "--claims" {
		baseline := filepath.Join(wpFixture, golden, theme)
		summary, err := exec.Command("diff", "-qr", baseline, live).CombinedOutput()
		if err != nil {
			t.Errorf("golden comparison %s: %v\n%s", theme, err, summary)
			var exit *exec.ExitError
			if report := os.Getenv("AGNT_WP_DRIFT"); report != "" && errors.As(err, &exit) && exit.ExitCode() == 1 {
				f, err := os.OpenFile(report, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
				if err != nil {
					t.Fatal(err)
				}
				_, err = f.WriteString(strings.ReplaceAll(string(summary), live, "live/"+theme))
				if err = errors.Join(err, f.Close()); err != nil {
					t.Fatal(err)
				}
			}
		}
	}

	// Exercise full-install discovery and parent resolution on a confined copy.
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "wp-config.php"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"themes", "plugins"} {
		if err := os.CopyFS(filepath.Join(root, "wp-content", dir), os.DirFS(filepath.Join(wpFixture, dir))); err != nil {
			t.Fatal(err)
		}
	}
	for page, expected := range want.Pages {
		t.Run(theme+"/"+page, func(t *testing.T) {
			checkWPPage(t, root, live, page, want, expected)
			if golden == "golden-plugin" {
				checkPluginOutput(t, root, live, theme, page, want)
			}
		})
	}
}

func wpAttr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

func wpCheckClaim(t *testing.T, label string, got, want Claim) {
	t.Helper()
	if err := got.Validate(); err != nil {
		t.Errorf("%s: %v", label, err)
	}
	ok := matchesExpectedSearch(got.Search, want.Search) && got.Status == want.Status && got.Method == want.Method &&
		got.Path == want.Path && slices.Equal(got.Chain, want.Chain) &&
		strings.Contains(strings.ToLower(got.Reason), want.Reason) &&
		got.Pointer == want.Pointer && slices.Equal(got.Variations, want.Variations) &&
		(want.Line == 0 || got.Line == want.Line) &&
		got.Count == want.Count && len(got.Items) == len(want.Items)
	for i, item := range want.Items {
		ok = ok && got.Items[i].Path == item.Path && got.Items[i].Line == item.Line
	}
	if !ok {
		t.Errorf("%s: got %+v, want %+v", label, got, want)
	}
}

// Content inference belongs to the browser. Verify the live DOM evidence
// for its expected source, including both instances of the query-loop card.
func wpContentEvidence(t *testing.T, n *html.Node, body []string, want Claim) {
	var content, query bool
	for parent := range n.Ancestors() {
		classes := strings.Fields(wpAttr(parent, "class"))
		content = content || slices.Contains(classes, "wp-block-post-content")
		query = query || slices.Contains(classes, "wp-block-query") || slices.Contains(classes, "wp-block-post-template")
	}
	if want.Method != "wp-post-content" || content != (want.Status == Inferred) {
		t.Errorf("post-content wrapper=%v, want %+v", content, want)
	}
	if content {
		if want.Source == nil || query != (want.Source.ID == 0) {
			t.Errorf("query loop=%v, want %+v", query, want.Source)
		} else if !query {
			id := strconv.Itoa(want.Source.ID)
			if !slices.Contains(body, "postid-"+id) && !slices.Contains(body, "page-id-"+id) {
				t.Errorf("missing post %s in %v", id, body)
			}
		}
	}
}

func checkWPPage(t *testing.T, root, live, page string, want wpThemeWant, expected wpPageWant) {
	doc, err := html.Parse(strings.NewReader(wpRead(t, live, page+".html")))
	if err != nil {
		t.Fatal(err)
	}
	var assets, body []string
	var canonical, main, rest string
	var marked []*html.Node
	counts := map[string]int{}
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		switch n.Data {
		case "body":
			body = strings.Fields(wpAttr(n, "class"))
		case "main":
			main = wpAttr(n, "class")
		case "link":
			switch wpAttr(n, "rel") {
			case "stylesheet":
				assets = append(assets, wpAttr(n, "href"))
			case "canonical":
				canonical = wpAttr(n, "href")
			case "https://api.w.org/":
				rest = wpAttr(n, "href")
			}
		}
		if id := wpAttr(n, "data-agnt-fixture"); id != "" {
			counts[id]++
			marked = append(marked, n)
		}
	}
	if !maps.Equal(counts, expected.Elements) {
		t.Errorf("markers %v, want %v", counts, expected.Elements)
	}
	if expected.TemplateClass != "" && !slices.Contains(body, expected.TemplateClass) {
		t.Errorf("wp-body-class-template-pattern: missing %s in %v", expected.TemplateClass, body)
	}
	layout := Layout(root)
	identity := ThemeIdentity(assets, layout)
	wpCheckClaim(t, "theme", identity, want.Theme)
	theme, ok := layout.Theme(identity.Path)
	if !ok {
		t.Fatalf("no theme for %v", assets)
	}

	input := HierarchyInput{
		BodyClasses: body,
		IsFrontPage: slices.Contains(body, "home"),
		IsPostsPage: slices.Contains(body, "blog"),
	}
	switch page {
	case "front", "page", "assigned":
		input.PostType = "page"
	case "single":
		input.PostType = "post"
	case "book":
		input.PostType = "agnt_book"
	case "note":
		input.PostType = "agnt_note"
		input.Slug = filepath.Base(canonical)
		input.SlugInferred = true
		if input.Slug != "amet" {
			t.Errorf("missing canonical fallback: %q", canonical)
		}
	}
	if input.PostType != "" && !input.SlugInferred {
		if rest != "http://wp.test/wp-json/" {
			t.Errorf("unexpected REST discovery link %q", rest)
		}
		kind := strings.TrimPrefix(input.PostType, "agnt_")
		var route map[string]any
		if err := json.Unmarshal([]byte(wpRead(t, live, "type-"+kind+".json")), &route); err != nil {
			t.Fatal(err)
		}
		if route["rest_namespace"] != "wp/v2" || route["rest_base"] != kind+"s" {
			t.Errorf("unexpected route for %s: %v/%v", kind, route["rest_namespace"], route["rest_base"])
		}
		var post struct{ Slug, Template string }
		if err := json.Unmarshal([]byte(wpRead(t, live, page+".json")), &post); err != nil || post.Slug == "" {
			t.Fatalf("invalid REST response %+v: %v", post, err)
		}
		input.Slug, input.Template, input.TemplateKnown = post.Slug, post.Template, true
	}
	wpCheckClaim(t, "enclosing", Hierarchy(input, theme), expected.Enclosing)
	path := expected.Enclosing.Chain[0]
	name := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	if strings.Contains(path, "classic-child/") {
		name = "child-" + name
	}
	if main != "fixture-"+name {
		t.Errorf("rendered main class %q disagrees with %s", main, path)
	}

	for _, n := range marked {
		id := wpAttr(n, "data-agnt-fixture")
		if id == "content" {
			wpContentEvidence(t, n, body, expected.Content)
		}
		query := Tokens{Tag: n.Data, Classes: strings.Fields(wpAttr(n, "class"))}
		for child := range n.ChildNodes() {
			if child.Type == html.TextNode && len(strings.Fields(child.Data)) >= 3 {
				query.Phrases = append(query.Phrases, strings.TrimSpace(child.Data))
			}
		}
		wpCheckClaim(t, id, layout.TextMatch(query, nil), want.Files[id])
	}

	// Read the served rule, not the local theme copy used by the resolver.
	url := "http://wp.test/" + want.Rule.Path
	if !slices.Contains(assets, url) {
		t.Fatalf("expected stylesheet %s in %v", url, assets)
	}
	css := wpRead(t, live, filepath.Base(want.Rule.Path))
	_, tail, found := strings.Cut(css, ".fixture-banner {")
	decl, _, closed := strings.Cut(tail, "}")
	if !found || !closed {
		t.Fatal("missing .fixture-banner declaration block")
	}
	rule := RuleRequest{
		PageOrigin:    "http://wp.test",
		StylesheetURL: url,
		Selector:      ".fixture-banner",
		Declarations:  decl,
	}
	wpCheckClaim(t, "rule", layout.RuleSearch(rule), want.Rule)
	for name, token := range want.Tokens {
		if !strings.Contains(decl, "var("+name+")") {
			t.Errorf("missing %s in %s", name, decl)
		}
		claim, declared := ThemeToken(name, theme)
		wpCheckClaim(t, name, claim, token.Claim)
		if declared != token.Declared {
			t.Errorf("%s declared %q, want %q", name, declared, token.Declared)
		}
	}
}

// Check the raw output too. HTML parsers treat the title markers as text,
// and move comments around the document boundary.
func checkPluginOutput(t *testing.T, root, live, theme, page string, want wpThemeWant) {
	t.Helper()
	plugin := want.Plugin
	expected := plugin.Pages[page]
	raw := wpRead(t, live, page+".html")
	marker := regexp.MustCompile(`<!-- (BEGIN|END|agnt-template|agnt-skipped) ([^ >]+) -->`)
	if os.Getenv("AGNT_WP_MODE") != "--claims" {
		plain := wpRead(t, filepath.Join(wpFixture, "golden", theme), page+".html")
		if marker.ReplaceAllString(raw, "") != plain {
			t.Error("plugin changed output outside annotation comments")
		}
	}
	var stack, records, skipped, posts []string
	counts := map[string]int{}
	for _, m := range marker.FindAllStringSubmatch(raw, -1) {
		path := m[2]
		if strings.Contains(path, "--") {
			t.Fatal("unsafe comment path", path)
		}
		switch m[1] {
		case "agnt-skipped":
			skipped = append(skipped, path)
		case "agnt-template":
			records = append(records, path)
		case "BEGIN":
			stack = append(stack, path)
			counts[path]++
			if strings.HasPrefix(path, "db:post/") {
				posts = append(posts, path)
			}
		case "END":
			if len(stack) == 0 || stack[len(stack)-1] != path {
				t.Fatalf("END %s with stack %v", path, stack)
			}
			stack = stack[:len(stack)-1]
		}
	}
	if len(stack) > 0 || !slices.Equal(records, []string{expected.Template}) {
		t.Errorf("open spans %v, records %v, want %s", stack, records, expected.Template)
	}
	wanted := map[string]int{plugin.Header: 1, plugin.Footer: 1}
	if n := want.Pages[page].Elements["card"]; n > 0 {
		wanted[plugin.Card] = n
	}
	if strings.Join(skipped, ",") != plugin.SkippedTitle {
		t.Errorf("skipped %v, want %q", skipped, plugin.SkippedTitle)
	}
	if plugin.SkippedTitle != "" {
		if !strings.Contains(raw, "<!-- agnt-skipped "+plugin.SkippedTitle+" --></body>") {
			t.Error("missing skipped title at body end")
		}
		title := regexp.MustCompile(`(?s)<title>.*?</title>`)
		if got := title.FindString(raw); expected.Title == "" || got != "<title>"+expected.Title+"</title>" {
			t.Errorf("classic title changed: %s", got)
		}
	}
	layout := Layout(root)
	for logical := range wanted {
		if strings.HasPrefix(logical, "db:") {
			continue
		}
		got := layout.Annotations(want.Theme.Path, []string{logical})[0]
		if got.Status != "ok" {
			t.Errorf("live annotation %q: %s", logical, got.Status)
		}
	}
	var ids []string
	for _, id := range expected.Posts {
		p := "db:post/" + strconv.Itoa(id)
		ids = append(ids, p)
		wanted[p]++
	}
	if !maps.Equal(counts, wanted) || !slices.Equal(posts, ids) {
		t.Errorf("got spans %v posts %v, want %v posts %v", counts, posts, wanted, ids)
	}
}
