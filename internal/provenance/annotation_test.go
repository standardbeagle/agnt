package provenance

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestWPPlugin_LogicalPaths(t *testing.T) {
	for _, base := range []string{"wp-content", "web/app"} {
		t.Run(base, func(t *testing.T) {
			root := t.TempDir()
			if base == "web/app" {
				put(t, root, "config/application.php", "")
				put(t, root, "web/wp/index.php", "")
			} else {
				put(t, root, "wp-config.php", "")
			}
			child := base + "/themes/child"
			parent := base + "/themes/parent"
			put(t, root, child+"/style.css", "Theme Name: Child\nTemplate: parent")
			put(t, root, parent+"/style.css", "Theme Name: Parent")
			put(t, root, child+"/parts/card.html", "")
			put(t, root, parent+"/header.php", "")
			put(t, root, base+"/plugins/demo/view.php", "")
			put(t, root, base+"/plugins/demo/view.html", "")
			put(t, root, "wp-includes/template-canvas.php", "")
			l := Layout(root)
			require.Equal(t, base+"/mu-plugins", l.Hint.File)
			require.Equal(t, "agnt wordpress plugin > "+l.Hint.File+"/agnt-provenance.php", l.Hint.Setting)
			outside := Annotation{Status: "outside_project"}
			require.Equal(t, []Annotation{
				{Path: child + "/parts/card.html", Status: "ok"}, {Path: parent + "/header.php", Status: "ok"},
				{Path: base + "/plugins/demo/view.php", Status: "ok"}, outside, outside, outside, outside, outside, {Status: "not_found"},
			}, l.Annotations(child, []string{"theme:parts/card.html", "parent-theme:header.php", "plugin:demo/view.php",
				"plugin:demo/view.html", "core:wp-includes/template-canvas.php", "theme:../parent/header.php", "theme:style.css", "theme:/header.php", "theme:missing.php"}))
			require.Equal(t, []Annotation{outside}, l.Annotations("", []string{"theme:header.php"}))
		})
	}
}

func TestWordPressPluginRepoHint(t *testing.T) {
	for _, kind := range []string{"theme", "plugin"} {
		root := t.TempDir()
		logical := "theme:index.php"
		if kind == "theme" {
			put(t, root, "style.css", "Theme Name: Demo")
		} else {
			put(t, root, "demo.php", "Plugin Name: Demo")
			logical = "plugin:" + filepath.Base(root) + "/index.php"
		}
		put(t, root, "index.php", "")
		l := Layout(root)
		require.Equal(t, kind, l.Kind)
		require.Equal(t, "the site's wp-content/mu-plugins", l.Hint.File)
		require.Equal(t, []Annotation{{Path: "index.php", Status: "ok"}}, l.Annotations("", []string{logical}))
		put(t, root, ".wp-env.json", "{}")
		require.Contains(t, Layout(root).Hint.Why, `"mappings"`)
	}
	require.Nil(t, Layout(t.TempDir()).Hint)
}

func TestWordPressAnnotationSymlink(t *testing.T) {
	l := themeTree(t, nil)
	out := t.TempDir()
	put(t, out, "file.php", "")
	if err := os.Symlink(filepath.Join(out, "file.php"), filepath.Join(l.root, "index.php")); err != nil {
		t.Skip(err)
	}
	require.Equal(t, "outside_project", l.Annotations("", []string{"theme:index.php"})[0].Status)
}

func TestAnnotations_Deadline(t *testing.T) {
	l := themeTree(t, map[string]string{"index.php": ""})
	got := l.annotations(interruptAt(t, 3), ".", []string{"core:index.php", "theme:index.php", "theme:other.php"})
	unchecked := Annotation{Status: "unchecked", Reason: "timed out after 1 s"}
	require.Equal(t, []Annotation{{Status: "outside_project"}, unchecked, unchecked}, got)
}
