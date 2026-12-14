package uiinventory

import (
	"fmt"
	"maps"
	"slices"
	"sort"
	"strings"
)

// Finding kinds.
const (
	FindingStyles   = "styles"
	FindingNear     = "near_duplicate"
	FindingFallback = "font_fallback"
	FindingFonts    = "fonts"
	FindingOwners   = "own_drawing"
	FindingColors   = "near_colors"
)

func kindLabel(kind, sub string) string {
	switch kind {
	case "heading":
		return sub
	case "input":
		if sub != "text" {
			return sub + " field"
		}
		return "text field"
	}
	return kind
}

// findings lists what an audit should look at, worst first: fonts that did not
// load, near-duplicates, then spread.
func findings(inv *Inventory) []Finding {
	out := []Finding{} // an inventory with none stores [], not null
	out = append(out, fontFallbacks(inv)...)
	for _, n := range inv.Near {
		a, b := inv.Variant(n.A), inv.Variant(n.B)
		var parts []string
		for _, d := range n.Diffs {
			parts = append(parts, fmt.Sprintf("%s: %s or %s", d.Prop, d.A, d.B))
		}
		out = append(out, Finding{
			Key: FindingNear + ":" + n.A + ":" + n.B, Kind: FindingNear,
			Title:    fmt.Sprintf("%s and %s differ only in %s", a.Name, b.Name, strings.Join(parts, ", ")),
			Evidence: []string{whereLine(a), whereLine(b)}, Variants: []string{n.A, n.B},
			Fix: "Pick one value and use it in both places.",
		})
	}
	out = append(out, spread(inv)...)
	out = append(out, drawers(inv)...)
	if fams := inv.Families(); len(fams) > 2 {
		out = append(out, Finding{Key: FindingFonts, Kind: FindingFonts, Title: plural(len(fams), "font family") + " in use: " + strings.Join(fams, ", "),
			Fix: "Keep one family for text, and one for code or display if the design needs it."})
	}
	if f, ok := nearColors(inv); ok {
		out = append(out, f)
	}
	return out
}

func whereLine(v *Variant) string {
	return fmt.Sprintf("%s: used %s on %s%s", v.Name, times(v.Count), pageList(v.Pages), drawnBy(v))
}

func times(n int) string {
	if n == 1 {
		return "once"
	}
	return fmt.Sprintf("%d times", n)
}

func drawnBy(v *Variant) string {
	if names := componentNames(v); len(names) > 0 {
		return ", drawn by " + strings.Join(names, ", ")
	}
	return ""
}

func componentNames(v *Variant) []string {
	var out []string
	for _, o := range v.Components {
		if o.Name != "" && o.Name != OtherComponents {
			out = append(out, o.Name)
		}
	}
	return out
}

func pageList(uses []Use) string {
	var out []string
	for i, u := range uses {
		if i == 4 && len(uses) > 5 {
			out = append(out, fmt.Sprintf("%d more pages", len(uses)-i))
			break
		}
		out = append(out, u.Page)
	}
	return strings.Join(out, ", ")
}

func fontFallbacks(inv *Inventory) []Finding {
	type fb struct {
		want, got string
		pages     map[string]bool
	}
	m := map[string]*fb{}
	for i := range inv.Fonts {
		f := &inv.Fonts[i]
		want := f.Fallback()
		if want == "" {
			continue
		}
		k := want + "\x00" + f.Family
		if m[k] == nil {
			m[k] = &fb{want: want, got: f.Family, pages: map[string]bool{}}
		}
		for _, u := range f.Pages {
			m[k].pages[u.Page] = true
		}
	}
	var out []Finding
	for _, k := range slices.Sorted(maps.Keys(m)) {
		f := m[k]
		pages := slices.Sorted(maps.Keys(f.pages))
		uses := make([]Use, len(pages))
		for i, p := range pages {
			uses[i].Page = p
		}
		out = append(out, Finding{Key: FindingFallback + ":" + f.want, Kind: FindingFallback,
			Title: fmt.Sprintf("%s falls back to %s on %s", f.want, f.got, pageList(uses)),
			Fix:   "Load " + f.want + " on these pages (check its @font-face and that the file is served), or remove it from the list."})
	}
	return out
}

func spread(inv *Inventory) []Finding {
	type group struct {
		kind, sub string
		vs        []*Variant
	}
	groups := map[string]*group{}
	var order []string
	for _, kind := range []string{"button", "link", "input", "heading"} {
		for _, v := range inv.Resting(kind) {
			k := v.Kind + ":" + v.Sub
			if groups[k] == nil {
				groups[k] = &group{kind: v.Kind, sub: v.Sub}
				order = append(order, k)
			}
			groups[k].vs = append(groups[k].vs, v)
		}
	}
	var out []Finding
	for _, k := range order {
		g := groups[k]
		if len(g.vs) < 2 {
			continue
		}
		once := 0
		f := Finding{Key: FindingStyles + ":" + k, Kind: FindingStyles, Fix: "Keep the styles the design names and move the rest onto them, starting with those used once."}
		for _, v := range g.vs {
			if v.Count == 1 {
				once++
			}
			if len(f.Evidence) < 12 {
				f.Evidence = append(f.Evidence, whereLine(v))
			}
			f.Variants = append(f.Variants, v.ID)
		}
		f.Title = fmt.Sprintf("%d %s styles", len(g.vs), kindLabel(g.kind, g.sub))
		if once > 0 {
			f.Title += fmt.Sprintf(", %d used once", once)
		}
		out = append(out, f)
	}
	return out
}

