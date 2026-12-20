package figmaexport

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode/utf16"
)

func (e *Export) limit(n *Node, property, css, did, why, tier string) {
	id := n.ID
	if refs := n.refs(); len(refs) > 0 {
		id = refs[0]
	}
	e.Limits = append(e.Limits, Limit{id, n.Name, n.ID, property, css, tier, did, why})
}

func (e *Export) recordFonts(res []Resolved) error {
	nodes := flatten(e.Plan.Root)
	specs := fonts(nodes)
	if len(specs) != len(res) {
		return invalid
	}
	e.Fonts = res
	for i, r := range res {
		if !validName(r.Family) || !validName(r.Style) || !one(r.Why, "family weight exact") {
			return invalid
		}
		if r.Why == "exact" {
			continue
		}
		spec := specs[i]
		for _, n := range nodes {
			if slices.ContainsFunc(styles(n), func(s Style) bool { return ascii(s.Font) == ascii(spec) }) {
				e.limit(n, "font", fmt.Sprintf("%s %g", spec.Families[0], spec.Weight), "Used "+r.Family+" "+r.Style+".", "Figma does not have this "+r.Why+".", "approximates")
			}
		}
	}
	e.FontLimits = len(e.Limits) - len(e.Plan.Limits)
	return nil
}

// skip says which differences to blame on a replaced font.
type skip struct{ position, size bool }

// exceptions are the layers whose size or place a replaced font may change.
func (e *Export) exceptions(idx treeIndex) map[string]skip {
	inFlow := func(n, c *Node) bool {
		return n.Layout != nil && n.Layout.Mode != "NONE" && c.LayoutPositioning != "ABSOLUTE"
	}
	resized := map[string]bool{}
	nodes := flatten(e.Plan.Root)
	for _, n := range slices.Backward(nodes) {
		sub := false
		for _, s := range styles(n) {
			sub = sub || e.Fonts[idx.fonts[ascii(s.Font)]].Why != "exact"
		}
		// A frame of fixed size stays as it is, whatever its text does.
		if n.SizingH == "HUG" || n.SizingV == "HUG" {
			for _, c := range n.Children {
				sub = sub || inFlow(n, c) && resized[c.ID]
			}
		}
		resized[n.ID] = sub
	}
	out := map[string]skip{e.Plan.Root.ID: {size: resized[e.Plan.Root.ID]}}
	for _, n := range nodes {
		moved := false
		// Anything but a start alignment also moves the layers before the resized one.
		if l := n.Layout; l != nil && (l.Mode == "GRID" || !optional(l.PrimaryAxisAlignItems, "MIN") || !optional(l.CounterAxisAlignItems, "MIN")) {
			moved = slices.ContainsFunc(n.Children, func(c *Node) bool { return inFlow(n, c) && resized[c.ID] })
		}
		for _, c := range n.Children {
			out[c.ID] = skip{out[n.ID].position || moved && inFlow(n, c), resized[c.ID]}
			moved = moved || inFlow(n, c) && resized[c.ID]
		}
	}
	return out
}

type textRun struct {
	start int
	font  Resolved
	size  float64
}

func (r textRun) String() string {
	return fmt.Sprintf("%s %s %g px", r.font.Family, r.font.Style, math.Round(r.size*100)/100)
}

func (r textRun) same(o textRun) bool {
	return r.font.Family == o.font.Family && r.font.Style == o.font.Style && math.Abs(r.size-o.size) <= 0.01 // Figma keeps sizes as 32-bit floats
}

// textRuns is where the font or size changes in a text layer, as Figma reports it.
func (e *Export) textRuns(t *Text, idx treeIndex) []textRun {
	run := func(start int, s Style) textRun {
		return textRun{start, e.Fonts[idx.fonts[ascii(s.Font)]], s.Size}
	}
	at := make([]textRun, len(utf16.Encode([]rune(t.Chars))))
	for i := range at {
		at[i] = run(i, t.Style)
	}
	for _, r := range t.Ranges {
		for i := r.Range[0]; i < r.Range[1]; i++ {
			at[i] = run(i, r.Style)
		}
	}
	return slices.CompactFunc(at, textRun.same)
}

func sameFonts(want, got []textRun, sameText bool) bool {
	if sameText {
		return slices.EqualFunc(want, got, func(a, b textRun) bool { return a.start == b.start && a.same(b) })
	}
	// Changed text can shift run boundaries. Compare only matching starts.
	for _, r := range want {
		for len(got) > 0 && got[0].start < r.start {
			got = got[1:]
		}
		if len(got) > 0 && got[0].start == r.start && !r.same(got[0]) {
			return false
		}
	}
	return true
}

func parseRuns(v any) ([]textRun, bool) {
	list, ok := v.([]any)
	var out []textRun
	for _, item := range list {
		f, _ := item.([]any)
		if len(f) != 4 {
			return nil, false
		}
		start, a := f[0].(float64)
		family, b := f[1].(string)
		style, c := f[2].(string)
		size, d := f[3].(float64)
		if !a || !b || !c || !d {
			return nil, false
		}
		out = append(out, textRun{int(start), Resolved{Family: family, Style: style}, size})
	}
	return out, ok
}

func (idx treeIndex) box(n *Node) Box {
	if n.Box != nil {
		return *n.Box
	}
	b := Box{n.X, n.Y, n.W, n.H}
	for a := idx.parent[n.ID]; a != nil; a = idx.parent[a.ID] {
		b.X += a.X
		b.Y += a.Y
	}
	return b
}

