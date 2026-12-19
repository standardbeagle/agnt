package provenance

import (
	"fmt"
	"testing"
	"time"
)

// BenchmarkSnapshotProvenance measures the two shared lookups per node.
// The cold lower bound is one read per file (5,500), the warm one is one
// posting per unique query (1,000 IDs and 500 distinct rules).
func BenchmarkSnapshotProvenance(b *testing.B) {
	root := b.TempDir()
	put(b, root, "style.css", "/* Theme Name: Lorem */\n.item0{color:red}")
	for i := range 5000 {
		put(b, root, fmt.Sprintf("template-parts/card-%d.php", i), fmt.Sprintf(`<div id="card-%d" class="entry">Lorem ipsum dolor sit amet</div>`, i))
	}
	var rules []RuleRequest
	for i := range 500 {
		file := "style.css"
		if i != 0 {
			file = fmt.Sprintf("css/item-%d.css", i)
			put(b, root, file, fmt.Sprintf(".item%d{color:red}", i))
		}
		r := request(file)
		r.Selector = fmt.Sprintf(".item%d", i)
		r.Declarations = "color:red"
		rules = append(rules, r)
	}
	put(b, root, ".wp-env.json", `{"mappings":{"wp-content/themes/lorem":"."}}`)
	l := Layout(root)
	for _, cold := range []bool{true, false} {
		name, minimum := "warm", 1000
		if cold {
			name, minimum = "cold", 900
		}
		b.Run(name, func(b *testing.B) {
			if !cold {
				l.index(b.Context(), Template)
				l.index(b.Context(), CSS)
			}
			var total int
			for b.Loop() {
				if cold {
					p := indexFor(root)
					for _, op := range []Op{Template, CSS} {
						p.publish(root, op, &snapshot{})
					}
				}
				start := time.Now()
				resolved := 0
				for i := range 1000 {
					c := l.TextMatch(Tokens{ID: fmt.Sprintf("card-%d", i)}, nil)
					r := l.RuleSearch(rules[i%len(rules)])
					if time.Since(start) > 10*time.Second {
						break
					}
					if c.Count == 1 && c.Search.Complete && r.Status == Mapped {
						resolved++
					}
				}
				if resolved < minimum {
					b.Fatalf("%s resolved %d/1000 within 10s, need %d", name, resolved, minimum)
				}
				total += resolved
			}
			b.ReportMetric(float64(total)/float64(b.N), "nodes/op")
		})
	}
}
