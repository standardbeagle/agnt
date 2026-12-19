package daemon

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

func designStates(store *designlib.Store, query designQuery) (any, error) {
	if query.Offset < 0 || query.Limit < 0 {
		return nil, errors.New("offset and limit must not be negative")
	}
	if query.Detail != "" && query.Detail != "compact" && query.Detail != "full" {
		return nil, errors.New("detail must be compact or full")
	}
	full := query.Detail == "full"
	if query.Limit == 0 {
		query.Limit = 12
		if full || query.Family == "" {
			query.Limit = 40
		}
	}
	query.Limit = min(query.Limit, 500)
	summary := store.Summary()
	states := store.States()
	graph := store.InspectionGraph(states)
	coverage := graph.Coverage(query.Family)
	result := map[string]any{
		"summary": struct {
			designlib.Coverage
			CrawlComplete bool   `json:"crawl_complete"`
			Gloss         string `json:"gloss"`
			Accounting    string `json:"accounting"`
		}{coverage, summary.Complete, designlib.CoverageGloss, coverage.Records()},
		"notice": designLibNotice,
	}
	if full {
		for k, v := range map[string]any{
			"version": states.Version, "complete": states.Complete, "diagnostics": states.Counts,
			"cuts": states.Cuts, "low_share": states.LowShare, "thin_share": states.ThinShare,
			"model": "no model bound", "library_complete": summary.Complete,
		} {
			result[k] = v
		}
		result["beyond_budget"] = append([]string{}, graph.BeyondBudget...)
	}
	if summary.Crawl != nil && (full || summary.Crawl.StatesSkipped != "") {
		result["states_skipped"] = summary.Crawl.StatesSkipped
	}
	var truncated []string
	bounds := func(key string, total int) (int, int) {
		start := min(query.Offset, total)
		end := min(start+query.Limit, total)
		result[key+"_total"], result[key+"_offset"] = total, start
		if end < total {
			result[key+"_next_offset"] = end
			truncated = append(truncated, key)
			result["truncated"] = truncated
		}
		return start, end
	}
	families := map[string]designlib.FamilyStates{}
	for _, family := range states.Families {
		families[family.Family] = family
	}
	components := map[string]designlib.Component{}
	names := map[string]string{}
	var ids []string
	for _, component := range summary.Components {
		ids = append(ids, component.Family)
		names[component.Family] = component.Name
		components[component.Family] = component
	}
	// A graph can outlive an evicted observation.
	for family := range graph.Skipped {
		if _, exists := names[family]; !exists {
			names[family] = family
			ids = append(ids, family)
		}
	}
	slices.Sort(ids)
	dimensions := func(id string) []designlib.Dimension {
		family := families[id]
		family.Family = id
		return graph.FamilyDimensions(family)
	}
	if query.Family == "" {
		type familyFinding struct {
			Family string `json:"family"`
			designlib.Finding
		}
		type familyReview struct {
			Family string `json:"family"`
			designlib.Review
		}
		var reviews []familyReview
		var findings []familyFinding
		for _, id := range ids {
			for _, f := range graph.Findings[id] {
				findings = append(findings, familyFinding{id, f})
			}
			for _, review := range graph.Reviews[id] {
				reviews = append(reviews, familyReview{id, review})
			}
		}
		slices.SortStableFunc(findings, func(a, b familyFinding) int {
			return strings.Compare(a.Severity, b.Severity)
		})
		lo, hi := bounds("findings", len(findings))
		result["findings"] = append([]familyFinding{}, findings[lo:hi]...)
		if len(reviews) > 0 {
			lo, hi = bounds("since_last_crawl", len(reviews))
			result["since_last_crawl"] = reviews[lo:hi]
		}
		start, end := bounds("families", len(ids))
		rows := []map[string]any{}
		for _, id := range ids[start:end] {
			records, edges := graph.FamilyEvidence(id)
			c := graph.Coverage(id)
			row := map[string]any{"coverage": c, "family": id, "name": names[id], "dimensions": len(dimensions(id)), "evidence": len(records), "edges": len(edges), "planned": c.Planned, "findings": c.Findings}
			if n := len(graph.Reviews[id]); n > 0 {
				row["since_last_crawl_total"] = n
			}
			rows = append(rows, row)
		}
		result["families"] = rows
		return result, nil
	}
	family := query.Family
	if _, ok := names[family]; !ok {
		return nil, fmt.Errorf("unknown family %q, available families include %s", family, strings.Join(ids[:min(len(ids), 20)], ", "))
	}
	result["family"], result["name"] = family, names[family]
	records, edges := graph.FamilyEvidence(family)
	fs := graph.Findings[family]
	start, end := bounds("findings", len(fs))
	result["findings"] = append([]designlib.Finding{}, fs[start:end]...)
	reviews := graph.Reviews[family]
	if len(reviews) > 0 {
		start, end = bounds("since_last_crawl", len(reviews))
		result["since_last_crawl"] = reviews[start:end]
	}
	start, end = bounds("evidence", len(records))
	if !full {
		rows := []map[string]any{}
		bases := designlib.Bases(records)
		for i := start; i < end; i++ {
			e := records[i]
			status := e.Render
			if e.Origin == "captured" {
				status = "captured"
			}
			row := map[string]any{"index": i, "id": e.StableID(), "variant": components[family].VariantName(e), "example": e.Name(), "state": e.Assignment, "status": status, "diff": designlib.Diff(bases[e.Example], e)}
			if e.Shot != "" {
				row["shot"] = e.Shot
			}
			if len(e.Clamped) > 0 {
				row["clamped"] = e.Clamped
			}
			if m := e.Measurement; m != nil && m.Ratio > 0 {
				row["contrast"] = fmt.Sprintf("%.2f:1", m.Ratio)
			}
			rows = append(rows, row)
		}
		result["evidence"] = rows
		return result, nil
	}
	result["evidence"] = records[start:end]
	reachable := map[string]int{"captured": 0, "unknown": 0, "model": 0, "not-in-model": 0}
	for _, record := range records {
		reachable[record.Reachable]++
	}
	result["reachable"] = reachable
	result["skipped"] = nil
	if counts := graph.Skipped[family]; counts != nil {
		result["skipped"] = counts
		if counts.StateCoverage != nil && counts.ModelBound {
			result["model"] = "bound"
		}
	}
	dims := dimensions(family)
	start, end = bounds("dimensions", len(dims))
	result["dimensions"] = append([]designlib.Dimension{}, dims[start:end]...)
	start, end = bounds("edges", len(edges))
	result["edges"] = edges[start:end]
	result["observation_limits"] = designlib.ObservationLimits
	return result, nil
}
