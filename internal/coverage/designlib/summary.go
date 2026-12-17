package designlib

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Example points at one element using a value: the route it was seen on,
// the path visited, and a selector there.
type Example struct {
	Route string `json:"route"`
	Path  string `json:"path"`
	Sel   string `json:"sel"`
}

// Token is one value across the library.
type Token struct {
	Value    string         `json:"value"`
	Name     string         `json:"name"`          // the token's name in the exported system
	Var      string         `json:"var,omitempty"` // the site's own custom property holding it
	Roles    map[string]int `json:"roles,omitempty"`
	Uses     int            `json:"uses"`
	Pages    int            `json:"pages"`
	Routes   []string       `json:"routes"` // up to 8
	Examples []Example      `json:"examples,omitempty"`
	Outlier  bool           `json:"outlier,omitempty"`
}

// TextStyle is a font family, size, line height and weight used together.
type TextStyle struct {
	Name       string   `json:"name"`
	Family     string   `json:"family"`
	Size       string   `json:"size"`
	LineHeight string   `json:"line_height"`
	Weight     string   `json:"weight"`
	Uses       int      `json:"uses"`
	Pages      int      `json:"pages"`
	Routes     []string `json:"routes"`
}

// Variant is one look of a component.
type Variant struct {
	FP       string   `json:"fp"`
	Name     string   `json:"name"`
	Style    Style    `json:"style"`
	Uses     int      `json:"uses"`
	Pages    int      `json:"pages"`
	Routes   []string `json:"routes"`
	Example  Example  `json:"example"`
	Shot     bool     `json:"shot"`
	Contrast float64  `json:"contrast,omitempty"` // text on background, when both are opaque
	Height   int      `json:"height,omitempty"`
}

// Component is a family of variants sharing one structure.
type Component struct {
	Family   string    `json:"family"`
	Name     string    `json:"name"`
	Kind     string    `json:"kind"`
	Uses     int       `json:"uses"`
	Pages    int       `json:"pages"`
	Variants []Variant `json:"variants"`
}

// Outlier is a value that is almost, but not quite, a system value: the
// drift a design library exists to catch.
type Outlier struct {
	Kind        string    `json:"kind"`         // color, spacing, radius, font_size, font_family, variant
	FP          string    `json:"fp,omitempty"` // for a variant: its fingerprint (summary section components)
	Value       string    `json:"value"`        // the off-system value (for a variant: its name)
	Nearest     string    `json:"nearest"`
	NearestName string    `json:"nearest_name,omitempty"`
	Uses        int       `json:"uses"`
	NearestUses int       `json:"nearest_uses"`
	NearestVar  string    `json:"nearest_var,omitempty"` // the site's custom property holding the nearest value
	Fix         string    `json:"fix"`                   // what to write instead, for the AI assistant
	Why         string    `json:"why"`
	Routes      []string  `json:"routes"`
	Examples    []Example `json:"examples,omitempty"`
}

// RouteInfo is one page in the library.
type RouteInfo struct {
	Route      string    `json:"route"`
	Path       string    `json:"path"`
	Title      string    `json:"title"`
	VisitedAt  time.Time `json:"visited_at"`
	Components int       `json:"components"`
	Truncated  []string  `json:"truncated,omitempty"`
	Settle     string    `json:"settle,omitempty"`
	// Notes say what of this page was not read: "read 15000 of 23410
	// elements", "still changing after 5 s".
	Notes []string `json:"notes,omitempty"`
}

// Scale describes a spacing grid the site mostly keeps to.
type Scale struct {
	Base   int     `json:"base"`    // 4 or 8, or 0 when none holds
	OnGrid float64 `json:"on_grid"` // share of spacing uses on it
}

// Summary is the library across pages.
type Summary struct {
	GeneratedAt time.Time `json:"generated_at"`
	// Complete is true only when the last crawl finished with nothing left
	// out: every route it found was read, in full. Otherwise Gaps says what
	// is missing, and every count below is a count of what was read.
	Complete    bool        `json:"complete"`
	Gaps        []string    `json:"gaps,omitempty"`
	Pages       int         `json:"pages"`
	Routes      []RouteInfo `json:"routes"`
	Colors      []Token     `json:"colors"`
	Families    []Token     `json:"font_families"`
	TextStyles  []TextStyle `json:"text_styles"`
	FontSizes   []Token     `json:"font_sizes"`
	FontWeights []Token     `json:"font_weights"`
	Spacing     []Token     `json:"spacing"`
	SpacingGrid Scale       `json:"spacing_grid"`
	Radii       []Token     `json:"radii"`
	Shadows     []Token     `json:"shadows"`
	Components  []Component `json:"components"`
	Outliers    []Outlier   `json:"outliers"`
	Vars        int         `json:"vars"`
	Crawl       *Crawl      `json:"crawl,omitempty"`
}

