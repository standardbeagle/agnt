package uiinventory

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// platformFont: names in a "use the system's own font" stack. Their absence
// on another operating system is what such a stack is for, not a fallback.
func platformFont(name string) bool {
	switch strings.ToLower(name) {
	case "-apple-system", "blinkmacsystemfont", "segoe ui", "segoe ui emoji", "segoe ui symbol", "segoe ui variable", "sf pro", "sf pro text",
		"sf pro display", "sf mono", "sfmono-regular", "helvetica neue", "apple color emoji", "noto color emoji", "menlo", "monaco",
		"consolas", "cascadia code", "cascadia mono", "lucida console", "lucida grande", "roboto", "ubuntu", "cantarell", "oxygen":
		return true
	}
	return false
}

func hashID(prefix string, parts ...string) string {
	h := sha256.New()
	for _, p := range parts {
		fmt.Fprintf(h, "%d:%s", len(p), p)
	}
	return prefix + "-" + hex.EncodeToString(h.Sum(nil))[:10]
}

func bucket(width int) int { return width / 100 * 100 }

// tally counts instances without letting a re-capture of the same page inflate
// them: the most seen at once per page template and width bucket.
type tally struct {
	seen  map[string]map[int]int            // template → width bucket → max n
	comps map[string]map[string]map[int]int // component → template → bucket → max n
}

func newTally() *tally {
	return &tally{seen: map[string]map[int]int{}, comps: map[string]map[string]map[int]int{}}
}

func put(m map[string]map[int]int, page string, width, n int) {
	if m[page] == nil {
		m[page] = map[int]int{}
	}
	if b := bucket(width); n > m[page][b] {
		m[page][b] = n
	}
}

func (t *tally) add(page string, width, n int, comps map[string]int) {
	put(t.seen, page, width, n)
	known := 0
	for name, k := range comps {
		known += k
		t.comp(name, page, width, k)
	}
	if known < n {
		t.comp("", page, width, n-known)
	}
}

func (t *tally) comp(name, page string, width, n int) {
	if t.comps[name] == nil {
		t.comps[name] = map[string]map[int]int{}
	}
	put(t.comps[name], page, width, n)
}

func total(m map[string]map[int]int) int {
	sum := 0
	for _, widths := range m {
		best := 0
		for _, n := range widths {
			best = max(best, n)
		}
		sum += best
	}
	return sum
}

func (t *tally) uses() []Use {
	out := []Use{}
	for _, page := range slices.Sorted(maps.Keys(t.seen)) {
		out = append(out, Use{Page: page, N: total(map[string]map[int]int{page: t.seen[page]}), Widths: slices.Sorted(maps.Keys(t.seen[page]))})
	}
	return out
}

func (t *tally) owners(sources map[string]string) []Owner {
	out := []Owner{}
	for name, m := range t.comps {
		out = append(out, Owner{Name: name, Source: sources[name], N: total(m), Pages: slices.Sorted(maps.Keys(m))})
	}
	sort.Slice(out, func(i, j int) bool {
		if (out[i].Name == "") != (out[j].Name == "") {
			return out[j].Name == ""
		}
		if out[i].N != out[j].N {
			return out[i].N > out[j].N
		}
		return out[i].Name < out[j].Name
	})
	return out
}

type variantAcc struct {
	v       Variant
	t       *tally
	sources map[string]string
	seen    map[string]bool
}

type fontAcc struct {
	f    Font
	t    *tally
	seen map[string]bool
}

type tokenAcc struct {
	k Token
	t *tally
}

func styleKey(s map[string]string) string {
	b, _ := json.Marshal(s) // map keys are sorted
	return string(b)
}

