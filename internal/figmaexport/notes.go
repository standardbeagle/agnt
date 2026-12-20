package figmaexport

import (
	"fmt"
	"strings"
	"unicode/utf16"
)

// block is id, text, font size, length of the bold start, and the layers it links to.
type block [5]any

// link is a range of a block's text and the Figma layer it opens.
type link [3]any

func plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

func entry(l Limit) string {
	name := l.Property
	if l.CSS != "" {
		name += ": " + l.CSS
	}
	return name + " - " + strings.TrimSuffix(l.Did, ".") + ". " + l.Why
}

// labels names each layer the way a designer can find it: by the text it shows
// or the nearest text around it, and by its place among layers that read the same.
func (e *Export) labels() map[string]string {
	out := map[string]string{}
	var first func(*Node) string
	first = func(n *Node) string {
		if n.Text != nil {
			return strings.Join(strings.Fields(n.Text.Chars), " ")
		}
		for _, c := range n.Children {
			if s := first(c); s != "" {
				return s
			}
		}
		return ""
	}
	quote := func(s string) string {
		if r := []rune(s); len(r) > 40 {
			s = strings.TrimSpace(string(r[:40])) + "..."
		}
		return `"` + s + `"`
	}
	var walk func(*Node, string)
	walk = func(n *Node, around string) {
		own := first(n)
		switch {
		case n.Text != nil:
			out[n.ID] = quote(own)
		case own != "":
			out[n.ID] = n.Name + " " + quote(own)
			around = own
		case around != "":
			out[n.ID] = n.Name + " near " + quote(around)
		default:
			out[n.ID] = n.Name
		}
		for _, c := range n.Children {
			walk(c, around)
		}
	}
	walk(e.Plan.Root, "")
	// Five "Open" buttons read the same, so count them from the top.
	total, nth := map[string]int{}, map[string]int{}
	for _, name := range out {
		total[name]++
	}
	for _, n := range flatten(e.Plan.Root) {
		if name := out[n.ID]; total[name] > 1 {
			nth[name]++
			out[n.ID] = fmt.Sprintf("%s (%d of %d)", name, nth[name], total[name])
		}
	}
	return out
}

func units(s string) int { return len(utf16.Encode([]rune(s))) }

type group struct{ layers, entries []string }

// grouped puts entries that apply to the same layers under one heading, so a
// transition on twenty buttons is explained once.
func (e *Export) grouped(tier string) []*group {
	type key struct {
		entry string
		nth   int
	}
	on := map[key][]string{}
	seen := map[[2]string]int{}
	var order []key
	for _, l := range e.Limits {
		if l.Tier != tier {
			continue
		}
		at := [2]string{l.PlanNode, entry(l)}
		k := key{at[1], seen[at]}
		seen[at]++
		if on[k] == nil {
			order = append(order, k)
		}
		on[k] = append(on[k], l.PlanNode)
	}
	var out []*group
	byLayers := map[string]*group{}
	for _, k := range order {
		id := strings.Join(on[k], " ")
		g := byLayers[id]
		if g == nil {
			g = &group{layers: on[k]}
			byLayers[id] = g
			out = append(out, g)
		}
		g.entries = append(g.entries, k.entry)
	}
	return out
}

func (e *Export) notes() []job {
	labels := e.labels()
	// Figma cannot link to a text layer, so a text links to the frame around it.
	target := map[string]string{}
	for _, n := range flatten(e.Plan.Root) {
		if n.Text == nil {
			target[n.ID] = e.Nodes[n.ID].FigmaNodeID
		}
		for _, c := range n.Children {
			if c.Text != nil {
				target[c.ID] = e.Nodes[n.ID].FigmaNodeID
			}
		}
	}
	var jobs []job
	var blocks []block
	size, index := 0, 0
	flush := func() {
		j := e.newJob("notes", len(jobs)+1)
		j.payload["blocks"] = blocks
		j.payload["first"] = len(jobs) == 0
		jobs = append(jobs, j)
		blocks = nil
		size = 0
	}
	add := func(chars string, fontSize int, strong string, links []link) {
		index++
		b := block{fmt.Sprintf("note%d", index), chars, fontSize, units(strong), append([]link{}, links...)}
		length := len(ascii(b)) + 1
		if size+length > 24000 && size > 0 {
			flush()
		}
		blocks = append(blocks, b)
		size += length
	}
	title := "What did not carry over to Figma"
	add(title, 22, title, nil)
	a, m, k := e.counts()
	summary := "No differences found."
	if a+m > 0 {
		summary = fmt.Sprintf("%s approximated and %d not carried over, on %s. Each name below links to its layer, or to the frame around a text.", plural(a, "value"), m, plural(k, "layer"))
	}
	add(fmt.Sprintf("%s, from the page %s in a window %g px wide. %s", e.Name, e.Snapshot.Path, e.Snapshot.Width, summary), 14, "", nil)
	for _, tier := range []string{"does not map", "approximates"} {
		heading := "Not carried over"
		count := m
		if tier == "approximates" {
			heading, count = "Approximated: close to the page, built another way", a
		}
		if count == 0 {
			continue
		}
		add(heading, 18, heading, nil)
		for _, g := range e.grouped(tier) {
			// Every layer is named and linked. The explanation follows the last of them.
			chunks := [][]string{nil}
			size := 0
			for _, id := range g.layers {
				length := len(ascii(labels[id]))
				if last := chunks[len(chunks)-1]; len(last) == 40 || size+length > 6000 && len(last) > 0 {
					chunks = append(chunks, nil)
					size = 0
				}
				chunks[len(chunks)-1] = append(chunks[len(chunks)-1], id)
				size += length
			}
			for i, layers := range chunks {
				var heading string
				var links []link
				for _, id := range layers {
					if heading != "" {
						heading += ", "
					}
					start := units(heading)
					heading += labels[id]
					if to, ok := target[id]; ok {
						links = append(links, link{start, units(heading), to})
					}
				}
				text := heading
				if i < len(chunks)-1 {
					add(text, 14, heading, links)
					continue
				}
				for _, line := range g.entries {
					if len(ascii(text))+len(ascii(line)) > 18000 && text != heading {
						add(text, 14, heading, links)
						text = heading
					}
					text += "\n" + line
				}
				add(text, 14, heading, links)
			}
		}
	}
	if len(blocks) > 0 {
		flush()
	}
	return jobs
}
