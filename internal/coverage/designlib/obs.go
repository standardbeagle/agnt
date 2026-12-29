// Package designlib is the design library (P1.4,
// docs/design/2026-12-16-design-library.md): what an app's pages are built
// from, gathered across every page the crawl visits. design-lib.js reads one
// rendered page into a PageObs; this package validates it (a page is
// untrusted input), keeps one per route, and summarises them into tokens,
// component families with their variants, and off-system values, which it
// renders as a page, as JSON for the AI assistant, and as a DESIGN.md.
package designlib

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// TokenKinds are the token maps a page observation may carry.
var TokenKinds = []string{
	"color_text", "color_background", "color_border", "color_icon", "color_all",
	"font_family", "text_style", "font_size", "font_weight",
	"spacing", "radius", "shadow", "gradient",
}

// ComponentKinds are the kinds design-lib.js assigns.
var ComponentKinds = map[string]bool{
	"button": true, "link": true, "input": true, "card": true, "badge": true, "list-item": true,
	"nav": true, "header": true, "footer": true, "sidebar": true, "table": true, "dialog": true, "form": true,
}

// Limits a page observation is held to after Validate.
const (
	MaxValuesPerKind = 300
	MaxValueLen      = 160
	MaxExamples      = 2
	MaxSelectorLen   = 300
	MaxComponents    = 80
	MaxLinks         = 1000
	MaxVars          = 400
	MaxTitleLen      = 120
	MaxObsBytes      = 512 << 10 // a raw observation over this is refused
	maxPathLen       = 2048
	maxNameLen       = 40
	maxUses          = 1_000_000 // elements of one component on one page
	maxStyleFieldLen = 300
)

// TokenUse is how often one value is used on a page, with example selectors.
type TokenUse struct {
	N     int      `json:"n"`
	Ex    []string `json:"ex,omitempty"`
	Props []string `json:"props,omitempty"` // the CSS properties that used it: padding-top, border-left-color
}

// VarValue is one custom property as the page resolves it: its raw value,
// and the colour or length it computes to when it is one.
type VarValue struct {
	Uses   []string `json:"uses,omitempty"`
	Raw    string   `json:"raw"`
	Color  string   `json:"color,omitempty"`
	Length string   `json:"length,omitempty"`
}

// Style is a component variant's visual signature.
type Style struct {
	BGImage string `json:"bg_image,omitempty"`
	BG      string `json:"bg"`
	Color   string `json:"color"`
	Border  string `json:"border"`
	Radius  string `json:"radius"`
	Padding string `json:"padding"`
	Font    string `json:"font"`
	Shadow  string `json:"shadow"`
}

// Rect is an element's box in document coordinates, CSS pixels.
type Rect struct {
	X int `json:"x"`
	Y int `json:"y"`
	W int `json:"w"`
	H int `json:"h"`
}

// PageComponent is one component variant as one page uses it.
type PageComponent struct {
	Modifiers []string `json:"modifiers,omitempty"`
	Label     string   `json:"-"`
	Classes   []string `json:"-"`
	// Only the current crawl can supply probe eligibility and a baseline.
	Role        string `json:"-"`
	Tag         string `json:"-"`
	Inactive    bool   `json:"-"`
	Interactive bool   `json:"-"`
	Baseline    string `json:"-"`
	FP          string `json:"fp"`     // variant fingerprint: structure + style
	Family      string `json:"family"` // structure fingerprint: variants of one component share it
	Kind        string `json:"kind"`
	Name        string `json:"name"`
	State       string `json:"state,omitempty"`
	// Owners are the framework components that drew it, most uses first.
	Owners []Owner `json:"owners,omitempty"`
	// Widths are the window widths a walk saw it at, to the nearest 100px below.
	Widths []int            `json:"widths,omitempty"`
	States map[string]Style `json:"states,omitempty"`
	Style  Style            `json:"style"`
	N      int              `json:"n"`
	Sel    string           `json:"sel"`
	Rect   *Rect            `json:"rect,omitempty"`
}

// Owner is a framework component and the source file it is defined in, when the
// framework's development build says.
type Owner struct {
	Name   string `json:"name"`
	Source string `json:"src,omitempty"`
	N      int    `json:"n"`
}

const maxOwners = 8

