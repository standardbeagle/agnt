package daemon

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/chromedp/cdproto/runtime"
	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/provenance"
	"github.com/standardbeagle/agnt/internal/proxy/scripts"
)

// Source lookup runs after rendering, in the ordinary crawl session: the
// sealed contexts stay sealed. It fetches each stylesheet and its map once,
// same-origin only, and attaches a location only after the generated text,
// the map and the project file all agree.

//go:embed designlib_sources.js
var sourcesJS string

const (
	maxSourceRequests = 200
	maxSourceItems    = 2000
	maxSourceFileSize = 2 << 20
	maxSourceDiskText = 4 << 20
	maxStyleTexts     = 8 << 20
	sourceTimeout     = 30 * time.Second
)

type sourceDecl struct {
	Line     int64  `json:"line"`
	Column   int64  `json:"column"`
	Property string `json:"property"`
}

type sourceItem struct {
	Unique   bool         `json:"unique,omitempty"`
	Selector string       `json:"selector"`
	Line     int64        `json:"line"`
	Column   int64        `json:"column"`
	Decls    []sourceDecl `json:"decls,omitempty"`
}

type sourceRequest struct {
	URL   string       `json:"url"`
	Map   string       `json:"map,omitempty"`
	Text  string       `json:"text,omitempty"` // a <style> element's content
	Items []sourceItem `json:"items"`
}

type mapSource struct {
	Key     string  `json:"key"`
	Name    string  `json:"name"`
	Root    string  `json:"root"`
	Content *string `json:"content"`
	Large   bool    `json:"large"`
}

type preparedSheet struct {
	Reason  string      `json:"reason"`
	Map     string      `json:"map"`
	Sources []mapSource `json:"sources"`
}

type verifiedAt struct {
	Key    string `json:"key"`
	Line   int64  `json:"line"`
	Reason string `json:"reason"`
}

type verifiedItem struct {
	Rule  verifiedAt    `json:"rule"`
	Decls []*verifiedAt `json:"decls"`
}

// sourceVerdict is what Go decided about one source a map names.
type sourceVerdict struct {
	file   string
	reason string
	disk   *string // verify against the file when the map has no sourcesContent
}

// sourceTarget is one place that receives the result of an item.
type sourceTarget struct {
	rule *designlib.MatchedRule
	edit **designlib.SourceLocation
}

type sourceLookup struct {
	requests []sourceRequest
	index    map[string][2]int
	targets  map[[2]int][]sourceTarget
	cut      int
}

func witnessSourceKey(w designlib.StateWitness) string {
	return fmt.Sprintf("%s\x00%s\x00%d", w.Source, w.Selector, w.Line)
}

// styleBudgetUnread is the source lookup reason for a <style> text that
// keepStyleText refused.
const styleBudgetUnread = "source lookup budget: too much text in <style> blocks"

// keepStyleText shares one copy of each <style> text between the disposable
// pages that show it. It refuses, rather than drops, text beyond the budget.
// Plan renders call it in plan order at commit, never from a worker.
func (v *designVisitor) keepStyleText(text string) (string, bool) {
	sum := sha256.Sum256([]byte(text))
	key := string(sum[:])
	v.styleMu.Lock()
	defer v.styleMu.Unlock()
	if kept, ok := v.styleTexts[key]; ok {
		return kept, true
	}
	if len(text) > maxSheetText || v.styleTextBytes+len(text) > maxStyleTexts {
		return "", false
	}
	if v.styleTexts == nil {
		v.styleTexts = map[string]string{}
	}
	v.styleTexts[key] = text
	v.styleTextBytes += len(text)
	return text, true
}

// keptStyle returns the shared copy of a <style> text already kept.
func (v *designVisitor) keptStyle(text string) (string, bool) {
	sum := sha256.Sum256([]byte(text))
	v.styleMu.RLock()
	defer v.styleMu.RUnlock()
	kept, ok := v.styleTexts[string(sum[:])]
	return kept, ok
}

func (l *sourceLookup) refuse(target sourceTarget) {
	l.cut++
	loc := reasonLocation("", "source lookup budget")
	if target.rule != nil {
		target.rule.Edit = loc
	} else {
		*target.edit = loc
	}
}

