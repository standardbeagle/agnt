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
	if query.Limit == 0 {
		query.Limit = 40
	}
	query.Limit = min(query.Limit, 500)
	summary := store.Summary()
	states := store.States()
	graph := store.InspectionGraph(states)
	result := map[string]any{
		"notice": designLibNotice, "version": states.Version, "complete": states.Complete, "diagnostics": states.Counts,
		"cuts": states.Cuts, "low_share": states.LowShare, "thin_share": states.ThinShare,
		"model": "no model bound", "library_complete": summary.Complete,
	}
	result["beyond_budget"] = append([]string{}, graph.BeyondBudget...)
	if summary.Crawl != nil {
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
	names := map[string]string{}
	var ids []string
	for _, component := range summary.Components {
		ids = append(ids, component.Family)
		names[component.Family] = component.Name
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
		start, end := bounds("families", len(ids))
		rows := []map[string]any{}
		for _, id := range ids[start:end] {
			records, edges := graph.FamilyEvidence(id)
			planned := 0
			if graph.Skipped[id] != nil {
				planned = graph.Skipped[id].Planned
			}
			rows = append(rows, map[string]any{"family": id, "name": names[id], "dimensions": len(dimensions(id)), "evidence": len(records), "edges": len(edges), "planned": planned, "findings": len(graph.Findings[id])})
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
	start, end := bounds("dimensions", len(dims))
	result["dimensions"] = append([]designlib.Dimension{}, dims[start:end]...)
	start, end = bounds("evidence", len(records))
	result["evidence"] = records[start:end]
	start, end = bounds("edges", len(edges))
	result["edges"] = edges[start:end]
	fs := graph.Findings[family]
	start, end = bounds("findings", len(fs))
	result["findings"] = append([]designlib.Finding{}, fs[start:end]...)
	result["observation_limits"] = designlib.ObservationLimits
	return result, nil
}
