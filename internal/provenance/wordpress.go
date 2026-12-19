package provenance

import (
	"context"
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
	Notes   []string   `json:"notes,omitempty"`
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
	Slugs        []string `json:"slugs"`
	Dir          string   `json:"dir"`
	Name         string   `json:"name"`
	Parent       string   `json:"parent"`
	Block        bool     `json:"block"`
	parentDir    string
	legacy       bool
	parentLegacy bool
	partialCause string
	root         string
	partial      bool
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
			if slices.Contains(t.Slugs, slug) {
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
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return discover(ctx, root)
}
func (l *ProjectLayout) markPartial(why string) {
	if !l.partial {
		l.Notes = append([]string{why}, l.Notes...)
		l.partial = true
	} else if !slices.Contains(l.Notes, why) {
		l.Notes = append(l.Notes, why)
	}
}
func (l ProjectLayout) cause() string {
	if l.partial && len(l.Notes) > 0 {
		return l.Notes[0]
	}
	return "project inventory unavailable"
}
func discover(ctx context.Context, root string) ProjectLayout {
	l := ProjectLayout{Themes: []ThemeRef{}, Plugins: []string{}, root: root, aliases: map[string]string{}}
	if root == "" {
		return l
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return l
	}
	l.root = abs
	if ctx.Err() != nil {
		l.markPartial("timed out after 1 s")
		return l
	}
	handle, err := os.OpenRoot(abs)
	if err != nil {
		return l
	}
	defer handle.Close()

	l.Kind = project.WordPressKindContext(ctx, handle)
	if l.Kind == "" && !project.HasWordPressStackContext(ctx, handle, filepath.Base(abs)) {
		if ctx.Err() != nil {
			l.markPartial("timed out after 1 s")
			return l
		}
		// A dangling or unreadable marker can be the only evidence of wp-env.
		if _, err := handle.Lstat(".wp-env.json"); errors.Is(err, fs.ErrNotExist) {
			return l
		}
	}
	l.Stack = "wordpress"
	r := Reader{Root: abs, layout: &l}
	report := func(name string, err error) {
		if err == nil || errors.Is(err, fs.ErrNotExist) {
			return
		}
		if ctx.Err() != nil {
			l.markPartial("timed out after 1 s")
			return
		}
		// Strip absolute filesystem paths from wire diagnostics.
		var pe *fs.PathError
		if errors.As(err, &pe) {
			err = pe.Err
		}
		l.markPartial(name + ": " + err.Error())
	}
	addTheme := func(dir string) {
		// Grant only this locally discovered directory while checking its header.
		l.Themes = append(l.Themes, ThemeRef{Dir: dir, root: abs, Slugs: []string{l.slug(dir)}})
		b, err := r.readNamed(ctx, path.Join(dir, "style.css"))
		name := project.WordPressHeader(b, "Theme Name")
		if name == "" {
			report(path.Join(dir, "style.css"), err)
			l.Themes = l.Themes[:len(l.Themes)-1]
			return
		}
		t := &l.Themes[len(l.Themes)-1]
		t.Name = name
		t.Parent = project.WordPressHeader(b, "Template")
		_, modern := r.stat(ctx, path.Join(dir, "templates/index.html"), Template)
		_, legacy := r.stat(ctx, path.Join(dir, "block-templates/index.html"), Template)
		report(path.Join(dir, "templates/index.html"), modern)
		report(path.Join(dir, "block-templates/index.html"), legacy)
		t.Block = modern == nil || legacy == nil
		// Folder choice is per directory, independent of the index
		// that established the theme's block status.
		if ctx.Err() != nil {
			return
		}
		folder, folderErr := handle.Stat(filepath.FromSlash(path.Join(dir, "templates")))
		t.legacy = errors.Is(folderErr, fs.ErrNotExist) || folderErr == nil && !folder.IsDir()
		if folderErr != nil && !t.legacy {
			report(path.Join(dir, "templates"), folderErr)
		}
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
			entries, err := r.readDir(ctx, parent, 10000)
			report(parent, err)
			for _, e := range entries {
				if ctx.Err() != nil {
					l.markPartial("timed out after 1 s")
					break
				}
				dir := path.Join(parent, e.Name())
				if e.Type()&os.ModeSymlink != 0 {
					l.markPartial("skipped symlink: " + dir)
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
	data, envErr := r.readNamed(ctx, ".wp-env.json")
	l.Hint = pluginHint(l.Kind, envErr == nil)
	switch {
	case ctx.Err() != nil:
		l.markPartial("timed out after 1 s")
	case errors.Is(envErr, fs.ErrNotExist):
		if _, err := handle.Lstat(".wp-env.json"); !errors.Is(err, fs.ErrNotExist) {
			l.markPartial(".wp-env.json unreadable")
		}
	case errors.Is(envErr, ErrCap):
		l.markPartial(".wp-env.json exceeds 1 MiB")
	case envErr != nil:
		l.markPartial(".wp-env.json unreadable")
	default:
		mounts, remote, err := wpMounts(data, filepath.Base(abs))
		if remote {
			l.Notes = append(l.Notes, "skipped object references in .wp-env.json themes or plugins")
		}
		if err != nil {
			l.markPartial("malformed .wp-env.json")
		}
		for _, mount := range mounts {
			if ctx.Err() != nil {
				l.markPartial("timed out after 1 s")
				break
			}
			if mount.dir == "." && (l.Kind == "full" || l.Kind == "bedrock") {
				const note = "ignored .wp-env.json theme or plugin mount at installation root (.)"
				if !slices.Contains(l.Notes, note) {
					l.Notes = append(l.Notes, note)
				}
				continue
			}
			if strings.HasPrefix(mount.key, "themes/") {
				if _, known := l.Theme(mount.dir); !known {
					addTheme(mount.dir)
				}
				if _, ok := l.Theme(mount.dir); !ok {
					continue
				}
			} else if !slices.Contains(l.Plugins, mount.dir) {
				ok, err := r.pluginMount(ctx, mount.dir)
				report(mount.dir, err)
				if !ok {
					continue
				}
				l.Plugins = append(l.Plugins, mount.dir)
			}
			l.aliases[mount.key] = mount.dir
		}
	}
	if ctx.Err() != nil {
		l.markPartial("timed out after 1 s")
	}
	byDir := make(map[string]*ThemeRef, len(l.Themes))
	bySlug := make(map[string]ThemeRef, len(l.Themes))
	for i := range l.Themes {
		t := &l.Themes[i]
		byDir[t.Dir] = t
		// Snapshot block status before inheriting from the immediate parent.
		bySlug[t.Slugs[0]] = *t
	}
	for key, dir := range l.aliases {
		if slug, ok := strings.CutPrefix(key, "themes/"); ok {
			t := byDir[dir]
			bySlug[slug] = *t
			if slug != t.Slugs[0] {
				t.Slugs = append(t.Slugs, slug)
			}
		}
	}
	for i := range l.Themes {
		t := &l.Themes[i]
		slices.Sort(t.Slugs[1:])
		t.partial = l.partial
		if l.partial {
			t.partialCause = l.cause()
		}
		if p, ok := bySlug[t.Parent]; ok && p.Dir != t.Dir {
			t.parentDir = p.Dir
			t.parentLegacy = p.legacy
			t.Block = t.Block || p.Block
		}
	}
	return l
}

func (r Reader) pluginMount(ctx context.Context, dir string) (bool, error) {
	probe := ProjectLayout{root: r.Root, Plugins: []string{dir}}
	entries, err := r.readDir(ctx, dir, 10000)
	if err != nil {
		return false, err
	}
	var failure error
	for _, e := range entries {
		if ctx.Err() != nil {
			return false, ErrCap
		}
		if !e.Type().IsRegular() || path.Ext(e.Name()) != ".php" {
			continue
		}
		b, err := probe.reader().read(ctx, path.Join(dir, e.Name()), pluginHeader, 8192)
		if err != nil {
			failure = err
			continue
		}
		if project.WordPressHeader(b, "Plugin Name") != "" {
			return true, nil
		}
	}
	return false, failure
}

type wpMount struct{ key, dir string }

// Only project-local directories can become roots. Explicit mappings may rename them.
func wpMounts(data []byte, base string) ([]wpMount, bool, error) {
	var env *struct {
		Themes, Plugins []json.RawMessage
		Mappings        map[string]string
	}
	if err := json.Unmarshal(data, &env); err != nil {
		return nil, false, err
	}
	if env == nil {
		return nil, false, errors.New("expected wp-env object")
	}
	var mounts []wpMount
	add := func(key, local string) {
		dir := path.Clean(local)
		if local == "" || !valid(dir) || excluded(dir) {
			return
		}
		if !strings.Contains(key, "/") {
			slug := path.Base(dir)
			if dir == "." {
				slug = base
			}
			key += "/" + slug
		}
		if valid(key) && strings.Count(key, "/") == 1 && (strings.HasPrefix(key, "themes/") || strings.HasPrefix(key, "plugins/")) {
			mounts = append(mounts, wpMount{key, dir})
		}
	}
	var remote bool
	var malformed error
	entries := func(group string, sources []json.RawMessage) {
		for _, raw := range sources {
			switch raw[0] {
			case '{':
				remote = true
			case '"':
				var local string
				if err := json.Unmarshal(raw, &local); err != nil {
					malformed = err
					continue
				}
				add(group, local)
			default:
				malformed = errors.New("invalid wp-env mount")
			}
		}
	}
	entries("themes", env.Themes)
	entries("plugins", env.Plugins)
	keys := make([]string, 0, len(env.Mappings))
	for target := range env.Mappings {
		keys = append(keys, target)
	}
	slices.Sort(keys)
	for _, target := range keys {
		if key, ok := strings.CutPrefix(strings.Trim(target, "/"), "wp-content/"); ok && strings.Contains(key, "/") {
			add(key, env.Mappings[target])
		}
	}
	return mounts, remote, malformed
}

// The first group owns the entire tail, including any subdirectory
// named themes or plugins inside a plugin or theme.
type assetPath struct{ base, group, slug, rel string }

func assetParts(u *url.URL, contentBase string) assetPath {
	group := "themes"
	i := strings.Index(u.Path, "/themes/")
	if j := strings.Index(u.Path, "/plugins/"); j >= 0 && (i < 0 || j < i) {
		group = "plugins"
		i = j
	}
	if i <= 0 || !strings.HasPrefix(u.Path, "/") || !valid(u.Path[1:]) {
		return assetPath{}
	}
	base := u.Path[:i]
	if base != strings.TrimSuffix(contentBase, "/") && !strings.HasSuffix(base, "/wp-content") && !strings.HasSuffix(base, "/app") {
		return assetPath{}
	}
	slug, rel, ok := strings.Cut(u.Path[i+len(group)+2:], "/")
	if !ok {
		return assetPath{}
	}
	return assetPath{base, group, slug, rel}
}

func (l ProjectLayout) acceptedContentBase(prefix string, assets []string) string {
	prefix = strings.TrimSuffix(prefix, "/")
	if prefix == "" {
		return ""
	}
	for _, raw := range assets {
		u, err := url.Parse(raw)
		if err != nil {
			continue
		}
		a := assetParts(u, prefix)
		if a.base == prefix && a.group == "themes" && l.assetDir(a.group, a.slug) != "" {
			return prefix
		}
	}
	return ""
}

// ThemeIdentity deliberately stops at inferred. Even a parent stylesheet
// can be enqueued by a different active theme.
func ThemeIdentity(assetURLs []string, l ProjectLayout, contentBase ...string) Claim {
	base := ""
	if len(contentBase) > 0 {
		base = l.acceptedContentBase(contentBase[0], assetURLs)
	}
	c := themeIdentity(assetURLs, l, base)
	if len(contentBase) > 0 && contentBase[0] != "" && base == "" {
		c.Notes = append(c.Notes, "ignored content_base: no asset under it names a known theme directory")
	}
	return c
}
func themeIdentity(assetURLs []string, l ProjectLayout, base string) Claim {
	const method = "wp-theme-assets"
	seen := map[string]bool{}
	hasAsset := false
	for _, raw := range assetURLs {
		u, err := url.Parse(raw)
		if err != nil {
			continue
		}
		asset := assetParts(u, base)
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
		c := partialClaim(method, items, Search{Searched: len(l.Themes), cause: l.cause()})
		if !hasAsset && l.Kind == "theme" && len(items) > 0 {
			c.Notes = append(c.Notes, reason)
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