func (l *sourceLookup) add(sheet sourceRequest, item sourceItem, target sourceTarget) {
	r := slices.IndexFunc(l.requests, func(req sourceRequest) bool { return req.URL == sheet.URL && req.Text == sheet.Text })
	if r < 0 {
		if len(l.requests) >= maxSourceRequests {
			l.refuse(target)
			return
		}
		r = len(l.requests)
		l.requests = append(l.requests, sheet)
	}
	raw, _ := json.Marshal(item)
	key := strconv.Itoa(r) + "\x00" + string(raw)
	at, ok := l.index[key]
	if !ok {
		if len(l.index) >= maxSourceItems {
			l.refuse(target)
			return
		}
		at = [2]int{r, len(l.requests[r].Items)}
		l.requests[r].Items = append(l.requests[r].Items, item)
		l.index[key] = at
	}
	l.targets[at] = append(l.targets[at], target)
}

func reasonLocation(file, reason string) *designlib.SourceLocation {
	loc := &designlib.SourceLocation{Reason: designlib.StateText(reason, 300)}
	if loc.Reason == "" {
		loc.Reason = "source lookup failed"
	}
	if designlib.SourceRelative(file) {
		loc.File = file
	}
	return loc
}

func lineLocation(file string, line int64, scope string) *designlib.SourceLocation {
	if line <= 0 || !designlib.SourceRelative(file) {
		return nil
	}
	return &designlib.SourceLocation{File: file, Line: line, Scope: scope}
}

// resolveSources attaches source locations to every matched rule and
// declaration in the graph, and returns those for no_match witnesses.
func (v *designVisitor) resolveSources(ctx context.Context, g *designlib.StateGraph, audits []*familyAudit) map[string]*designlib.SourceLocation {
	witnesses := map[string]*designlib.SourceLocation{}
	l := &sourceLookup{requests: []sourceRequest{}, index: map[string][2]int{}, targets: map[[2]int][]sourceTarget{}}
	noMap := false
	for i := range g.Evidence {
		for j := range g.Evidence[i].MatchedRules {
			rule := &g.Evidence[i].MatchedRules[j]
			s := rule.Served
			if s == nil {
				continue
			}
			if s.Unread != "" {
				rule.Edit = reasonLocation("", s.Unread)
				continue
			}
			if s.Inline && s.Text == "" {
				rule.Edit = reasonLocation("", designlib.NoSourceMap+" in this <style> block")
				noMap = true
				continue
			}
			item := sourceItem{Selector: s.Selector, Line: s.Line, Column: s.Column}
			for k, at := range s.Declarations {
				if k < len(rule.Declarations) {
					item.Decls = append(item.Decls, sourceDecl{Line: at[0], Column: at[1], Property: rule.Declarations[k].Property})
				}
			}
			l.add(sourceRequest{URL: s.URL, Map: s.MapURL, Text: s.Text}, item, sourceTarget{rule: rule})
		}
	}
	var pending []func()
	for _, a := range audits {
		for _, r := range a.family.witnesses {
			w := r.witness
			if w.Requires == "" || w.Line <= 0 || w.Selector == "" || sourceFile(w.Source) == "" {
				continue
			}
			key := witnessSourceKey(w)
			if _, ok := witnesses[key]; ok {
				continue
			}
			witnesses[key] = nil
			target := sourceTarget{edit: new(*designlib.SourceLocation)}
			l.add(sourceRequest{URL: w.Source}, sourceItem{Unique: true, Selector: w.Selector, Line: w.Line}, target)
			pending = append(pending, func() { witnesses[key] = *target.edit })
		}
	}
	if l.cut > 0 {
		v.stateNote("sources", fmt.Errorf("source lookup skipped %d rules beyond its budget", l.cut))
	}
	if len(l.requests) > 0 || noMap {
		lookupCtx, cancel := context.WithTimeout(ctx, sourceTimeout)
		err := v.lookupSources(lookupCtx, g, l)
		cancel()
		if err != nil {
			v.stateNote("sources", err)
			l.fail("source lookup failed")
		}
	}
	for i := range g.Evidence {
		for j := range g.Evidence[i].MatchedRules {
			g.Evidence[i].MatchedRules[j].Served = nil
		}
		g.Evidence[i].FitSources()
	}
	for _, assign := range pending {
		assign()
	}
	return witnesses
}

// fail gives every target that has no result yet the same reason.
func (l *sourceLookup) fail(reason string) {
	for _, targets := range l.targets {
		for _, t := range targets {
			if t.rule != nil && t.rule.Edit == nil {
				t.rule.Edit = reasonLocation("", reason)
			}
			if t.edit != nil && *t.edit == nil {
				*t.edit = reasonLocation("", reason)
			}
		}
	}
}

