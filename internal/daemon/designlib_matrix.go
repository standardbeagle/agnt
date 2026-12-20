package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

func resolveDesignFamily(summary *designlib.Summary, graph *designlib.StateGraph, family string) (string, error) {
	if family != "" && graph.Skipped[family] == nil {
		var matches []string
		for _, c := range summary.Components {
			if strings.EqualFold(c.Name, family) {
				matches = append(matches, c.Family)
			}
		}
		if len(matches) > 1 {
			return "", fmt.Errorf("ambiguous family %q, use a fingerprint: %s", family, strings.Join(matches, ", "))
		}
		if len(matches) == 1 {
			family = matches[0]
		}
	}
	return family, nil
}

func designStates(store *designlib.Store, query designQuery) (any, error) {
	if query.Offset < 0 || query.Limit < 0 {
		return nil, errors.New("offset and limit must not be negative")
	}
	if query.Detail != "" && query.Detail != "compact" && query.Detail != "full" && query.Detail != "fix" {
		return nil, errors.New("detail must be compact, fix or full")
	}
	if err := designlib.ValidateFindingFilters(query.Kind, query.Severity); err != nil {
		return nil, err
	}
	fix := query.Detail == "fix"
	full := query.Detail == "full"
	if query.Limit == 0 {
		query.Limit = 12
		if full || fix || query.Family == "" {
			query.Limit = 40
		}
	}
	query.Limit = min(query.Limit, 500)
	summary := store.Summary()
	states := store.States()
	graph := store.InspectionGraph(states)
	var err error
	query.Family, err = resolveDesignFamily(summary, graph, query.Family)
	if err != nil {
		return nil, err
	}
	targets, err := designlib.FindingIDs(query.Finding)
	if err != nil {
		return nil, err
	}
	// An ID selects evidence, never the family's backlog. Resolve the scope
	// even after the requested finding has moved into verification history.
	selectedFamilies := map[string]bool{}
	if len(targets) > 0 {
		found := map[string]bool{}
		selectID := func(family, id string) {
			if (query.Family == "" || query.Family == family) && slices.Contains(targets, id) {
				found[id] = true
				selectedFamilies[family] = true
			}
		}
		for family, list := range graph.Findings {
			for _, f := range list {
				selectID(family, f.ID)
			}
		}
		for family, list := range graph.Reviews {
			for _, r := range list {
				selectID(family, r.ID)
			}
		}
		if len(found) != len(targets) {
			return nil, errors.New("unknown finding in this scope, read states for current IDs")
		}
		if len(selectedFamilies) == 1 {
			for id := range selectedFamilies {
				query.Family = id
			}
		}
	}
	scope := "library-wide"
	if query.Family != "" {
		scope = "family-wide"
	}
	coverage := summary.Crawl.StateCoverage(graph, query.Family)
	result := map[string]any{
		"summary": struct {
			designlib.Coverage
			Scope      string `json:"scope"`
			Accounting string `json:"accounting"`
		}{coverage, scope, coverage.Records()},
		"scope":                   scope,
		"glossary":                "Isolated (pure) = rendered without interference. See docs/mcp-tools.md#state-glossary for impure, captured and witness.",
		"page_inventory_complete": summary.Complete,
		"css_extraction_complete": states.Complete,
		"notice":                  designLibNotice,
		"graph_id":                graph.ID, "previous_graph_id": graph.PreviousID, "graph_version": graph.Version,
	}
	if r := graph.Recheck; r != nil {
		matches := func(family, id string) bool {
			return (query.Family == "" || family == query.Family) && (len(targets) == 0 || slices.Contains(targets, id))
		}
		if (len(r.Results) == 0 && matches(query.Family, r.Finding)) || slices.ContainsFunc(r.Results, func(v designlib.RecheckResult) bool { return matches(v.Family, v.Finding) }) {
			result["recheck"] = r
		}
	}
	if full {
		for k, v := range map[string]any{
			"version": states.Version, "gloss": designlib.CoverageGloss, "diagnostics": states.Counts,
			"cuts": states.Cuts, "low_share": states.LowShare, "thin_share": states.ThinShare,
			"model": "no model bound",
		} {
			result[k] = v
		}
		result["beyond_budget"] = append([]string{}, graph.BeyondBudget...)
	}
	if msg := summary.Crawl.StateMessage(); msg != "" {
		result["states_message"] = msg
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
	if r, ok := result["recheck"].(*designlib.Recheck); ok {
		described := r.Describe(names)
		before := len(described.NotRechecked)
		described.NotRechecked = slices.DeleteFunc(described.NotRechecked, func(v designlib.UnverifiedFinding) bool { return v.Status == designlib.ResolvedEarlier })
		result["recheck"] = struct {
			designlib.Recheck
			ResolvedEarlier int `json:"resolved_earlier"`
		}{described, before - len(described.NotRechecked)}
		if query.RecheckOnly {
			result["verification"] = verification(described, graph)
		}
	}
	if query.RecheckOnly {
		r := graph.Recheck
		if r == nil || len(r.Results) == 0 || len(targets) > 0 && !r.Matches(targets) || query.Family != "" && slices.ContainsFunc(r.Results, func(v designlib.RecheckResult) bool { return v.Family != query.Family }) {
			return nil, errors.New("recheck result no longer current, read states for the latest graph")
		}
		if len(targets) == 0 {
			for _, v := range r.Results {
				targets = append(targets, v.Finding)
			}
		}
	}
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
	} else if len(selectedFamilies) > 1 {
		ids = slices.DeleteFunc(ids, func(id string) bool { return !selectedFamilies[id] })
		scopes := map[string]designlib.Coverage{}
		for _, id := range ids {
			scopes[id] = summary.Crawl.StateCoverage(graph, id)
		}
		result["scope"] = "family-wide"
		result["summary"] = map[string]any{"scope": "family-wide", "by_family": scopes}
	}
	if family != "" {
		result["exclusive_suggestions"] = append([]string{}, families[family].ExclusiveSuggestions(states.Exclusive)...)
		if graph.Skipped[family] != nil {
			at, single := graph.FamilyAge(family, summary.Crawl)
			if !at.IsZero() {
				result["rendered_at"], result["rendered_by"] = at.UTC().Format(time.RFC3339), "full crawl"
			}
			if single {
				result["rendered_by"] = "component crawl"
				others := graph.RenderedAt
				if others.IsZero() && summary.Crawl != nil {
					others = summary.Crawl.EndedAt
				}
				if !others.IsZero() {
					result["others_rendered_at"] = others.UTC().Format(time.RFC3339)
				}
			}
		}
	} else {
		result["refreshed"] = refreshedList(graph, summary)
	}

	// Said once: the setting is the same for every finding without a map.
	if hint := graph.SourceHint(ids...); hint != "" {
		result["source_map_hint"] = hint
	}

	// Storage retains family-local offsets for compact validation. All public
	// references use the same addresses as Matrix, even across pages.
	type findingRow struct {
		Title          string `json:"title"`
		Recheckable    bool   `json:"recheckable"`
		NeedsFullCrawl string `json:"needs_full_crawl,omitempty"`
		designlib.Finding
		Measurement string                   `json:"measurement,omitempty"`
		Family      string                   `json:"family"`
		FamilyName  string                   `json:"family_name"`
		Evidence    []int                    `json:"evidence,omitempty"`
		Pairs       []designlib.EvidencePair `json:"pairs,omitempty"`
		BaselineIDs []string                 `json:"baseline_ids"`
		StateIDs    []string                 `json:"state_ids"`
		SourceURL   string                   `json:"source_url,omitempty"`
		// source and line stay the served location. edit is the verified
		// source file, or edit_unavailable says why there is none.
		Edit            *designlib.SourceEdit `json:"edit,omitempty"`
		EditUnavailable string                `json:"edit_unavailable,omitempty"`
	}
	type reviewRow struct {
		designlib.Review
		Family      string   `json:"family"`
		FamilyName  string   `json:"family_name"`
		Evidence    []int    `json:"evidence,omitempty"`
		EvidenceIDs []string `json:"evidence_ids"`
	}
	type declRow struct {
		designlib.Declaration
		Edit *designlib.SourceEdit `json:"edit,omitempty"`
	}
	type ruleRow struct {
		designlib.MatchedRule
		SourceURL       string                `json:"source_url,omitempty"`
		Edit            *designlib.SourceEdit `json:"edit,omitempty"`
		EditUnavailable string                `json:"edit_unavailable,omitempty"`
		Declarations    []declRow             `json:"declarations,omitempty"`
	}
	type recordRow struct {
		FamilyName   string    `json:"family_name"`
		MatchedRules []ruleRow `json:"matched_rules,omitempty"`
		Role         string    `json:"role,omitempty"`
		RuleMatch    string    `json:"rule_match_status,omitempty"`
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
	openEvidence := map[string]bool{}
	var gaps []refusal
	edges := []edgeRow{}
	bases := designlib.Bases(graph.Evidence)
	filtered := len(targets) > 0 || len(query.EvidenceIDs) > 0 || query.Status != ""
	requested := map[string]bool{}
	for _, id := range query.EvidenceIDs {
		requested[id] = true
	}
	for _, id := range ids {
		if family == "" && !filtered && len(graph.Findings[id])+len(graph.Reviews[id]) == 0 {
			continue
		}
		rows, links := graph.FamilyEvidence(id)
		roles, ruleStatus := map[string]string{}, map[string]string{}
		for _, f := range graph.Findings[id] {
			f.Status = designlib.OpenStatus(f.Status)
			base, states, affected := f.References(rows)
			url := ""
			if full {
				url = f.Source
				f.Affected = affected
			} else {
				f.Affected.Truncated = f.Affected.Count > len(f.Affected.Names)
			}
			f.Source = designlib.SourcePath(f.Source)
			if (query.Kind == "" || f.Kind == query.Kind) && (query.Severity == "" || f.Severity == query.Severity) {
				findings = append(findings, findingRow{Title: f.Title(), Recheckable: f.Recheckable(), NeedsFullCrawl: graph.NeedsFullCrawl(id, f), Finding: f, Measurement: f.MeasurementLine(rows), Family: id, FamilyName: names[id], BaselineIDs: base, StateIDs: states, SourceURL: url})
				row := &findings[len(findings)-1]
				row.Pairs = f.Pairs(rows)
				if !full {
					row.Pairs = row.Pairs[:min(3, len(row.Pairs))]
				}
				row.Edit, row.EditUnavailable = f.Edit.Fields()
			}
			if len(targets) > 0 && !slices.Contains(targets, f.ID) {
				continue
			}
			for _, ref := range base {
				openEvidence[ref] = true
				if roles[ref] == "" {
					roles[ref] = "baseline"
				}
			}
			for _, ref := range states {
				openEvidence[ref] = true
				roles[ref] = "state"
				if f.Kind == "no_match" {
					ruleStatus[ref] = "no_match"
				}
			}
		}
		if fix {
			continue
		}
		for _, r := range graph.Reviews[id] {
			if len(targets) > 0 && !slices.Contains(targets, r.ID) {
				continue
			}
			r.Status = designlib.OpenStatus(r.Status)
			refs := designlib.EvidenceIDs(rows, r.Evidence)
			reviews = append(reviews, reviewRow{Review: r, Family: id, FamilyName: names[id], EvidenceIDs: refs})
			for _, ref := range refs {
				if !openEvidence[ref] {
					roles[ref] = "state"
				}
			}
		}
		if len(targets) > 0 {
			for _, e := range rows {
				if roles[e.StableID()] != "" {
					if base, ok := bases[e.Example]; ok {
						ref := base.StableID()
						if roles[ref] == "" {
							roles[ref] = "baseline"
						}
					}
				}
			}
			if r := graph.Recheck; r != nil && !r.Retained && r.Matches(targets) {
				for _, ref := range r.EvidenceIDs {
					if roles[ref] == "" {
						roles[ref] = "state"
						if slices.Contains(r.BaselineIDs, ref) {
							roles[ref] = "baseline"
						}
					}
				}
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
			if query.Status != "" && status != query.Status || len(requested) > 0 && !requested[ref] || len(targets) > 0 && roles[ref] == "" {
				continue
			}
			selected[i] = ref
			if full && e.Measurement != nil && len(e.Measurement.Missing) > 0 {
				m := *e.Measurement
				m.Missing = slices.Clone(m.Missing)
				for j, s := range m.Missing {
					m.Missing[j] = strings.TrimPrefix(s, "not_rendered: ")
				}
				e.Measurement = &m
			}
			row := recordRow{FamilyName: names[id], Role: roles[ref], RuleMatch: ruleStatus[ref], Evidence: e, ID: ref, Status: status, Reason: reason}
			if full {
				for _, rule := range e.MatchedRules {
					source := rule.SourceFile
					rule.SourceFile = designlib.SourcePath(source)
					r := ruleRow{MatchedRule: rule, SourceURL: source}
					r.Edit, r.EditUnavailable = rule.Edit.Fields()
					// A declaration without its own line shows the rule's
					// verified line. The reason stays on the rule.
					for _, d := range rule.Declarations {
						edit, _ := d.Edit.Fields()
						if edit == nil {
							edit = r.Edit
						}
						r.Declarations = append(r.Declarations, declRow{Declaration: d, Edit: edit})
					}
					row.MatchedRules = append(row.MatchedRules, r)
				}
			}
			row.Assignment = e.Assignment.Display()
			records = append(records, row)
			if status == "not_rendered" {
				gaps = append(gaps, refusal{ref, row.Assignment, reason})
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
	if fix {
		rows := []map[string]any{}
		for _, f := range findings[start:end] {
			row := map[string]any{"id": f.ID, "title": f.Title, "recheckable": f.Recheckable, "family": f.Family, "family_name": f.FamilyName, "kind": f.Kind, "severity": f.Severity, "measured": f.Measured, "required": f.Required, "next": f.Next, "affected": f.Affected}
			if f.NeedsFullCrawl != "" {
				row["needs_full_crawl"] = f.NeedsFullCrawl
			}
			if f.BaseMeasured != "" {
				row["base_measured"] = f.BaseMeasured
			}
			if f.Measurement != "" {
				row["measurement"] = f.Measurement
			}
			if len(f.Pairs) > 0 {
				row["pairs"] = f.Pairs
			}
			if f.Kind == "no_match" {
				row["message"] = f.Message
			}
			if f.Status != "" {
				row["status"] = f.Status
			}
			if f.Rule != "" {
				row["rule"] = f.Rule
			}
			if f.Source != "" {
				row["source"] = f.Source
			}
			if f.Line > 0 {
				row["line"] = f.Line
			}
			if f.Edit != nil {
				row["edit"] = f.Edit
			}
			if f.EditUnavailable != "" {
				row["edit_unavailable"] = f.EditUnavailable
			}
			rows = append(rows, row)
		}
		result["findings"] = rows
		delete(result, "summary")
		delete(result, "recheck")
		return result, nil
	}
	result["findings"] = findings[start:end]
	if query.RecheckOnly {
		// Only recheck and evidence cover the requested IDs. Keep the
		// selected families' backlog visible even when the target passes.
		result["scope"] = "targeted recheck"
		result["findings_scope"] = "open findings across the selected families"
		result["open_findings_remaining"] = len(findings)
		delete(result, "summary")
	}
	if len(reviews) > 0 && !query.RecheckOnly {
		start, end = bounds("since_last_crawl", len(reviews))
		result["since_last_crawl"] = reviews[start:end]
	}
	if family == "" && !query.RecheckOnly {
		start, end = bounds("families", len(ids))
		rows := []map[string]any{}
		for _, id := range ids[start:end] {
			rec, links := graph.FamilyEvidence(id)
			c := summary.Crawl.StateCoverage(graph, id)
			row := map[string]any{"coverage": c, "family": id, "name": names[id], "dimensions": len(dimensions(id)), "evidence": len(rec), "edges": len(links), "planned": c.Planned, "finding_count": c.Findings}
			if p := graph.PlanOverview(components[id]); p.Core != "" {
				row["attainment"], row["omissions"] = p.Core, p.Omissions
			}
			row["exclusive_suggestions"] = append([]string{}, families[id].ExclusiveSuggestions(states.Exclusive)...)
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
	slices.SortStableFunc(records, func(a, b recordRow) int {
		if openEvidence[a.ID] != openEvidence[b.ID] {
			if openEvidence[a.ID] {
				return -1
			}
			return 1
		}
		if (a.Role == "") == (b.Role == "") {
			return 0
		}
		if a.Role != "" {
			return -1
		}
		return 1
	})
	start, end = bounds("evidence", len(records))
	if n := graph.Skipped[family]; n != nil && n.StateCoverage != nil && !query.RecheckOnly {
		plan := map[string]any{"plan_sample_complete": n.Planned > 0 && n.RenderedPure == n.Planned, "budget": n.Budget(), "budget_reached": n.Exhausted(), "checked": n.Checked()}
		if c, ok := components[family]; ok {
			p := graph.PlanOverview(c)
			plan["headline"] = p.Headline(len(graph.Findings[family]))
			plan["attainment"] = p.Core
			plan["omissions"] = p.Omissions
			if len(p.SyntheticByCategory) > 0 {
				gaps := map[string]any{}
				for k, v := range p.SyntheticByCategory {
					putCount(gaps, k, v)
				}
				plan["synthetic_omitted_by_category"] = gaps
				if len(p.ForcedPairs) > 0 {
					plan["omitted_with_forced_colors"] = p.ForcedPairs
				}
			}
		}
		plan["possible_definition"] = designlib.SpaceExplanation
		putCount(plan, "possible", n.Possible())
		plan["priority"] = designlib.PlanPriority
		plan["real_singles_omitted"] = n.SinglesOmitted
		if n.SyntheticOmitted != "" {
			putCount(plan, "synthetic_omitted", n.SyntheticOmitted)
			putCount(plan, "other_omitted", n.OtherOmitted())
		}
		if n.SpaceChange != "" {
			plan["space_change"] = n.SpaceChange
		}
		if len(n.OmittedByState) > 0 {
			plan["omitted_by_state"] = n.OmittedByState
		}
		plan["uncovered_pairs"] = n.Pairs.Total - n.Pairs.Covered
		plan["rules_without_witness"] = len(n.RulesWithoutWitness)
		result["plan"] = plan
	}
	if !full {
		rows := []map[string]any{}
		for _, r := range records[start:end] {
			e := r.Evidence
			row := map[string]any{"id": r.ID, "family": e.Example.Family, "family_name": r.FamilyName, "variant": components[e.Example.Family].VariantName(e), "example": e.Name(), "selector": compactSelector(e.Example.Selector), "state": e.Assignment, "status": r.Status}
			if r.Role != "" {
				row["role"] = r.Role
			}
			if r.RuleMatch != "" {
				row["rule_match_status"] = r.RuleMatch
			}
			if r.Reason != "" {
				row["reason"] = r.Reason
			}
			if diff := designlib.CompactDiff(bases[e.Example], e); diff != nil {
				hexDiff := make(map[string]designlib.Change, len(diff))
				for k, ch := range diff {
					hexDiff[k] = designlib.Change{Before: designlib.DisplayColors(ch.Before), After: designlib.DisplayColors(ch.After)}
				}
				row["diff"] = hexDiff
			} else {
				reason := "base measurement unavailable"
				if e.Origin == "captured" {
					reason = "captured style has no measured longhands"
				} else if !e.Measured() {
					reason = e.Render
				}
				row["diff_unavailable"] = reason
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

func compactSelector(sel string) string {
	if tail, ok := strings.CutPrefix(sel, "html > body > "); ok && tail != "" {
		return tail
	}
	return sel
}

// Keep persisted decimal strings backward compatible. IPC decodes generic
// maps as float64, so only emit integers in the exact JSON safe range.
func stateCountsJSON(counts *designlib.StateCounts) map[string]any {
	raw, _ := json.Marshal(counts)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	for _, key := range []string{"raw", "infeasible", "not_planned", "synthetic_omitted"} {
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

func verification(r designlib.Recheck, g *designlib.StateGraph) map[string]any {
	resolved, open, inconclusive, remaining := 0, 0, 0, 0
	families := map[string]bool{}
	name := ""
	for _, v := range r.Results {
		switch v.Status {
		case "resolved":
			resolved++
		case "persistent":
			open++
		default:
			inconclusive++
		}
		if !families[v.Family] {
			families[v.Family] = true
			name = v.FamilyName + " "
			remaining += len(g.Findings[v.Family])
		}
	}
	if len(families) != 1 {
		name = ""
	}
	noun := "findings"
	if remaining == 1 {
		noun = "finding"
	}
	requested := "findings"
	if len(r.Results) == 1 {
		requested = "finding"
	}
	sentence := fmt.Sprintf("%d of %d requested %s resolved; %d %s%s still open.", resolved, len(r.Results), requested, remaining, name, noun)
	return map[string]any{"requested": len(r.Results), "resolved": resolved, "still_open": open, "inconclusive": inconclusive, "family_open_remaining": remaining, "summary": sentence}
}