const maxRoutesListed = 8
const maxExamplesKept = 4

type acc struct {
	value    string
	uses     int
	roles    map[string]int
	routes   map[string]bool
	examples []Example
}

func (a *acc) add(p Page, use TokenUse, role string) {
	a.uses += use.N
	if role != "" {
		if a.roles == nil {
			a.roles = map[string]int{}
		}
		a.roles[role] += use.N
	}
	a.routes[p.Route] = true
	for _, sel := range use.Ex {
		if len(a.examples) < maxExamplesKept {
			a.examples = append(a.examples, Example{Route: p.Route, Path: p.Path, Sel: sel})
		}
	}
}

func sortedRoutes(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for r := range m {
		out = append(out, r)
	}
	sort.Strings(out)
	if len(out) > maxRoutesListed {
		out = out[:maxRoutesListed]
	}
	return out
}

func collect(pages []Page, kinds map[string]string) map[string]*acc {
	out := map[string]*acc{}
	for _, p := range pages {
		for kind, role := range kinds {
			for v, use := range p.Obs.Tokens[kind] {
				a := out[v]
				if a == nil {
					a = &acc{value: v, routes: map[string]bool{}}
					out[v] = a
				}
				a.add(p, use, role)
			}
		}
	}
	return out
}

func toTokens(m map[string]*acc) []Token {
	out := make([]Token, 0, len(m))
	for _, a := range m {
		out = append(out, Token{Value: a.value, Roles: a.roles, Uses: a.uses, Pages: len(a.routes),
			Routes: sortedRoutes(a.routes), Examples: a.examples})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Uses != out[j].Uses {
			return out[i].Uses > out[j].Uses
		}
		return out[i].Value < out[j].Value
	})
	return out
}

// Summarize aggregates pages into the library. shots says which variants
// have a screenshot.
func Summarize(pages []Page, shots map[string]bool) *Summary {
	sort.Slice(pages, func(i, j int) bool { return pages[i].Route < pages[j].Route })
	s := &Summary{GeneratedAt: time.Now().UTC(), Pages: len(pages)}
	vars := map[string][]string{} // resolved value -> var names holding it, sorted
	for _, p := range pages {
		comps := 0
		for range p.Obs.Components {
			comps++
		}
		ri := RouteInfo{Route: p.Route, Path: p.Path, Title: p.Obs.Title, VisitedAt: p.VisitedAt,
			Components: comps, Truncated: p.Obs.Truncated, Settle: p.Obs.Settle, Notes: pageNotes(p.Obs)}
		for _, n := range ri.Notes {
			s.Gaps = append(s.Gaps, p.Path+": "+n)
		}
		s.Routes = append(s.Routes, ri)
		names := make([]string, 0, len(p.Obs.Vars))
		for k := range p.Obs.Vars {
			names = append(names, k)
		}
		sort.Strings(names)
		for _, k := range names {
			v := strings.ToLower(normalizeVarValue(p.Obs.Vars[k]))
			if v != "" && !slicesContains(vars[v], k) {
				vars[v] = append(vars[v], k)
			}
		}
	}
	s.Vars = len(vars)

	s.Colors = toTokens(collect(pages, map[string]string{"color_text": "text", "color_background": "background", "color_border": "border"}))
	s.Families = toTokens(collect(pages, map[string]string{"font_family": ""}))
	s.FontSizes = toTokens(collect(pages, map[string]string{"font_size": ""}))
	s.FontWeights = toTokens(collect(pages, map[string]string{"font_weight": ""}))
	s.Spacing = toTokens(collect(pages, map[string]string{"spacing": ""}))
	s.Radii = toTokens(collect(pages, map[string]string{"radius": ""}))
	s.Shadows = toTokens(collect(pages, map[string]string{"shadow": ""}))
	s.TextStyles = textStyles(pages)
	s.Components = components(pages, shots)

	// A colour is named by any property holding it; a length only by a
	// property whose name says what kind of length it is, so --radius-md
	// (12px) never names 12px of padding.
	for i := range s.Colors {
		s.Colors[i].Var = varFor(vars[strings.ToLower(s.Colors[i].Value)], nil)
	}
	for _, k := range []struct {
		list []Token
		re   *regexp.Regexp
	}{{s.Spacing, spacingVarRe}, {s.Radii, radiusVarRe}, {s.FontSizes, fontSizeVarRe}} {
		for i := range k.list {
			k.list[i].Var = varFor(vars[strings.ToLower(k.list[i].Value)], k.re)
		}
	}
	s.SpacingGrid = grid(s.Spacing)
	s.Outliers = outliers(s)
	nameColors(s.Colors, s.Components)
	nameScale(s.Spacing, []string{"xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"}, "space")
	nameScale(s.Radii, []string{"sm", "md", "lg", "xl"}, "radius")
	nameScale(s.Shadows, []string{"sm", "md", "lg", "xl"}, "shadow")
	nameFamilies(s.Families)
	nameVariants(s.Components, s.Colors)
	fixes(s)
	return s
}

