// Package crawl is the coverage map's route walker: a breadth-first visit of
// an app's same-origin pages through the dev proxy, bounded by page, route,
// sibling, depth and time budgets. It knows nothing about browsers: a Visitor
// loads one path and returns the links on it. The design library (P1.4) is
// its first user; the coverage map's Phase 2 crawl drives the same walker
// (docs/design/2026-12-16-design-library.md).
package crawl

import (
	"context"
	"net/url"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage"
)

// Visitor loads one same-origin path and reports the same-origin links on it.
// A returned error is recorded for that page and the walk goes on.
type Visitor interface {
	Visit(ctx context.Context, path string) (links []string, err error)
}

// Budget bounds a walk. Zero fields take the defaults.
type Budget struct {
	MaxPages     int           // pages visited in all (default 40, ceiling 200)
	MaxPerRoute  int           // pages per route template (default 1): /orders/17 stands for /orders/:id
	MaxPerParent int           // literal child routes under one parent route (default 8): /blog/<slug> pages
	MaxDepth     int           // link hops from a start path (default 4)
	Timeout      time.Duration // whole walk (default 5 min, ceiling 30 min)
}

// Limits on a budget a caller may ask for.
const (
	DefaultMaxPages = 40
	CeilingMaxPages = 200
	DefaultTimeout  = 5 * time.Minute
	CeilingTimeout  = 30 * time.Minute
)

// Normalize fills defaults and clamps a budget to the ceilings.
func (b Budget) Normalize() Budget {
	if b.MaxPages <= 0 {
		b.MaxPages = DefaultMaxPages
	}
	b.MaxPages = min(b.MaxPages, CeilingMaxPages)
	if b.MaxPerRoute <= 0 {
		b.MaxPerRoute = 1
	}
	if b.MaxPerParent <= 0 {
		b.MaxPerParent = 8
	}
	if b.MaxDepth <= 0 {
		b.MaxDepth = 4
	}
	if b.Timeout <= 0 {
		b.Timeout = DefaultTimeout
	}
	b.Timeout = min(b.Timeout, CeilingTimeout)
	return b
}

// Visit is one page the walk loaded.
type Visit struct {
	Path  string        `json:"path"`
	Route string        `json:"route"`
	Depth int           `json:"depth"`
	Error string        `json:"error,omitempty"`
	Took  time.Duration `json:"took_ns"`
}

// Result is what a walk did. Skipped counts links not followed, by reason, so
// a report can say what the budget cut.
type Result struct {
	Visits  []Visit        `json:"visits"`
	Skipped map[string]int `json:"skipped"`
	// Stopped says why the walk ended: "done" (nothing left), "max_pages",
	// "timeout" or "canceled".
	Stopped string `json:"stopped"`
	// Unvisited are routes the walk found and a budget kept it from (pages,
	// time, depth, the sibling cap), at most MaxUnvisitedListed of them;
	// UnvisitedCount is how many in all. A route skipped because another
	// page of it was read, or because its link is unsafe, is not one.
	Unvisited      []string `json:"unvisited,omitempty"`
	UnvisitedCount int      `json:"unvisited_count"`
}

// MaxUnvisitedListed caps Result.Unvisited.
const MaxUnvisitedListed = 100

// unsafeWords mark a link that may change state when merely loaded (a GET
// logout, a delete link). The walk never follows one.
var unsafeWords = []string{"logout", "log-out", "signout", "sign-out", "logoff", "log-off",
	"delete", "destroy", "remove", "unsubscribe", "deactivate", "revoke", "cancel-subscription"}

// skipExt are paths that are not pages.
var skipExt = map[string]bool{".pdf": true, ".zip": true, ".png": true, ".jpg": true, ".jpeg": true,
	".gif": true, ".svg": true, ".webp": true, ".ico": true, ".css": true, ".js": true, ".json": true,
	".xml": true, ".txt": true, ".csv": true, ".mp4": true, ".webm": true, ".woff": true, ".woff2": true}

