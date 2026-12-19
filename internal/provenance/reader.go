package provenance

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var (
	ErrOutsideProject = errors.New("outside project")
	ErrNotEligible    = errors.New("not eligible for this operation")
	ErrCap            = errors.New("provenance cap reached")
)

type Op int

const (
	Template Op = iota
	CSS
	Config
	// A classic assignment may live in another subdirectory. It is stat-only,
	// never a reason to index arbitrary PHP under a theme.
	assignedPHP
	templateHeader
	hierarchyPHP
	annotation
)

type limits struct{ files, bytes, entries int }

var defaults = [2]limits{{5000, 20 << 20, 20000}, {2000, 50 << 20, 10000}}

// Reader's roots are discovered locally. A request can narrow them but
// cannot turn a browser-supplied path into a new root.
type Reader struct {
	Root   string
	layout *ProjectLayout
	limit  *limits
}

func (r Reader) project() ProjectLayout {
	if r.layout != nil {
		return *r.layout
	}
	return Layout(r.Root)
}
func valid(rel string) bool {
	return fs.ValidPath(rel) && filepath.IsLocal(filepath.FromSlash(rel)) && !strings.ContainsAny(rel, "\\:\x00")
}
func excluded(rel string) bool {
	for _, s := range strings.Split(rel, "/") {
		switch s {
		case ".git", "node_modules", "vendor", ".venv", "venv", "__pycache__", "bin", "obj", "storage", "tmp", "log":
			return true
		}
	}
	return strings.Contains("/"+rel+"/", "/wp-content/uploads/")
}
func under(rel, dir string) string {
	if dir == "." {
		return rel
	}
	s, ok := strings.CutPrefix(rel, dir+"/")
	if !ok {
		return ""
	}
	return s
}

func (r Reader) eligible(rel string, op Op) bool {
	if excluded(rel) {
		return false
	}
	if op == Config && (rel == ".wp-env.json" || rel == ".ddev/config.yaml" || rel == ".lando.yml") {
		return true
	}
	l := r.project()
	for _, t := range l.Themes {
		s := under(rel, t.Dir)
		if s == "" {
			continue
		}
		switch op {
		case Config:
			if s == "style.css" || s == "theme.json" || path.Dir(s) == "styles" && path.Ext(s) == ".json" {
				return true
			}
		case hierarchyPHP:
			if path.Ext(s) == ".php" && (path.Dir(s) == "." || assignablePHP(s)) {
				return true
			}
		case templateHeader:
			// WordPress searches the theme root and one directory deep.
			if assignablePHP(s) {
				return true
			}
		case assignedPHP:
			return path.Ext(s) == ".php"
		case Template, annotation:
			dir, ext := path.Dir(s), path.Ext(s)
			if ext == ".php" && (dir == "." || strings.HasPrefix(s, "template-parts/") || strings.HasPrefix(s, "patterns/") || strings.HasPrefix(s, "templates/")) || ext == ".html" && slices.Contains([]string{"templates", "parts", "block-templates", "block-template-parts"}, dir) {
				return true
			}
		case CSS:
			return cssExt(s)
		}
	}
	for _, dir := range l.Plugins {
		if under(rel, dir) != "" && (op == annotation && path.Ext(rel) == ".php" || op == CSS && cssExt(rel) || op == Template && (path.Ext(rel) == ".php" || path.Ext(rel) == ".html")) {
			return true
		}
	}
	return false
}
func assignablePHP(s string) bool {
	if path.Ext(s) != ".php" || strings.Count(s, "/") > 1 || strings.HasPrefix(s, "template-parts/") || strings.HasPrefix(s, "patterns/") {
		return false
	}
	switch path.Base(s) {
	case "functions.php", "header.php", "footer.php":
		return false
	}
	return true
}

func cssExt(s string) bool {
	switch path.Ext(s) {
	case ".css", ".scss", ".sass", ".less":
		return true
	}
	return false
}

// resolve checks both names. In particular an in-tree symlink to config
// cannot turn a PHP config into a template, or a key into theme.json.
func (r Reader) resolve(rel string) (string, error) {
	if r.Root == "" || !valid(rel) {
		return "", ErrOutsideProject
	}
	root, err := filepath.EvalSymlinks(r.Root)
	if err != nil {
		return "", err
	}
	p, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(rel)))
	if err != nil {
		return "", err
	}
	local, err := filepath.Rel(root, p)
	if err != nil || !filepath.IsLocal(local) {
		return "", ErrOutsideProject
	}
	return filepath.ToSlash(local), nil
}

func (r Reader) check(rel string, op Op) (string, fs.FileInfo, error) {
	if !valid(rel) {
		return "", nil, ErrOutsideProject
	}
	if r.layout == nil {
		l := r.project()
		r.layout = &l
	}
	if !r.eligible(rel, op) {
		return "", nil, ErrNotEligible
	}
	resolved, err := r.resolve(rel)
	if err != nil {
		return "", nil, err
	}
	if !r.eligible(resolved, op) || (op == Config || op == assignedPHP || op == templateHeader) && resolved != rel {
		return "", nil, ErrNotEligible
	}
	st, err := os.Stat(filepath.Join(r.Root, resolved))
	if err != nil {
		return "", nil, err
	}
	if !st.Mode().IsRegular() {
		return "", nil, ErrNotEligible
	}
	return resolved, st, nil
}
func (r Reader) Stat(rel string, op Op) (fs.FileInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_, st, err := r.check(rel, op)
	if err == nil {
		err = ctx.Err()
	}
	return st, err
}

