package provenance

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

type Tokens struct {
	ID      string   `json:"id"`
	Classes []string `json:"classes"`
	Phrases []string `json:"phrases"`
	Words   []string `json:"words"`
	Tag     string   `json:"tag"`
}

var (
	attribute = regexp.MustCompile(`(?i)(?:^|[[:space:]<])(id|class)[[:space:]]*=[[:space:]]*(?:"([^"]*)"|'([^']*)'|([^[:space:]>]+))`)
	letters   = regexp.MustCompile(`[\pL]+`)
)

func words(s string) []string { return letters.FindAllString(strings.ToLower(s), -1) }
func wordKey(w string) string {
	// Short words can anchor phrases, but never score as single words.
	if utf8.RuneCountInString(w) < 6 {
		return "anchor:" + w
	}
	return "word:" + w
}
func (d *document) indexText(text string, limit int) bool {
	i := -1
	for line := range strings.SplitSeq(text, "\n") {
		i++
		if d.bytes > limit {
			return false
		}
		seen := map[string]bool{}
		add := func(key string) {
			if !seen[key] {
				seen[key] = true
				d.tokens = append(d.tokens, tokenLine{key, i})
				d.bytes += 128 + len(key)
			}
		}
		for rest := line; len(rest) > 0; {
			m := attribute.FindStringSubmatchIndex(rest)
			if m == nil {
				break
			}
			kind := strings.ToLower(rest[m[2]:m[3]])
			for j := 4; j < len(m); j += 2 {
				if m[j] < 0 {
					continue
				}
				for value := range strings.FieldsSeq(rest[m[j]:m[j+1]]) {
					add(kind + ":" + value)
					if d.bytes > limit {
						return false
					}
				}
			}
			rest = rest[m[1]:]
		}
		// Bound temporary allocations even for minified single-line markup.
		for rest := line; len(rest) > 0; {
			loc := letters.FindStringIndex(rest)
			if loc == nil {
				break
			}
			add(wordKey(strings.ToLower(rest[loc[0]:loc[1]])))
			if d.bytes > limit {
				return false
			}
			rest = rest[loc[1]:]
		}
		if d.bytes > limit {
			return false
		}
	}
	cache := len(text) + 16*(i+1)
	if cache+d.bytes <= limit {
		d.lines = strings.Split(text, "\n")
		d.bytes += cache
	}
	return true
}

// A cache miss must not combine old postings with newly edited text.
func (d *document) reload(ctx context.Context, r Reader) []string {
	b, err := r.read(ctx, d.path, Template, d.size)
	if err != nil || len(b) != d.size {
		return nil
	}
	st, err := r.Stat(d.path, Template)
	if err != nil || !st.ModTime().Equal(d.mtime) {
		return nil
	}
	return strings.Split(string(b), "\n")
}

type query struct {
	weights map[string]int
	phrases map[string]bool
	tag     *regexp.Regexp
	classes int
}

func prepare(t Tokens) query {
	q := query{weights: map[string]int{}, phrases: map[string]bool{}}
	if t.ID != "" {
		q.weights["id:"+t.ID] = 3
	}
	for _, c := range t.Classes {
		if c != "" {
			q.weights["class:"+c] = 1
		}
	}
	q.classes = len(q.weights)
	if t.ID != "" {
		q.classes--
	}
	for _, w := range t.Words {
		if parts := words(w); len(parts) == 1 && utf8.RuneCountInString(parts[0]) >= 6 {
			q.weights[wordKey(parts[0])] = 1
		}
	}
	for _, p := range t.Phrases {
		if parts := words(p); len(parts) >= 3 {
			q.phrases[strings.Join(parts, " ")] = true
			// A phrase can qualify alongside another phrase. Use its first
			// word to seed windows without scoring that anchor as evidence.
			k := wordKey(parts[0])
			if _, ok := q.weights[k]; !ok {
				q.weights[k] = 0
			}
		}
	}
	if t.Tag != "" && len(t.Tag) <= 128 {
		q.tag = regexp.MustCompile("(?i)<" + regexp.QuoteMeta(t.Tag) + `(?:[\s/>]|$)`)
	}
	return q
}

type window struct {
	hits       map[string]bool
	line, best int
}
type rank struct {
	score int
	tag   bool
}