// fixes names each outlier's nearest token and says what to write instead:
// the site's own custom property when one holds the value.
func fixes(s *Summary) {
	lookup := map[string]map[string]Token{}
	add := func(kind string, list []Token) {
		m := map[string]Token{}
		for _, t := range list {
			m[t.Value] = t
		}
		lookup[kind] = m
	}
	add("color", s.Colors)
	add("spacing", s.Spacing)
	add("radius", s.Radii)
	add("font_size", s.FontSizes)
	add("font_family", s.Families)
	for i := range s.Outliers {
		o := &s.Outliers[i]
		if t, ok := lookup[o.Kind][o.Nearest]; ok {
			o.NearestName, o.NearestVar = t.Name, t.Var
		}
		switch {
		case o.Kind == "variant":
			o.Fix = "give this element the same styles as the main variant (see its example)"
		case o.NearestVar != "":
			o.Fix = fmt.Sprintf("use var(%s) (%s) instead of %s", o.NearestVar, o.Nearest, o.Value)
		default:
			o.Fix = fmt.Sprintf("use %s instead of %s", o.Nearest, o.Value)
		}
	}
}

var (
	spacingVarRe  = regexp.MustCompile(`(?i)space|spacing|gap|gutter|pad|margin|inset|stack`)
	radiusVarRe   = regexp.MustCompile(`(?i)radius|round|corner`)
	fontSizeVarRe = regexp.MustCompile(`(?i)font|text|fs-|size|type|heading`)
)

// varFor picks the first property name (sorted) that fits the kind.
func varFor(names []string, re *regexp.Regexp) string {
	for _, n := range names {
		if re == nil || re.MatchString(n) {
			return n
		}
	}
	return ""
}