// ReadNamed restricts configuration reads to the WordPress allowlist.
// Only the first 8 KiB of style.css count as the theme header.
func (r Reader) ReadNamed(rel string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return r.read(ctx, rel, Config, 1<<20)
}
func (r Reader) read(ctx context.Context, rel string, op Op, n int) ([]byte, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	resolved, st, err := r.check(rel, op)
	if err != nil {
		return nil, err
	}
	header := op == templateHeader || op == Config && path.Base(rel) == "style.css"
	if !header && st.Size() > int64(n) {
		return nil, ErrCap
	}
	f, err := os.OpenInRoot(r.Root, filepath.FromSlash(resolved))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(st, actual) {
		return nil, ErrNotEligible
	}
	size := int64(n + 1)
	if header {
		size = 8192
	}
	b, err := io.ReadAll(io.LimitReader(f, size))
	if err != nil {
		return nil, err
	}
	if len(b) > n {
		return nil, ErrCap
	}
	return b, ctx.Err()
}

// readDir bounds enumeration itself, even for one very wide directory.
func (r Reader) readDir(dir string, n int) ([]os.DirEntry, error) {
	resolved, err := r.resolve(dir)
	if err != nil {
		return nil, err
	}
	if resolved != dir || excluded(dir) {
		return nil, ErrNotEligible
	}
	d, err := os.OpenInRoot(r.Root, filepath.FromSlash(dir))
	if err != nil {
		return nil, err
	}
	defer d.Close()
	entries, err := d.ReadDir(n + 1)
	if err == io.EOF {
		err = nil
	}
	if len(entries) > n {
		return entries[:n], ErrCap
	}
	slices.SortFunc(entries, func(a, b os.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	return entries, err
}

type file struct {
	path  string
	size  int
	mtime time.Time
}

// ListTemplates and ListCSS intersect the selected roots with discovered
// directories. Nil selects all project roots, an empty slice selects none.
func (r Reader) ListTemplates(roots []string) ([]string, Search) { return r.listNames(roots, Template) }
func (r Reader) ListCSS(roots []string) ([]string, Search)       { return r.listNames(roots, CSS) }
func (r Reader) listNames(roots []string, op Op) ([]string, Search) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	files, s := r.list(ctx, roots, op)
	var names []string
	for _, f := range files {
		names = append(names, f.path)
	}
	return names, s
}
func (r Reader) list(ctx context.Context, roots []string, op Op) ([]file, Search) {
	return r.enumerate(ctx, roots, op, nil)
}

// Filter before applying file and byte budgets so sources the locator
// cannot compare consume only the directory enumeration budget.
func (r Reader) enumerate(ctx context.Context, roots []string, op Op, accept func(string) bool) ([]file, Search) {
	l := r.project()
	r.layout = &l
	cap := defaults[Template]
	if op == CSS {
		cap = defaults[CSS]
	}
	if r.limit != nil {
		cap = *r.limit
	}
	s := Search{Complete: !l.partial, Total: new(int)}
	if l.partial {
		s.Total = nil
	}
	var files []file
	seen := map[string]bool{}
	var walk func(string)
	walk = func(dir string) {
		if seen[dir] || excluded(dir) {
			return
		}
		seen[dir] = true
		if ctx.Err() != nil {
			s.Complete = false
			s.Total = nil
			return
		}
		entries, err := r.readDir(dir, cap.entries)
		if err != nil {
			s.Complete = false
			s.Total = nil
		}
		cap.entries -= len(entries)
		for _, e := range entries {
			if ctx.Err() != nil {
				s.Complete = false
				s.Total = nil
				return
			}
			rel := path.Join(dir, e.Name())
			if e.IsDir() {
				if cap.entries == 0 {
					s.Complete = false
					s.Total = nil
					continue
				}
				walk(rel)
				continue
			}
			if !r.eligible(rel, op) || accept != nil && !accept(rel) {
				continue
			}
			_, st, err := r.check(rel, op)
			if err != nil {
				s.Complete = false
				s.Total = nil
				continue
			}
			if s.Total != nil {
				(*s.Total)++
			}
			size := st.Size()
			if op == hierarchyPHP {
				size = min(size, 8192)
			}
			if len(files) >= cap.files || size > int64(cap.bytes) {
				s.Complete = false
				continue
			}
			cap.bytes -= int(size)
			files = append(files, file{rel, int(st.Size()), st.ModTime()})
		}
	}
	allowed := l.roots()
	if roots == nil {
		roots = allowed
	}
	for _, dir := range roots {
		if !slices.Contains(allowed, dir) {
			s.Complete = false
			s.Total = nil
			continue
		}
		walk(dir)
	}
	s.Searched = len(files)
	return files, s
}
