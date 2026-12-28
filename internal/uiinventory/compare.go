package uiinventory

import (
	"fmt"
	"slices"
	"strings"
)

// Count is one number before and after.
type Count struct {
	Label  string `json:"label"`
	Before int    `json:"before"`
	After  int    `json:"after"`
}

// FindingChange is what happened to one finding.
type FindingChange struct {
	Status string `json:"status"` // fixed, changed, unchanged, new
	Title  string `json:"title"`
}

// Comparison is the difference between two inventories.
type Comparison struct {
	Before   string          `json:"before"`
	After    string          `json:"after"`
	Warnings []string        `json:"warnings,omitempty"`
	Counts   []Count         `json:"counts"`
	Removed  []string        `json:"removed,omitempty"`
	Added    []string        `json:"added,omitempty"`
	Findings []FindingChange `json:"findings,omitempty"`
}

// Counts are the numbers an audit is judged by.
func (inv *Inventory) Counts() []Count {
	var out []Count
	add := func(label string, n int) { out = append(out, Count{Label: label, Before: n}) }
	add("font families", len(inv.Families()))
	add("type styles", len(inv.Fonts))
	for _, k := range Kinds {
		add(k+" styles", len(inv.Resting(k)))
	}
	add("colours", len(inv.Colors()))
	for _, r := range []string{"radius", "shadow", "spacing"} {
		add(r+" values", len(inv.TokensOf(r)))
	}
	add("near-duplicate pairs", len(inv.Near))
	return out
}

// Compare reports what changed from before to after. Two inventories of
// different pages or widths are still compared, with a warning: fewer styles
// because fewer pages were opened is not a clean-up.
func Compare(before, after *Inventory) *Comparison {
	c := &Comparison{Before: before.Name, After: after.Name, Counts: before.Counts()}
	for i, a := range after.Counts() {
		c.Counts[i].After = a.Before
	}
	pages := func(inv *Inventory) (tpls []string, widths []int) {
		for _, p := range inv.Pages {
			tpls = append(tpls, p.Template)
			for _, w := range p.Widths {
				if b := bucket(w); !slices.Contains(widths, b) {
					widths = append(widths, b)
				}
			}
		}
		slices.Sort(widths)
		return tpls, widths
	}
	bp, bw := pages(before)
	ap, aw := pages(after)
	if miss := without(bp, ap); len(miss) > 0 {
		c.Warnings = append(c.Warnings, "only in "+before.Name+": "+strings.Join(miss, ", ")+". Counts that fell may be pages not opened, not styles removed.")
	}
	if extra := without(ap, bp); len(extra) > 0 {
		c.Warnings = append(c.Warnings, "only in "+after.Name+": "+strings.Join(extra, ", ")+". Counts that rose may come from these pages.")
	}
	if !slices.Equal(bw, aw) {
		c.Warnings = append(c.Warnings, "the two were measured at different window widths")
	}
	for i := range before.Variants {
		if v := &before.Variants[i]; v.State == "" && after.Variant(v.ID) == nil {
			c.Removed = append(c.Removed, whereLine(v))
		}
	}
	for i := range after.Variants {
		if v := &after.Variants[i]; v.State == "" && before.Variant(v.ID) == nil {
			c.Added = append(c.Added, whereLine(v))
		}
	}
	old := map[string]string{}
	for _, f := range before.Findings {
		old[f.Key] = f.Title
	}
	left := map[string]bool{}
	for _, f := range after.Findings {
		was, ok := old[f.Key]
		left[f.Key] = true
		switch {
		case !ok:
			c.Findings = append(c.Findings, FindingChange{"new", f.Title})
		case was == f.Title:
			c.Findings = append(c.Findings, FindingChange{"unchanged", f.Title})
		default:
			c.Findings = append(c.Findings, FindingChange{"changed", was + " → " + f.Title})
		}
	}
	for _, f := range before.Findings {
		if !left[f.Key] {
			c.Findings = append(c.Findings, FindingChange{"fixed", f.Title})
		}
	}
	return c
}

func without(a, b []string) []string {
	var out []string
	for _, x := range a {
		if !slices.Contains(b, x) {
			out = append(out, x)
		}
	}
	return out
}

// Text is the comparison as the tool and the panel print it.
func (c *Comparison) Text() string {
	var b strings.Builder
	fmt.Fprintf(&b, "UI inventory %q to %q\n", c.Before, c.After)
	for _, w := range c.Warnings {
		fmt.Fprintf(&b, "WARNING: %s\n", w)
	}
	for _, n := range c.Counts {
		if n.Before == 0 && n.After == 0 {
			continue
		}
		fmt.Fprintf(&b, "  %s: %d → %d\n", n.Label, n.Before, n.After)
	}
	list := func(head string, items []string) {
		if len(items) == 0 {
			return
		}
		fmt.Fprintf(&b, "%s (%d):\n", head, len(items))
		for i, s := range items {
			if i == 20 {
				fmt.Fprintf(&b, "  and %d more\n", len(items)-i)
				break
			}
			fmt.Fprintf(&b, "  - %s\n", s)
		}
	}
	list("styles gone", c.Removed)
	list("styles new", c.Added)
	for _, f := range c.Findings {
		fmt.Fprintf(&b, "  [%s] %s\n", f.Status, f.Title)
	}
	return b.String()
}