func cleanOwners(in []Owner) []Owner {
	var out []Owner
	for _, w := range in {
		w.Name, w.Source = clean(w.Name, 80), clean(w.Source, 200)
		if w.Name != "" && w.N > 0 && len(out) < maxOwners {
			w.N = min(w.N, 1_000_000)
			out = append(out, w)
		}
	}
	return out
}

func cleanWidths(in []int) []int {
	out := slices.DeleteFunc(slices.Clone(in), func(w int) bool { return w < 0 || w > 10000 })
	return out[:min(len(out), 100)]
}

// PageObs is design-lib.js's reading of one rendered page.
type PageObs struct {
	V          int    `json:"v"`
	URL        string `json:"url"`
	Title      string `json:"title"`
	W          int    `json:"w"`
	H          int    `json:"h"`
	Widths     []int  `json:"widths,omitempty"` // of a walk's page: the window widths it was read at
	DocH       int    `json:"doc_h"`
	Nodes      int    `json:"nodes"`            // elements read (styled)
	Elements   int    `json:"elements_total"`   // every element of the page
	CompTotal  int    `json:"components_total"` // component variants seen, kept or not
	LinksTotal int    `json:"links_total"`      // same-origin links on the page, kept or not
	// LinksUnsafe counts links the page marks as not a plain load
	// (data-method, download); they are never offered to the crawl.
	LinksUnsafe    int `json:"links_unsafe,omitempty"`
	UnparsedColors int `json:"unparsed_colors,omitempty"`
	// Status is the HTTP status the document was served with, 0 when the
	// browser does not say.
	Status     int                            `json:"status,omitempty"`
	Truncated  []string                       `json:"truncated,omitempty"`
	Settle     string                         `json:"settle,omitempty"`
	SettleMs   int                            `json:"settle_ms,omitempty"`
	Tokens     map[string]map[string]TokenUse `json:"tokens"`
	Fonts      []FontUse                      `json:"fonts,omitempty"` // as drawn; absent from a page read before agnt measured them
	Vars       map[string]VarValue            `json:"vars,omitempty"`
	VarsTotal  int                            `json:"vars_total,omitempty"`
	Components []PageComponent                `json:"components"`
	Links      []string                       `json:"links,omitempty"`
	Boxes      []Box                          `json:"boxes,omitempty"`       // spacing by kind of element
	BoxesTotal int                            `json:"boxes_total,omitempty"` // kept or not
	BoxesRead  bool                           `json:"boxes_read,omitempty"`  // spacing was read, even if no element had a kind
}

var (
	fpRe       = regexp.MustCompile(`^[0-9a-f]{8}$`)
	varNameRe  = regexp.MustCompile(`^--[A-Za-z0-9_-]{1,62}$`)
	nameRe     = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,39}$`)
	propRe     = regexp.MustCompile(`^(?:h[1-6]|[a-z][a-z-]{1,40})$`)
	hexRe      = regexp.MustCompile(`^#[0-9a-f]{6}(?:[0-9a-f]{2})?$`)
	lenRe      = regexp.MustCompile(`^-?[0-9]{1,6}(?:\.[0-9]{1,2})?px$`)
	settleVals = map[string]bool{"": true, "high": true, "low": true}
)

// clean makes page-authored text safe to keep: valid UTF-8, no control or
// format characters (bidi overrides, zero-width), trimmed to max bytes on a
// rune boundary.
func clean(s string, max int) string {
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "")
	}
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if len(s) > max {
		cut := max
		for cut > 0 && !utf8.RuneStart(s[cut]) {
			cut--
		}
		s = s[:cut]
	}
	return s
}

// gradientFetchRe finds an image layer beside a gradient. Its address can hold
// a name or a signed query.
var gradientFetchRe = regexp.MustCompile(`(?i)(url|image|image-set|src|element)\(`)

func cleanGradient(s string) string {
	if len(s) > maxStyleFieldLen {
		return ""
	}
	s = clean(s, maxStyleFieldLen)
	if !strings.Contains(s, "gradient(") || gradientFetchRe.MatchString(s) {
		return ""
	}
	return s
}

func cleanStyle(s Style) Style {
	return Style{
		BG: clean(s.BG, 48), BGImage: cleanGradient(s.BGImage), Color: clean(s.Color, 48), Border: clean(s.Border, 200),
		Radius: clean(s.Radius, 48), Padding: clean(s.Padding, 64), Font: clean(s.Font, 90), Shadow: clean(s.Shadow, maxStyleFieldLen),
	}
}