// Analyze groups a recording's captures into an inventory.
func Analyze(rec *proxy.InventoryRecording) (*Inventory, error) {
	inv := &Inventory{Version: Version, Name: rec.Name, Origin: rec.Origin, Start: rec.Start, End: rec.End}
	var caps []*wireCapture
	refusedCaps, refusedParts := 0, 0
	for _, raw := range rec.Captures {
		c, d, err := decode(raw)
		refusedParts += d
		if err != nil {
			refusedCaps++
			continue
		}
		caps = append(caps, c)
	}
	if len(caps) == 0 {
		if refusedCaps > 0 {
			return nil, fmt.Errorf("%w: %d measurement(s) refused", proxy.ErrInventoryUnreadable, refusedCaps)
		}
		return nil, fmt.Errorf("nothing was measured: open a page of your app through the proxy while the inventory records")
	}
	inv.Captures = len(caps)
	captured := inv.pages(caps)
	lostComponents := capComponents(captured)

	// A control caught hovered or focused whose style is also the resting one
	// of another instance simply has no such style: count it as resting.
	resting := map[string]bool{}
	for _, c := range caps {
		for _, it := range c.Items {
			if it.State == "" {
				resting[it.Kind+"|"+it.Sub+"|"+styleKey(it.Style)] = true
			}
		}
	}

	vs, fs, ts := map[string]*variantAcc{}, map[string]*fontAcc{}, map[string]*tokenAcc{}
	lostVariants, lostTokens := 0, 0
	for _, c := range captured {
		// Two entries of one capture can fold into one (a hovered button whose
		// style is the resting one), so a capture is summed before it is tallied.
		type sum struct {
			n     int
			comps map[string]int
		}
		sums := map[string]*sum{}
		for i := range c.Items {
			it := &c.Items[i]
			state, sk := it.State, styleKey(it.Style)
			if state != "" && state != "disabled" && resting[it.Kind+"|"+it.Sub+"|"+sk] {
				state = ""
			}
			id := hashID(it.Kind, it.Sub, state, sk)
			a := vs[id]
			if a == nil {
				if len(vs) >= maxVariants {
					lostVariants++
					continue
				}
				a = &variantAcc{v: Variant{ID: id, Kind: it.Kind, Sub: it.Sub, State: state, Style: it.Style}, t: newTally(), sources: map[string]string{}, seen: map[string]bool{}}
				vs[id] = a
			}
			a.merge(c, it)
			s := sums[id]
			if s == nil {
				s = &sum{comps: map[string]int{}}
				sums[id] = s
			}
			s.n += it.N
			for name, n := range it.Comps {
				s.comps[name] += n
			}
		}
		for id, s := range sums {
			vs[id].t.add(c.template, c.Width, s.n, s.comps)
		}
		for i := range c.Fonts {
			f := &c.Fonts[i]
			id := hashID("font", f.Family, f.How, f.Declared, f.Size, f.Weight, f.LH, f.Style)
			a := fs[id]
			if a == nil {
				if len(fs) >= maxVariants {
					lostVariants++
					continue
				}
				a = &fontAcc{f: Font{ID: id, Family: f.Family, How: f.How, Declared: f.Declared, Missing: f.Missing, Size: f.Size, Weight: f.Weight, LineHeight: f.LH, Style: f.Style}, t: newTally(), seen: map[string]bool{}}
				fs[id] = a
			}
			a.t.add(c.template, c.Width, f.N, f.Comps)
			for _, sel := range f.Sel {
				if k := c.template + "|" + sel; !a.seen[k] && len(a.f.Samples) < maxSamples {
					a.seen[k] = true
					a.f.Samples = append(a.f.Samples, Sample{ID: fmt.Sprintf("%s.%d", id, len(a.f.Samples)), Page: c.template, Path: c.example, Selector: sel, Width: c.Width})
				}
			}
		}
		for i := range c.Tokens {
			k := &c.Tokens[i]
			id := hashID(k.Role, k.Value)
			a := ts[id]
			if a == nil {
				if len(ts) >= maxTokens {
					lostTokens++
					continue
				}
				a = &tokenAcc{k: Token{ID: id, Role: k.Role, Value: k.Value, Sample: Sample{ID: id + ".0", Page: c.template, Path: c.example, Selector: k.Sel, Width: c.Width}}, t: newTally()}
				ts[id] = a
			}
			a.t.add(c.template, c.Width, k.N, k.Comps)
		}
	}

	inv.finishVariants(vs)
	for _, a := range fs {
		a.f.Pages, a.f.Components, a.f.Count = a.t.uses(), a.t.owners(nil), total(a.t.seen)
		inv.Fonts = append(inv.Fonts, a.f)
	}
	sort.Slice(inv.Fonts, func(i, j int) bool {
		a, b := &inv.Fonts[i], &inv.Fonts[j]
		if a.Family != b.Family {
			return a.Family < b.Family
		}
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		return a.ID < b.ID
	})
	for _, a := range ts {
		a.k.Pages, a.k.Components, a.k.Count = a.t.uses(), a.t.owners(nil), total(a.t.seen)
		inv.Tokens = append(inv.Tokens, a.k)
	}
	sort.Slice(inv.Tokens, func(i, j int) bool {
		a, b := &inv.Tokens[i], &inv.Tokens[j]
		if a.Role != b.Role {
			return slices.Index(TokenRoles, a.Role) < slices.Index(TokenRoles, b.Role)
		}
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		return a.Value < b.Value
	})

	var lostPairs int
	inv.Near, lostPairs = nearPairs(inv.Variants)
	inv.limits(rec, refusedCaps, refusedParts, lostVariants, lostTokens, lostPairs, lostComponents, len(caps)-len(captured))
	inv.Findings = findings(inv)
	return inv, nil
}