func slicesContains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// pageNotes says what of one page's reading is partial.
func pageNotes(o PageObs) []string {
	var notes []string
	if o.Elements > o.Nodes && contains(o.Truncated, "nodes") {
		notes = append(notes, fmt.Sprintf("read %d of %d elements (the rest of the page is not in the library)", o.Nodes, o.Elements))
	}
	if o.CompTotal > len(o.Components) {
		notes = append(notes, fmt.Sprintf("kept the %d most used of %d component variants", len(o.Components), o.CompTotal))
	}
	if o.LinksTotal > len(o.Links) {
		notes = append(notes, fmt.Sprintf("followed %d of %d links", len(o.Links), o.LinksTotal))
	}
	if contains(o.Truncated, "values") {
		notes = append(notes, fmt.Sprintf("kept %d values per token kind; more were in use", MaxValuesPerKind))
	}
	if o.Settle == "low" {
		notes = append(notes, "still changing after 5 s; read as it stood")
	}
	return notes
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// addLibraryGaps adds what the crawl and the store left out, and decides
// Complete.
func (s *Summary) addLibraryGaps(c *Crawl, evicted int, evictedRoutes []string) {
	var gaps []string
	switch {
	case c == nil:
		if s.Pages > 0 {
			gaps = append(gaps, "no crawl has finished: these pages were read some other way, and the rest of the app was not")
		}
	default:
		switch c.Stopped {
		case "done":
		case "max_pages":
			gaps = append(gaps, fmt.Sprintf("the crawl stopped at its page limit (%d pages read)", c.Visited))
		case "timeout":
			gaps = append(gaps, "the crawl ran out of time")
		case "canceled":
			gaps = append(gaps, "the crawl was stopped before it finished")
		default:
			gaps = append(gaps, "the crawl ended with an error: "+strings.Join(c.Errors, "; "))
		}
		if c.UnvisitedCount > 0 {
			list := c.Unvisited
			more := ""
			if len(list) > 10 {
				list, more = list[:10], fmt.Sprintf(" and %d more", c.UnvisitedCount-10)
			}
			gaps = append(gaps, fmt.Sprintf("%d routes found but not visited (page, depth or sibling budget): %s%s", c.UnvisitedCount, strings.Join(list, ", "), more))
		}
		if c.Failed > 0 {
			gaps = append(gaps, fmt.Sprintf("%d pages failed to load: %s", c.Failed, strings.Join(c.Errors, "; ")))
		}
		if c.ShotsSkipped > 0 {
			gaps = append(gaps, fmt.Sprintf("%d component variants have no screenshot (screenshot budget)", c.ShotsSkipped))
		}
	}
	if evicted > 0 {
		gaps = append(gaps, fmt.Sprintf("%d older routes were dropped to keep the library within %d routes and %d MB: %s", evicted, MaxPages, MaxFileBytes>>20, strings.Join(evictedRoutes, ", ")))
	}
	s.Gaps = append(gaps, s.Gaps...)
	s.Complete = s.Pages > 0 && len(s.Gaps) == 0
}

// normalizeVarValue renders a custom property's value the way the tokens
// are keyed: a hex colour lower-cased and expanded (#fff -> #ffffff).
func normalizeVarValue(v string) string {
	v = strings.TrimSpace(v)
	if len(v) == 4 && v[0] == '#' {
		return "#" + strings.Repeat(v[1:2], 2) + strings.Repeat(v[2:3], 2) + strings.Repeat(v[3:4], 2)
	}
	if c, ok := parseRGBFunc(v); ok {
		return c
	}
	return v
}

var rgbFuncRe = regexp.MustCompile(`^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)\s*\)$`)

func parseRGBFunc(v string) (string, bool) {
	m := rgbFuncRe.FindStringSubmatch(strings.ToLower(v))
	if m == nil {
		return "", false
	}
	var b strings.Builder
	b.WriteByte('#')
	for _, s := range m[1:] {
		n, _ := strconv.Atoi(s)
		fmt.Fprintf(&b, "%02x", min(n, 255))
	}
	return b.String(), true
}

func textStyles(pages []Page) []TextStyle {
	m := collect(pages, map[string]string{"text_style": ""})
	var out []TextStyle
	for _, a := range m {
		// "Family 16px/24px 400": the family may contain spaces.
		i := strings.LastIndexByte(a.value, ' ')
		if i < 0 {
			continue
		}
		weight := a.value[i+1:]
		rest := a.value[:i]
		j := strings.LastIndexByte(rest, ' ')
		if j < 0 {
			continue
		}
		size, lh, _ := strings.Cut(rest[j+1:], "/")
		out = append(out, TextStyle{Family: rest[:j], Size: size, LineHeight: lh, Weight: weight,
			Uses: a.uses, Pages: len(a.routes), Routes: sortedRoutes(a.routes)})
	}
	sort.Slice(out, func(i, j int) bool {
		si, sj := px(out[i].Size), px(out[j].Size)
		if si != sj {
			return si > sj
		}
		if out[i].Uses != out[j].Uses {
			return out[i].Uses > out[j].Uses
		}
		return out[i].Weight > out[j].Weight
	})
	// Name the styles a site really uses (two or more uses) by size band.
	bands := map[string]int{}
	for i := range out {
		band := "label"
		switch v := px(out[i].Size); {
		case v >= 28:
			band = "headline"
		case v >= 18:
			band = "title"
		case v >= 14:
			band = "body"
		}
		bands[band]++
		out[i].Name = fmt.Sprintf("%s-%d", band, bands[band])
	}
	return out
}

func px(v string) float64 {
	f, err := strconv.ParseFloat(strings.TrimSuffix(v, "px"), 64)
	if err != nil || !strings.HasSuffix(v, "px") {
		return math.NaN()
	}
	return f
}

func components(pages []Page, shots map[string]bool) []Component {
	type vacc struct {
		v      Variant
		routes map[string]bool
		kind   string
		name   string
	}
	fams := map[string]map[string]*vacc{}
	for _, p := range pages {
		for _, c := range p.Obs.Components {
			vs := fams[c.Family]
			if vs == nil {
				vs = map[string]*vacc{}
				fams[c.Family] = vs
			}
			va := vs[c.FP]
			if va == nil {
				va = &vacc{v: Variant{FP: c.FP, Style: c.Style, Example: Example{Route: p.Route, Path: p.Path, Sel: c.Sel}},
					routes: map[string]bool{}, kind: c.Kind, name: c.Name}
				if c.Rect != nil {
					va.v.Height = c.Rect.H
				}
				vs[c.FP] = va
			}
			va.v.Uses += c.N
			va.routes[p.Route] = true
		}
	}
	var out []Component
	for fam, vs := range fams {
		comp := Component{Family: fam}
		pages := map[string]bool{}
		names := map[string]int{}
		for _, va := range vs {
			va.v.Pages = len(va.routes)
			va.v.Routes = sortedRoutes(va.routes)
			va.v.Shot = shots[va.v.FP]
			va.v.Contrast = contrastOf(va.v.Style)
			va.v.Name = va.name // its own class name; nameVariants settles clashes
			comp.Variants = append(comp.Variants, va.v)
			comp.Uses += va.v.Uses
			comp.Kind = va.kind
			names[va.name] += va.v.Uses
			for r := range va.routes {
				pages[r] = true
			}
		}
		comp.Pages = len(pages)
		comp.Name = familyName(names, comp.Kind)
		sort.Slice(comp.Variants, func(i, j int) bool {
			if comp.Variants[i].Uses != comp.Variants[j].Uses {
				return comp.Variants[i].Uses > comp.Variants[j].Uses
			}
			return comp.Variants[i].FP < comp.Variants[j].FP
		})
		out = append(out, comp)
	}
	// Components used on more pages and more often first; a structure seen
	// once on one page is still listed, after the repeated ones.
	chrome := func(k string) bool { return k == "link" || k == "header" || k == "footer" }
	sort.Slice(out, func(i, j int) bool {
		if ci, cj := chrome(out[i].Kind), chrome(out[j].Kind); ci != cj {
			return cj // plain links and page chrome after the components
		}
		if out[i].Pages != out[j].Pages {
			return out[i].Pages > out[j].Pages
		}
		if out[i].Uses != out[j].Uses {
			return out[i].Uses > out[j].Uses
		}
		return out[i].Family < out[j].Family
	})
	// Distinct names: two families both called "card" become card, card-2.
	seen := map[string]int{}
	for i := range out {
		seen[out[i].Name]++
		if n := seen[out[i].Name]; n > 1 {
			out[i].Name = fmt.Sprintf("%s-%d", out[i].Name, n)
		}
	}
	return out
}

// --- colour maths --------------------------------------------------------

type rgb struct{ r, g, b, a float64 }

func parseHex(v string) (rgb, bool) {
	if len(v) != 7 && len(v) != 9 || v[0] != '#' {
		return rgb{}, false
	}
	n, err := strconv.ParseUint(v[1:], 16, 64)
	if err != nil {
		return rgb{}, false
	}
	if len(v) == 7 {
		return rgb{float64(n >> 16 & 0xff), float64(n >> 8 & 0xff), float64(n & 0xff), 1}, true
	}
	return rgb{float64(n >> 24 & 0xff), float64(n >> 16 & 0xff), float64(n >> 8 & 0xff), float64(n&0xff) / 255}, true
}

func lin(c float64) float64 {
	c /= 255
	if c <= 0.04045 {
		return c / 12.92
	}
	return math.Pow((c+0.055)/1.055, 2.4)
}

func luminance(c rgb) float64 { return 0.2126*lin(c.r) + 0.7152*lin(c.g) + 0.0722*lin(c.b) }

// Contrast is the WCAG 2 contrast ratio of two opaque hex colours, or 0.
func Contrast(fg, bg string) float64 {
	a, ok1 := parseHex(fg)
	b, ok2 := parseHex(bg)
	if !ok1 || !ok2 || a.a < 1 || b.a < 1 {
		return 0
	}
	la, lb := luminance(a), luminance(b)
	if la < lb {
		la, lb = lb, la
	}
	return math.Round((la+0.05)/(lb+0.05)*100) / 100
}

func contrastOf(st Style) float64 {
	if st.BG == "" {
		return 0
	}
	return Contrast(st.Color, st.BG)
}

func toLab(c rgb) (float64, float64, float64) {
	r, g, b := lin(c.r), lin(c.g), lin(c.b)
	x := (0.4124*r + 0.3576*g + 0.1805*b) / 0.95047
	y := 0.2126*r + 0.7152*g + 0.0722*b
	z := (0.0193*r + 0.1192*g + 0.9505*b) / 1.08883
	f := func(t float64) float64 {
		if t > 0.008856 {
			return math.Cbrt(t)
		}
		return 7.787*t + 16.0/116
	}
	fx, fy, fz := f(x), f(y), f(z)
	return 116*fy - 16, 500 * (fx - fy), 200 * (fy - fz)
}

// DeltaE is the CIE76 distance of two opaque hex colours, or +Inf.
func DeltaE(a, b string) float64 {
	ca, ok1 := parseHex(a)
	cb, ok2 := parseHex(b)
	if !ok1 || !ok2 || ca.a < 1 || cb.a < 1 {
		return math.Inf(1)
	}
	l1, a1, b1 := toLab(ca)
	l2, a2, b2 := toLab(cb)
	return math.Sqrt((l1-l2)*(l1-l2) + (a1-a2)*(a1-a2) + (b1-b2)*(b1-b2))
}

func saturation(c rgb) float64 {
	mx := math.Max(c.r, math.Max(c.g, c.b)) / 255
	mn := math.Min(c.r, math.Min(c.g, c.b)) / 255
	if mx == 0 {
		return 0
	}
	return (mx - mn) / mx
}

// --- outliers -------------------------------------------------------------

// Outlier rules (P1.4 § Off-system values). A value is off-system when a
// near-identical value is used at least nearRatio times as often, and that
// one is used at least minAnchorUses times.
const (
	nearColorDeltaE = 5.0
	nearRatio       = 3
	minAnchorUses   = 3
)

func nearLength(v, anchor float64) bool {
	return v != anchor && math.Abs(v-anchor) <= math.Max(1, 0.07*anchor)
}

func outliers(s *Summary) []Outlier {
	var out []Outlier
	colorIdx := map[string]int{}
	for i, t := range s.Colors {
		colorIdx[t.Value] = i
	}
	for i := range s.Colors {
		v := &s.Colors[i]
		if best, ok := nearest(s.Colors, v, func(a, b string) bool { return DeltaE(a, b) <= nearColorDeltaE }); ok {
			v.Outlier = true
			out = append(out, Outlier{Kind: "color", Value: v.Value, Nearest: best.Value, Uses: v.Uses, NearestUses: best.Uses,
				Why:    fmt.Sprintf("%s is a near-duplicate of %s (ΔE %.1f), which is used %d× to its %d×", v.Value, best.Value, DeltaE(v.Value, best.Value), best.Uses, v.Uses),
				Routes: v.Routes, Examples: v.Examples})
		}
	}
	for _, kind := range []struct {
		name string
		list []Token
	}{{"spacing", s.Spacing}, {"radius", s.Radii}, {"font_size", s.FontSizes}} {
		for i := range kind.list {
			v := &kind.list[i]
			fv := px(v.Value)
			if math.IsNaN(fv) {
				continue
			}
			if best, ok := nearest(kind.list, v, func(a, b string) bool { return nearLength(px(a), px(b)) }); ok {
				v.Outlier = true
				out = append(out, Outlier{Kind: kind.name, Value: v.Value, Nearest: best.Value, Uses: v.Uses, NearestUses: best.Uses,
					Why:    fmt.Sprintf("%s is %s off %s, which is used %d× to its %d×", v.Value, trimFloat(math.Abs(fv-px(best.Value)))+"px", best.Value, best.Uses, v.Uses),
					Routes: v.Routes, Examples: v.Examples})
			}
		}
	}
	// Spacing off the site's own grid.
	if g := s.SpacingGrid; g.Base > 0 {
		for i := range s.Spacing {
			v := &s.Spacing[i]
			f := px(v.Value)
			if v.Outlier || math.IsNaN(f) || f <= 2 || math.Mod(f, float64(g.Base)) == 0 {
				continue
			}
			// A value the site uses a lot is a decision, not drift.
			if float64(v.Uses) >= 0.05*float64(spacingUses(s.Spacing)) {
				continue
			}
			near := math.Round(f/float64(g.Base)) * float64(g.Base)
			v.Outlier = true
			out = append(out, Outlier{Kind: "spacing", Value: v.Value, Nearest: trimFloat(near) + "px", Uses: v.Uses,
				Why:    fmt.Sprintf("%s is off the %dpx grid that %.0f%% of spacing keeps to", v.Value, g.Base, g.OnGrid*100),
				Routes: v.Routes, Examples: v.Examples})
		}
	}
	// Font families that differ only in case.
	byLower := map[string]*Token{}
	for i := range s.Families {
		f := &s.Families[i]
		k := strings.ToLower(f.Value)
		if prev, ok := byLower[k]; ok {
			minor, major := f, prev
			if f.Uses > prev.Uses {
				minor, major = prev, f
			}
			minor.Outlier = true
			out = append(out, Outlier{Kind: "font_family", Value: minor.Value, Nearest: major.Value, Uses: minor.Uses, NearestUses: major.Uses,
				Why: fmt.Sprintf("%q and %q name the same family; one spelling is drift", minor.Value, major.Value), Routes: minor.Routes, Examples: minor.Examples})
			continue
		}
		byLower[k] = f
	}
	// Component variants that differ from the family's main variant in one
	// property, by a near value: a button whose blue is #2463eb.
	for _, c := range s.Components {
		if len(c.Variants) < 2 {
			continue
		}
		for vi, v := range c.Variants {
			// The variant it nearly is: any more-used variant of the family
			// (variants are sorted by uses) that differs in one near value.
			var main Variant
			var field, a, b string
			found := false
			for _, m := range c.Variants[:vi] {
				if m.Uses < nearRatio*v.Uses || m.Uses < minAnchorUses {
					continue
				}
				if field, a, b, found = oneNearDifference(m.Style, v.Style); found {
					main = m
					break
				}
			}
			if !found {
				continue
			}
			out = append(out, Outlier{Kind: "variant", FP: v.FP, Value: c.Name + " (" + v.FP + ")", Nearest: c.Name + " (" + main.FP + ")",
				Uses: v.Uses, NearestUses: main.Uses,
				Why:    fmt.Sprintf("this %s differs from the %s variant %s only in %s: %s instead of %s", c.Kind, c.Name, main.FP, field, b, a),
				Routes: v.Routes, Examples: []Example{v.Example}})
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].NearestUses-out[i].Uses != out[j].NearestUses-out[j].Uses {
			return out[i].NearestUses-out[i].Uses > out[j].NearestUses-out[j].Uses
		}
		return out[i].Value < out[j].Value
	})
	return out
}