// drawers reports components that each draw the same kind of control with
// their own element instead of sharing one component.
func drawers(inv *Inventory) []Finding {
	var out []Finding
	for _, kind := range []string{"button", "input"} {
		styles := map[string]map[string]bool{}
		for _, v := range inv.Resting(kind) {
			for _, n := range componentNames(v) {
				if styles[n] == nil {
					styles[n] = map[string]bool{}
				}
				styles[n][v.Name] = true
			}
		}
		if len(styles) < 2 {
			continue
		}
		names := slices.Sorted(maps.Keys(styles))
		f := Finding{Key: FindingOwners + ":" + kind, Kind: FindingOwners, Fix: "Use one shared " + kind + " component in all of them."}
		for _, n := range names {
			f.Evidence = append(f.Evidence, n+": "+strings.Join(slices.Sorted(maps.Keys(styles[n])), ", "))
		}
		f.Title = fmt.Sprintf("%d components draw their own %s: %s", len(names), kind, strings.Join(names, ", "))
		out = append(out, f)
	}
	return out
}

func nearColors(inv *Inventory) (Finding, bool) {
	colors := inv.Colors()
	toks := make([]cssToken, 0, len(colors))
	for _, c := range colors {
		if t := tokenize(c); len(t) == 1 && t[0].kind == 'c' {
			toks = append(toks, t[0])
		}
	}
	type pair struct{ a, b string }
	var pairs []pair
	for i := range toks {
		for j := i + 1; j < len(toks); j++ {
			if colorsNear(toks[i], toks[j]) {
				pairs = append(pairs, pair{toks[i].text, toks[j].text})
			}
		}
	}
	if len(pairs) == 0 {
		return Finding{}, false
	}
	verb := "pairs are"
	if len(pairs) == 1 {
		verb = "pair is"
	}
	f := Finding{Key: FindingColors, Kind: FindingColors, Title: fmt.Sprintf("%d colours, and %d %s almost the same", len(colors), len(pairs), verb),
		Fix: "Give each colour one value, as a variable or a theme entry."}
	for i, p := range pairs {
		if i == 12 {
			f.Evidence = append(f.Evidence, fmt.Sprintf("and %d more", len(pairs)-i))
			break
		}
		f.Evidence = append(f.Evidence, p.a+" and "+p.b)
	}
	return f, true
}

// Headline is the summary the panel and the tool open with.
func (inv *Inventory) Headline() []string {
	once := 0
	buttons := inv.Resting("button")
	for _, v := range buttons {
		if v.Count == 1 {
			once++
		}
	}
	b := plural(len(buttons), "button style")
	if once > 0 {
		b += fmt.Sprintf(", %d used once", once)
	}
	fams := inv.Families()
	ff := plural(len(fams), "font")
	fb := 0
	for _, f := range inv.Findings {
		if f.Kind == FindingFallback {
			fb++
		}
	}
	if fb > 0 {
		ff += fmt.Sprintf(", %d asked for but not shown", fb)
	}
	return []string{
		plural(len(inv.Pages), "page") + " and " + plural(len(inv.Components()), "component") + " measured",
		ff, b,
		plural(len(inv.Colors()), "colour"),
		plural(len(inv.Near), "near-duplicate pair"),
	}
}

// Component is one component and what it draws.
type Component struct {
	Name, Source string
	Variants     []*Variant
	Fonts        []*Font
	Pages        []string
}

// Components lists the named components, by name.
func (inv *Inventory) Components() []*Component {
	m := map[string]*Component{}
	pages := map[string]map[string]bool{}
	get := func(o Owner) *Component {
		if o.Name == "" || o.Name == OtherComponents {
			return nil
		}
		c := m[o.Name]
		if c == nil {
			c = &Component{Name: o.Name}
			m[o.Name], pages[o.Name] = c, map[string]bool{}
		}
		if c.Source == "" {
			c.Source = o.Source
		}
		return c
	}
	for i := range inv.Variants {
		v := &inv.Variants[i]
		for _, o := range v.Components {
			if c := get(o); c != nil {
				c.Variants = append(c.Variants, v)
				for _, p := range o.Pages {
					pages[o.Name][p] = true
				}
			}
		}
	}
	for i := range inv.Fonts {
		for _, o := range inv.Fonts[i].Components {
			if c := get(o); c != nil {
				c.Fonts = append(c.Fonts, &inv.Fonts[i])
				for _, p := range o.Pages {
					pages[o.Name][p] = true
				}
			}
		}
	}
	out := slices.Collect(maps.Values(m))
	for _, c := range out {
		c.Pages = slices.Sorted(maps.Keys(pages[c.Name]))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}
