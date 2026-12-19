package project

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

const wpStyle = "/* Theme Name: Lorem */"

func wpDetect(t *testing.T, tree map[string]string, kind string) *Project {
	t.Helper()
	p := mustDetect(t, writeTree(t, tree))
	require.Equal(t, "wordpress", p.Metadata["cms"])
	require.Equal(t, "wordpress", p.Metadata["framework"])
	require.Equal(t, kind, p.Metadata["wp_layout"])
	return p
}
func TestDetect_WordPressFullInstall(t *testing.T) {
	for _, tree := range []map[string]string{{"wp-config.php": "", "style.css": wpStyle}, {"wp-load.php": "", "wp-includes/version.php": ""}} {
		require.Equal(t, "true", wpDetect(t, tree, "full").Metadata["wp_attach"])
	}
}
func TestDetect_WordPressBedrock(t *testing.T) {
	p := wpDetect(t, map[string]string{"composer.json": "{}", "config/application.php": "", "web/wp/index.php": ""}, "bedrock")
	require.Equal(t, ProjectPHP, p.Type)
	require.Empty(t, p.Servers)
}
func TestDetect_WordPressThemeRepo(t *testing.T) {
	for _, dir := range []string{"templates", "block-templates"} {
		p := wpDetect(t, map[string]string{"style.css": wpStyle, dir + "/index.html": ""}, "theme")
		require.Equal(t, filepath.Base(p.Path), p.Metadata["wp_theme"])
		require.Equal(t, "true", p.Metadata["wp_block_theme"])
	}
	require.Empty(t, mustDetect(t, writeTree(t, map[string]string{"style.css": strings.Repeat("\n", 8192) + wpStyle})).Metadata["cms"])
}
func TestDetect_WordPressChildThemeRepo(t *testing.T) {
	tree := map[string]string{"style.css": wpStyle + "\n * Template: ipsum"}
	p := wpDetect(t, tree, "theme")
	require.Equal(t, "ipsum", p.Metadata["wp_parent_theme"])
	require.Equal(t, "unknown", p.Metadata["wp_block_theme"])
	tree["ipsum/style.css"] = wpStyle
	tree["ipsum/templates/index.html"] = ""
	require.Equal(t, "true", wpDetect(t, tree, "theme").Metadata["wp_block_theme"])
}
func TestDetect_WordPressPluginRepo(t *testing.T) {
	require.Equal(t, 9400, wpDetect(t, map[string]string{"a.php": "<?php\n/* Plugin Name: Ipsum */"}, "plugin").Servers[0].Port)
}
func TestDetect_WordPressClassicThemeWithThemeJSON(t *testing.T) {
	require.Equal(t, "false", wpDetect(t, map[string]string{"style.css": wpStyle, "theme.json": "{}"}, "theme").Metadata["wp_block_theme"])
}
func TestDetect_WordPressNodeThemeRepoKeepsNodeType(t *testing.T) {
	require.Equal(t, ProjectNode, wpDetect(t, map[string]string{"style.css": wpStyle, "package.json": "{}"}, "theme").Type)
}
func TestDetect_WPLocalStacks(t *testing.T) {
	for _, tc := range []struct {
		name, file, body, run, target string
		port                          int
	}{
		{"default", ".wp-env.json", "{}", "npx wp-env start", "", 8888},
		{"custom", ".wp-env.json", `{"port":8882}`, "npx wp-env start", "", 8882},
		{"ddev", ".ddev/config.yaml", "type: wordpress\nname: lorem", "ddev start", "https://lorem.ddev.site", 0},
		{"ddevBase", ".ddev/config.yaml", "type: wordpress", "ddev start", "base", 0},
		{"lando", ".lando.yml", "recipe: wordpress\nname: lorem", "lando start", "https://lorem.lndo.site", 0},
		{"compose", "compose.yaml", "services:\n  wordpress:\n    image: wordpress\n    ports: ['8081:80']", "docker compose up", "", 8081},
		{"playground", "index.php", "", "npx @wp-playground/cli@latest start", "", 9400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := wpDetect(t, map[string]string{"style.css": wpStyle, tc.file: tc.body}, "theme")
			require.Len(t, p.Servers, 1)
			require.Equal(t, tc.run, p.Servers[0].Run)
			if tc.port == 9400 {
				require.True(t, p.Servers[0].Proxy)
				require.Equal(t, 9400, p.Servers[0].Port)
				return
			}
			if tc.target == "base" {
				tc.target = "https://" + filepath.Base(p.Path) + ".ddev.site"
			}
			require.Equal(t, []PortProxy{{Name: "wordpress", Target: tc.target, Port: tc.port}}, p.Proxies)
		})
	}
	require.Empty(t, wpDetect(t, map[string]string{"wp-config.php": ""}, "full").Servers)
}

func TestDetect_WordPressChildBlockPrecedence(t *testing.T) {
	for _, parent := range []bool{true, false} {
		tree := map[string]string{"style.css": wpStyle + "\nTemplate: ipsum", "templates/index.html": ""}
		if parent {
			tree["ipsum/style.css"] = wpStyle
		}
		require.Equal(t, "true", wpDetect(t, tree, "theme").Metadata["wp_block_theme"])
	}
}

func TestWordPressMarkerPrivateFiles(t *testing.T) {
	dir := writeTree(t, map[string]string{"wp-config.php": "fixture", "config/application.php": "fixture", ".env.php": "fixture", "wp-content/uploads/file.php": "fixture"})
	root, err := os.OpenRoot(dir)
	require.NoError(t, err)
	defer root.Close()
	for _, name := range []string{"wp-config.php", "config/application.php", ".env.php", "wp-content/uploads/file.php"} {
		require.Nil(t, wpRead(t.Context(), root, name, 8192))
	}
	require.Equal(t, "full", WordPressKind(root))
	if err := os.Symlink("wp-config.php", filepath.Join(dir, "style.css")); err != nil {
		t.Skip(err)
	}
	require.Nil(t, wpRead(t.Context(), root, "style.css", 8192))
}
