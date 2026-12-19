package figmaexport

import (
	"fmt"
	"strings"
	"unicode/utf16"
)

// block is id, text, font size, length of the bold start, and the layer it links to.
type block [5]any

func plural(n int, noun string) string {
	if n == 1 {
		return "1 " + noun
	}
	return fmt.Sprintf("%d %ss", n, noun)
}

func entry(l Limit) string {
	return l.Property + ": " + l.CSS + " - " + strings.TrimSuffix(l.Did, ".") + ". " + l.Why
}

// labels names each layer the way a designer can find it: by the text it shows,
// or by the nearest text around it.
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
	return out
}

func (e *Export) notes() []job {
	labels := e.labels()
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
	add := func(chars string, fontSize int, strong, layer string) {
		index++
		b := block{fmt.Sprintf("note%d", index), chars, fontSize, len(utf16.Encode([]rune(strong))), layer}
		length := len(ascii(b)) + 1
		if size+length > 24000 && size > 0 {
			flush()
		}
		blocks = append(blocks, b)
		size += length
	}
	title := "What did not carry over to Figma"
	add(title, 22, title, "")
	a, m, k := e.counts()
	summary := "Everything was carried over."
	if a+m > 0 {
		summary = fmt.Sprintf("%s approximated and %d not carried over, on %s. Each name below links to its layer.", plural(a, "value"), m, plural(k, "layer"))
	}
	add(fmt.Sprintf("%s, from the page %s in a window %g px wide. %s", e.Name, e.Snapshot.Path, e.Snapshot.Width, summary), 14, "", "")
	for _, tier := range []string{"does not map", "approximates"} {
		heading := "Not carried over"
		count := m
		if tier == "approximates" {
			heading, count = "Approximated: close to the page, built another way", a
		}
		if count == 0 {
			continue
		}
		add(heading, 18, heading, "")
		type line struct {
			text   string
			layers map[string]bool
		}
		groups := map[string][]*line{}
		var order []string
		seen := map[[2]string]*line{}
		for _, l := range e.Limits {
			if l.Tier != tier {
				continue
			}
			key := [2]string{l.Layer, entry(l)}
			if found := seen[key]; found != nil && !found.layers[l.PlanNode] {
				found.layers[l.PlanNode] = true
				continue
			}
			if groups[l.PlanNode] == nil {
				order = append(order, l.PlanNode)
			}
			item := &line{key[1], map[string]bool{l.PlanNode: true}}
			groups[l.PlanNode] = append(groups[l.PlanNode], item)
			seen[key] = item
		}
		for _, id := range order {
			name, layer := labels[id], e.Nodes[id].FigmaNodeID
			text := name
			size := len(ascii(name))
			for _, l := range groups[id] {
				s := "\n" + l.text
				if len(l.layers) > 1 {
					s += fmt.Sprintf(" (%d layers)", len(l.layers))
				}
				if length := len(ascii(s)); size+length > 23000 && text != name {
					add(text, 14, name, layer)
					text = name
					size = len(ascii(name))
				}
				text += s
				size += len(ascii(s))
			}
			add(text, 14, name, layer)
		}
	}
	if len(blocks) > 0 {
		flush()
	}
	return jobs
}