func spacingUses(list []Token) int {
	n := 0
	for _, t := range list {
		n += t.Uses
	}
	return n
}

func trimFloat(f float64) string { return strconv.FormatFloat(math.Round(f*100)/100, 'f', -1, 64) }

func nearest(list []Token, v *Token, near func(a, b string) bool) (Token, bool) {
	var best Token
	found := false
	for _, a := range list {
		if a.Value == v.Value || a.Uses < minAnchorUses || a.Uses < nearRatio*v.Uses || !near(v.Value, a.Value) {
			continue
		}
		if !found || a.Uses > best.Uses {
			best, found = a, true
		}
	}
	return best, found
}

func oneNearDifference(a, b Style) (field, va, vb string, ok bool) {
	type f struct{ name, a, b string }
	fields := []f{{"background", a.BG, b.BG}, {"text colour", a.Color, b.Color}, {"border", a.Border, b.Border},
		{"radius", a.Radius, b.Radius}, {"padding", a.Padding, b.Padding}, {"font", a.Font, b.Font}, {"shadow", a.Shadow, b.Shadow}}
	var diff []f
	for _, x := range fields {
		if x.a != x.b {
			diff = append(diff, x)
		}
	}
	if len(diff) != 1 {
		return "", "", "", false
	}
	d := diff[0]
	switch d.name {
	case "background", "text colour":
		if DeltaE(d.a, d.b) <= nearColorDeltaE {
			return d.name, d.a, d.b, true
		}
	case "radius":
		if nearLength(px(d.b), px(d.a)) {
			return d.name, d.a, d.b, true
		}
	case "padding":
		pa, pb := strings.Fields(d.a), strings.Fields(d.b)
		if len(pa) == len(pb) {
			for i := range pa {
				if pa[i] != pb[i] && !nearLength(px(pb[i]), px(pa[i])) {
					return "", "", "", false
				}
			}
			return d.name, d.a, d.b, true
		}
	}
	return "", "", "", false
}