func (r rank) better(b rank) bool { return r.score > b.score || r.score == b.score && r.tag && !b.tag }
func (q query) score(w *window, lines []string) rank {
	score, classes, phrases := 0, 0, 0
	id := false
	for k := range w.hits {
		score += q.weights[k]
		if strings.HasPrefix(k, "class:") {
			classes++
		}
		if strings.HasPrefix(k, "id:") {
			id = true
		}
	}
	if len(q.phrases) > 0 {
		text := " " + strings.Join(words(strings.Join(lines, " ")), " ") + " "
		for p := range q.phrases {
			if strings.Contains(text, " "+p+" ") {
				score += 2
				phrases++
			}
		}
	}
	if !id && classes < 2 && !(phrases > 0 && len(w.hits)+phrases >= 2) {
		return rank{}
	}
	return rank{score, q.tag != nil && q.tag.MatchString(strings.Join(lines, " "))}
}

// TextMatch ranks only windows reached via postings. Equal best windows
// in one file merge when they overlap. Tag is only a tiebreaker.
func (l ProjectLayout) TextMatch(t Tokens, scope []string) Claim {
	const method = "text-match"
	q := prepare(t)
	if t.ID == "" && q.classes < 2 && len(q.phrases) == 0 {
		return miss(method, "too little distinctive text or classes to search")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return l.index(ctx, Template).match(ctx, q, scope)
}
func (s *snapshot) match(ctx context.Context, q query, scope []string) Claim {
	const method = "text-match"
	search := s.search
	allowed := map[string]bool{}
	if scope != nil {
		for _, name := range scope {
			if valid(name) {
				allowed[name] = true
			}
		}
		search.Searched = 0
		for _, doc := range s.docs {
			if allowed[doc.path] {
				search.Searched++
			}
		}
		if search.Total != nil {
			search.Total = new(len(allowed))
		}
	}
	windows := map[posting]*window{}
	for k, weight := range q.weights {
		for _, p := range s.tokens[k] {
			if ctx.Err() != nil || len(windows) > 100000 {
				search.Complete = false
				return partialClaim(method, nil, search, "template text")
			}
			if scope != nil && !allowed[s.docs[p.file].path] {
				continue
			}
			for i := max(0, p.line-2); i <= p.line; i++ {
				key := posting{p.file, i}
				w := windows[key]
				if w == nil {
					w = &window{hits: map[string]bool{}, line: p.line}
					windows[key] = w
				}
				if weight > 0 {
					w.hits[k] = true
				}
				if weight > w.best || weight == w.best && p.line < w.line {
					w.line = p.line
					w.best = weight
				}
			}
		}
	}
	if search.Total != nil && search.Searched < *search.Total {
		search.Complete = false
	}
	var best rank
	loaded := map[int][]string{}
	var hits []posting
	for p, w := range windows {
		if ctx.Err() != nil {
			search.Complete = false
			break
		}
		doc := s.docs[p.file]
		lines := doc.lines
		if lines == nil && (q.tag != nil || len(q.phrases) > 0) {
			var ok bool
			if lines, ok = loaded[p.file]; !ok {
				lines = doc.reload(ctx, s.reader)
				loaded[p.file] = lines
			}
			if lines == nil {
				search.Complete = false
				continue
			}
		}
		if lines != nil {
			lines = lines[p.line:min(len(lines), p.line+3)]
		}
		r := q.score(w, lines)
		if r.score == 0 {
			continue
		}
		if r.better(best) {
			best = r
			hits = nil
		}
		if r == best {
			hits = append(hits, p)
		}
	}
	slices.SortFunc(hits, func(a, b posting) int {
		if a.file != b.file {
			return a.file - b.file
		}
		return a.line - b.line
	})
	var items []Candidate
	last := posting{-1, 0}
	for _, p := range hits {
		if p.file != last.file || p.line > last.line+2 {
			items = append(items, Candidate{s.docs[p.file].path, windows[p].line + 1, best.score})
		}
		last = p
	}
	if !search.Complete {
		return partialClaim(method, items, search, "template text")
	}
	c := choices(method, "text match in template files; likely; confirm before editing", items)
	if len(items) == 0 {
		c.Reason = "no qualifying three-line text match in eligible templates"
	}
	c.Search = &search
	return c
}
