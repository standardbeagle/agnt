package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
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
	if err := designlib.ValidateStateFilters(query.Status, query.EvidenceIDs); err != nil {
		return nil, err
	}
	family := query.Family
	if family != "" {
		if _, ok := names[family]; !ok {
			return nil, fmt.Errorf("unknown family %q, available families include %s", family, strings.Join(ids[:min(len(ids), 20)], ", "))
		}
		result["family"], result["name"] = family, names[family]
		ids = []string{family}
	}

	// Storage retains family-local offsets for compact validation. All public
	// references use the same addresses as Matrix, even across pages.
	type findingRow struct {
		designlib.Finding
		Family      string   `json:"family"`
		Evidence    []int    `json:"evidence,omitempty"`
		EvidenceIDs []string `json:"evidence_ids"`
	}
	type reviewRow struct {
		designlib.Review
		Family      string   `json:"family"`
		Evidence    []int    `json:"evidence,omitempty"`
		EvidenceIDs []string `json:"evidence_ids"`
	}
	type recordRow struct {
		designlib.Evidence
		ID     string `json:"id"`
		Status string `json:"status"`
		Reason string `json:"reason,omitempty"`
	}
	type edgeRow struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	type refusal struct {
		ID     string               `json:"id"`
		State  designlib.Assignment `json:"state"`
		Reason string               `json:"reason"`
	}
	findings := []findingRow{}
	var reviews []reviewRow
	var records []recordRow
	var gaps []refusal
	edges := []edgeRow{}
	bases := designlib.Bases(graph.Evidence)
	filtered := query.Finding != "" || len(query.EvidenceIDs) > 0 || query.Status != ""
	requested := map[string]bool{}
	for _, id := range query.EvidenceIDs {
		requested[id] = true
	}
	for _, id := range ids {
		if family == "" && !filtered && len(graph.Findings[id])+len(graph.Reviews[id]) == 0 {
			continue
		}
		rows, links := graph.FamilyEvidence(id)
		related := map[string]bool{}
		for _, f := range graph.Findings[id] {
			if query.Finding != "" && f.ID != query.Finding {
				continue
			}
			refs := designlib.EvidenceIDs(rows, f.Evidence)
			findings = append(findings, findingRow{Finding: f, Family: id, EvidenceIDs: refs})
			for _, ref := range refs {
				related[ref] = true
			}
		}
		for _, r := range graph.Reviews[id] {
			if query.Finding != "" && r.ID != query.Finding {
				continue
			}
			refs := designlib.EvidenceIDs(rows, r.Evidence)
			reviews = append(reviews, reviewRow{Review: r, Family: id, EvidenceIDs: refs})
			for _, ref := range refs {
				related[ref] = true
			}
		}
		if family == "" && !filtered {
			continue
		}
		selected := map[int]string{}
		for i, e := range rows {
			ref := e.StableID()
			status, reason, _ := strings.Cut(e.Render, ": ")
			if e.Origin == "captured" {
				status, reason = "captured", ""
			}
			if query.Status != "" && status != query.Status || len(requested) > 0 && !requested[ref] || query.Finding != "" && !related[ref] {
				continue
			}
			selected[i] = ref
			records = append(records, recordRow{e, ref, status, reason})
			if status == "not_rendered" {
				gaps = append(gaps, refusal{ref, e.Assignment, reason})
			}
		}
		if full && family != "" {
			for _, edge := range links {
				if selected[edge.From] != "" && selected[edge.To] != "" {
					edges = append(edges, edgeRow{selected[edge.From], selected[edge.To]})
				}
			}
		}
	}
	slices.SortStableFunc(findings, func(a, b findingRow) int { return strings.Compare(a.Severity, b.Severity) })
	start, end := bounds("findings", len(findings))
	result["findings"] = findings[start:end]
	if len(reviews) > 0 {
		start, end = bounds("since_last_crawl", len(reviews))
		result["since_last_crawl"] = reviews[start:end]
	}
	if family == "" {
		start, end = bounds("families", len(ids))
		rows := []map[string]any{}
		for _, id := range ids[start:end] {
			rec, links := graph.FamilyEvidence(id)
			c := graph.Coverage(id)
			row := map[string]any{"coverage": c, "family": id, "name": names[id], "dimensions": len(dimensions(id)), "evidence": len(rec), "edges": len(links), "planned": c.Planned, "findings": c.Findings}
			if n := len(graph.Reviews[id]); n > 0 {
				row["since_last_crawl_total"] = n
			}
			rows = append(rows, row)
		}
		result["families"] = rows
		if !filtered {
			return result, nil
		}
	}
	start, end = bounds("evidence", len(records))
	if !full {
		if n := graph.Skipped[family]; n != nil && n.StateCoverage != nil {
			plan := map[string]any{"budget": n.Budget(), "budget_reached": n.Exhausted(), "checked": n.Checked()}
			putCount(plan, "possible", n.Possible())
			result["plan"] = plan
		}
		rows := []map[string]any{}
		for _, r := range records[start:end] {
			e := r.Evidence
			row := map[string]any{"id": r.ID, "family": e.Example.Family, "variant": components[e.Example.Family].VariantName(e), "example": e.Name(), "state": e.Assignment, "status": r.Status}
			if r.Reason != "" {
				row["reason"] = r.Reason
			}
			if diff := designlib.CompactDiff(bases[e.Example], e); diff != nil {
				row["diff"] = diff
			} else {
				reason := "base measurement unavailable"
				if e.Origin == "captured" {
					reason = "captured style has no measured longhands"
				} else if !e.Measured() {
					reason = e.Render
				}
				row["diff_unavailable"] = reason
			}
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
		if len(gaps) > 0 {
			start, end = bounds("not_rendered", len(gaps))
			result["not_rendered"] = gaps[start:end]
		}
		return result, nil
	}
	result["evidence"] = append([]recordRow{}, records[start:end]...)
	if family == "" {
		return result, nil
	}
	reachable := map[string]int{"captured": 0, "unknown": 0, "model": 0, "not-in-model": 0}
	for _, record := range records {
		reachable[record.Reachable]++
	}
	result["reachable"] = reachable
	result["skipped"] = nil
	if counts := graph.Skipped[family]; counts != nil {
		result["skipped"] = stateCountsJSON(counts)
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

// Keep persisted decimal strings backward compatible. IPC decodes generic
// maps as float64, so only emit integers in the exact JSON safe range.
func stateCountsJSON(counts *designlib.StateCounts) map[string]any {
	raw, _ := json.Marshal(counts)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	for _, key := range []string{"raw", "infeasible", "not_planned"} {
		if value, ok := out[key].(string); ok {
			putCount(out, key, value)
		}
	}
	return out
}

func putCount(out map[string]any, key, value string) {
	if n, err := strconv.ParseUint(value, 10, 53); err == nil {
		out[key] = n
		return
	}
	delete(out, key)
	out[key+"_decimal"] = value
}
