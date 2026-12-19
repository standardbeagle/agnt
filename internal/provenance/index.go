package provenance

import (
	"context"
	"fmt"
	"path"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	projectBytes = 64 << 20
	processBytes = 256 << 20
	freshness    = 2 * time.Second
)

type posting struct{ file, line int }
type occurrence struct {
	file int
	rule cssRule
}
type tokenLine struct {
	key  string
	line int
}
type document struct {
	file
	lines     []string
	tokens    []tokenLine
	rules     []cssRule
	malformed int
	bytes     int
}
type snapshot struct {
	preprocessors, unparsed int
	skippedNested           int
	reader                  Reader
	listed                  time.Time
	roots                   []string
	search                  Search
	docs                    []*document
	tokens                  map[string][]posting
	rules                   map[string][]occurrence
	bytes                   int
}
type projectIndex struct {
	layout   atomic.Pointer[layoutEntry]
	current  [2]atomic.Pointer[snapshot]
	building atomic.Pointer[refresh]
	used     time.Time
}

type layoutEntry struct {
	load    func() ProjectLayout
	created time.Time
}

// CachedLayout shares a read-only inventory across a burst of proxy frames.
// Publish the lazy load before discovery so even concurrent first requests
// perform only one tree scan. Layout itself remains an uncached probe.
func CachedLayout(root string) ProjectLayout {
	return indexFor(root).cachedLayout(func() ProjectLayout { return Layout(root) }, time.Now())
}

func (p *projectIndex) cachedLayout(load func() ProjectLayout, now time.Time) ProjectLayout {
	for {
		current := p.layout.Load()
		if current != nil && now.Sub(current.created) < freshness {
			return current.load()
		}
		next := &layoutEntry{load: sync.OnceValue(load), created: now}
		if p.layout.CompareAndSwap(current, next) {
			return next.load()
		}
	}
}

type refresh struct{ done chan struct{} }

// Only registry membership and LRU accounting share a lock. No filesystem
// work runs under it, and readers retain their immutable snapshot on eviction.
var registry = struct {
	sync.Mutex
	projects map[string]*projectIndex
	bytes    int
}{projects: map[string]*projectIndex{}}

func indexFor(root string) *projectIndex {
	registry.Lock()
	defer registry.Unlock()
	p := registry.projects[root]
	if p == nil {
		p = &projectIndex{}
		registry.projects[root] = p
	}
	p.used = time.Now()
	trimRegistry(root)
	return p
}
func (p *projectIndex) publish(root string, op Op, s *snapshot) {
	registry.Lock()
	defer registry.Unlock()
	prev := p.current[op].Swap(s)
	if registry.projects[root] != p {
		return
	}
	if prev != nil {
		registry.bytes -= prev.bytes
	}
	registry.bytes += s.bytes
	trimRegistry(root)
}

// Called under registry.Lock for layout-only projects as well as indexes.
func trimRegistry(root string) {
	for registry.bytes > processBytes || len(registry.projects) > 512 {
		oldest := root
		for key, other := range registry.projects {
			if key != root && (oldest == root || other.used.Before(registry.projects[oldest].used)) {
				oldest = key
			}
		}
		if oldest == root {
			return
		}
		for i := range 2 {
			if old := registry.projects[oldest].current[i].Load(); old != nil {
				registry.bytes -= old.bytes
			}
		}
		delete(registry.projects, oldest)
	}
}

// Neither lazy index can spend the other index's last third.
func (p *projectIndex) budget(op Op) int {
	reserved := (projectBytes + 2) / 3
	if other := p.current[1-op].Load(); other != nil {
		reserved = max(reserved, other.bytes)
	}
	return projectBytes - reserved
}

