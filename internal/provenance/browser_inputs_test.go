package provenance

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// Regenerate with UPDATE_BROWSER_INPUTS=1 make test-js JSFILTER=provenance.test.js.
func TestBrowserInputs(t *testing.T) {
	const fixtures = "../../testdata/stacks/wordpress"
	read := func(name string, target any) {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(fixtures, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(data, target); err != nil {
			t.Fatal(err)
		}
	}
	var inputs map[string]map[string]struct {
		AssetURLs   []string `json:"asset_urls"`
		ContentBase string   `json:"content_base"`
		ThemeDir    string   `json:"theme_dir"`
		Input       HierarchyInput
		Elements    []struct {
			Name   string
			Tokens Tokens
		}
	}
	var expected map[string]struct {
		Theme Claim
		Files map[string]Claim
		Pages map[string]struct {
			Elements  map[string]int
			Enclosing Claim
		}
	}
	read("browser-inputs.json", &inputs)
	read("expected.json", &expected)
	if len(expected) != 3 || len(inputs) != len(expected) {
		t.Fatal("expected inputs for all three themes")
	}

	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "wp-config.php"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"themes", "plugins"} {
		if err := os.CopyFS(filepath.Join(root, "wp-content", dir), os.DirFS(filepath.Join(fixtures, dir))); err != nil {
			t.Fatal(err)
		}
	}
	layout := Layout(root)
	for name, theme := range expected {
		if len(inputs[name]) != len(theme.Pages) {
			t.Fatalf("%s: incomplete page set", name)
		}
		for page, want := range theme.Pages {
			t.Run(name+"/"+page, func(t *testing.T) {
				evidence := inputs[name][page]
				if evidence.ContentBase != "/wp-content" {
					t.Fatalf("unexpected content base %q", evidence.ContentBase)
				}
				checkBrowserClaim(t, "theme", ThemeIdentity(evidence.AssetURLs, layout, evidence.ContentBase), theme.Theme)
				ref, ok := layout.Theme(evidence.ThemeDir)
				if !ok || evidence.ThemeDir != theme.Theme.Path {
					t.Fatalf("unexpected theme %q", evidence.ThemeDir)
				}
				checkBrowserClaim(t, "hierarchy", Hierarchy(evidence.Input, ref), want.Enclosing)
				counts := map[string]int{}
				for _, el := range evidence.Elements {
					counts[el.Name]++
					checkBrowserClaim(t, el.Name, layout.TextMatch(el.Tokens, nil), theme.Files[el.Name])
				}
				if !maps.Equal(counts, want.Elements) {
					t.Errorf("markers %v, want %v", counts, want.Elements)
				}
			})
		}
	}
}

// Both browser replay and live checks pin coverage when the fixture specifies it.
func matchesExpectedSearch(got, want *Search) bool {
	return want == nil || got != nil && got.Complete == want.Complete
}

func checkBrowserClaim(t *testing.T, label string, got, want Claim) {
	t.Helper()
	if err := got.Validate(); err != nil {
		t.Errorf("%s: %v", label, err)
	}
	matches := got.Status == want.Status && got.Method == want.Method && got.Path == want.Path &&
		got.Line == want.Line && slices.Equal(got.Chain, want.Chain) && strings.Contains(strings.ToLower(got.Reason), want.Reason) &&
		got.Count == want.Count && len(got.Items) == len(want.Items) &&
		matchesExpectedSearch(got.Search, want.Search)
	for i, item := range want.Items {
		matches = matches && got.Items[i].Path == item.Path && got.Items[i].Line == item.Line
	}
	if !matches {
		t.Errorf("%s: got %+v (search %+v), want %+v (search %+v)", label, got, got.Search, want, want.Search)
	}
}
