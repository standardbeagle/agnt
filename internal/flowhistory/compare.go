package flowhistory

import (
	"fmt"
	"sort"
)

// Comparison statuses.
const (
	StatusFixed     = "fixed"
	StatusReduced   = "reduced"
	StatusUnchanged = "unchanged"
	StatusWorse     = "worse"
	StatusNew       = "new"
)

// FindingDelta is one finding's before/after.
type FindingDelta struct {
	Key            string `json:"key"`
	Kind           string `json:"kind"`
	Title          string `json:"title"`
	Status         string `json:"status"`
	BeforeCount    int    `json:"before_count"`
	AfterCount     int    `json:"after_count"`
	BeforeWastedMs int64  `json:"before_wasted_ms"`
	AfterWastedMs  int64  `json:"after_wasted_ms"`
}

// Comparison is the delta between two analysed recordings of one flow.
type Comparison struct {
	Before   string         `json:"before"`
	After    string         `json:"after"`
	Totals   [2]Totals      `json:"totals"` // [before, after]
	Findings []FindingDelta `json:"findings"`
	// Summary is one line per headline number, for the AI to quote.
	Summary []string `json:"summary"`
}

// Compare matches findings by Key (kind and URL template, or component).
func Compare(before, after *Report) *Comparison {
	c := &Comparison{Before: before.Name, After: after.Name, Totals: [2]Totals{before.Totals, after.Totals}}
	type pair struct{ b, a *Finding }
	m := map[string]*pair{}
	var keys []string
	add := func(f *Finding, isAfter bool) {
		p := m[f.Key]
		if p == nil {
			p = &pair{}
			m[f.Key] = p
			keys = append(keys, f.Key)
		}
		// Several findings can share a key (two duplicate bodies on one URL):
		// sum them.
		dst := &p.b
		if isAfter {
			dst = &p.a
		}
		if *dst == nil {
			cp := *f
			*dst = &cp
		} else {
			(*dst).Count += f.Count
			(*dst).WastedMs += f.WastedMs
		}
	}
	for i := range before.Findings {
		add(&before.Findings[i], false)
	}
	for i := range after.Findings {
		add(&after.Findings[i], true)
	}
	for _, k := range keys {
		p := m[k]
		d := FindingDelta{Key: k}
		src := p.b
		if src == nil {
			src = p.a
		}
		d.Kind, d.Title = src.Kind, src.Title
		if p.b != nil {
			d.BeforeCount, d.BeforeWastedMs = p.b.Count, p.b.WastedMs
		}
		if p.a != nil {
			d.AfterCount, d.AfterWastedMs = p.a.Count, p.a.WastedMs
		}
		switch {
		case p.b == nil:
			d.Status = StatusNew
		case p.a == nil:
			d.Status = StatusFixed
		case d.AfterCount < d.BeforeCount:
			d.Status = StatusReduced
		case d.AfterCount > d.BeforeCount:
			d.Status = StatusWorse
		default:
			d.Status = StatusUnchanged
		}
		c.Findings = append(c.Findings, d)
	}
	order := map[string]int{StatusNew: 0, StatusWorse: 1, StatusUnchanged: 2, StatusReduced: 3, StatusFixed: 4}
	sort.SliceStable(c.Findings, func(i, j int) bool { return order[c.Findings[i].Status] < order[c.Findings[j].Status] })

	b, a := before.Totals, after.Totals
	c.Summary = append(c.Summary,
		fmt.Sprintf("API calls: %d → %d", b.Calls, a.Calls),
		fmt.Sprintf("response bytes: %d → %d", b.Bytes, a.Bytes),
		fmt.Sprintf("summed request time: %d ms → %d ms", b.RequestMs, a.RequestMs),
		fmt.Sprintf("findings: %d → %d", len(before.Findings), len(after.Findings)),
	)
	return c
}
