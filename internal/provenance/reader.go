package provenance

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/project"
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
	pluginHeader
	// StyleSource is a stylesheet or preprocessor source anywhere in the
	// project, read only to check a CSS source map. Dependencies stay excluded.
	StyleSource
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

func (r Reader) project(ctx context.Context) ProjectLayout {
	if r.layout != nil {
		return *r.layout
	}
	return discover(ctx, r.Root)
}

// Filesystem calls cannot be preempted. Check the budget between calls,
// including on error so a late ENOENT never becomes evidence of absence.
func operationError(ctx context.Context, err error) error {
	if cause := ctx.Err(); cause != nil {
		return errors.Join(ErrCap, cause)
	}
	return err
}

type boundedReader struct {
	ctx context.Context
	io.Reader
}

func (r boundedReader) Read(b []byte) (int, error) {
	if err := operationError(r.ctx, nil); err != nil {
		return 0, err
	}
	return r.Reader.Read(b)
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
	return project.WordPressPrivatePath(rel)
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

func (l ProjectLayout) eligible(rel string, op Op) bool {
	if excluded(rel) {
		return false
	}
	if op == StyleSource {
		return styleSourceExt(rel)
	}
	if op == Config && (rel == ".wp-env.json" || rel == ".ddev/config.yaml" || rel == ".lando.yml") {
		return true
	}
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
			if path.Ext(s) == ".html" && (path.Dir(s) == "templates" || path.Dir(s) == "block-templates") || path.Ext(s) == ".php" && (path.Dir(s) == "." || assignablePHP(s)) {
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
		if op == pluginHeader && path.Dir(rel) == dir && path.Ext(rel) == ".php" {
			return true
		}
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

func styleSourceExt(s string) bool {
	switch path.Ext(s) {
	case ".css", ".scss", ".sass", ".less", ".pcss", ".styl":
		return true
	}
	return false
}

// ReadStyleSource reads one style source of at most n bytes.
func (r Reader) ReadStyleSource(rel string, n int) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return r.read(ctx, rel, StyleSource, n)
}

// ListStyleSources enumerates style sources across the whole project.
func (r Reader) ListStyleSources() ([]string, Search) { return r.listNames(nil, StyleSource) }

// resolve checks both names. In particular an in-tree symlink to config
// cannot turn a PHP config into a template, or a key into theme.json.
func (r Reader) resolve(ctx context.Context, rel string) (string, error) {
	if r.Root == "" || !valid(rel) {
		return "", ErrOutsideProject
	}
	if err := operationError(ctx, nil); err != nil {
		return "", err
	}
	root, err := filepath.EvalSymlinks(r.Root)
	err = operationError(ctx, err)
	if err != nil {
		return "", err
	}
	p, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(rel)))
	err = operationError(ctx, err)
	if err != nil {
		return "", err
	}
	local, err := filepath.Rel(root, p)
	if err != nil || !filepath.IsLocal(local) {
		return "", ErrOutsideProject
	}
	return filepath.ToSlash(local), nil
}

func (r Reader) check(ctx context.Context, rel string, op Op) (string, fs.FileInfo, error) {
	if !valid(rel) {
		return "", nil, ErrOutsideProject
	}
	if err := operationError(ctx, nil); err != nil {
		return "", nil, err
	}
	l := r.project(ctx)
	if err := operationError(ctx, nil); err != nil {
		return "", nil, err
	}
	if !l.eligible(rel, op) {
		return "", nil, ErrNotEligible
	}
	resolved, err := r.resolve(ctx, rel)
	if err != nil {
		return "", nil, err
	}
	if !l.eligible(resolved, op) || (op == pluginHeader || op == Config || op == assignedPHP || op == templateHeader) && resolved != rel {
		return "", nil, ErrNotEligible
	}
	if err := operationError(ctx, nil); err != nil {
		return "", nil, err
	}
	st, err := os.Stat(filepath.Join(r.Root, resolved))
	err = operationError(ctx, err)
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
	return r.stat(ctx, rel, op)
}
func (r Reader) stat(ctx context.Context, rel string, op Op) (fs.FileInfo, error) {
	_, st, err := r.check(ctx, rel, op)
	return st, err
}