func grid(spacing []Token) Scale {
	total := 0
	on := map[int]int{4: 0, 8: 0}
	for _, t := range spacing {
		f := px(t.Value)
		if math.IsNaN(f) || f <= 2 {
			continue
		}
		total += t.Uses
		for base := range on {
			if math.Mod(f, float64(base)) == 0 {
				on[base] += t.Uses
			}
		}
	}
	if total == 0 {
		return Scale{}
	}
	// The 4px grid is the one most systems keep (8px systems use 4px and
	// 12px half-steps); 8 is reported only when nothing uses a 4px half-step.
	share4 := float64(on[4]) / float64(total)
	share8 := float64(on[8]) / float64(total)
	switch {
	case share8 >= 0.999:
		return Scale{Base: 8, OnGrid: 1}
	case share4 >= 0.85:
		return Scale{Base: 4, OnGrid: math.Round(share4*1000) / 1000}
	}
	return Scale{OnGrid: math.Round(float64(on[4])/float64(total)*1000) / 1000}
}

// --- names ------------------------------------------------------------------

var varPrefixRe = regexp.MustCompile(`^--(?:color-|clr-|c-|colors-)?`)

func uniq(used map[string]bool, name string) string {
	if !used[name] {
		used[name] = true
		return name
	}
	for i := 2; ; i++ {
		n := fmt.Sprintf("%s-%d", name, i)
		if !used[n] {
			used[n] = true
			return n
		}
	}
}

