package figmaexport

import (
	"fmt"
	"math"
	"strings"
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
	found:
		for _, n := range nodes {
			for _, s := range styles(n) {
				if ascii(s.Font) == ascii(spec) {
					e.limit(n, "font", fmt.Sprintf("%s %g", spec.Families[0], spec.Weight), "Used "+r.Family+" "+r.Style+".", "Figma does not have this "+r.Why+". Sizes and positions that depend on this text were not checked.", "approximates")
					break found
				}
			}
		}
	}
	return nil
}

type skip struct{ position, size bool }

func (e *Export) exceptions(idx treeIndex) map[string]skip {
	out := map[string]skip{}
	var visit func(*Node, bool, bool) bool
	visit = func(n *Node, shifted, rotated bool) bool {
		rotated = rotated || n.Rotation != 0
		sub := false
		for _, s := range styles(n) {
			if e.Fonts[idx.fonts[ascii(s.Font)]].Why != "exact" {
				sub = true
			}
		}
		skipSize := rotated || sub
		skipPos := rotated || sub || shifted
		for _, c := range n.Children {
			auto := n.Layout != nil && n.Layout.Mode != "NONE" && c.LayoutPositioning != "ABSOLUTE"
			if visit(c, shifted || auto && sub, rotated) && auto {
				sub = true
			}
		}
		out[n.ID] = skip{skipPos, skipSize || sub && (n.SizingH == "HUG" || n.SizingV == "HUG")}
		return sub
	}
	visit(e.Plan.Root, false, false)
	return out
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
		if len(row) != 5 && len(row) != 10 {
			return invalid
		}
		id, _ := row[0].(string)
		n := byID[id]
		delete(byID, id)
		if n == nil || (n.Text != nil) != (len(row) == 10) {
			return invalid
		}
		mismatch := func(k string, expected, got any) {
			e.limit(n, k, fmt.Sprint(expected), fmt.Sprintf("Figma returned %v.", got), "The page has a different value.", "approximates")
		}
		if t := n.Text; t != nil {
			hash, ok := row[1].(string)
			family, fok := row[2].(string)
			style, sok := row[3].(string)
			size, zok := row[4].(float64)
			segments, cok := row[5].(float64)
			if !ok || !fok || !sok || !zok || !cok || segments < 0 || segments != math.Trunc(segments) {
				return invalid
			}
			if hash != checksum(t.Chars) {
				mismatch("text content", checksum(t.Chars), hash)
			}
			first := t.Style
			for _, r := range t.Ranges {
				if r.Range[0] == 0 {
					first = r.Style
				}
			}
			f := e.Fonts[idx.fonts[ascii(first.Font)]]
			if f.Family != family || f.Style != style || math.Abs(first.Size-size) > 0.01 { // Figma keeps sizes as 32-bit floats
				mismatch("font", fmt.Sprintf("%s %s %g", f.Family, f.Style, first.Size), fmt.Sprintf("%s %s %g", family, style, size))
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
		b := n.Box
		if b == nil {
			b = &Box{n.X, n.Y, n.W, n.H}
			for a := idx.parent[id]; a != nil; a = idx.parent[a.ID] {
				b.X += a.X
				b.Y += a.Y
			}
		}
		skip := exceptions[id]
		if !skip.position && (math.Abs(actual[0]-b.X) > 2 || math.Abs(actual[1]-b.Y) > 2) {
			mismatch("position", []float64{b.X, b.Y}, actual[:2])
		}
		if !skip.size && (math.Abs(actual[2]-b.W) > 2 || math.Abs(actual[3]-b.H) > 2) {
			mismatch("size", []float64{b.W, b.H}, actual[2:])
		}
	}
	return nil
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
	for _, l := range e.Limits {
		if l.Tier == "does not map" {
			fmt.Fprintf(&b, "%s - %s\n", labels[l.PlanNode], entry(l))
		}
	}
	fmt.Fprintf(&b, "https://www.figma.com/design/%s?node-id=%s\nThe frame 'agnt: what did not map' beside it lists them all.", e.FileKey, strings.ReplaceAll(e.Nodes[e.Plan.Root.ID].FigmaNodeID, ":", "-"))
	return b.String()
}