// bounds is the upright rectangle around a layer, which is what Figma reports.
// The plan keeps each box as it lies before it and its parents are rotated.
func (idx treeIndex) bounds(n *Node) Box {
	b := idx.box(n)
	x, y, turn := b.X+b.W/2, b.Y+b.H/2, 0.0
	for a := n; a != nil; a = idx.parent[a.ID] {
		if a.Rotation == 0 {
			continue
		}
		t := -a.Rotation * math.Pi / 180
		p := idx.box(a)
		cx, cy := p.X+p.W/2, p.Y+p.H/2
		dx, dy := x-cx, y-cy
		x, y = cx+dx*math.Cos(t)-dy*math.Sin(t), cy+dx*math.Sin(t)+dy*math.Cos(t)
		turn += t
	}
	c, s := math.Abs(math.Cos(turn)), math.Abs(math.Sin(turn))
	w, h := b.W*c+b.H*s, b.W*s+b.H*c
	return Box{x - w/2, y - h/2, w, h}
}

func (e *Export) compare(group []*Node, rows [][]any) error {
	nodes := flatten(e.Plan.Root)
	if len(e.Fonts) != len(fonts(nodes)) || len(group) != len(rows) {
		return invalid
	}
	idx := indexTree(nodes)
	exceptions := e.exceptions(idx)
	byID := map[string]*Node{}
	for _, n := range group {
		byID[n.ID] = n
	}
	for _, row := range rows {
		if len(row) != 5 && len(row) != 7 {
			return invalid
		}
		id, _ := row[0].(string)
		n := byID[id]
		delete(byID, id)
		if n == nil || (n.Text != nil) != (len(row) == 7) {
			return invalid
		}
		mismatch := func(k, page, figma, why string) {
			e.limit(n, k, page, "Figma has "+figma+".", why, "approximates")
		}
		if t := n.Text; t != nil {
			hash, ok := row[1].(string)
			got, rok := parseRuns(row[2])
			if !ok || !rok {
				return invalid
			}
			sameText := hash == checksum(t.Chars)
			if !sameText {
				mismatch("text content", "the page's text", "different text", "Compare this layer with the page and correct it.")
			}
			want := e.textRuns(t, idx)
			if !sameFonts(want, got, sameText) {
				figma := describe(got)
				if figma == describe(want) {
					figma = "the same styles on different words"
				}
				mismatch("font", describe(want), figma, "Select the text in Figma and set the page's font and size.")
			}
		}
		v := row[len(row)-4:]
		var actual [4]float64
		for i, x := range v {
			num, ok := x.(float64)
			if !ok {
				return invalid
			}
			actual[i] = num
		}
		b := idx.bounds(n)
		skip := exceptions[id]
		moved := math.Abs(actual[0]-b.X) > 2 || math.Abs(actual[1]-b.Y) > 2
		resized := math.Abs(actual[2]-b.W) > 2 || math.Abs(actual[3]-b.H) > 2
		if moved && skip.position || resized && skip.size {
			e.FontShifted = append(e.FontShifted, id)
		}
		if moved && !skip.position {
			mismatch("position", fmt.Sprintf("%.0f px across, %.0f px down", b.X, b.Y), fmt.Sprintf("%.0f across, %.0f down", actual[0], actual[1]), "Figma laid out the layers around it differently.")
		}
		if resized && !skip.size {
			mismatch("size", fmt.Sprintf("%.0f x %.0f px", b.W, b.H), fmt.Sprintf("%.0f x %.0f", actual[2], actual[3]), "Figma measured its contents differently.")
		}
	}
	return nil
}

func describe(runs []textRun) string {
	var out []string
	for _, r := range runs {
		if s := r.String(); !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	if len(out) > 4 {
		out = append(out[:4], "more")
	}
	return strings.Join(out, ", ")
}

func (e *Export) counts() (int, int, int) {
	layers := map[string]bool{}
	miss := 0
	for _, l := range e.Limits {
		layers[l.PlanNode] = true
		if l.Tier == "does not map" {
			miss++
		}
	}
	return len(e.Limits) - miss, miss, len(layers)
}

func (e *Export) done() string {
	if e.Status == "discarded" {
		return "Discarded " + e.Name + "."
	}
	a, m, _ := e.counts()
	labels := e.labels()
	var b strings.Builder
	fmt.Fprintf(&b, "Built %s in Figma: %s. %s approximated, %d not carried over.\n", e.Name, plural(len(e.Nodes), "layer"), plural(a, "value"), m)
	if count := len(e.FontShifted); count > 0 {
		fmt.Fprintf(&b, "%s moved or changed size, probably because of the replacement font.\n", plural(count, "layer"))
	}
	for _, g := range e.grouped("does not map") {
		name := labels[g.layers[0]]
		if n := len(g.layers) - 1; n > 0 {
			name += " and " + plural(n, "more layer")
		}
		for _, line := range g.entries {
			fmt.Fprintf(&b, "%s - %s\n", name, line)
		}
	}
	fmt.Fprintf(&b, "https://www.figma.com/design/%s?node-id=%s\nThe frame 'agnt: what did not map' beside it lists them all.", e.FileKey, strings.ReplaceAll(e.Nodes[e.Plan.Root.ID].FigmaNodeID, ":", "-"))
	return b.String()
}
