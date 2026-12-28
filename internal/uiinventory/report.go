package uiinventory

import (
	"fmt"
	"maps"
	"slices"
	"strings"
)

// Report is the audit as text, for the AI and for the panel's hand-over.
func (inv *Inventory) Report() string {
	var b strings.Builder
	fmt.Fprintf(&b, "UI inventory %q: %s\n", inv.Name, strings.Join(inv.Headline(), "; "))
	if len(inv.Findings) == 0 {
		b.WriteString("no findings\n")
	} else {
		fmt.Fprintf(&b, "%s:\n", plural(len(inv.Findings), "finding"))
	}
	for i, f := range inv.Findings {
		fmt.Fprintf(&b, "\n%d. %s\n", i+1, f.Title)
		for _, e := range f.Evidence {
			fmt.Fprintf(&b, "   - %s\n", e)
		}
		fmt.Fprintf(&b, "   fix: %s\n", f.Fix)
	}
	if len(inv.Limits) > 0 {
		b.WriteString("\nnot seen or left out:\n")
		for _, l := range inv.Limits {
			fmt.Fprintf(&b, "  - %s\n", l)
		}
	}
	return b.String()
}

// Show prints the part of the inventory a query names: a kind ("button"), a
// variant (its name or id), "fonts", "colors", a component or a page template.
func (inv *Inventory) Show(what string) (string, error) {
	var b strings.Builder
	w := strings.ToLower(strings.TrimSpace(what))
	switch {
	case slices.Contains(Kinds, strings.TrimSuffix(w, "s")):
		for i := range inv.Variants {
			if v := &inv.Variants[i]; v.Kind == strings.TrimSuffix(w, "s") {
				b.WriteString(variantText(v, false))
			}
		}
		if b.Len() == 0 {
			return "none measured\n", nil
		}
		return b.String(), nil
	case w == "font" || w == "fonts":
		for i := range inv.Fonts {
			f := &inv.Fonts[i]
			fmt.Fprintf(&b, "%s %s weight %s line height %s: %s on %s", familyText(f.Family), f.Size, f.Weight, f.LineHeight, times(f.Count), pageList(f.Pages))
			if m := f.Fallback(); m != "" {
				fmt.Fprintf(&b, " (asked for %s)", m)
			}
			b.WriteString("\n")
		}
		return b.String(), nil
	case w == "color" || w == "colors" || w == "colours" || w == "tokens":
		for _, t := range inv.Tokens {
			fmt.Fprintf(&b, "%s %s: %s on %s\n", t.Role, t.Value, times(t.Count), pageList(t.Pages))
		}
		return b.String(), nil
	}
	for i := range inv.Variants {
		if v := &inv.Variants[i]; v.ID == what || strings.EqualFold(v.Name, what) {
			return variantText(v, true), nil
		}
	}
	for _, c := range inv.Components() {
		if strings.EqualFold(c.Name, what) {
			fmt.Fprintf(&b, "%s %s\non %s\n", c.Name, sourceText(c.Source), strings.Join(c.Pages, ", "))
			for _, v := range c.Variants {
				b.WriteString(variantText(v, false))
			}
			return b.String(), nil
		}
	}
	for _, p := range inv.Pages {
		if p.Template == what {
			fmt.Fprintf(&b, "%s: %d measurement(s) at widths %v\n", p.Template, p.Captures, p.Widths)
			for i := range inv.Variants {
				v := &inv.Variants[i]
				for _, u := range v.Pages {
					if u.Page == p.Template {
						fmt.Fprintf(&b, "%s: %s here%s\n", v.Name, times(u.N), drawnBy(v))
					}
				}
			}
			return b.String(), nil
		}
	}
	return "", fmt.Errorf("nothing called %q: use a kind (%s), fonts, colors, a style name like \"Button 2\", a component, or a page", what, strings.Join(Kinds, ", "))
}

func familyText(f string) string {
	if f == "" {
		return "unknown font"
	}
	return f
}

func sourceText(s string) string {
	if s == "" {
		return "(source file unknown)"
	}
	return "(" + s + ")"
}

func variantText(v *Variant, full bool) string {
	var b strings.Builder
	head := v.Name
	if v.Sub != "" {
		head += " (" + v.Sub + ")"
	}
	if v.State != "" {
		head += " [" + v.State + "]"
	}
	fmt.Fprintf(&b, "%s: used %s on %s%s\n", head, times(v.Count), pageList(v.Pages), drawnBy(v))
	for _, p := range slices.Sorted(maps.Keys(v.Style)) {
		fmt.Fprintf(&b, "    %s: %s\n", p, v.Style[p])
	}
	if !full {
		return b.String()
	}
	for _, st := range slices.Sorted(maps.Keys(v.Declared)) {
		fmt.Fprintf(&b, "  :%s, declared in CSS, not measured\n", st)
		for _, p := range slices.Sorted(maps.Keys(v.Declared[st])) {
			fmt.Fprintf(&b, "    %s: %s\n", p, v.Declared[st][p])
		}
	}
	for _, s := range v.Samples {
		comp := s.Component
		if comp == "" {
			comp = "unknown component"
		}
		fmt.Fprintf(&b, "  at %s  %s  %s %s\n", s.Page, s.Selector, comp, sourceText(s.Source))
	}
	if v.SamplesDropped > 0 {
		fmt.Fprintf(&b, "  and %d more place(s)\n", v.SamplesDropped)
	}
	return b.String()
}