// capComponents keeps the most used component names and folds the rest into
// OtherComponents: each name becomes a file of the catalogue. It returns how
// many were folded.
func capComponents(caps []*wireCapture) int {
	used := map[string]int{}
	var all []map[string]int
	for _, c := range caps {
		for i := range c.Items {
			all = append(all, c.Items[i].Comps)
		}
		for i := range c.Fonts {
			all = append(all, c.Fonts[i].Comps)
		}
		for i := range c.Tokens {
			all = append(all, c.Tokens[i].Comps)
		}
	}
	for _, comps := range all {
		for name, n := range comps {
			used[name] += n
		}
	}
	delete(used, OtherComponents)
	names := slices.SortedFunc(maps.Keys(used), func(a, b string) int {
		return cmp.Or(cmp.Compare(used[b], used[a]), cmp.Compare(a, b))
	})
	if len(names) <= maxComponents {
		return 0
	}
	for _, name := range names[:maxComponents] {
		delete(used, name)
	}
	for _, comps := range all {
		for name, n := range comps {
			if _, lost := used[name]; lost {
				delete(comps, name)
				comps[OtherComponents] += n
			}
		}
	}
	return len(used)
}

// pages builds the page list and returns the captures on pages that fit it.
func (inv *Inventory) pages(caps []*wireCapture) []*wireCapture {
	byTpl := map[string]*Page{}
	widths := map[string]map[int]bool{}
	var kept []*wireCapture
	for _, c := range caps {
		p := byTpl[c.template]
		if p == nil {
			if len(byTpl) >= maxPages {
				continue
			}
			p = &Page{ID: hashID("page", c.template), Template: c.template, Missed: map[string]int{}}
			byTpl[c.template], widths[c.template] = p, map[int]bool{}
		}
		kept = append(kept, c)
		if p.Path == "" {
			p.Path = c.example
		}
		p.Captures++
		p.Elements = max(p.Elements, c.Elements)
		p.CostMs, p.SliceMs, p.Slices = max(p.CostMs, c.Ms), max(p.SliceMs, c.Longest), max(p.Slices, c.Slices)
		widths[c.template][c.Width] = true
		for k, n := range c.Missed {
			p.Missed[k] = max(p.Missed[k], n)
		}
	}
	for _, tpl := range slices.Sorted(maps.Keys(byTpl)) {
		p := byTpl[tpl]
		p.Widths = slices.Sorted(maps.Keys(widths[tpl]))
		inv.Pages = append(inv.Pages, *p)
	}
	return kept
}