func (v *designVisitor) lookupSources(ctx context.Context, g *designlib.StateGraph, l *sourceLookup) error {
	target := v.sess.Context()
	if target == nil {
		return errors.New("crawl browser stopped")
	}
	// Every call shares the session target and stops at the lookup deadline.
	run := func(action cdp.Action) error {
		c, cancel := context.WithCancel(target)
		defer cancel()
		stop := context.AfterFunc(ctx, cancel)
		defer stop()
		return cdp.Run(c, action)
	}
	var world stateWorld
	if err := run(cdp.ActionFunc(world.create)); err != nil {
		return fmt.Errorf("source lookup world: %w", err)
	}
	evaluate := func(expr string, out any) error {
		return run(cdp.Evaluate(expr, out, func(p *runtime.EvaluateParams) *runtime.EvaluateParams {
			return p.WithContextID(world.id).WithAwaitPromise(true)
		}))
	}
	if err := evaluate(scripts.SourceMap()+"\n"+sourcesJS+"\ntrue", nil); err != nil {
		return fmt.Errorf("source lookup script: %w", err)
	}
	raw, _ := json.Marshal(l.requests)
	var prepared []preparedSheet
	if err := evaluate("window.__agnt_sources.prepare("+string(raw)+")", &prepared); err != nil || len(prepared) != len(l.requests) {
		return fmt.Errorf("source lookup: %v", err)
	}
	// The hint is advice. Without it the reasons still stand.
	var hint string
	if evaluate("window.__agnt_sources.hint()", &hint) == nil {
		g.SourceMapHint = designlib.StateText(hint, 200)
	}
	r := newSourceResolver(v.project)
	verdicts := make([]map[string]sourceVerdict, len(prepared))
	usable := make([]map[string]any, len(prepared))
	disk := maxSourceDiskText
	for i, sheet := range prepared {
		verdicts[i], usable[i] = map[string]sourceVerdict{}, map[string]any{}
		for _, src := range sheet.Sources {
			verdict := r.resolve(src, sheet.Map)
			if verdict.disk != nil {
				if disk -= len(*verdict.disk); disk < 0 {
					verdict = sourceVerdict{file: verdict.file, reason: "source lookup budget"}
				}
			}
			verdicts[i][src.Key] = verdict
			switch {
			case verdict.reason != "":
			case verdict.disk != nil:
				usable[i][src.Key] = *verdict.disk
			default:
				usable[i][src.Key] = true
			}
		}
	}
	raw, _ = json.Marshal(usable)
	var verified [][]verifiedItem
	if err := evaluate("window.__agnt_sources.finish("+string(raw)+")", &verified); err != nil || len(verified) != len(prepared) {
		return fmt.Errorf("source verification: %v", err)
	}
	for at, targets := range l.targets {
		sheet := prepared[at[0]]
		var rule *designlib.SourceLocation
		var decls []*designlib.SourceLocation
		switch items := verified[at[0]]; {
		case sheet.Reason != "":
			rule = reasonLocation("", sheet.Reason)
		case at[1] >= len(items):
			rule = reasonLocation("", "source lookup failed")
		default:
			item := items[at[1]]
			rule = verifiedLocation(item.Rule, verdicts[at[0]], "rule")
			for _, d := range item.Decls {
				var loc *designlib.SourceLocation
				if d != nil {
					if verdict, ok := verdicts[at[0]][d.Key]; ok && verdict.reason == "" {
						loc = lineLocation(verdict.file, d.Line, "declaration")
					}
				}
				decls = append(decls, loc)
			}
		}
		for _, t := range targets {
			if t.edit != nil {
				*t.edit = rule
				continue
			}
			t.rule.Edit = rule
			for k := range t.rule.Declarations {
				if k < len(decls) {
					t.rule.Declarations[k].Edit = decls[k]
				}
			}
		}
	}
	return nil
}

func verifiedLocation(at verifiedAt, verdicts map[string]sourceVerdict, scope string) *designlib.SourceLocation {
	verdict, known := verdicts[at.Key]
	if !known {
		return reasonLocation("", at.Reason)
	}
	if verdict.reason != "" {
		return reasonLocation(verdict.file, verdict.reason)
	}
	if loc := lineLocation(verdict.file, at.Line, scope); loc != nil && at.Reason == "" {
		return loc
	}
	return reasonLocation(verdict.file, at.Reason)
}

// sourceResolver turns the names a source map gives into project files.
type sourceResolver struct {
	root   string
	reader provenance.Reader
	listed bool
	files  []string
}

