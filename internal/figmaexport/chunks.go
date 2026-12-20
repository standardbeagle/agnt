package figmaexport

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
)

// A preorder interval [start,end) intersects a subtree iff its root is
// in the interval, or it is a still-open ancestor of the first node.
type treeIndex struct {
	parent map[string]*Node
	end    map[string]int
	fonts  map[string]int
}

func indexTree(nodes []*Node) treeIndex {
	idx := treeIndex{map[string]*Node{}, map[string]int{}, map[string]int{}}
	for i, f := range fonts(nodes) {
		idx.fonts[ascii(f)] = i
	}
	for i := len(nodes) - 1; i >= 0; i-- {
		n := nodes[i]
		idx.end[n.ID] = i + 1
		for _, c := range n.Children {
			idx.parent[c.ID] = n
			idx.end[n.ID] = idx.end[c.ID]
		}
	}
	return idx
}

func (e *Export) builds(nodes []*Node, ids []string) ([]job, error) {
	idx := indexTree(nodes)
	// Size every candidate with the same ids, including parents still to be built.
	estimate := *e
	id := strings.Repeat("0", 40)
	estimate.Resources = Resources{Notes: id, Staging: id, Images: map[string]string{}, Vars: map[string]string{}}
	for _, img := range ids {
		estimate.Resources.Images[img] = id
	}
	for i, v := range e.Plan.Vars {
		// Distinct variables must stay distinct in the list of used ids.
		estimate.Resources.Vars[v.DeclID] = fmt.Sprintf("VariableID:%040d", i)
	}
	estimate.Nodes = map[string]Correspondence{}
	for _, n := range nodes {
		estimate.Nodes[n.ID] = Correspondence{FigmaNodeID: id}
	}
	overhead := len(source("build")) + len(source("common")) + len(source("hash")) + 400
	most := 50000
	if e.Resources.Notes == "" {
		// A replaced font is noted on its layer later. Leave room, so a build that starts can finish.
		most -= 2000
	}
	var out []job
	for start := 0; start < len(nodes); {
		best := start
		lo, hi := start+1, min(start+50, len(nodes))
		for lo <= hi {
			end := (lo + hi) / 2
			j := estimate.fragment(idx, nodes[start:end], end, len(out)+1, ids)
			size := len(ascii(j.payload)) + overhead
			if size <= 30000 || end == start+1 && size <= most {
				best = end
				lo = end + 1
			} else {
				hi = end - 1
			}
		}
		if best == start {
			return nil, fmt.Errorf("layer %q exceeds the 50000 character Figma call limit. Split the text or simplify the SVG and try again", nodes[start].Name)
		}
		out = append(out, e.fragment(idx, nodes[start:best], best, len(out)+1, ids))
		start = best
	}
	return out, nil
}