func (a *variantAcc) merge(c *wireCapture, it *wireItem) {
	for _, s := range it.Samples {
		if s.Comp != "" && s.Src != "" {
			a.sources[s.Comp] = s.Src
		}
		k := c.template + "|" + s.Sel + "|" + strconv.Itoa(bucket(c.Width))
		if a.seen[k] {
			continue
		}
		a.seen[k] = true
		if len(a.v.Samples) >= maxSamples {
			a.v.SamplesDropped++
			continue
		}
		a.v.Samples = append(a.v.Samples, Sample{ID: fmt.Sprintf("%s.%d", a.v.ID, len(a.v.Samples)), Page: c.template, Path: c.example,
			Selector: s.Sel, Component: s.Comp, Source: s.Src, Label: s.Label, Width: c.Width})
	}
	if a.v.Picture == nil {
		a.v.Picture = it.Tree
	}
	for state, props := range it.Declared {
		if a.v.Declared == nil {
			a.v.Declared = map[string]map[string]string{}
		}
		if a.v.Declared[state] == nil {
			a.v.Declared[state] = map[string]string{}
		}
		maps.Copy(a.v.Declared[state], props)
	}
}

func (inv *Inventory) finishVariants(vs map[string]*variantAcc) {
	for _, a := range vs {
		a.v.Pages, a.v.Components, a.v.Count = a.t.uses(), a.t.owners(a.sources), total(a.t.seen)
		inv.Variants = append(inv.Variants, a.v)
	}
	sort.Slice(inv.Variants, func(i, j int) bool {
		a, b := &inv.Variants[i], &inv.Variants[j]
		if a.Kind != b.Kind {
			return slices.Index(Kinds, a.Kind) < slices.Index(Kinds, b.Kind)
		}
		if (a.State == "") != (b.State == "") {
			return a.State == ""
		}
		if a.Sub != b.Sub {
			return a.Sub < b.Sub
		}
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		return a.ID < b.ID
	})
	n := map[string]int{}
	for i := range inv.Variants {
		v := &inv.Variants[i]
		n[v.Kind]++
		v.Name = title(v.Kind) + " " + strconv.Itoa(n[v.Kind])
	}
}