func (l ProjectLayout) index(ctx context.Context, op Op) *snapshot {
	p := indexFor(l.root)
	roots := l.roots()
	for {
		s := p.current[op].Load()
		if s != nil && time.Since(s.listed) <= freshness && slices.Equal(s.roots, roots) && s.reader.layout != nil && s.reader.layout.partial == l.partial && s.reader.layout.cause() == l.cause() {
			return s
		}
		active := p.building.Load()
		if active == nil {
			active = &refresh{done: make(chan struct{})}
			if !p.building.CompareAndSwap(nil, active) {
				continue
			}
			defer func() { p.building.Store(nil); close(active.done) }()
			budget := p.budget(op)
			next := build(ctx, l.reader(), op, s, budget)
			if ctx.Err() != nil {
				next.search.Complete = false
				next.search.cause = "timed out after 5 s"
				return next
			}
			p.publish(l.root, op, next)
			return next
		}
		select {
		case <-ctx.Done():
			return &snapshot{search: Search{cause: "timed out after 5 s"}}
		case <-active.done:
		}
	}
}

func build(ctx context.Context, r Reader, op Op, prev *snapshot, budget int) *snapshot {
	layout := r.project(ctx)
	roots := layout.roots()
	preprocessors := 0
	files, search := r.enumerate(ctx, roots, op, func(name string) bool {
		if op == CSS && path.Ext(name) != ".css" {
			preprocessors++
			return false
		}
		return true
	})
	s := &snapshot{preprocessors: preprocessors, reader: r, roots: roots, search: search, tokens: map[string][]posting{}, rules: map[string][]occurrence{}}
	s.search.Searched = 0
	old := map[string]*document{}
	if prev != nil {
		for _, doc := range prev.docs {
			old[doc.path] = doc
		}
	}
	for _, f := range files {
		if ctx.Err() != nil {
			s.search.stop("timed out after 5 s")
			break
		}
		doc := old[f.path]
		if doc == nil || doc.file != f {
			b, err := r.read(ctx, f.path, op, f.size)
			if err != nil || len(b) != f.size {
				s.search.readFailure()
				continue
			}
			doc = &document{file: f, bytes: len(f.path) + 128}
			left := budget - s.bytes
			if op == Template {
				if !doc.indexText(ctx, string(b), left) {
					s.search.stop("index memory cap reached")
					break
				}
			} else {
				nested, malformed, complete := locateCSS(ctx, string(b), func(rule cssRule) bool {
					doc.bytes += len(rule.key) + 192
					for i, u := range rule.urls {
						doc.bytes += len(u) + 16
						rule.urls[i] = strings.Clone(u)
					}
					if doc.bytes > left || ctx.Err() != nil {
						return false
					}
					doc.rules = append(doc.rules, rule)
					return true
				})
				doc.malformed = malformed
				if !complete {
					if ctx.Err() != nil {
						s.search.stop("timed out after 5 s")
						break
					}
					if doc.bytes > left {
						s.search.stop("index memory cap reached")
						break
					}
					// Discard the entire file, including any rules emitted before the failure.
					s.unparsed++
					s.skippedNested += nested
					s.search.stop("CSS locator failed")
					continue
				}
			}
		}
		// Postings take priority over cached lines. Never mutate a document
		// shared with a reader of the previous snapshot.
		if op == Template && doc.lines != nil && doc.bytes+s.bytes > budget {
			copyDoc := *doc
			copyDoc.bytes -= f.size + 16*len(doc.lines)
			copyDoc.lines = nil
			doc = &copyDoc
		}
		if doc.bytes+s.bytes > budget {
			s.search.stop("index memory cap reached")
			break
		}
		if doc.malformed == 1 {
			s.search.stop("1 malformed block skipped")
		} else if doc.malformed > 1 {
			s.search.stop(fmt.Sprintf("%d malformed blocks skipped", doc.malformed))
		}
		id := len(s.docs)
		s.docs = append(s.docs, doc)
		s.bytes += doc.bytes
		for i, t := range doc.tokens {
			if i%4096 == 0 && ctx.Err() != nil {
				s.search.stop("timed out after 5 s")
				return s
			}
			s.tokens[t.key] = append(s.tokens[t.key], posting{id, t.line})
		}
		for i, rule := range doc.rules {
			if i%4096 == 0 && ctx.Err() != nil {
				s.search.stop("timed out after 5 s")
				return s
			}
			s.rules[rule.key] = append(s.rules[rule.key], occurrence{id, rule})
		}
		s.search.Searched++
	}
	if ctx.Err() != nil {
		s.search.Complete = false
		s.search.cause = "timed out after 5 s"
	}
	s.listed = time.Now()
	return s
}
