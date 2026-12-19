package provenance

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/project"
)

type ProjectLayout struct {
	Hint    *Hint      `json:"hint,omitempty"`
	Stack   string     `json:"stack"`
	Kind    string     `json:"layout"`
	Themes  []ThemeRef `json:"themes"`
	Plugins []string   `json:"plugins"`
	root    string
	partial bool
	aliases map[string]string
}
type ThemeRef struct {
	Dir       string `json:"dir"`
	Name      string `json:"name"`
	Parent    string `json:"parent"`
	Block     bool   `json:"block"`
	parentDir string
	legacy    bool
	root      string
	partial   bool
}

// BlockStatus preserves missing parent evidence where a bool alone would
// incorrectly identify a child as classic.
func (t ThemeRef) BlockStatus() string {
	if t.Block {
		return "true"
	}
	if t.Parent != "" && t.parentDir == "" {
		return "unknown"
	}
	return "false"
}

func (t ThemeRef) MarshalJSON() ([]byte, error) {
	type theme ThemeRef
	if t.BlockStatus() != "unknown" {
		return json.Marshal(theme(t))
	}
	return json.Marshal(struct {
		theme
		Block string `json:"block"`
	}{theme(t), "unknown"})
}

func (l ProjectLayout) roots() []string {
	var roots []string
	for _, t := range l.Themes {
		roots = append(roots, t.Dir)
	}
	return append(roots, l.Plugins...)
}

// Theme resolves a browser's directory key against the local inventory.
// Only the returned reference carries the root and parent used for reads.
func (l ProjectLayout) Theme(dir string) (ThemeRef, bool) {
	for _, t := range l.Themes {
		if t.Dir == dir {
			return t, true
		}
	}
	return ThemeRef{}, false
}
func (l ProjectLayout) slug(dir string) string {
	if dir == "." {
		return filepath.Base(l.root)
	}
	return path.Base(dir)
}
func (l ProjectLayout) assetDir(group, slug string) string {
	key := group + "/" + slug
	if dir, ok := l.aliases[key]; ok {
		return dir
	}
	if group == "themes" {
		for _, t := range l.Themes {
			if l.slug(t.Dir) == slug {
				return t.Dir
			}
		}
	} else if group == "plugins" {
		for _, dir := range l.Plugins {
			if l.slug(dir) == slug {
				return dir
			}
		}
	}
	return ""
}
func (l ProjectLayout) reader() Reader { return Reader{Root: l.root, layout: &l} }

// Layout probes only the stack markers and the immediate content directories.
// Directory names, not display names, identify themes in URLs and Template.
func Layout(root string) ProjectLayout {
	l := ProjectLayout{Themes: []ThemeRef{}, Plugins: []string{}, root: root, aliases: map[string]string{}}
	if root == "" {
		return l
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return l
	}
	l.root = abs
	handle, err := os.OpenRoot(abs)
	if err != nil {
		return l
	}
	defer handle.Close()
	deadline := time.Now().Add(time.Second)
	l.Kind = project.WordPressKind(handle)
	if l.Kind == "" && !project.HasWordPressStack(handle, filepath.Base(abs)) {
		return l
	}
	l.Stack = "wordpress"
	r := Reader{Root: abs, layout: &l}
	addTheme := func(dir string) {
		// Grant only this locally discovered directory while checking its header.
		l.Themes = append(l.Themes, ThemeRef{Dir: dir, root: abs})
		b, err := r.ReadNamed(path.Join(dir, "style.css"))
		name := project.WordPressHeader(b, "Theme Name")
		if name == "" {
			if err != nil && !errors.Is(err, fs.ErrNotExist) {
				l.partial = true
			}
			l.Themes = l.Themes[:len(l.Themes)-1]
			return
		}
		t := &l.Themes[len(l.Themes)-1]
		t.Name = name
		t.Parent = project.WordPressHeader(b, "Template")
		_, modern := r.Stat(path.Join(dir, "templates/index.html"), Template)
		_, legacy := r.Stat(path.Join(dir, "block-templates/index.html"), Template)
		t.Block = modern == nil || legacy == nil
		t.legacy = modern != nil && legacy == nil
	}
	switch l.Kind {
	case "theme":
		addTheme(".")
		if len(l.Themes) > 0 {
			if p := l.Themes[0].Parent; p != "" && p != "." && valid(p) && path.Base(p) == p {
				addTheme(p)
			}
		}
	case "": // Only local mounts can identify themes in a stack-only repository.
	case "plugin":
		l.Plugins = append(l.Plugins, ".")
	default:
		base := "wp-content"
		if l.Kind == "bedrock" {
			base = "web/app"
		}
		for _, group := range []string{"themes", "plugins"} {
			parent := path.Join(base, group)
			entries, err := r.readDir(parent, 10000)
			if err != nil && !errors.Is(err, fs.ErrNotExist) {
				l.partial = true
			}
			for _, e := range entries {
				if time.Now().After(deadline) {
					l.partial = true
					break
				}
				dir := path.Join(parent, e.Name())
				if e.Type()&os.ModeSymlink != 0 {
					l.partial = true
					continue
				}
				if !e.IsDir() || excluded(dir) {
					continue
				}
				if group == "themes" {
					addTheme(dir)
				} else {
					l.Plugins = append(l.Plugins, dir)
				}
			}
		}
	}
	data, envErr := r.ReadNamed(".wp-env.json")
	l.Hint = pluginHint(l.Kind, envErr == nil)
	if envErr == nil {
		for _, mount := range wpMounts(data, filepath.Base(abs)) {
			if time.Now().After(deadline) {
				l.partial = true
				break
			}
			if strings.HasPrefix(mount.key, "themes/") {
				if _, known := l.Theme(mount.dir); !known {
					addTheme(mount.dir)
				}
				if _, ok := l.Theme(mount.dir); !ok {
					continue
				}
			} else if !slices.Contains(l.Plugins, mount.dir) {
				continue
			}
			l.aliases[mount.key] = mount.dir
		}
	}
	bySlug := map[string]ThemeRef{}
	for _, t := range l.Themes {
		bySlug[l.slug(t.Dir)] = t
	}
	for key, dir := range l.aliases {
		if slug, ok := strings.CutPrefix(key, "themes/"); ok {
			if t, ok := l.Theme(dir); ok {
				bySlug[slug] = t
			}
		}
	}
	for i := range l.Themes {
		t := &l.Themes[i]
		t.partial = l.partial
		if p, ok := bySlug[t.Parent]; ok && p.Dir != t.Dir {
			t.parentDir = p.Dir
			if !t.Block {
				t.Block = p.Block
				t.legacy = p.legacy
			}
		}
	}
	return l
}