func nameColors(colors []Token, comps []Component) {
	used := map[string]bool{}
	// The site's own names first.
	for i := range colors {
		if colors[i].Var != "" {
			colors[i].Name = uniq(used, strings.ToLower(varPrefixRe.ReplaceAllString(colors[i].Var, "")))
		}
	}
	top := func(role string, skip map[string]bool) int {
		best := -1
		for i, c := range colors {
			if c.Name != "" || c.Outlier || skip[c.Value] || c.Roles[role] == 0 {
				continue
			}
			if best < 0 || c.Roles[role] > colors[best].Roles[role] {
				best = i
			}
		}
		return best
	}
	// The accent: the most used saturated button background.
	acc := map[string]int{}
	for _, comp := range comps {
		if comp.Kind != "button" {
			continue
		}
		for _, v := range comp.Variants {
			if c, ok := parseHex(v.Style.BG); ok && c.a == 1 && saturation(c) >= 0.25 {
				acc[v.Style.BG] += v.Uses
			}
		}
	}
	bestAcc := ""
	for v, n := range acc {
		if bestAcc == "" || n > acc[bestAcc] || (n == acc[bestAcc] && v < bestAcc) {
			bestAcc = v
		}
	}
	for i := range colors {
		if colors[i].Value == bestAcc && colors[i].Name == "" && !colors[i].Outlier {
			colors[i].Name = uniq(used, "primary")
		}
	}
	for _, r := range []struct{ role, name string }{{"text", "text"}, {"background", "background"}, {"border", "border"},
		{"text", "text-muted"}, {"background", "surface"}} {
		if i := top(r.role, nil); i >= 0 {
			colors[i].Name = uniq(used, r.name)
		}
	}
	n := 0
	for i := range colors {
		if colors[i].Name == "" {
			n++
			prefix := "color"
			if colors[i].Outlier {
				prefix = "off-system"
			}
			colors[i].Name = uniq(used, fmt.Sprintf("%s-%d", prefix, n))
		}
	}
}