func (o *PageObs) cleanSelector(s string) string {
	if len(s) > MaxSelectorLen {
		o.Truncated = appendOnce(o.Truncated, "selectors")
	}
	return clean(s, MaxSelectorLen)
}

// DecodeObs decodes one page reading as design-lib.js wrote it. The caller
// admits the observation (Admit) before storing it.
func DecodeObs(raw []byte) (PageObs, error) {
	var o PageObs
	if len(raw) > MaxObsBytes {
		return o, fmt.Errorf("page reading is %d bytes, over the %d cap", len(raw), MaxObsBytes)
	}
	if err := json.Unmarshal(raw, &o); err != nil {
		return o, fmt.Errorf("page reading: %w", err)
	}
	return o, nil
}

// Admit validates an observation and refuses an error page, which is not part
// of the design system: a themed 404 or a dev-server error overlay would add
// its colours and components.
func (o *PageObs) Admit() error {
	if err := o.Validate(); err != nil {
		return err
	}
	if o.Status >= 400 {
		return fmt.Errorf("HTTP %d: not added to the library", o.Status)
	}
	return nil
}

// Validate checks an observation's shape and clamps it to the limits. It
// does not trust design-lib.js: every string is cleaned and capped, unknown
// token kinds and component kinds are dropped, and a malformed observation
// is refused.
func (o *PageObs) Validate() error {
	if o.V != 1 {
		return fmt.Errorf("unsupported observation version %d", o.V)
	}
	// The path is kept without its query: a query can carry a token or an
	// email, and the library keys pages by path anyway.
	o.URL = strings.SplitN(stripAgntParams(clean(o.URL, maxPathLen)), "?", 2)[0]
	if o.URL == "" || o.URL[0] != '/' || strings.HasPrefix(o.URL, "//") {
		return fmt.Errorf("observation url %q is not a same-origin path", o.URL)
	}
	o.Title = clean(o.Title, MaxTitleLen)
	o.Widths = cleanWidths(o.Widths)
	if o.W < 0 || o.W > 10000 || o.H < 0 || o.H > 10000 || o.Nodes < 0 || o.DocH < 0 ||
		o.Elements < 0 || o.CompTotal < 0 || o.LinksTotal < 0 || o.LinksUnsafe < 0 || o.UnparsedColors < 0 ||
		o.Status < 0 || o.Status > 999 {
		return fmt.Errorf("observation geometry out of range")
	}
	// A total below what was kept is not a total.
	o.Elements = max(o.Elements, o.Nodes)
	o.CompTotal = max(o.CompTotal, len(o.Components))
	o.LinksTotal = max(o.LinksTotal, len(o.Links))
	if !settleVals[o.Settle] {
		o.Settle = ""
	}
	var trunc []string
	for _, t := range o.Truncated {
		switch t {
		case "nodes", "components", "links", "values", "vars", "selectors", "states", "boxes", "fonts", "frames", "canvas", "sheets":
			trunc = append(trunc, t)
		}
	}
	o.Truncated = trunc

	known := map[string]bool{}
	for _, k := range TokenKinds {
		known[k] = true
	}
	tokens := map[string]map[string]TokenUse{}
	for kind, vals := range o.Tokens {
		if !known[kind] {
			continue
		}
		out := map[string]TokenUse{}
		// Most used first, so a cap keeps the values that matter (map order
		// is random).
		keys := make([]string, 0, len(vals))
		for v := range vals {
			keys = append(keys, v)
		}
		sort.Slice(keys, func(i, j int) bool {
			if vals[keys[i]].N != vals[keys[j]].N {
				return vals[keys[i]].N > vals[keys[j]].N
			}
			return keys[i] < keys[j]
		})
		for _, raw := range keys {
			use := vals[raw]
			var v string
			if kind == "gradient" {
				v = cleanGradient(raw)
			} else {
				v = clean(raw, MaxValueLen)
			}
			if v == "" || use.N <= 0 {
				continue
			}
			if len(out) >= MaxValuesPerKind {
				o.Truncated = appendOnce(o.Truncated, "values")
				break
			}
			var ex []string
			for _, e := range use.Ex {
				if e = o.cleanSelector(e); e != "" && len(ex) < MaxExamples {
					ex = append(ex, e)
				}
			}
			var props []string
			for _, p := range use.Props {
				if propRe.MatchString(p) && len(props) < 12 {
					props = append(props, p)
				}
			}
			prev := out[v]
			out[v] = TokenUse{N: prev.N + min(use.N, 1_000_000), Ex: append(prev.Ex, ex...), Props: append(prev.Props, props...)}
		}
		tokens[kind] = out
	}
	o.Tokens = tokens

	vars := map[string]VarValue{}
	for k, v := range o.Vars {
		if !varNameRe.MatchString(k) {
			continue
		}
		if len(vars) >= MaxVars {
			o.Truncated = appendOnce(o.Truncated, "vars")
			break
		}
		var uses []string
		for _, kind := range v.Uses {
			switch kind {
			case "color", "background", "border", "spacing", "radius", "font_size", "shadow":
				uses = appendOnce(uses, kind)
			}
		}
		v.Uses = uses
		if g := cleanGradient(v.Raw); g != "" {
			v.Raw = g
		} else {
			v.Raw = clean(v.Raw, 200)
		}
		if v.Color = strings.ToLower(clean(v.Color, 9)); !hexRe.MatchString(v.Color) {
			v.Color = ""
		}
		if v.Length = clean(v.Length, 16); !lenRe.MatchString(v.Length) {
			v.Length = ""
		}
		vars[k] = v
	}
	o.VarsTotal = max(o.VarsTotal, len(vars))
	o.Vars = vars

	var comps []PageComponent
	for _, c := range o.Components {
		if len(comps) >= MaxComponents {
			o.Truncated = appendOnce(o.Truncated, "components")
			break
		}
		if !fpRe.MatchString(c.FP) || !fpRe.MatchString(c.Family) || !ComponentKinds[c.Kind] || c.N <= 0 {
			continue
		}
		c.N = min(c.N, maxUses)
		c.Name = strings.ToLower(clean(c.Name, maxNameLen))
		if !nameRe.MatchString(c.Name) {
			c.Name = c.Kind
		}
		mods := c.Modifiers[:0]
		for _, m := range c.Modifiers {
			if nameRe.MatchString(strings.ToLower(m)) && strings.Contains(m, "--") && len(mods) < 4 {
				mods = append(mods, m)
			}
		}
		c.Modifiers = mods
		c.Sel = o.cleanSelector(c.Sel)
		c.Style = cleanStyle(c.Style)
		c.Owners = cleanOwners(c.Owners)
		c.Widths = cleanWidths(c.Widths)
		if c.State != "open" {
			c.State = ""
		}
		for key, style := range c.States {
			if key != "hover" && key != "focus" {
				delete(c.States, key)
				continue
			}
			c.States[key] = cleanStyle(style)
		}
		if c.Rect != nil && (c.Rect.W <= 0 || c.Rect.H <= 0 || c.Rect.W > 20000 || c.Rect.H > 100000) {
			c.Rect = nil
		}
		comps = append(comps, c)
	}
	o.Components = comps
	o.validateBoxes()
	o.validateFonts()

	var links []string
	for _, l := range o.Links {
		if l = stripAgntParams(clean(l, maxPathLen)); l != "" && l[0] == '/' && !strings.HasPrefix(l, "//") && len(links) < MaxLinks {
			links = append(links, l)
		}
	}
	o.Links = links
	o.CompTotal = max(o.CompTotal, len(o.Components))
	o.LinksTotal = max(o.LinksTotal, len(o.Links))
	return nil
}

// agntParams are query parameters agnt adds to a page's URL (the content
// frame's marker); they are never part of the app's path.
var agntParams = []string{"__devtool_frame"}

func stripAgntParams(p string) string {
	path, query, ok := strings.Cut(p, "?")
	if !ok {
		return p
	}
	var keep []string
	for _, kv := range strings.Split(query, "&") {
		k, _, _ := strings.Cut(kv, "=")
		drop := false
		for _, a := range agntParams {
			drop = drop || k == a
		}
		if !drop && kv != "" {
			keep = append(keep, kv)
		}
	}
	if len(keep) == 0 {
		return path
	}
	return path + "?" + strings.Join(keep, "&")
}

func appendOnce(list []string, s string) []string {
	for _, x := range list {
		if x == s {
			return list
		}
	}
	return append(list, s)
}