type wpMount struct{ key, dir string }

// Local themes are mounted by folder name. Explicit mappings can rename
// them. Never follow a remote source or expand the project boundary.
func wpMounts(data []byte, base string) []wpMount {
	var env struct {
		Themes   []any
		Mappings map[string]any
	}
	if json.Unmarshal(data, &env) != nil {
		return nil
	}
	var mounts []wpMount
	add := func(key, local string) {
		if local == "" {
			return
		}
		dir := path.Clean(local)
		if !valid(dir) || excluded(dir) {
			return
		}
		if key == "" {
			slug := path.Base(dir)
			if dir == "." {
				slug = base
			}
			key = "themes/" + slug
		}
		if valid(key) && strings.Count(key, "/") == 1 && (strings.HasPrefix(key, "themes/") || strings.HasPrefix(key, "plugins/")) {
			mounts = append(mounts, wpMount{key, dir})
		}
	}
	for _, src := range env.Themes {
		if local, ok := src.(string); ok {
			add("", local)
		}
	}
	keys := make([]string, 0, len(env.Mappings))
	for target := range env.Mappings {
		keys = append(keys, target)
	}
	slices.Sort(keys)
	for _, target := range keys {
		key, ok := strings.CutPrefix(strings.Trim(target, "/"), "wp-content/")
		if !ok {
			continue
		}
		if local, ok := env.Mappings[target].(string); ok {
			add(key, local)
		}
	}
	return mounts
}

// Keep the installation prefix for resolving adjacent sheets. For theme
// evidence a nonstandard prefix must be supplied by REST discovery.
type assetPath struct{ base, group, slug, rel string }

func assetParts(u *url.URL, contentBase string, stylesheet bool) assetPath {
	for _, group := range []string{"themes", "plugins"} {
		base, tail, ok := strings.Cut(u.Path, "/"+group+"/")
		if !ok || !strings.HasPrefix(base, "/") || !valid(strings.TrimPrefix(base, "/")) || !valid(tail) {
			continue
		}
		if !stylesheet && base != strings.TrimSuffix(contentBase, "/") && !strings.HasSuffix(base, "/wp-content") && !strings.HasSuffix(base, "/app") {
			continue
		}
		slug, rel, ok := strings.Cut(tail, "/")
		if ok {
			return assetPath{base, group, slug, rel}
		}
	}
	return assetPath{}
}

// ThemeIdentity deliberately stops at inferred. Even a parent stylesheet
// can be enqueued by a different active theme.
func ThemeIdentity(assetURLs []string, l ProjectLayout, contentBase ...string) Claim {
	base := ""
	if len(contentBase) > 0 {
		base = contentBase[0]
	}
	const method = "wp-theme-assets"
	seen := map[string]bool{}
	hasAsset := false
	for _, raw := range assetURLs {
		u, err := url.Parse(raw)
		if err != nil {
			continue
		}
		asset := assetParts(u, base, false)
		if asset.group != "themes" {
			continue
		}
		hasAsset = true
		if dir := l.assetDir(asset.group, asset.slug); dir != "" {
			seen[dir] = true
		}
	}
	reason := "theme assets loaded from this directory; active theme unknown"
	if !hasAsset && l.Kind == "theme" {
		seen["."] = true
		reason = "no theme asset on this page; assumed this repository's theme"
	}
	var items []Candidate
	var selected ThemeRef
	for _, t := range l.Themes {
		if seen[t.Dir] {
			delete(seen, t.parentDir)
		}
	}
	for _, t := range l.Themes {
		if seen[t.Dir] {
			items = append(items, Candidate{Path: t.Dir})
			selected = t
		}
	}
	if l.partial {
		c := partialClaim(method, items, Search{Searched: len(l.Themes)}, "theme directory search")
		if !hasAsset && l.Kind == "theme" && len(items) > 0 {
			c.Reason = reason + "; " + c.Reason
		}
		return c
	}
	switch len(items) {
	case 0:
		return miss(method, "no theme asset matched the project's WordPress theme directories")
	case 1:
		if selected.Parent != "" && selected.parentDir == "" {
			reason += fmt.Sprintf("; parent theme %q is not in this project", selected.Parent)
		}
		return Claim{Method: method, Status: Inferred, Reason: reason, Path: selected.Dir}
	default:
		return choices(method, "assets from unrelated themes matched project directories", items)
	}
}

func partialClaim(method string, items []Candidate, s Search, what string) Claim {
	reason := fmt.Sprintf("%s searched %d files; incomplete (cap, timeout or unreadable input)", what, s.Searched)
	if len(items) == 0 {
		reason += "; not found in those"
	}
	c := choices(method, reason, items)
	c.Search = &s
	return c
}