func newSourceResolver(root string) *sourceResolver {
	if root != "" {
		if abs, err := filepath.Abs(root); err == nil {
			root = abs
		}
	}
	return &sourceResolver{root: root, reader: provenance.Reader{Root: root}}
}

// Only CRLF and a byte order mark differ between a build's copy and disk.
func normalizeSource(s string) string {
	return strings.ReplaceAll(strings.TrimPrefix(s, "\ufeff"), "\r\n", "\n")
}

var dependencyDirs = []string{"node_modules", "bower_components", "jspm_packages", "vendor"}

func (r *sourceResolver) resolve(src mapSource, mapURL string) sourceVerdict {
	name := strings.TrimSpace(src.Name)
	shown := designlib.StateText(name, 160)
	if name == "" {
		return sourceVerdict{reason: "the source map names no file"}
	}
	if src.Large {
		return sourceVerdict{reason: "the source in the map is larger than 2 MB"}
	}
	if r.root == "" {
		return sourceVerdict{reason: "the crawl has no project directory"}
	}
	full := name
	if src.Root != "" && !strings.Contains(name, "://") && !strings.HasPrefix(name, "/") {
		full = strings.TrimSuffix(src.Root, "/") + "/" + strings.TrimPrefix(name, "./")
	}
	// Tools add queries such as ?vue&type=style. They are not part of a path.
	if i := strings.IndexAny(full, "?#"); i > 0 {
		full = full[:i]
	}
	if strings.HasPrefix(full, "~") || dependencyPath(full) {
		return sourceVerdict{reason: "the style comes from a dependency (" + shown + ")"}
	}
	candidates, outside, trail := r.candidates(full, mapURL)
	for _, rel := range candidates {
		if componentFile(rel) {
			if r.exists(rel) {
				return sourceVerdict{file: rel, reason: "the style is in a component file, which agnt does not parse"}
			}
			continue
		}
		data, err := r.reader.ReadStyleSource(rel, maxSourceFileSize)
		switch {
		case err == nil:
			return r.compare(rel, string(data), src.Content)
		case errors.Is(err, provenance.ErrOutsideProject):
			outside = true
		case errors.Is(err, provenance.ErrCap):
			return sourceVerdict{file: rel, reason: "the source file is larger than 2 MB"}
		case errors.Is(err, os.ErrNotExist):
		case errors.Is(err, provenance.ErrNotEligible) && dependencyPath(rel):
			return sourceVerdict{reason: "the style comes from a dependency (" + shown + ")"}
		}
	}
	if outside && len(candidates) == 0 {
		return sourceVerdict{reason: "the map names " + shown + ", which is outside the project"}
	}
	if src.Content != nil && trail != "" {
		// Same directory, file name and content; the longest shared
		// trailing path wins. A file name alone is too common: a copy of
		// a reset sheet elsewhere is not the file the map names.
		want := normalizeSource(*src.Content)
		var found []string
		best := 0
		for _, rel := range r.styleSources() {
			if path.Base(rel) != path.Base(trail) {
				continue
			}
			data, err := r.reader.ReadStyleSource(rel, maxSourceFileSize)
			if err != nil || normalizeSource(string(data)) != want {
				continue
			}
			switch n := sharedTail(rel, trail); {
			case n < 2:
			case n > best:
				best, found = n, []string{rel}
			case n == best:
				found = append(found, rel)
			}
		}
		if len(found) == 1 {
			return sourceVerdict{file: found[0]}
		}
		if len(found) > 1 {
			return sourceVerdict{reason: fmt.Sprintf("ambiguous: %d files match %s", len(found), designlib.StateText(trail, 160))}
		}
	}
	if outside {
		return sourceVerdict{reason: "the map names " + shown + ", which is outside the project"}
	}
	return sourceVerdict{reason: "the map names " + shown + ", which is not in this project"}
}

func (r *sourceResolver) compare(rel, disk string, content *string) sourceVerdict {
	if content == nil {
		return sourceVerdict{file: rel, disk: &disk}
	}
	if normalizeSource(disk) != normalizeSource(*content) {
		return sourceVerdict{file: rel, reason: "the file changed after this CSS was built; rebuild and crawl again"}
	}
	return sourceVerdict{file: rel}
}

func (r *sourceResolver) styleSources() []string {
	if !r.listed {
		r.listed = true
		r.files, _ = r.reader.ListStyleSources()
	}
	return r.files
}