func nameScale(list []Token, steps []string, prefix string) {
	type idx struct {
		i int
		v float64
	}
	var sys []idx
	used := map[string]bool{}
	for i := range list {
		if list[i].Var != "" {
			list[i].Name = uniq(used, strings.TrimPrefix(list[i].Var, "--"))
			continue
		}
		v := px(list[i].Value)
		if list[i].Outlier || list[i].Uses < 2 || math.IsNaN(v) {
			continue
		}
		sys = append(sys, idx{i, v})
	}
	sort.Slice(sys, func(a, b int) bool { return sys[a].v < sys[b].v })
	for k, x := range sys {
		name := fmt.Sprintf("%s-%s", prefix, trimFloat(x.v))
		if len(sys) <= len(steps) {
			name = steps[k]
		}
		if prefix == "radius" && x.v >= 999 {
			name = "full"
		}
		list[x.i].Name = uniq(used, name)
	}
	for i := range list {
		if list[i].Name == "" {
			if list[i].Outlier {
				list[i].Name = uniq(used, "off-system-"+strings.TrimSuffix(list[i].Value, "px"))
			} else {
				list[i].Name = uniq(used, fmt.Sprintf("%s-%s", prefix, sanitizeName(list[i].Value)))
			}
		}
	}
}

var nameCharRe = regexp.MustCompile(`[^a-z0-9]+`)

func sanitizeName(v string) string {
	n := strings.Trim(nameCharRe.ReplaceAllString(strings.ToLower(v), "-"), "-")
	if len(n) > 24 {
		n = n[:24]
	}
	if n == "" {
		n = "x"
	}
	return n
}

func nameFamilies(list []Token) {
	used := map[string]bool{}
	for i := range list {
		switch i {
		case 0:
			list[i].Name = uniq(used, "body")
		case 1:
			list[i].Name = uniq(used, "display")
		default:
			list[i].Name = uniq(used, "font-"+sanitizeName(list[i].Value))
		}
	}
}

// familyName names a family from its variants' own names: the one name
// when there is one; else the first word they share ("btn" for btn-primary
// and btn-ghost) when it covers most uses; else the kind ("button").
func familyName(names map[string]int, kind string) string {
	if len(names) == 1 {
		for n := range names {
			return n
		}
	}
	first := map[string]int{}
	sharing := map[string]int{} // distinct names starting with the word
	total := 0
	for n, u := range names {
		w, _, _ := strings.Cut(n, "-")
		w, _, _ = strings.Cut(w, "_")
		first[w] += u
		sharing[w]++
		total += u
	}
	best := ""
	for w, u := range first {
		if sharing[w] < 2 {
			continue
		}
		if best == "" || u > first[best] || (u == first[best] && w < best) {
			best = w
		}
	}
	if len(best) >= 3 && best != kind && 2*first[best] >= total {
		return best
	}
	return kind
}

// nameVariants keeps each variant's own class name when it is distinct in
// its family, and otherwise names it by what tells it apart: the
// background's token name when it differs, else a number.
func nameVariants(comps []Component, colors []Token) {
	byValue := map[string]string{}
	for _, c := range colors {
		byValue[c.Value] = c.Name
	}
	for ci := range comps {
		c := &comps[ci]
		used := map[string]bool{}
		own := map[string]int{}
		for _, v := range c.Variants {
			own[v.Name]++
		}
		for vi := range c.Variants {
			v := &c.Variants[vi]
			if v.Name != "" && v.Name != c.Kind && own[v.Name] == 1 && !used[v.Name] {
				used[v.Name] = true
				continue
			}
			if vi == 0 {
				v.Name = uniq(used, c.Name)
				continue
			}
			suffix := ""
			switch {
			case v.Style.BG != c.Variants[0].Style.BG && byValue[v.Style.BG] != "":
				suffix = byValue[v.Style.BG]
			case v.Style.BG == "" && c.Variants[0].Style.BG != "":
				suffix = "outline"
			}
			if suffix == "" {
				suffix = strconv.Itoa(vi + 1)
			}
			v.Name = uniq(used, c.Name+"-"+suffix)
		}
	}
}