func title(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func plural(n int, one string) string {
	if n == 1 {
		return "1 " + one
	}
	if stem, ok := strings.CutSuffix(one, "y"); ok {
		return strconv.Itoa(n) + " " + stem + "ies"
	}
	return strconv.Itoa(n) + " " + one + "s"
}

func (inv *Inventory) limits(rec *proxy.InventoryRecording, refusedCaps, refusedParts, lostVariants, lostTokens, lostPairs, lostComponents, lostPages int) {
	add := func(n int, text string) {
		if n > 0 {
			inv.Limits = append(inv.Limits, strconv.Itoa(n)+" "+text)
		}
	}
	add(rec.Dropped, "measurement(s) dropped: the recording was full")
	add(rec.TooLarge, "measurement(s) dropped: the page's measurement was over 256 KB")
	add(rec.Skipped, "later state(s) not measured: a page view is measured at most 10 times")
	add(refusedCaps, "measurement(s) could not be read")
	add(refusedParts, "value(s) refused as not plain CSS, or over a per-page limit")
	add(lostPages, fmt.Sprintf("measurement(s) left out: over %d pages", maxPages))
	add(lostVariants, fmt.Sprintf("style(s) left out: over %d in one inventory", maxVariants))
	add(lostTokens, fmt.Sprintf("value(s) left out: over %d in one inventory", maxTokens))
	add(lostComponents, fmt.Sprintf("component(s) listed as others: over %d in one inventory", maxComponents))
	add(lostPairs, fmt.Sprintf("more near-duplicate pair(s) not listed: over %d", maxNearPairs))
	for _, p := range inv.Pages {
		for _, k := range slices.Sorted(maps.Keys(p.Missed)) {
			if t := missedText[k]; t != "" {
				add(p.Missed[k], t+" on "+p.Template)
			}
		}
	}
	unknown := 0
	for _, v := range inv.Variants {
		for _, o := range v.Components {
			if o.Name == "" {
				unknown += o.N
			}
		}
	}
	add(unknown, "element(s) have an unknown component: the framework does not expose a readable name")
	for i := range inv.Fonts {
		if inv.Fonts[i].How == "unknown" {
			inv.Limits = append(inv.Limits, "some rendered fonts are unknown: the font was still loading, or this browser gave no canvas to measure with")
			break
		}
	}
}

// missedText says what a page's missed count means.
var missedText = map[string]string{
	"elements":    "element(s) not measured (over 5000)",
	"variants":    "style(s) not kept (over 400, or over the size of one measurement)",
	"tokens":      "colour or size value(s) not kept (over 400)",
	"frames":      "cross-origin frame(s) agnt cannot see into",
	"canvases":    "canvas(es), whose drawing has no elements to measure",
	"sheets":      "stylesheet(s) from another origin, so their hover and focus rules are unread",
	"animating":   "element(s) skipped while moving",
	"state_rules": "hover or focus rule(s) not checked (over 400, or in a stylesheet of over 20000 rules)",
	"trimmed":     "style(s) kept with fewer examples or no picture, to fit one measurement",
}

// Variant returns the variant with id, nil when there is none.
func (inv *Inventory) Variant(id string) *Variant {
	for i := range inv.Variants {
		if inv.Variants[i].ID == id {
			return &inv.Variants[i]
		}
	}
	return nil
}

// Resting returns the variants of kind in their resting state.
func (inv *Inventory) Resting(kind string) []*Variant {
	var out []*Variant
	for i := range inv.Variants {
		if v := &inv.Variants[i]; v.Kind == kind && v.State == "" {
			out = append(out, v)
		}
	}
	return out
}

// Families lists the rendered font families, most used first.
func (inv *Inventory) Families() []string {
	n := map[string]int{}
	for i := range inv.Fonts {
		n[inv.Fonts[i].Family] += inv.Fonts[i].Count
	}
	out := slices.Collect(maps.Keys(n))
	sort.Slice(out, func(i, j int) bool {
		if n[out[i]] != n[out[j]] {
			return n[out[i]] > n[out[j]]
		}
		return out[i] < out[j]
	})
	return out
}

// TokensOf returns the tokens in a role.
func (inv *Inventory) TokensOf(role string) []*Token {
	var out []*Token
	for i := range inv.Tokens {
		if inv.Tokens[i].Role == role {
			out = append(out, &inv.Tokens[i])
		}
	}
	return out
}

// Colors lists the distinct colour values across roles.
func (inv *Inventory) Colors() []string {
	seen := map[string]bool{}
	for i := range inv.Tokens {
		if slices.Contains(ColorRoles, inv.Tokens[i].Role) {
			seen[inv.Tokens[i].Value] = true
		}
	}
	return slices.Sorted(maps.Keys(seen))
}

// FindSample resolves a sample id anywhere in the inventory.
func (inv *Inventory) FindSample(id string) (Sample, bool) {
	for i := range inv.Variants {
		for _, s := range inv.Variants[i].Samples {
			if s.ID == id {
				return s, true
			}
		}
	}
	for i := range inv.Fonts {
		for _, s := range inv.Fonts[i].Samples {
			if s.ID == id {
				return s, true
			}
		}
	}
	for i := range inv.Tokens {
		if inv.Tokens[i].Sample.ID == id {
			return inv.Tokens[i].Sample, true
		}
	}
	return Sample{}, false
}