// SkipReason says why a path is never visited, or "" when it may be.
func SkipReason(p string) string {
	if p == "" || p[0] != '/' || strings.HasPrefix(p, "//") {
		return "not_same_origin_path"
	}
	lower := strings.ToLower(p)
	if strings.HasPrefix(lower, "/__agnt") || strings.HasPrefix(lower, "/__devtool") {
		return "agnt_route"
	}
	for _, seg := range strings.Split(lower, "/") {
		for _, w := range unsafeWords {
			if seg == w || strings.HasPrefix(seg, w+"-") || strings.HasSuffix(seg, "-"+w) || strings.HasPrefix(seg, w+".") {
				return "unsafe"
			}
		}
	}
	if skipExt[path.Ext(lower)] {
		return "not_a_page"
	}
	return ""
}

// clean reduces a link to the path the walk keys on: the query and fragment
// are dropped (a query is state, not a page), "." and ".." resolved.
func clean(link string) string {
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "" || u.Host != "" || u.Opaque != "" {
		return ""
	}
	p := u.EscapedPath()
	if p == "" || p[0] != '/' {
		return ""
	}
	c := path.Clean(p)
	if strings.HasSuffix(p, "/") && c != "/" {
		c += "/"
	}
	return c
}

// parent is the route one level up ("/blog/:id" -> "/blog").
func parent(route string) string {
	i := strings.LastIndexByte(route, '/')
	if i <= 0 {
		return "/"
	}
	return route[:i]
}

type item struct {
	path  string
	depth int
}

// Run walks from start breadth-first. progress (optional) sees each visit as
// it finishes. The walk honours ctx and the budget's timeout.
func Run(ctx context.Context, start []string, b Budget, v Visitor, progress func(Visit)) Result {
	b = b.Normalize()
	ctx, cancel := context.WithTimeout(ctx, b.Timeout)
	defer cancel()
	res := Result{Skipped: map[string]int{}}
	seenPath := map[string]bool{}
	perRoute := map[string]int{}
	children := map[string]map[string]bool{}
	var queue []item
	unvisited := map[string]bool{}
	missed := func(p string) {
		unvisited[coverage.Template(p)] = true
	}

	enqueue := func(link string, depth int) {
		p := clean(link)
		if p == "" {
			res.Skipped["not_same_origin_path"]++
			return
		}
		if seenPath[p] {
			return
		}
		seenPath[p] = true
		if why := SkipReason(p); why != "" {
			res.Skipped[why]++
			return
		}
		if depth > b.MaxDepth {
			res.Skipped["max_depth"]++
			missed(p)
			return
		}
		route := coverage.Template(p)
		if perRoute[route] >= b.MaxPerRoute {
			res.Skipped["same_route"]++
			return
		}
		par := parent(route)
		kids := children[par]
		if kids == nil {
			kids = map[string]bool{}
			children[par] = kids
		}
		if !kids[route] && len(kids) >= b.MaxPerParent {
			res.Skipped["sibling_cap"]++
			missed(p)
			return
		}
		kids[route] = true
		perRoute[route]++
		queue = append(queue, item{p, depth})
	}
	for _, s := range start {
		enqueue(s, 0)
	}
	res.Stopped = "done"
	for len(queue) > 0 {
		if len(res.Visits) >= b.MaxPages {
			res.Stopped = "max_pages"
			res.Skipped["max_pages"] += len(queue)
			break
		}
		if err := ctx.Err(); err != nil {
			res.Stopped = "canceled"
			if err == context.DeadlineExceeded {
				res.Stopped = "timeout"
			}
			res.Skipped[res.Stopped] += len(queue)
			break
		}
		it := queue[0]
		queue = queue[1:]
		t0 := time.Now()
		links, err := v.Visit(ctx, it.path)
		vis := Visit{Path: it.path, Route: coverage.Template(it.path), Depth: it.depth, Took: time.Since(t0)}
		if err != nil {
			vis.Error = err.Error()
		}
		res.Visits = append(res.Visits, vis)
		if progress != nil {
			progress(vis)
		}
		for _, l := range links {
			enqueue(l, it.depth+1)
		}
	}
	if res.Stopped != "done" {
		for _, it := range queue {
			missed(it.path)
		}
	}
	for _, v := range res.Visits {
		delete(unvisited, v.Route)
	}
	res.UnvisitedCount = len(unvisited)
	for r := range unvisited {
		res.Unvisited = append(res.Unvisited, r)
	}
	sort.Strings(res.Unvisited)
	if len(res.Unvisited) > MaxUnvisitedListed {
		res.Unvisited = res.Unvisited[:MaxUnvisitedListed]
	}
	return res
}