func (e *Export) fragment(idx treeIndex, group []*Node, end, num int, ids []string) job {
	j := e.newJob("build", num)
	j.nodes = group
	p := j.payload
	if num == 1 && len(ids) > 0 {
		var verify [][3]string
		for _, id := range ids {
			im := e.Plan.Images[id]
			verify = append(verify, [3]string{e.Resources.Images[id], im.SHA1, im.File})
		}
		p["verify"] = verify
	}
	fragments := []object{}
	closeList := []object{}
	local := map[string]object{}
	used := map[string]bool{}
	fontIndex := map[string]int{}
	resolved := []object{}
	bind := func(id string) string {
		runtime := e.Resources.Vars[id]
		used[runtime] = true
		return runtime
	}
	for _, n := range group {
		copy := *n
		copy.Inv = nil
		copy.Box = nil
		copy.Children = nil
		copy.SnapshotNodes = nil
		b, _ := json.Marshal(copy)
		var a object
		json.Unmarshal(b, &a)
		delete(a, "snapshotNodes")
		if label := e.layerNote(n, nil); label != "" {
			a["note"] = label
		}
		for _, k := range []string{"x", "y"} {
			if a[k] == float64(0) {
				delete(a, k)
			}
		}
		for _, k := range []string{"sizingH", "sizingV"} {
			if a[k] == "FIXED" && n.Text == nil {
				delete(a, k)
			}
		}
		if a["layoutPositioning"] == "AUTO" {
			delete(a, "layoutPositioning")
		}
		if a["visible"] == true {
			delete(a, "visible")
		}
		if a["opacity"] == float64(1) {
			delete(a, "opacity")
		}
		if n.Layout != nil {
			var inv map[string]json.RawMessage
			json.Unmarshal(n.Inv, &inv)
			bindings := map[string]string{}
			layout := a["layout"].(object)
			for k := range inv {
				if !one(k, "paddingLeft paddingRight paddingTop paddingBottom itemSpacing counterAxisSpacing gridRowGap gridColumnGap") {
					continue
				}
				var v struct {
					Var   string
					Exact bool
				}
				if json.Unmarshal(inv[k], &v) == nil && v.Exact && v.Var != "" {
					if _, ok := layout[k]; !ok {
						layout[k] = 0
					}
					bindings[k] = bind(v.Var)
				}
			}
			if len(bindings) > 0 {
				a["bind"] = bindings
			}
		}
		// Figma's own defaults say nothing. Only a text range can need one, to undo its layer's style.
		for _, field := range []string{"minWidth", "minHeight"} {
			if a[field] == float64(0) {
				delete(a, field)
			}
		}
		if layout, ok := a["layout"].(object); ok {
			for _, field := range []string{"primaryAxisAlignItems", "counterAxisAlignItems"} {
				if layout[field] == "MIN" {
					delete(layout, field)
				}
			}
		}
		if t, ok := a["text"].(object); ok {
			for field, value := range map[string]any{"align": "LEFT", "decoration": "NONE", "textCase": "ORIGINAL", "letterSpacing": float64(0)} {
				if t[field] == value {
					delete(t, field)
				}
			}
		}
		paint := func(v any) {
			list, _ := v.([]any)
			for _, item := range list {
				paint := item.(object)
				if paint["opacity"] == float64(1) {
					delete(paint, "opacity")
				}
				if id, ok := paint["img"].(string); ok {
					paint["imageHash"] = e.Plan.Images[id].SHA1
					delete(paint, "img")
				}
				if id, ok := paint["var"].(string); ok {
					paint["var"] = bind(id)
				}
			}
		}
		paint(a["fills"])
		paint(a["strokes"])
		if t, ok := a["text"].(object); ok {
			runs, _ := t["ranges"].([]any)
			// A completely covered base font need not be available in Figma.
			if _, ok := idx.fonts[ascii(n.Text.Font)]; !ok {
				t["font"] = runs[0].(object)["font"]
			}
			for _, r := range append([]any{t}, runs...) {
				run := r.(object)
				paint(run["fills"])
				var f Font
				json.Unmarshal([]byte(ascii(run["font"])), &f)
				key := ascii(f)
				if _, ok := fontIndex[key]; !ok {
					fontIndex[key] = len(resolved)
					family, style := f.Families[0], "Regular"
					if i := idx.fonts[key]; i < len(e.Fonts) {
						family, style = e.Fonts[i].Family, e.Fonts[i].Style
					}
					resolved = append(resolved, object{"family": family, "style": style})
				}
				run["font"] = fontIndex[key]
			}
		}
		if idx.end[n.ID] > end {
			a["open"] = true
		}
		local[n.ID] = a
		parent := idx.parent[n.ID]
		if parent == nil {
			fragments = append(fragments, object{"parent": e.Resources.Staging, "p": "staging", "node": a})
		} else if owner := local[parent.ID]; owner != nil {
			kids, _ := owner["children"].([]object)
			owner["children"] = append(kids, a)
		} else {
			fragments = append(fragments, object{"parent": e.Nodes[parent.ID].FigmaNodeID, "p": parent.ID, "node": a})
		}
	}
	for n := idx.parent[group[0].ID]; n != nil; n = idx.parent[n.ID] {
		if idx.end[n.ID] <= end {
			a := object{"id": n.ID, "runtime": e.Nodes[n.ID].FigmaNodeID, "x": n.X, "y": n.Y, "layoutPositioning": n.LayoutPositioning, "sizingH": n.SizingH, "sizingV": n.SizingV, "minWidth": n.MinWidth, "maxWidth": n.MaxWidth, "minHeight": n.MinHeight, "maxHeight": n.MaxHeight, "grid": n.Grid}
			for k, v := range a {
				if v == "" || ascii(v) == "null" {
					delete(a, k)
				}
			}
			closeList = append(closeList, a)
		}
	}
	p["fragments"], p["close"], p["fonts"] = fragments, closeList, resolved
	p["vars"] = append([]string{}, slices.Sorted(maps.Keys(used))...)
	return j
}
