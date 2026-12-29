package designlib

import (
	"fmt"
	"slices"
	"strings"
)

// CompareCount is one number of two libraries.
type CompareCount struct {
	Label  string `json:"label"`
	Before int    `json:"before"`
	After  int    `json:"after"`
}

// FindingChange is what became of one finding: "fixed", "changed",
// "unchanged", "new", or "not_checked" when the pages that showed it are not in
// the second library.
type FindingChange struct {
	Status string `json:"status"`
	Title  string `json:"title"`
}

// Comparison is the difference between two libraries.
type Comparison struct {
	Before   string          `json:"before"`
	After    string          `json:"after"`
	Warnings []string        `json:"warnings,omitempty"`
	Counts   []CompareCount  `json:"counts"`
	Removed  []string        `json:"removed,omitempty"` // component styles only in before
	Added    []string        `json:"added,omitempty"`
	Findings []FindingChange `json:"findings,omitempty"`
}

func (s *Summary) counts() []CompareCount {
	var out []CompareCount
	add := func(label string, n int) { out = append(out, CompareCount{Label: label, Before: n}) }
	add("font families", len(s.Families))
	add("fonts not drawn as asked", s.FontFallbacks())
	add("text styles", len(s.TextStyles))
	kinds := map[string]int{}
	for _, c := range s.Components {
		kinds[c.Kind] += len(c.Variants)
	}
	names := make([]string, 0, len(ComponentKinds))
	for k := range ComponentKinds {
		names = append(names, k)
	}
	slices.Sort(names)
	for _, k := range names {
		add(k+" styles", kinds[k])
	}
	add("colors", len(s.Colors))
	add("gradients", len(s.Gradients))
	add("spacing values", len(s.Spacing))
	add("radii", len(s.Radii))
	add("shadows", len(s.Shadows))
	add("spacing differences", s.DifferenceCount())
	add("off-system values", len(s.Outliers))
	return out
}

type compareFinding struct {
	key, title string
	routes     []string
}

func (s *Summary) compareFindings() []compareFinding {
	var out []compareFinding
	for _, f := range s.Fonts {
		if f.Fallback != "" {
			out = append(out, compareFinding{"font:" + f.Fallback + ":" + f.DrawnText(), fmt.Sprintf("%s is asked for and %s is drawn, %d× on %d %s", f.Fallback, f.DrawnText(), f.Uses, f.Pages, plural(f.Pages, "page", "pages")), f.Routes})
		}
	}
	for _, o := range s.Outliers {
		value := o.Value
		if o.FP != "" {
			value = o.FP // a variant's name can change with what is beside it
		}
		out = append(out, compareFinding{o.Kind + ":" + value, fmt.Sprintf("%s (%d×)", o.Why, o.Uses), o.Routes})
	}
	return out
}

// Compare reports what changed from before to after. Libraries of different
// pages or window widths are still compared, with a warning: fewer styles
// because fewer pages were opened is not a clean-up.
func Compare(beforeName string, before *Summary, afterName string, after *Summary) *Comparison {
	c := &Comparison{Before: beforeName, After: afterName, Counts: before.counts()}
	for i, a := range after.counts() {
		c.Counts[i].After = a.Before
	}
	routes := func(s *Summary) (out []string) {
		for _, r := range s.Routes {
			out = append(out, r.Route)
		}
		return out
	}
	br, ar := routes(before), routes(after)
	if miss := without(br, ar); len(miss) > 0 {
		c.Warnings = append(c.Warnings, "only in "+beforeName+": "+strings.Join(miss, ", ")+". Counts that fell may be pages that were not read, not styles that were removed.")
	}
	if extra := without(ar, br); len(extra) > 0 {
		c.Warnings = append(c.Warnings, "only in "+afterName+": "+strings.Join(extra, ", ")+". Counts that rose may come from these pages.")
	}
	if !slices.Equal(before.Widths, after.Widths) {
		c.Warnings = append(c.Warnings, "the two were read at different window widths")
	}
	c.Removed, c.Added = stylesOnlyIn(before, after), stylesOnlyIn(after, before)

	old := map[string]string{}
	was := before.compareFindings()
	for _, f := range was {
		old[f.key] = f.title
	}
	still := map[string]bool{}
	for _, f := range after.compareFindings() {
		still[f.key] = true
		title, known := old[f.key]
		switch {
		case !known:
			c.Findings = append(c.Findings, FindingChange{"new", f.title})
		case title == f.title:
			c.Findings = append(c.Findings, FindingChange{"unchanged", f.title})
		default:
			c.Findings = append(c.Findings, FindingChange{"changed", title + " → " + f.title})
		}
	}
	for _, f := range was {
		if still[f.key] {
			continue
		}
		status := "fixed"
		if len(f.routes) > 0 && len(without(f.routes, ar)) == len(f.routes) {
			status = "not_checked"
		}
		c.Findings = append(c.Findings, FindingChange{status, f.title})
	}
	return c
}

// stylesOnlyIn lists a's component variants that b does not have.
func stylesOnlyIn(a, b *Summary) []string {
	has := map[string]bool{}
	for _, c := range b.Components {
		for _, v := range c.Variants {
			has[v.FP] = true
		}
	}
	var out []string
	for _, c := range a.Components {
		for _, v := range c.Variants {
			if has[v.FP] {
				continue
			}
			line := fmt.Sprintf("%s %s: %d× on %s", c.Kind, v.Name, v.Uses, strings.Join(v.Routes, ", "))
			if len(v.Owners) > 0 {
				line += ", drawn by " + ownerNames(v.Owners)
			}
			out = append(out, line)
		}
	}
	return out
}

func ownerNames(owners []Owner) string {
	names := make([]string, len(owners))
	for i, w := range owners {
		names[i] = w.Name
	}
	return strings.Join(names, ", ")
}

// Text is the comparison as the tool and the panel print it.
func (c *Comparison) Text() string {
	var b strings.Builder
	fmt.Fprintf(&b, "Design library %q to %q\n", c.Before, c.After)
	for _, w := range c.Warnings {
		fmt.Fprintf(&b, "WARNING: %s\n", w)
	}
	for _, n := range c.Counts {
		if n.Before != 0 || n.After != 0 {
			fmt.Fprintf(&b, "  %s: %d → %d\n", n.Label, n.Before, n.After)
		}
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
	for i, f := range c.Findings {
		if i == 60 {
			fmt.Fprintf(&b, "  and %d more findings\n", len(c.Findings)-i)
			break
		}
		fmt.Fprintf(&b, "  [%s] %s\n", strings.ReplaceAll(f.Status, "_", " "), f.Title)
	}
	return b.String()
}

// CompareNamed compares two libraries by name, opened by open. An empty name
// is the project's own library.
func CompareNamed(open func(name string) (*Store, error), before, after string) (*Comparison, error) {
	name := func(s string) string {
		if s == "" {
			return CurrentLibrary
		}
		return s
	}
	before, after = name(before), name(after)
	if before == after {
		return nil, fmt.Errorf("compare needs two different libraries, not %q twice", before)
	}
	var sums [2]*Summary
	for i, n := range []string{before, after} {
		st, err := open(n)
		if err != nil {
			return nil, err
		}
		if sums[i] = st.Summary(); sums[i].Pages == 0 {
			return nil, fmt.Errorf("the library %q is empty: crawl first", n)
		}
	}
	return Compare(before, sums[0], after, sums[1]), nil
}
