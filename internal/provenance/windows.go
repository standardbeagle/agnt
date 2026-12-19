package provenance

import (
	"context"
	"slices"
	"strings"
)

// Only ids, classes and phrases can qualify a window. A single long
// word can corroborate it but never needs to create windows of its own.
func (s *snapshot) seeds(q query) []string {
	priority := map[string]int{}
	for k := range q.weights {
		switch {
		case strings.HasPrefix(k, "id:"):
			priority[k] = 0
		case strings.HasPrefix(k, "class:"):
			priority[k] = 1
		}
	}
	for phrase := range q.phrases {
		rare := ""
		for word := range strings.FieldsSeq(phrase) {
			key := wordKey(word)
			if rare == "" || len(s.tokens[key]) < len(s.tokens[rare]) {
				rare = key
			}
		}
		if len(s.tokens[rare]) > 0 {
			priority[rare] = 2
		}
	}
	keys := make([]string, 0, len(priority))
	for key := range priority {
		keys = append(keys, key)
	}
	slices.SortFunc(keys, func(a, b string) int {
		if priority[a] != priority[b] {
			return priority[a] - priority[b]
		}
		if n := len(s.tokens[a]) - len(s.tokens[b]); n != 0 {
			return n
		}
		return strings.Compare(a, b)
	})
	return keys
}

// Admit a posting list as a unit. An over-budget anchor cannot consume
// the remaining space or discard candidates found by stronger evidence.
func (s *snapshot) windows(ctx context.Context, q query, allowed map[string]bool, scoped bool, limit int) (map[posting]*window, bool) {
	windows := map[posting]*window{}
	skipped := false
	for _, key := range s.seeds(q) {
		posts := s.tokens[key]
		if !scoped && len(posts) > limit {
			skipped = true
			continue
		}
		var added []posting
	scan:
		for _, p := range posts {
			if ctx.Err() != nil {
				return windows, skipped
			}
			if scoped && !allowed[s.docs[p.file].path] {
				continue
			}
			for i := max(0, p.line-2); i <= p.line; i++ {
				at := posting{p.file, i}
				if windows[at] != nil {
					continue
				}
				if len(windows) >= limit {
					for _, a := range added {
						delete(windows, a)
					}
					skipped = true
					break scan
				}
				windows[at] = &window{line: p.line}
				added = append(added, at)
			}
		}
	}
	// Collect hits only in admitted windows, including corroboration
	// from common words which were too expensive as seeds.
	if len(windows) == 0 {
		return windows, skipped
	}
	for key, weight := range q.weights {
		for _, p := range s.tokens[key] {
			if ctx.Err() != nil {
				return windows, skipped
			}
			for i := max(0, p.line-2); i <= p.line; i++ {
				w := windows[posting{p.file, i}]
				if w == nil {
					continue
				}
				if w.hits == nil {
					w.hits = map[string]bool{}
				}
				w.hits[key] = true
				if weight > w.best || weight == w.best && p.line < w.line {
					w.line = p.line
					w.best = weight
				}
			}
		}
	}
	return windows, skipped
}
