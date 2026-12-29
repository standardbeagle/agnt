package designlib

import (
	"fmt"
	"slices"
	"sort"
	"strings"
)

// KindStyles is how many ways the app draws one kind of control, and which of
// its framework components draw one of their own.
type KindStyles struct {
	Kind     string   `json:"kind"`
	Styles   int      `json:"styles"`
	UsedOnce int      `json:"used_once,omitempty"`
	DrawnBy  []string `json:"drawn_by,omitempty"` // set when two or more components do
}

// kindStyles covers the controls an app usually has one component for.
func kindStyles(components []Component) []KindStyles {
	var out []KindStyles
	for _, kind := range []string{"button", "link", "input"} {
		k := KindStyles{Kind: kind}
		drawers := map[string]bool{}
		for _, c := range components {
			if c.Kind != kind {
				continue
			}
			for _, v := range c.Variants {
				k.Styles++
				if v.Uses == 1 {
					k.UsedOnce++
				}
				for _, w := range v.Owners {
					drawers[w.Name] = true
				}
			}
		}
		if k.Styles == 0 {
			continue
		}
		if len(drawers) > 1 {
			for name := range drawers {
				k.DrawnBy = append(k.DrawnBy, name)
			}
			sort.Strings(k.DrawnBy)
		}
		out = append(out, k)
	}
	return out
}

func (k KindStyles) String() string {
	s := fmt.Sprintf("%d %s %s", k.Styles, k.Kind, plural(k.Styles, "style", "styles"))
	if k.UsedOnce > 0 {
		s += fmt.Sprintf(", %d used once", k.UsedOnce)
	}
	if len(k.DrawnBy) > 0 {
		names := k.DrawnBy
		more := ""
		if len(names) > 8 {
			names, more = names[:8], fmt.Sprintf(" and %d more", len(names)-8)
		}
		s += fmt.Sprintf(", drawn separately by %d components: %s%s", len(k.DrawnBy), strings.Join(names, ", "), more)
	}
	return s
}

// Headline is the library in a few lines, for the panel and the tool.
func (s *Summary) Headline() []string {
	fonts := fmt.Sprintf("%d %s", len(s.Families), plural(len(s.Families), "font family", "font families"))
	if n := s.FontFallbacks(); n > 0 {
		fonts += fmt.Sprintf(", %d not drawn as asked", n)
	}
	out := []string{fmt.Sprintf("%d %s and %d %s", s.Pages, plural(s.Pages, "page", "pages"), len(s.Components), plural(len(s.Components), "component", "components")), fonts}
	for _, k := range s.KindStyles {
		if k.Kind != "link" {
			out = append(out, k.String())
		}
	}
	return append(out, fmt.Sprintf("%d %s, %d off-system %s", len(s.Colors), plural(len(s.Colors), "color", "colors"), len(s.Outliers), plural(len(s.Outliers), "value", "values")))
}

// Report is the library's findings as text, worst first, for an AI assistant
// to work through.
func (s *Summary) Report() string {
	const most = 40
	var b strings.Builder
	for _, l := range s.Headline() {
		fmt.Fprintf(&b, "- %s\n", l)
	}
	n := 0
	add := func(title, fix, where string) {
		if n++; n > most {
			return
		}
		fmt.Fprintf(&b, "\n%d. %s\n   Fix: %s\n", n, title, fix)
		if where != "" {
			fmt.Fprintf(&b, "   Where: %s\n", where)
		}
	}
	at := func(ex []Example, routes []string) string {
		if len(ex) == 0 {
			return strings.Join(routes, ", ")
		}
		var out []string
		for _, e := range ex {
			out = append(out, e.Path+" "+e.Sel)
		}
		return strings.Join(out, "; ")
	}
	for _, f := range s.Fonts {
		if f.Fallback != "" {
			add(fmt.Sprintf("%s is asked for and %s is drawn", f.Fallback, f.DrawnText()), f.Fix, at(f.Examples, f.Routes))
		}
	}
	for _, o := range s.Outliers {
		add(o.Why, o.Fix, at(o.Examples, o.Routes))
	}
	for _, k := range s.KindStyles {
		if len(k.DrawnBy) > 0 {
			add(k.String(), "use one shared "+k.Kind+" component in all of them", "")
		}
	}
	if n > most {
		fmt.Fprintf(&b, "\nand %d more\n", n-most)
	}
	if d := s.DifferenceCount(); d > 0 {
		fmt.Fprintf(&b, "\n%d spacing %s: summary section differences lists them.\n", d, plural(d, "difference", "differences"))
	}
	if len(s.Gaps) > 0 {
		fmt.Fprintf(&b, "\nNot covered: %s\n", strings.Join(s.Gaps, "; "))
	}
	return b.String()
}

// DrawnBy reports whether a framework component of this name draws the variant.
func (v *Variant) DrawnBy(name string) bool {
	return slices.ContainsFunc(v.Owners, func(o Owner) bool { return o.Name == name })
}

// PageUse is what one page shows of the library.
type PageUse struct {
	Route      string   `json:"route"`
	Path       string   `json:"path"`
	Components []string `json:"components,omitempty"`
	TextStyles []string `json:"text_styles,omitempty"`
	Fonts      []string `json:"fonts,omitempty"`
	Colors     []string `json:"colors,omitempty"`
	OffSystem  []string `json:"off_system,omitempty"`
}

// OnPage lists what the library has from one route, nil when it has no such page.
func (s *Summary) OnPage(route string) *PageUse {
	i := slices.IndexFunc(s.Routes, func(r RouteInfo) bool { return r.Route == route })
	if i < 0 {
		return nil
	}
	p := &PageUse{Route: route, Path: s.Routes[i].Path}
	here := func(routes []string) bool { return slices.Contains(routes, route) }
	for _, c := range s.Components {
		for _, v := range c.Variants {
			if here(v.Routes) {
				p.Components = append(p.Components, v.Name)
			}
		}
	}
	for _, t := range s.TextStyles {
		if here(t.Routes) {
			p.TextStyles = append(p.TextStyles, t.Name)
		}
	}
	for _, f := range s.Fonts {
		if here(f.Routes) {
			p.Fonts = append(p.Fonts, f.DrawnText())
		}
	}
	for _, c := range s.Colors {
		if here(c.Routes) {
			p.Colors = append(p.Colors, c.Value)
		}
	}
	for _, o := range s.Outliers {
		if here(o.Routes) {
			p.OffSystem = append(p.OffSystem, o.Why)
		}
	}
	return p
}