// os.Root refuses a path or symlink that leaves the project.
func (r *sourceResolver) exists(rel string) bool {
	root, err := os.OpenRoot(r.root)
	if err != nil {
		return false
	}
	defer root.Close()
	st, err := root.Stat(filepath.FromSlash(rel))
	return err == nil && st.Mode().IsRegular()
}

func dependencyPath(p string) bool {
	for _, part := range strings.FieldsFunc(p, func(c rune) bool { return c == '/' || c == '\\' }) {
		for _, dir := range dependencyDirs {
			if part == dir {
				return true
			}
		}
	}
	return false
}

// sharedTail counts the trailing path segments two paths have in common.
func sharedTail(a, b string) int {
	x, y := strings.Split(a, "/"), strings.Split(b, "/")
	n := 0
	for n < len(x) && n < len(y) && x[len(x)-1-n] == y[len(y)-1-n] {
		n++
	}
	return n
}

// Styles inside framework components can be named, never parsed.
func componentFile(rel string) bool {
	switch path.Ext(rel) {
	case ".vue", ".svelte", ".astro", ".tsx", ".jsx", ".ts", ".js", ".mdx":
		return true
	}
	return false
}

// candidates lists project-relative paths to try in order. outside reports
// a name that can only mean a file outside the project; trail is the name's
// trailing path for the bounded search.
func (r *sourceResolver) candidates(name, mapURL string) (out []string, outside bool, trail string) {
	seen := map[string]bool{}
	add := func(rel string) {
		rel = path.Clean(strings.TrimPrefix(rel, "/"))
		if !designlib.SourceRelative(rel) {
			outside = true
			return
		}
		if !seen[rel] {
			seen[rel] = true
			out = append(out, rel)
		}
	}
	absolute := func(p string) {
		if rel, ok := r.within(filepath.Clean(filepath.FromSlash(p))); ok {
			add(rel)
			return
		}
		outside = true
	}
	stripped := name
	switch {
	case strings.HasPrefix(name, "webpack://"):
		// webpack://<namespace>/path is relative to webpack's context.
		rest := strings.TrimPrefix(name, "webpack://")
		_, rest, _ = strings.Cut(rest, "/")
		stripped = rest
		if strings.HasPrefix(rest, "/") {
			absolute(rest)
		} else {
			add(rest)
		}
	case strings.HasPrefix(name, "file://"):
		u, err := url.Parse(name)
		if err != nil || u.Host != "" && u.Host != "localhost" {
			return nil, true, ""
		}
		// On Windows the URL's path is /C:/dir/file.
		p := u.Path
		if local := strings.TrimPrefix(p, "/"); filepath.VolumeName(filepath.FromSlash(local)) != "" {
			p = local
		}
		stripped = p
		absolute(p)
	case strings.HasPrefix(name, "http://") || strings.HasPrefix(name, "https://"):
		u, err := url.Parse(name)
		if err != nil {
			return nil, false, ""
		}
		stripped = u.Path
		add(u.Path)
	case filepath.VolumeName(name) == "" && strings.Contains(strings.SplitN(name, "/", 2)[0], ":"):
		// Another scheme names something only its tool understands.
		return nil, false, ""
	case strings.HasPrefix(name, "/") || filepath.IsAbs(name):
		absolute(name)
		if outside {
			// A dev server can name a file by its URL path. If that is not
			// a project file either, the name stays outside the project.
			add(name)
		}
	default:
		if u, err := url.Parse(mapURL); err == nil && (u.Scheme == "http" || u.Scheme == "https") {
			add(path.Join(path.Dir(u.Path), name))
		}
		add(name)
	}
	stripped = filepath.ToSlash(strings.TrimPrefix(stripped, filepath.VolumeName(stripped)))
	trail = strings.TrimPrefix(path.Clean("/"+path.Clean(stripped)), "/")
	if !designlib.SourceRelative(trail) {
		trail = ""
	}
	return out, outside, trail
}

// within maps an absolute path into the project by its text, against the
// root as given and as its symlinks resolve. It never touches the named
// path: the provenance reader checks symlinks inside the project on read.
func (r *sourceResolver) within(p string) (string, bool) {
	roots := []string{r.root}
	if real, err := filepath.EvalSymlinks(r.root); err == nil && real != r.root {
		roots = append(roots, real)
	}
	for _, root := range roots {
		if rel, err := filepath.Rel(root, p); err == nil && filepath.IsLocal(rel) {
			return filepath.ToSlash(rel), true
		}
	}
	return "", false
}
