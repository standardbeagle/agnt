package proxy

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/standardbeagle/agnt/internal/project"
)

// detectDesignStack names what a board should be built with in this project,
// in plain words for the build request ("Next.js (React), Tailwind CSS,
// shadcn/ui"). It reads package.json's dependencies for the UI framework,
// styling and component library, and falls back to agnt's project detection
// (Rails, Django, Laravel, Phoenix, Hugo …) for non-Node projects. It returns
// "" when nothing is recognised; the request then says "this project's
// framework" as before.
func detectDesignStack(root string) string {
	if root == "" {
		return ""
	}
	var parts []string
	if deps := packageDeps(filepath.Join(root, "package.json")); deps != nil {
		parts = append(parts, firstMatch(deps, designFrameworks)...)
		parts = append(parts, allMatches(deps, designStyling)...)
		parts = append(parts, allMatches(deps, designComponents)...)
		if _, err := os.Stat(filepath.Join(root, "components.json")); err == nil && deps["@radix-ui/react-slot"] {
			parts = appendUnique(parts, "shadcn/ui")
		}
		if deps["typescript"] {
			parts = append(parts, "TypeScript")
		}
	}
	if len(parts) == 0 {
		if p, err := project.Detect(root); err == nil && p != nil {
			if fw := p.Metadata["framework"]; fw != "" {
				parts = append(parts, frameworkLabel(fw))
			}
		}
	}
	return strings.Join(parts, ", ")
}

type depLabel struct{ dep, label string }

// designFrameworks is checked in order: the first hit wins, so a meta
// framework is named before the library it is built on.
var designFrameworks = []depLabel{
	{"next", "Next.js (React)"},
	{"@remix-run/react", "Remix (React)"},
	{"@react-router/dev", "React Router framework (React)"},
	{"gatsby", "Gatsby (React)"},
	{"nuxt", "Nuxt (Vue)"},
	{"@sveltejs/kit", "SvelteKit"},
	{"astro", "Astro"},
	{"@angular/core", "Angular"},
	{"solid-js", "Solid"},
	{"svelte", "Svelte"},
	{"vue", "Vue"},
	{"preact", "Preact"},
	{"react", "React"},
	{"lit", "Lit"},
}

var designStyling = []depLabel{
	{"tailwindcss", "Tailwind CSS"},
	{"styled-components", "styled-components"},
	{"@emotion/react", "Emotion"},
	{"@vanilla-extract/css", "vanilla-extract"},
	{"sass", "Sass"},
	{"bootstrap", "Bootstrap"},
}

var designComponents = []depLabel{
	{"@mui/material", "MUI"},
	{"@chakra-ui/react", "Chakra UI"},
	{"antd", "Ant Design"},
	{"@mantine/core", "Mantine"},
	{"vuetify", "Vuetify"},
	{"@headlessui/react", "Headless UI"},
	{"daisyui", "daisyUI"},
}

func frameworkLabel(fw string) string {
	switch fw {
	case "wordpress":
		return "WordPress"
	case "rails":
		return "Ruby on Rails"
	case "django":
		return "Django"
	case "laravel":
		return "Laravel"
	case "phoenix":
		return "Phoenix"
	case "hugo":
		return "Hugo"
	case "jekyll":
		return "Jekyll"
	case "mkdocs":
		return "MkDocs"
	case "wails":
		return "Wails"
	}
	return fw
}

// packageDeps returns the names in dependencies and devDependencies, or nil
// when there is no readable package.json. The file is bounded like a board.
func packageDeps(path string) map[string]bool {
	info, err := os.Stat(path)
	if err != nil || info.Size() > maxBoardDocBytes {
		return nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var pkg struct {
		Deps    map[string]any `json:"dependencies"`
		DevDeps map[string]any `json:"devDependencies"`
	}
	if json.Unmarshal(raw, &pkg) != nil {
		return nil
	}
	out := map[string]bool{}
	for k := range pkg.Deps {
		out[k] = true
	}
	for k := range pkg.DevDeps {
		out[k] = true
	}
	return out
}

func firstMatch(deps map[string]bool, list []depLabel) []string {
	for _, d := range list {
		if deps[d.dep] {
			return []string{d.label}
		}
	}
	return nil
}

func allMatches(deps map[string]bool, list []depLabel) []string {
	var out []string
	for _, d := range list {
		if deps[d.dep] {
			out = append(out, d.label)
		}
	}
	return out
}

func appendUnique(list []string, s string) []string {
	for _, x := range list {
		if x == s {
			return list
		}
	}
	return append(list, s)
}
