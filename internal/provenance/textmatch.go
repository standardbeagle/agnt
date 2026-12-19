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
	attribute = regexp.MustCompile(`(?i)(?:^|[[:space:]<])(id|class)[[:space:]]*=[[:space:]]*`)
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
func (d *document) indexText(ctx context.Context, text string, limit int) bool {
	i := -1
	tokens := 0
	var quote byte
	var kind string
	for line := range strings.SplitSeq(text, "\n") {
		i++
		if i%4096 == 0 && ctx.Err() != nil {
			return false
		}
		if d.bytes > limit {
			return false
		}
		seen := map[string]bool{}
		add := func(key string) bool {
			tokens++
			if tokens%4096 == 0 && ctx.Err() != nil {
				return false
			}
			if !seen[key] {
				seen[key] = true
				d.tokens = append(d.tokens, tokenLine{key, i})
				d.bytes += 128 + len(key)
			}
			return d.bytes <= limit
		}
		// Keep a quoted attribute open across line breaks. Record each
		// class on its own source line, including continuation lines.
		for rest := line; len(rest) > 0; {
			if quote == 0 {
				m := attribute.FindStringSubmatchIndex(rest)
				if m == nil {
					break
				}
				kind = strings.ToLower(rest[m[2]:m[3]])
				rest = rest[m[1]:]
				if rest == "" {
					break
				}
				if rest[0] == '"' || rest[0] == '\'' {
					quote = rest[0]
					rest = rest[1:]
				}
			}
			var value string
			if quote != 0 {
				end := strings.IndexByte(rest, quote)
				if end < 0 {
					value, rest = rest, ""
				} else {
					value, rest = rest[:end], rest[end+1:]
					quote = 0
				}
			} else {
				end := strings.IndexAny(rest, " \t\r\f>")
				if end < 0 {
					end = len(rest)
				}
				value, rest = rest[:end], rest[end:]
			}
			for v := range strings.FieldsSeq(value) {
				if !add(kind + ":" + v) {
					return false
				}
			}
		}
		// Bound temporary allocations even for minified single-line markup.
		for rest := line; len(rest) > 0; {
			loc := letters.FindStringIndex(rest)
			if loc == nil {
				break
			}
			if !add(wordKey(strings.ToLower(rest[loc[0]:loc[1]]))) {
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
	st, err := r.stat(ctx, d.path, Template)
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
			for i := 0; i+3 <= len(parts); i++ {
				q.phrases[strings.Join(parts[i:i+3], " ")] = true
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

// A phrase is one signal. Choose the matching trigram that leaves the
// most independent words outside it, even when adjacent trigrams overlap.
func (q query) phraseEvidence(w *window, lines []string) (bool, int) {
	if len(q.phrases) == 0 {
		return false, 0
	}
	text := " " + strings.Join(words(strings.Join(lines, " ")), " ") + " "
	best := 4
	for phrase := range q.phrases {
		if !strings.Contains(text, " "+phrase+" ") {
			continue
		}
		covered := 0
		seen := map[string]bool{}
		for word := range strings.FieldsSeq(phrase) {
			if !seen[word] && w.hits["word:"+word] {
				covered++
				seen[word] = true
			}
		}
		best = min(best, covered)
	}
	if best == 4 {
		return false, 0
	}
	return true, best
}

func (q query) score(w *window, lines []string) rank {
	phrase, covered := q.phraseEvidence(w, lines)
	score, classes := 0, 0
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
	if !id && classes < 2 && !(phrase && len(w.hits) > covered) {
		return rank{}
	}
	if phrase {
		score += max(0, 2-covered)
	}
	return rank{score, q.tag != nil && q.tag.MatchString(strings.Join(lines, " "))}
}

// TextMatch ranks only windows reached via postings. Equal best windows
// in one file merge when they overlap. Tag is only a tiebreaker.
func (l ProjectLayout) TextMatch(t Tokens, scope []string) Claim {
	const method = "text-match"
	q := prepare(t)
	if t.ID == "" && q.classes < 2 && len(q.phrases) == 0 {
		c := miss(method, "too little distinctive text or classes to search")
		c.Search = &Search{Complete: true, Total: new(int)}
		return c
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return l.index(ctx, Template).match(ctx, q, scope)
}
func (s *snapshot) match(ctx context.Context, q query, scope []string) Claim {
	return s.matchLimit(ctx, q, scope, 100000)
}
func (s *snapshot) matchLimit(ctx context.Context, q query, scope []string, limit int) Claim {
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
	if search.Total != nil && search.Searched < *search.Total && search.Complete {
		search.stop("requested template unavailable")
	}
	windows, skipped := s.windows(ctx, q, allowed, scope != nil, limit)
	evaluated := map[int]bool{}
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
				if lines == nil {
					search.Searched--
					search.readFailure()
				}
				loaded[p.file] = lines
			}
			if lines == nil {
				continue
			}
		}
		if lines != nil {
			lines = lines[p.line:min(len(lines), p.line+3)]
		}
		r := q.score(w, lines)
		evaluated[p.file] = true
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
	// Completed posting lookups also rule out files with no matching anchor.
	if skipped || ctx.Err() != nil {
		search.Searched = len(evaluated)
	}
	if skipped {
		search.stop("window cap skipped a common anchor")
	}
	if ctx.Err() != nil {
		search.stop("timed out after 5 s")
	}
	if !search.Complete {
		return partialClaim(method, items, search)
	}
	c := choices(method, "text match in template files; likely; confirm before editing", items)
	if len(items) == 0 {
		c.Reason = "no qualifying three-line text match in eligible templates"
	}
	c.Search = &search
	return c
}
