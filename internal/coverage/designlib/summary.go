package designlib

import (
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Example points at one element using a value: the route it was seen on,
// the path visited, and a selector there.
type Example struct {
	Route   string `json:"route"`
	Persona string `json:"persona,omitempty"`
	Fixture string `json:"fixture,omitempty"`
	Path    string `json:"path"`
	Sel     string `json:"sel"`
}

// Token is one value across the library.
type Token struct {
	Value    string         `json:"value"`
	Name     string         `json:"name"`              // the token's name in the exported system
	Var      string         `json:"var,omitempty"`     // the site's own custom property holding it
	Aliases  []string       `json:"aliases,omitempty"` // other custom properties holding the same value
	Roles    map[string]int `json:"roles,omitempty"`
	Uses     int            `json:"uses"`
	Pages    int            `json:"pages"`
	Routes   []string       `json:"routes"` // up to 8
	Examples []Example      `json:"examples,omitempty"`
	// Props are the CSS properties that used it (padding-top, gap,
	// border-left-color), so a fix knows what to edit.
	Props   []string `json:"props,omitempty"`
	Outlier bool     `json:"outlier,omitempty"`
}

// TextStyle is a font family, size, line height and weight used together.
type TextStyle struct {
	Name       string   `json:"name"`
	Family     string   `json:"family"`
	Size       string   `json:"size"`
	LineHeight string   `json:"line_height"`
	Weight     string   `json:"weight"`
	Headings   []string `json:"headings,omitempty"` // h1 to h6, when headings use it
	Uses       int      `json:"uses"`
	Pages      int      `json:"pages"`
	Routes     []string `json:"routes"`
}

// Variant is one look of a component.
type Variant struct {
	Candidates map[string]bool `json:"-"`
	Label      string          `json:"-"`
	Classes    []string        `json:"-"`
	// Only the current crawl can supply probe eligibility and a baseline.
	Role        string   `json:"-"`
	Tag         string   `json:"-"`
	Inactive    bool     `json:"-"`
	Interactive bool     `json:"-"`
	Baseline    string   `json:"-"`
	FP          string   `json:"fp"`
	Name        string   `json:"name"`
	Style       Style    `json:"style"`
	Uses        int      `json:"uses"`
	Pages       int      `json:"pages"`
	Routes      []string `json:"routes"`
	Example     Example  `json:"example"`
	Shot        bool     `json:"shot"`
	ShotWidth   int      `json:"-"` // CSS display width when captured at PreviewScale
	ShotHeight  int      `json:"-"` // CSS display height when captured at PreviewScale
	// ShotStale: the screenshot is from an earlier crawl (this one did not
	// retake it), so it may not show the variant as it is now.
	ShotStale bool             `json:"shot_stale,omitempty"`
	Contrast  float64          `json:"contrast,omitempty"` // text on background, when both are opaque
	Height    int              `json:"height,omitempty"`
	Owners    []Owner          `json:"owners,omitempty"` // framework components that draw it
	Widths    []int            `json:"-"`                // window widths a walk saw it at
	State     string           `json:"state,omitempty"`  // "open" when it only appears in an opened menu
	States    map[string]Style `json:"states,omitempty"` // hover/focus styles when they differ from base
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
	Kind        string   `json:"kind"`            // color, spacing, radius, font_size, font_family, variant
	Props       []string `json:"props,omitempty"` // the CSS properties that use the value
	FP          string   `json:"fp,omitempty"`    // for a variant: its fingerprint (summary section components)
	Value       string   `json:"value"`           // the off-system value (for a variant: its name)
	Nearest     string   `json:"nearest"`
	NearestName string   `json:"nearest_name,omitempty"`
	Uses        int      `json:"uses"`
	NearestUses int      `json:"nearest_uses"`
	NearestVar  string   `json:"nearest_var,omitempty"` // the site's custom property holding the nearest value
	// Confidence is "high" when the value is all but certainly drift (an
	// imperceptible colour difference, a sub-pixel size, a large
	// usage gap), else "review": likely drift a person should confirm.
	Confidence string `json:"confidence"`
	// For a variant: the variant it nearly is, and where to see it.
	TargetFP      string    `json:"target_fp,omitempty"`
	TargetExample *Example  `json:"target_example,omitempty"`
	Fix           string    `json:"fix"` // what to write instead, for the AI assistant
	Why           string    `json:"why"`
	Routes        []string  `json:"routes"`
	Examples      []Example `json:"examples,omitempty"`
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
	Exclusive   [][]string  `json:"-"`
	Graph       *StateGraph `json:"-"`
	declared    map[string]bool
	GeneratedAt time.Time `json:"generated_at"`
	// Complete is true only when the last crawl finished with nothing left
	// out: every route it found was read, in full. Otherwise Gaps says what
	// is missing, and every count below is a count of what was read.
	Complete    bool        `json:"page_inventory_complete"`
	Gaps        []string    `json:"gaps,omitempty"`
	Pages       int         `json:"pages"`
	Routes      []RouteInfo `json:"routes"`
	Colors      []Token     `json:"colors"`
	Families    []Token     `json:"font_families"`
	Fonts       []Font      `json:"fonts"` // as drawn, those that fell back first
	TextStyles  []TextStyle `json:"text_styles"`
	FontSizes   []Token     `json:"font_sizes"`
	FontWeights []Token     `json:"font_weights"`
	Spacing     []Token     `json:"spacing"`
	SpacingGrid Scale       `json:"spacing_grid"`
	Radii       []Token     `json:"radii"`
	Gradients   []Token     `json:"gradients"`
	Shadows     []Token     `json:"shadows"`
	Components  []Component `json:"components"`
	// KindStyles counts the ways each kind of control is drawn.
	KindStyles []KindStyles `json:"kind_styles,omitempty"`
	Outliers   []Outlier    `json:"outliers"`
	// Differences are elements of one kind that are not spaced alike.
	Differences []SpacingGroup `json:"differences"`
	// SpacingPages is how many pages Differences compares; a page read before
	// agnt kept spacing is not one of them.
	SpacingPages int `json:"spacing_pages"`
	// VariedKinds had too many different spacings to have a usual one.
	VariedKinds int `json:"varied_kinds,omitempty"`
	Vars        int `json:"vars"`
	// Library is a saved library's name, empty for the project's own.
	Library string `json:"library,omitempty"`
	// onDisk: rendered into a file, where nothing answers a link to the app.
	onDisk bool
	Widths []int  `json:"widths,omitempty"` // window widths the pages were read at, to the nearest 100px below
	Crawl  *Crawl `json:"crawl,omitempty"`
}

const maxRoutesListed = 8
const maxExamplesKept = 4

type acc struct {
	value    string
	uses     int
	roles    map[string]int
	routes   map[string]bool
	examples []Example
	props    map[string]bool
}

func (a *acc) add(p Page, use TokenUse, role string) {
	for _, pr := range use.Props {
		if a.props == nil {
			a.props = map[string]bool{}
		}
		if len(a.props) < 12 {
			a.props[pr] = true
		}
	}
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
	names := make([]string, 0, len(kinds))
	for k := range kinds {
		names = append(names, k)
	}
	sort.Strings(names) // examples in a stable order
	for _, p := range pages {
		for _, kind := range names {
			role := kinds[kind]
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
		var props []string
		for pr := range a.props {
			props = append(props, pr)
		}
		sort.Strings(props)
		out = append(out, Token{Value: a.value, Roles: a.roles, Uses: a.uses, Pages: len(a.routes),
			Routes: sortedRoutes(a.routes), Examples: a.examples, Props: props})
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
	colorVars, lengthVars, gradientVars := varIndex{}, varIndex{}, varIndex{}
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
		if len(p.Obs.Widths) > 0 {
			s.Widths = mergeWidths(s.Widths, p.Obs.Widths)
		} else if p.Obs.W > 0 {
			s.Widths = mergeWidths(s.Widths, []int{widthBucket(p.Obs.W)})
		}
		for k, vv := range p.Obs.Vars {
			col, ln := vv.Color, vv.Length
			if col == "" && ln == "" { // a reading that did not resolve: the raw text
				if n := strings.ToLower(normalizeVarValue(vv.Raw)); strings.HasPrefix(n, "#") {
					col = n
				} else if !math.IsNaN(px(n)) {
					ln = n
				}
			}
			colorVars.add(col, k, vv.Uses)
			lengthVars.add(ln, k, vv.Uses)
			gradientVars.add(cleanGradient(vv.Raw), k, nil)
		}
	}
	s.declared = map[string]bool{}
	for v := range colorVars {
		s.declared[v] = true
	}
	for v := range lengthVars {
		s.declared[v] = true
	}
	s.Vars = len(colorVars) + len(lengthVars) + len(gradientVars)
	s.Gradients = toTokens(collect(pages, map[string]string{"gradient": ""}))
	used := map[string]bool{}
	for i := range s.Gradients {
		g := &s.Gradients[i]
		for name := range gradientVars[g.Value] {
			if g.Var == "" || name < g.Var {
				g.Var = name
			}
		}
		name := strings.TrimPrefix(g.Var, "--")
		if name == "" {
			name = fmt.Sprintf("gradient-%d", i+1)
		}
		g.Name = uniq(used, name)
	}
	s.Colors = colorTokens(pages)
	s.Families = toTokens(collect(pages, map[string]string{"font_family": ""}))
	s.FontSizes = toTokens(collect(pages, map[string]string{"font_size": ""}))
	s.FontWeights = toTokens(collect(pages, map[string]string{"font_weight": ""}))
	s.Spacing = toTokens(collect(pages, map[string]string{"spacing": ""}))
	s.Radii = toTokens(collect(pages, map[string]string{"radius": ""}))
	s.Shadows = toTokens(collect(pages, map[string]string{"shadow": ""}))
	s.TextStyles = textStyles(pages)
	s.Fonts = fonts(pages)
	s.Components = components(pages, shots)
	s.KindStyles = kindStyles(s.Components)
	s.Differences, s.VariedKinds = spacingDifferences(pages)
	for i := range pages {
		if pages[i].Obs.BoxesRead || len(pages[i].Obs.Boxes) > 0 {
			s.SpacingPages++
		}
	}

	for i := range s.Colors {
		t := &s.Colors[i]
		vars := colorVars[strings.ToLower(t.Value)]
		role := "text"
		for _, r := range []string{"background", "border"} {
			if t.Roles[r] > t.Roles[role] {
				role = r
			}
		}
		if role == "text" {
			role = "color"
		}
		var names []string
		for name := range vars {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			if contains(vars[name], role) {
				t.Var = name
				break
			}
		}
		if t.Var == "" && len(names) > 0 {
			t.Var = names[0]
		}
		for _, name := range names {
			if name != t.Var {
				t.Aliases = append(t.Aliases, name)
			}
		}
	}
	for _, k := range []struct {
		list []Token
		kind string
		re   *regexp.Regexp
	}{{s.Spacing, "spacing", spacingVarRe}, {s.Radii, "radius", radiusVarRe}, {s.FontSizes, "font_size", fontSizeVarRe}} {
		for i := range k.list {
			t := &k.list[i]
			var fallback string
			for name, uses := range lengthVars[t.Value] {
				if contains(uses, k.kind) && (t.Var == "" || name < t.Var) {
					t.Var = name
				}
				if len(uses) == 0 && k.re.MatchString(name) && (fallback == "" || name < fallback) {
					fallback = name
				}
			}
			if t.Var == "" {
				t.Var = fallback
			}
		}
	}
	s.SpacingGrid = grid(s.Spacing)
	s.Outliers = outliers(s)
	nameColors(s.Colors, s.Components)
	nameScale(s.Spacing, []string{"xs", "sm", "md", "lg", "xl", "2xl", "3xl", "4xl"}, "space")
	nameScale(s.Radii, []string{"sm", "md", "lg", "xl"}, "radius")
	nameShadows(s.Shadows)
	nameFamilies(s.Families)
	nameVariants(s.Components, s.Colors)
	fixes(s)
	s.Outliers = append(s.Outliers, variantOutliers(s)...)
	sortOutliers(s.Outliers)
	s.Gaps = append(s.Gaps, unparsedColorGaps(s.Colors)...)
	return s
}

// colorTokens gathers colours by role, and counts each colour's uses as
// elements (color_all): an element whose text and border share a colour is
// one use, not two. A reading without color_all falls back to the sum.
func colorTokens(pages []Page) []Token {
	byRole := collect(pages, map[string]string{"color_text": "text", "color_background": "background", "color_border": "border", "color_icon": "icon"})
	all := collect(pages, map[string]string{"color_all": ""})
	for v, a := range byRole {
		if e, ok := all[v]; ok {
			a.uses = e.uses
		}
	}
	return toTokens(byRole)
}

// sortOutliers puts certain drift first, then the widest gap in use.
func sortOutliers(out []Outlier) {
	sort.SliceStable(out, func(i, j int) bool {
		if (out[i].Confidence == "high") != (out[j].Confidence == "high") {
			return out[i].Confidence == "high"
		}
		if out[i].NearestUses-out[i].Uses != out[j].NearestUses-out[j].Uses {
			return out[i].NearestUses-out[i].Uses > out[j].NearestUses-out[j].Uses
		}
		return out[i].Value < out[j].Value
	})
}

// unparsedColorGaps names colours the page kept in a notation the browser
// could not convert to sRGB: they are listed, but no drift or contrast check
// ran on them.
func unparsedColorGaps(colors []Token) []string {
	var odd []string
	for _, c := range colors {
		if _, ok := parseHex(c.Value); !ok {
			odd = append(odd, c.Value)
		}
	}
	if len(odd) == 0 {
		return nil
	}
	more := ""
	if len(odd) > 5 {
		odd, more = odd[:5], fmt.Sprintf(" and %d more", len(odd)-5)
	}
	return []string{fmt.Sprintf("%d colors are in a notation agnt could not convert, so no drift or contrast check ran on them: %s%s", len(odd), strings.Join(odd, ", "), more)}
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

// Merge uses across pages only where the property resolves to the same value.
type varIndex map[string]map[string][]string

func (idx varIndex) add(value, name string, uses []string) {
	if value == "" {
		return
	}
	if idx[value] == nil {
		idx[value] = map[string][]string{}
	}
	all := idx[value][name]
	for _, use := range uses {
		all = appendOnce(all, use)
	}
	idx[value][name] = all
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
	if o.BoxesTotal > len(o.Boxes) {
		notes = append(notes, fmt.Sprintf("compared the spacing of the %d most used of %d kinds of element", len(o.Boxes), o.BoxesTotal))
	}
	if contains(o.Truncated, "selectors") {
		notes = append(notes, "some selectors were shortened and may no longer match")
	}
	if contains(o.Truncated, "states") {
		notes = append(notes, "the page limit for hover and focus checks left some components unchecked")
	}
	if contains(o.Truncated, "links") && o.LinksTotal <= len(o.Links) {
		notes = append(notes, "some links were shortened")
	}
	if contains(o.Truncated, "values") {
		notes = append(notes, fmt.Sprintf("kept %d values per token kind; more were in use", MaxValuesPerKind))
	}
	if contains(o.Truncated, "frames") {
		notes = append(notes, "a frame from another origin could not be read")
	}
	if contains(o.Truncated, "canvas") {
		notes = append(notes, "what is drawn on a canvas is not in the library")
	}
	if contains(o.Truncated, "sheets") {
		notes = append(notes, "a stylesheet from another origin could not be read, so its hover and focus rules are missing")
	}
	if contains(o.Truncated, "fonts") {
		notes = append(notes, fmt.Sprintf("kept the %d most used fonts", MaxFonts))
	}
	if contains(o.Truncated, "vars") || o.VarsTotal > len(o.Vars) {
		notes = append(notes, fmt.Sprintf("read %d of %d custom properties: tokens held by the rest are not named, and may be called drift", len(o.Vars), max(o.VarsTotal, len(o.Vars))))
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
func (s *Summary) addLibraryGaps(c *Crawl, evicted int, evictedRoutes []string, stale int) {
	var gaps []string
	switch {
	case c == nil:
		if s.Pages > 0 {
			gaps = append(gaps, "no crawl has finished: these pages were read some other way, and the rest of the app was not")
		}
	case c.Walk != nil:
		gaps = append(gaps, c.Walk.gaps()...)
	default:
		switch c.Stopped {
		case "done":
		case "running":
			gaps = append(gaps, "a crawl is running: the library is being rebuilt")
		case "max_pages":
			gaps = append(gaps, fmt.Sprintf("the crawl stopped at its page limit (%d %s read)", c.Visited, plural(c.Visited, "page", "pages")))
		case "timeout":
			gaps = append(gaps, "the crawl ran out of time")
		case "canceled":
			gaps = append(gaps, "the crawl was stopped before it finished")
		default:
			gaps = append(gaps, "the crawl ended with an error: "+strings.Join(c.Errors, "; "))
		}
		if len(c.FailedRoutes) > 0 && c.Stopped == "done" {
			gaps = append(gaps, fmt.Sprintf("%d %s failed this crawl. The library keeps the last good reading for %s", len(c.FailedRoutes), plural(len(c.FailedRoutes), "route", "routes"), strings.Join(c.FailedRoutes, ", ")))
		}
		if c.Stopped == "done" && !(len(c.Start) == 0 || (len(c.Start) == 1 && c.Start[0] == "/")) {
			gaps = append(gaps, "the crawl started at "+strings.Join(c.Start, ", ")+", not at /: routes not reachable from there were not looked for")
		}
		if c.UnvisitedCount > 0 {
			list := c.Unvisited
			more := ""
			if len(list) > 10 {
				list, more = list[:10], fmt.Sprintf(" and %d more", c.UnvisitedCount-10)
			}
			gaps = append(gaps, fmt.Sprintf("%d %s found but not visited (page, depth or sibling budget): %s%s", c.UnvisitedCount, plural(c.UnvisitedCount, "route", "routes"), strings.Join(list, ", "), more))
		}
		if c.Failed > 0 {
			gaps = append(gaps, fmt.Sprintf("%d %s failed to load: %s", c.Failed, plural(c.Failed, "page", "pages"), strings.Join(c.Errors, "; ")))
		}
		if c.ShotsSkipped > 0 {
			gaps = append(gaps, fmt.Sprintf("%d component %s no screenshot (budget, hidden or failed capture). The page uses the recorded styles.", c.ShotsSkipped, plural(c.ShotsSkipped, "variant has", "variants have")))
		}
	}
	if stale > 0 {
		gaps = append(gaps, fmt.Sprintf("%d %s from an earlier crawl and may no longer match the app", stale, plural(stale, "route is", "routes are")))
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
			Headings: slices.Sorted(maps.Keys(a.props)), Uses: a.uses, Pages: len(a.routes), Routes: sortedRoutes(a.routes)})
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

func exampleVariant(page Page, component PageComponent) Variant {
	return Variant{
		Name: strings.Join(component.Modifiers, " · "), Label: component.Label, Classes: component.Classes, FP: component.FP, Role: component.Role, Tag: component.Tag, Interactive: component.Interactive, Inactive: component.Inactive, Baseline: component.Baseline,
		Style: component.Style, State: component.State, States: component.States,
		Example: Example{Route: page.Route, Path: page.Path, Sel: component.Sel},
	}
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
				va = &vacc{v: exampleVariant(p, c),
					routes: map[string]bool{}, kind: c.Kind, name: c.Name}
				if c.Rect != nil {
					va.v.Height = c.Rect.H
				}
				vs[c.FP] = va
			} else if !Openable(va.v.Example.Path) && Openable(p.Path) {
				va.v.Example = Example{Route: p.Route, Path: p.Path, Sel: c.Sel}
			}
			va.v.Uses += c.N
			va.v.Owners = mergeOwners(va.v.Owners, c.Owners, func(a, b int) int { return a + b })
			va.v.Widths = mergeWidths(va.v.Widths, c.Widths)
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
			if va.v.Name == "" {
				va.v.Name = va.name
			} // its own class name; nameVariants settles clashes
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
		if comp.Kind == "button" && comp.Name == "btn" && len(names) == 1 {
			comp.Name = "button"
		}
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
func Contrast(fg, bg string) float64 { return math.Round(contrastRatio(fg, bg)*100) / 100 }
func contrastRatio(fg, bg string) float64 {
	a, ok1 := parseHex(fg)
	b, ok2 := parseHex(bg)
	if !ok1 || !ok2 || a.a < 1 || b.a < 1 {
		return 0
	}
	la, lb := luminance(a), luminance(b)
	if la < lb {
		la, lb = lb, la
	}
	return (la + 0.05) / (lb + 0.05)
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

// DeltaE is the CIEDE2000 colour difference of two hex colours with the
// same opacity (alpha within 2%), or +Inf. CIEDE2000 weighs lightness,
// chroma and hue the way people see them, so near-white neutrals and
// saturated blues are judged on one scale.
func DeltaE(a, b string) float64 {
	ca, ok1 := parseHex(a)
	cb, ok2 := parseHex(b)
	if !ok1 || !ok2 || math.Abs(ca.a-cb.a) > 0.02 {
		return math.Inf(1)
	}
	l1, a1, b1 := toLab(ca)
	l2, a2, b2 := toLab(cb)
	return ciede2000(l1, a1, b1, l2, a2, b2)
}

func ciede2000(l1, a1, b1, l2, a2, b2 float64) float64 {
	rad := math.Pi / 180
	c1 := math.Hypot(a1, b1)
	c2 := math.Hypot(a2, b2)
	cm := (c1 + c2) / 2
	g := 0.5 * (1 - math.Sqrt(math.Pow(cm, 7)/(math.Pow(cm, 7)+math.Pow(25, 7))))
	a1p, a2p := (1+g)*a1, (1+g)*a2
	c1p, c2p := math.Hypot(a1p, b1), math.Hypot(a2p, b2)
	hp := func(b, ap float64) float64 {
		if b == 0 && ap == 0 {
			return 0
		}
		h := math.Atan2(b, ap) / rad
		if h < 0 {
			h += 360
		}
		return h
	}
	h1p, h2p := hp(b1, a1p), hp(b2, a2p)
	dl := l2 - l1
	dc := c2p - c1p
	var dh float64
	switch {
	case c1p*c2p == 0:
		dh = 0
	case math.Abs(h2p-h1p) <= 180:
		dh = h2p - h1p
	case h2p-h1p > 180:
		dh = h2p - h1p - 360
	default:
		dh = h2p - h1p + 360
	}
	dH := 2 * math.Sqrt(c1p*c2p) * math.Sin(dh/2*rad)
	lm := (l1 + l2) / 2
	cmp := (c1p + c2p) / 2
	var hm float64
	switch {
	case c1p*c2p == 0:
		hm = h1p + h2p
	case math.Abs(h1p-h2p) <= 180:
		hm = (h1p + h2p) / 2
	case h1p+h2p < 360:
		hm = (h1p + h2p + 360) / 2
	default:
		hm = (h1p + h2p - 360) / 2
	}
	t := 1 - 0.17*math.Cos((hm-30)*rad) + 0.24*math.Cos(2*hm*rad) + 0.32*math.Cos((3*hm+6)*rad) - 0.20*math.Cos((4*hm-63)*rad)
	dTheta := 30 * math.Exp(-math.Pow((hm-275)/25, 2))
	rc := 2 * math.Sqrt(math.Pow(cmp, 7)/(math.Pow(cmp, 7)+math.Pow(25, 7)))
	sl := 1 + 0.015*math.Pow(lm-50, 2)/math.Sqrt(20+math.Pow(lm-50, 2))
	sc := 1 + 0.045*cmp
	sh := 1 + 0.015*cmp*t
	rt := -math.Sin(2*dTheta*rad) * rc
	return math.Sqrt(math.Pow(dl/sl, 2) + math.Pow(dc/sc, 2) + math.Pow(dH/sh, 2) + rt*(dc/sc)*(dH/sh))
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
// near-identical value is used by at least nearRatio times as many elements,
// and by at least minAnchorUses. A value held by one of the site's own custom
// properties is a declared token, never drift. Colours must share a role
// (text, background or border) to be compared.
const (
	nearColorDE00 = 2.0 // CIEDE2000: 2 is "just noticeable" side by side
	highColorDE00 = 1.0 // below 1 no one sees the difference: certainly drift
	nearRatio     = 3
	minAnchorUses = 3
	highRatio     = 10
)

// lengthDistance is how far a length is from an anchor when it is near
// enough to be drift, else +Inf: a font size off by half a pixel or less
// (12px and 13px are both type steps), spacing or a radius 1px off a value
// of 8px or more (4px beside 3px is a scale, 15px beside 16px is a slip).
func lengthDistance(kind string, v, anchor float64) float64 {
	d := math.Abs(v - anchor)
	if math.IsNaN(d) || d == 0 {
		return math.Inf(1)
	}
	switch kind {
	case "font_size":
		if d <= 0.5 {
			return d
		}
	default:
		if anchor >= 8 && d <= 1 {
			return d
		}
	}
	return math.Inf(1)
}

func sharesRole(a, b Token) bool {
	if len(a.Roles) == 0 || len(b.Roles) == 0 {
		return true
	}
	for r := range a.Roles {
		if b.Roles[r] > 0 {
			return true
		}
	}
	return false
}

// nearestAnchor is the closest qualifying anchor for v (ties: the more used).
func nearestAnchor(list []Token, v Token, dist func(a, b Token) float64) (Token, float64, bool) {
	var best Token
	bestD := math.Inf(1)
	for _, a := range list {
		// An anchor that is itself off-system is no fix.
		if a.Value == v.Value || a.Outlier || a.Uses < minAnchorUses || a.Uses < nearRatio*v.Uses {
			continue
		}
		d := dist(v, a)
		if math.IsInf(d, 1) {
			continue
		}
		if d < bestD || (d == bestD && a.Uses > best.Uses) {
			best, bestD = a, d
		}
	}
	return best, bestD, !math.IsInf(bestD, 1)
}

// Small spacing steps commonly belong to a deliberate scale. Require
// high confidence before recommending that a repeated value be replaced.
func tokenDistance(kind string, a, b Token) float64 {
	d := lengthDistance(kind, px(a.Value), px(b.Value))
	if kind == "spacing" && (a.Uses > 1 || d <= 1) && b.Uses < highRatio*a.Uses {
		return math.Inf(1)
	}
	return d
}

func ratioConfidence(anchorUses, uses int) string {
	if anchorUses >= highRatio*uses {
		return "high"
	}
	return "review"
}

func nearColorDistance(a, b Token) float64 {
	if !sharesRole(a, b) {
		return math.Inf(1)
	}
	if de := DeltaE(a.Value, b.Value); de <= nearColorDE00 {
		return de
	}
	return math.Inf(1)
}

// maxCompared is how many values of a kind, or variants of a component, are
// compared with each other. An app has tens; the page limits alone would let
// a broken one bring tens of thousands, and the work grows with the square.
const maxCompared = 2000

// compared is the most used of list (it is sorted by uses), and a gap when
// that is not all.
func compared[T any](s *Summary, list []T, what string) []T {
	if len(list) <= maxCompared {
		return list
	}
	s.Gaps = append(s.Gaps, fmt.Sprintf("only the %d most used of %d %s were compared with each other", maxCompared, len(list), what))
	return list[:maxCompared]
}

func outliers(s *Summary) []Outlier {
	var out []Outlier
	colors := compared(s, s.Colors, "colors")
	for i := range colors {
		v := &s.Colors[i]
		if v.Var != "" {
			continue // a declared token, not drift
		}
		best, d, ok := nearestAnchor(colors, *v, nearColorDistance)
		if !ok {
			continue
		}
		v.Outlier = true
		conf := "review"
		if d <= highColorDE00 {
			conf = "high"
		}
		out = append(out, Outlier{Kind: "color", Value: v.Value, Nearest: best.Value, Uses: v.Uses, NearestUses: best.Uses, Confidence: conf, Props: v.Props,
			Why:    fmt.Sprintf("%s is a near-duplicate of %s (ΔE00 %.1f), which %d elements use to its %d", v.Value, best.Value, d, best.Uses, v.Uses),
			Routes: v.Routes, Examples: v.Examples})
	}
	for _, kind := range []struct {
		name, label string
		list        []Token
	}{
		{"spacing", "spacing", compared(s, s.Spacing, "spacing values")},
		{"radius", "radius", compared(s, s.Radii, "radii")},
		{"font_size", "font size", compared(s, s.FontSizes, "font sizes")},
	} {
		for i := range kind.list {
			v := &kind.list[i]
			if v.Var != "" || math.IsNaN(px(v.Value)) {
				continue
			}
			best, d, ok := nearestAnchor(kind.list, *v, func(a, b Token) float64 { return tokenDistance(kind.name, a, b) })
			if !ok {
				continue
			}
			v.Outlier = true
			conf := ratioConfidence(best.Uses, v.Uses)
			if kind.name == "font_size" {
				conf = "high" // a sub-pixel size step is never a design decision
			}
			out = append(out, Outlier{Kind: kind.name, Value: v.Value, Nearest: best.Value, Uses: v.Uses, NearestUses: best.Uses, Confidence: conf, Props: v.Props,
				Why:    fmt.Sprintf("%s %s is %spx off %s, which %d elements use to its %d", kind.label, v.Value, trimFloat(d), best.Value, best.Uses, v.Uses),
				Routes: v.Routes, Examples: v.Examples})
		}
	}
	// Spacing off the site's own grid.
	if g := s.SpacingGrid; g.Base > 0 {
		total := spacingUses(s.Spacing)
		for i := range s.Spacing {
			v := &s.Spacing[i]
			f := px(v.Value)
			if v.Outlier || v.Var != "" || math.IsNaN(f) || f <= 2 || math.Mod(f, float64(g.Base)) == 0 {
				continue
			}
			// A value the site uses a lot is a decision, not drift.
			if float64(v.Uses) >= 0.05*float64(total) {
				continue
			}
			near := math.Round(f/float64(g.Base)) * float64(g.Base)
			v.Outlier = true
			out = append(out, Outlier{Kind: "spacing", Value: v.Value, Nearest: trimFloat(near) + "px", Uses: v.Uses, Confidence: "review", Props: v.Props,
				Why:    fmt.Sprintf("spacing %s is off the %dpx grid that %g%% of spacing keeps to", v.Value, g.Base, math.Floor(g.OnGrid*1000)/10),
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
			conf := "review"
			if major.Uses >= nearRatio*minor.Uses {
				conf = "high"
			}
			out = append(out, Outlier{Kind: "font_family", Value: minor.Value, Nearest: major.Value, Uses: minor.Uses, NearestUses: major.Uses, Confidence: conf,
				Why: fmt.Sprintf("font family %q and %q name the same family; one spelling is drift", minor.Value, major.Value), Routes: minor.Routes, Examples: minor.Examples})
			continue
		}
		byLower[k] = f
	}
	return out
}

// variantOutliers finds component variants that are another variant of the
// same family with one property a near value off: a button whose blue is
// #2463eb. It runs after naming, so each says, by name, which variant it
// nearly is, what differs, and where to see the right one.
func variantOutliers(s *Summary) []Outlier {
	varOf := map[string]string{}
	for _, c := range s.Colors {
		if c.Var != "" {
			varOf[c.Value] = c.Var
		}
	}
	var out []Outlier
	for _, c := range s.Components {
		variants := compared(s, c.Variants, "variants of "+c.Name)
		for vi, v := range variants {
			for _, m := range variants[:vi] { // variants are sorted by uses
				if m.Uses < nearRatio*v.Uses || m.Uses < minAnchorUses {
					continue
				}
				if apart(m.Widths, v.Widths) {
					continue // one control following a breakpoint, not two that drifted
				}
				field, want, got, ok := oneNearDifference(m.Style, v.Style)
				if !ok {
					continue
				}
				// A different height is a second difference (it is part of
				// the variant's identity), and a colour the site declares
				// as its own token is a choice, not drift.
				if m.Height > 0 && v.Height > 0 && math.Abs(float64(m.Height-v.Height)) > 2 {
					continue
				}
				if (field == "background" || field == "text color") && varOf[got] != "" {
					continue
				}
				fix := fmt.Sprintf("give it %s's %s: %s instead of %s", m.Name, field, want, got)
				if vr := varOf[want]; vr != "" {
					fix = fmt.Sprintf("give it %s's %s: var(%s) (%s) instead of %s", m.Name, field, vr, want, got)
				}
				confidence := ratioConfidence(m.Uses, v.Uses)
				if field == "background" || field == "text color" {
					confidence = "review"
					if DeltaE(got, want) <= highColorDE00 {
						confidence = "high"
					}
				}
				ex := m.Example
				out = append(out, Outlier{Kind: "variant", FP: v.FP, Value: v.Name, Nearest: m.Name, TargetFP: m.FP, TargetExample: &ex,
					Uses: v.Uses, NearestUses: m.Uses, Confidence: confidence, Fix: fix,
					Why:    fmt.Sprintf("%s %s is %s with one change: its %s is %s instead of %s", c.Kind, v.Name, m.Name, field, got, want),
					Routes: v.Routes, Examples: []Example{v.Example}})
				break
			}
		}
	}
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

// oneNearDifference reports the one property in which b differs from a,
// when it differs in exactly one and by a near value.
func oneNearDifference(a, b Style) (field, va, vb string, ok bool) {
	type f struct{ name, a, b string }
	fields := []f{{"background", a.BG, b.BG}, {"background image", a.BGImage, b.BGImage}, {"text color", a.Color, b.Color}, {"border", a.Border, b.Border},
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
	near := func(x, y string) bool { return !math.IsInf(lengthDistance("spacing", px(x), px(y)), 1) }
	switch d.name {
	case "background", "text color":
		if DeltaE(d.a, d.b) <= nearColorDE00 {
			return d.name, d.a, d.b, true
		}
	case "radius":
		if near(d.b, d.a) {
			return d.name, d.a, d.b, true
		}
	case "padding":
		pa, pb := strings.Fields(d.a), strings.Fields(d.b)
		if len(pa) == len(pb) {
			for i := range pa {
				if pa[i] != pb[i] && !near(pb[i], pa[i]) {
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
		// Floor, not round: 99.96% on the grid is not "100%" while a value
		// sits off it.
		return Scale{Base: 4, OnGrid: math.Floor(share4*1000) / 1000}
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

// nameShadows names shadows by how far they lift: their largest blur,
// smallest first (shadow-sm ... shadow-xl, or shadow-1 ... when there are
// more than four).
func nameShadows(list []Token) {
	type idx struct {
		i    int
		blur float64
	}
	var xs []idx
	for i, t := range list {
		xs = append(xs, idx{i, shadowBlur(t.Value)})
	}
	sort.SliceStable(xs, func(a, b int) bool { return xs[a].blur < xs[b].blur })
	steps := []string{"sm", "md", "lg", "xl"}
	used := map[string]bool{}
	for k, x := range xs {
		name := fmt.Sprintf("shadow-%d", k+1)
		if len(xs) <= len(steps) {
			name = "shadow-" + steps[k]
		}
		if list[x.i].Var != "" {
			name = strings.TrimPrefix(list[x.i].Var, "--")
		}
		list[x.i].Name = uniq(used, name)
	}
}

var shadowLenRe = regexp.MustCompile(`(-?[\d.]+)px`)

// shadowBlur is the largest blur radius in a computed box-shadow (the third
// length of each layer).
func shadowBlur(v string) float64 {
	best := 0.0
	for _, layer := range strings.Split(v, "),") {
		// drop the colour so its numbers are not read as lengths
		layer = regexp.MustCompile(`rgba?\([^)]*\)?`).ReplaceAllString(layer, "")
		m := shadowLenRe.FindAllStringSubmatch(layer, -1)
		if len(m) >= 3 {
			if f, err := strconv.ParseFloat(m[2][1], 64); err == nil && f > best {
				best = f
			}
		}
	}
	return best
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