// ReadNamed restricts configuration reads to the WordPress allowlist.
// Only the first 8 KiB of style.css count as the theme header.
func (r Reader) ReadNamed(rel string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return r.readNamed(ctx, rel)
}
func (r Reader) readNamed(ctx context.Context, rel string) ([]byte, error) {
	return r.read(ctx, rel, Config, 1<<20)
}
func (r Reader) read(ctx context.Context, rel string, op Op, n int) ([]byte, error) {
	if err := operationError(ctx, nil); err != nil {
		return nil, err
	}
	resolved, st, err := r.check(ctx, rel, op)
	if err != nil {
		return nil, err
	}
	header := op == pluginHeader || op == templateHeader || op == Config && path.Base(rel) == "style.css"
	if !header && st.Size() > int64(n) {
		return nil, ErrCap
	}
	if err := operationError(ctx, nil); err != nil {
		return nil, err
	}
	f, err := os.OpenInRoot(r.Root, filepath.FromSlash(resolved))
	if err != nil {
		return nil, operationError(ctx, err)
	}
	defer f.Close()
	if err := operationError(ctx, nil); err != nil {
		return nil, err
	}
	actual, err := f.Stat()
	err = operationError(ctx, err)
	if err != nil {
		return nil, err
	}
	if !os.SameFile(st, actual) {
		return nil, ErrNotEligible
	}
	size := int64(n + 1)
	if header {
		size = 8192
	}
	b, err := io.ReadAll(io.LimitReader(boundedReader{ctx, f}, size))
	err = operationError(ctx, err)
	if err != nil {
		return nil, err
	}
	if len(b) > n {
		return nil, ErrCap
	}
	return b, nil
}

// readDir bounds enumeration itself, even for one very wide directory.
func (r Reader) readDir(ctx context.Context, dir string, n int) ([]os.DirEntry, error) {
	resolved, err := r.resolve(ctx, dir)
	if err != nil {
		return nil, err
	}
	if resolved != dir || excluded(dir) {
		return nil, ErrNotEligible
	}
	if err := operationError(ctx, nil); err != nil {
		return nil, err
	}
	d, err := os.OpenInRoot(r.Root, filepath.FromSlash(dir))
	if err != nil {
		return nil, operationError(ctx, err)
	}
	defer d.Close()
	if err := operationError(ctx, nil); err != nil {
		return nil, err
	}
	var entries []os.DirEntry
	for len(entries) <= n {
		batch, e := d.ReadDir(min(256, n+1-len(entries)))
		entries = append(entries, batch...)
		err = operationError(ctx, e)
		if err != nil || len(batch) == 0 {
			break
		}
	}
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
	l := r.project(ctx)
	scoped := l.reader()
	cap := defaults[Template]
	if op == CSS || op == StyleSource {
		cap = defaults[CSS]
	}
	if r.limit != nil {
		cap = *r.limit
	}
	s := Search{Complete: !l.partial, Total: new(int)}
	if l.partial {
		s.stop(l.cause())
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
		entries, err := r.readDir(ctx, dir, cap.entries)
		if err != nil {
			s.Complete = false
			s.Total = nil
		}
		if errors.Is(err, ErrCap) {
			s.stop("directory entry cap reached")
		} else if err != nil {
			s.stop("directory unreadable")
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
					s.stop("directory entry cap reached")
					s.Total = nil
					continue
				}
				walk(rel)
				continue
			}
			if !l.eligible(rel, op) || accept != nil && !accept(rel) {
				continue
			}
			_, st, err := scoped.check(ctx, rel, op)
			if err != nil {
				s.readFailure()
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
			if len(files) >= cap.files {
				if cap.files == 1 {
					s.stop("capped at 1 file")
				} else if s.cause == "" {
					s.stop(fmt.Sprintf("capped at %s files", grouped(cap.files)))
				}
				continue
			}
			if size > int64(cap.bytes) {
				s.stop("file byte budget reached")
				continue
			}
			cap.bytes -= int(size)
			files = append(files, file{rel, int(st.Size()), st.ModTime()})
		}
	}
	allowed := l.roots()
	if op == StyleSource {
		allowed = []string{"."}
	}
	if roots == nil {
		roots = allowed
	}
	for _, dir := range roots {
		if ctx.Err() != nil {
			break
		}
		if !slices.Contains(allowed, dir) {
			s.stop("requested root unavailable")
			s.Total = nil
			continue
		}
		walk(dir)
	}
	if ctx.Err() != nil {
		s.Complete = false
		s.cause = "timed out after 5 s"
		s.Total = nil
	}
	s.Searched = len(files)
	return files, s
}

func grouped(n int) string {
	if n < 1000 {
		return fmt.Sprint(n)
	}
	return fmt.Sprintf("%s,%03d", grouped(n/1000), n%1000)
}
