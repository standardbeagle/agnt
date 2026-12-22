package designlib

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
)

// FindingIDs validates both accepted wire forms before planning any work.
func FindingIDs(value any) ([]string, error) {
	bad := fmt.Errorf("finding must be a nonempty ID or list of up to %d IDs", MaxFamilyEvidence)
	var ids []string
	switch v := value.(type) {
	case nil:
		return nil, nil
	case string:
		ids = []string{v}
	case []string:
		ids = slices.Clone(v)
	case []any:
		if len(v) > MaxFamilyEvidence {
			return nil, bad
		}
		for _, item := range v {
			id, ok := item.(string)
			if !ok {
				return nil, bad
			}
			ids = append(ids, id)
		}
	default:
		return nil, bad
	}
	if len(ids) == 0 || len(ids) > MaxFamilyEvidence {
		return nil, bad
	}
	for _, id := range ids {
		if strings.TrimSpace(id) == "" || !boundedText(id, 64) {
			return nil, bad
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids), nil
}

const OpenNotRechecked = "open, not rechecked"
const ResolvedEarlier = "resolved earlier, not rechecked"

// Keep the original verification outcome in saved graphs. Qualify it
// when presenting findings so older snapshots read the same way.
func OpenStatus(status string) string {
	if status == "not rechecked" {
		return OpenNotRechecked
	}
	return status
}

type UnverifiedFinding struct {
	FamilyName string `json:"family_name,omitempty"`
	Status     string `json:"status,omitempty"`
	Finding    string `json:"finding"`
	Family     string `json:"family"`
	Reason     string `json:"reason"`
}

type RecheckResult struct {
	FamilyName   string              `json:"family_name,omitempty"`
	Measurements []MeasurementChange `json:"measurements"`
	Passed       int                 `json:"passed"`
	Previous     int                 `json:"previous"`
	Finding      string              `json:"finding"`
	Family       string              `json:"family"`
	Status       string              `json:"status"`
}

type Recheck struct {
	NotRechecked   []UnverifiedFinding `json:"not_rechecked"`
	Finding        string              `json:"finding,omitempty"`
	Results        []RecheckResult     `json:"results,omitempty"`
	EvidenceIDs    []string            `json:"evidence_ids,omitempty"`
	BaselineIDs    []string            `json:"baseline_ids,omitempty"`
	StatesRendered int                 `json:"states_re_rendered"`
	Retained       bool                `json:"previous_evidence_retained,omitempty"`
	Routes         int                 `json:"routes"`
	Planned        int                 `json:"planned"`
	Pure           int                 `json:"pure"`
	Status         string              `json:"status"`
}

func (r Recheck) valid() bool {
	validStatus := func(v string) bool { return v == "persistent" || v == "resolved" || v == "not rechecked" }
	if r.Routes < 1 || r.Routes > MaxEvidence || r.Planned < 1 || r.Planned > MaxEvidence || r.Pure < 0 || r.Pure > r.Planned || len(r.Results) > MaxFamilyEvidence {
		return false
	}
	// Each selected ID can bring one family, with up to twice the
	// evidence limit each for open findings and prior reviews.
	if len(r.NotRechecked) > len(r.Results)*4*MaxEvidence {
		return false
	}
	for _, u := range r.NotRechecked {
		if !boundedText(u.FamilyName, 256) || u.Status != "" && u.Status != OpenNotRechecked && u.Status != ResolvedEarlier || !fpRe.MatchString(u.Family) || u.Finding == "" || !boundedText(u.Finding, 64) || !boundedText(u.Reason, 256) {
			return false
		}
	}
	if len(r.Results) == 0 {
		return r.Finding != "" && boundedText(r.Finding, 64) && validStatus(r.Status)
	}
	if r.StatesRendered < r.Pure || r.StatesRendered > r.Planned || len(r.EvidenceIDs) > r.Planned || len(r.BaselineIDs) > len(r.EvidenceIDs) || !boundedText(r.Finding, 64) || !validStatus(r.Status) && r.Status != "mixed" {
		return false
	}
	for _, result := range r.Results {
		if !boundedText(result.FamilyName, 256) || !validChanges(result.Measurements, result.Previous, result.Passed) || result.Previous != len(result.Measurements) || result.Passed < 0 || result.Passed > result.Previous || !validStatus(result.Status) || !fpRe.MatchString(result.Family) || result.Finding == "" || !boundedText(result.Finding, 64) {
			return false
		}
	}
	for _, id := range r.EvidenceIDs {
		if len(id) != 13 || id[0] != 'e' {
			return false
		}
	}
	for _, id := range r.BaselineIDs {
		if !slices.Contains(r.EvidenceIDs, id) {
			return false
		}
	}
	return true
}

func (r Recheck) Matches(ids []string) bool {
	if len(r.Results) == 0 {
		return len(ids) == 1 && ids[0] == r.Finding
	}
	if len(ids) != len(r.Results) {
		return false
	}
	for _, result := range r.Results {
		if !slices.Contains(ids, result.Finding) {
			return false
		}
	}
	return true
}

// Response-only labels must never mutate a published graph.
func (r Recheck) Describe(names map[string]string) Recheck {
	r.Results = slices.Clone(r.Results)
	r.NotRechecked = slices.Clone(r.NotRechecked)
	r.Status = OpenStatus(r.Status)
	for i, v := range r.Results {
		r.Results[i].FamilyName = names[v.Family]
		r.Results[i].Status = OpenStatus(v.Status)
	}
	for i, v := range r.NotRechecked {
		r.NotRechecked[i].FamilyName = names[v.Family]
		if v.Status == "" {
			r.NotRechecked[i].Status = OpenNotRechecked
			if v.Reason == "resolved previously, outside this request" {
				r.NotRechecked[i].Status = ResolvedEarlier
			}
		}
	}
	return r
}

func (r Recheck) Summary() string {
	return fmt.Sprintf("Targeted recheck · %s · %d of %d checks isolated. Other checks are from previous runs.", OpenStatus(r.Status), r.Pure, r.Planned)
}

// Compare only fresh rows. In particular, a passing row retained from an
// earlier graph is never evidence that a recheck succeeded.
func (s *Store) ApplyRecheck(old, fresh *StateGraph, id string, routes int, additional ...string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.StateGraph != old {
		return errors.New("library changed during recheck")
	}
	if err := fresh.validate(s.data.Shots); err != nil {
		return err
	}
	fresh.adoptUnrendered(old)
	fresh.comparePrevious(old)
	total := fresh.Total()
	result := &Recheck{NotRechecked: []UnverifiedFinding{}, Routes: routes, Planned: total.Planned, Pure: total.Pure, StatesRendered: total.Pure}
	for _, counts := range fresh.Skipped {
		for _, n := range counts.RenderedImpure {
			result.StatesRendered += n
		}
	}
	if len(additional) == 0 {
		result.Finding = id
	}
	ids := append([]string{id}, additional...)
	for _, e := range fresh.Evidence {
		ref := e.StableID()
		result.EvidenceIDs = append(result.EvidenceIDs, ref)
		if len(e.Assignment) == 0 {
			result.BaselineIDs = append(result.BaselineIDs, ref)
		}
	}
	next := *old
	next.ID, next.PreviousID, next.Recheck = fresh.ID, old.ID, result
	next.Evidence = slices.Clone(old.Evidence)
	if fresh.SourceMapHint != "" {
		next.SourceMapHint = fresh.SourceMapHint
	}
	next.Findings = map[string][]Finding{}
	next.Reviews = map[string][]Review{}
	// One stable finding ID can have multiple rows when examples have
	// different measured ratios. Publish each fresh row exactly once and
	// require a positive result for every old row before closing the ID.
	for family, list := range old.Findings {
		targets := map[string][]Finding{}
		for _, finding := range list {
			finding.Status = "not rechecked"
			if slices.Contains(ids, finding.ID) {
				targets[finding.ID] = append(targets[finding.ID], finding)
			} else {
				next.Findings[family] = append(next.Findings[family], finding)
			}
		}
		if len(targets) == 0 {
			continue
		}
		before, _ := old.FamilyEvidence(family)
		after, _ := fresh.FamilyEvidence(family)
		current := map[string]int{}
		for i, e := range after {
			current[e.StableID()] = i
		}
		bases := Bases(after)
		index := map[string]int{}
		for i, e := range before {
			index[e.StableID()] = i
		}
		remap := func(indices []int) []int {
			refs := make([]int, len(indices))
			for i, j := range indices {
				refs[i] = index[after[j].StableID()]
			}
			return refs
		}
		for _, id := range ids {
			if len(targets[id]) == 0 {
				continue
			}
			status := "not rechecked"
			var passed []Review
			for _, r := range fresh.Reviews[family] {
				if r.ID == id && r.Status == "resolved" {
					r.Evidence = remap(r.Evidence)
					passed = append(passed, r)
				}
			}
			for _, f := range fresh.Findings[family] {
				if f.ID == id {
					status = "persistent"
					f.Evidence = remap(f.Evidence)
					next.Findings[family] = append(next.Findings[family], f)
				}
			}
			if len(passed) == len(targets[id]) {
				status = "resolved"
				next.Reviews[family] = append(next.Reviews[family], passed...)
			} else if status == "not rechecked" {
				next.Findings[family] = append(next.Findings[family], targets[id]...)
			}
			row := RecheckResult{Finding: id, Family: family, Status: status}
			seen := map[string]bool{}
			for _, f := range targets[id] {
				for _, change := range fresh.changes(f, before, after, bases, current) {
					if seen[change.EvidenceID] {
						continue
					}
					seen[change.EvidenceID] = true
					row.Measurements = append(row.Measurements, change)
					if change.Passed {
						row.Passed++
					}
				}
			}
			row.Previous = len(row.Measurements)
			result.Results = append(result.Results, row)
			if result.Status == "" {
				result.Status = status
			} else if result.Status != status {
				result.Status = "mixed"
			}
		}
		// Scope the residue to the families participating in this run.
		reasons := map[string]string{}
		resolved := map[string]bool{}
		if old.Recheck != nil {
			for _, u := range old.Recheck.NotRechecked {
				if u.Family == family && (u.Status == ResolvedEarlier || u.Reason == "resolved previously, outside this request") {
					resolved[u.Finding] = true
					reasons[u.Finding] = "outside this request"
				}
			}
		}
		for _, r := range old.Reviews[family] {
			reasons[r.ID] = "previous review was inconclusive and outside this request"
			if r.Status == "resolved" {
				resolved[r.ID] = true
				reasons[r.ID] = "outside this request"
			}
		}
		for _, f := range next.Findings[family] {
			if f.Status != "not rechecked" {
				continue
			}
			delete(resolved, f.ID)
			reasons[f.ID] = "outside this request"
			if len(f.Evidence) == 0 {
				reasons[f.ID] = "no render evidence"
			}
			if slices.Contains(ids, f.ID) {
				reasons[f.ID] = "at least one previous failure lacked a positive verification"
				for _, i := range f.targets(before) {
					j, ok := current[before[i].StableID()]
					if !ok {
						reasons[f.ID] = "previous evidence missing from this run"
						break
					}
					if after[j].Render != "pure" {
						reasons[f.ID] = StateText(after[j].Render, 256)
						break
					}
					if m := after[j].Measurement; f.Kind == "contrast" && m != nil && m.ContrastReason != "" {
						reasons[f.ID] = "contrast not measured: " + m.ContrastReason
						break
					}
				}
			}
		}
		for _, id := range slices.Sorted(maps.Keys(reasons)) {
			status := OpenNotRechecked
			if resolved[id] {
				status = ResolvedEarlier
			}
			result.NotRechecked = append(result.NotRechecked, UnverifiedFinding{Finding: id, Family: family, Status: status, Reason: reasons[id]})
		}
	}
	slices.SortFunc(result.NotRechecked, func(a, b UnverifiedFinding) int { return strings.Compare(a.Finding, b.Finding) })
	slices.SortFunc(result.Results, func(a, b RecheckResult) int { return strings.Compare(a.Finding, b.Finding) })
	if len(result.Results) != len(ids) {
		return errors.New("missing recheck target")
	}
	// Keep the prior evidence together for an inconclusive check. A new
	// environment, changed identity or missing baseline requires a crawl.
	if result.Status == "not rechecked" {
		result.Retained = true
	} else {
		updates := map[string]Evidence{}
		for _, e := range fresh.Evidence {
			updates[e.StableID()] = e
		}
		for i, e := range next.Evidence {
			if n, ok := updates[e.StableID()]; ok {
				if n.unrendered() {
					// Nothing was measured, so the earlier row still stands.
					// Its finding stays open with the reason.
					delete(updates, e.StableID())
					continue
				}
				if n.Render != e.Render || n.Example != e.Example || len(e.Assignment) == 0 && !maps.Equal(e.Longhands, n.Longhands) {
					return errors.New("base or rendering changed, run a full crawl")
				}
				next.Evidence[i] = n
				delete(updates, e.StableID())
			}
		}
		if len(updates) != 0 {
			return errors.New("example identity or environment changed, run a full crawl")
		}
	}
	if err := next.validate(s.data.Shots); err != nil {
		return err
	}
	s.data.StateGraph = &next
	s.rev++
	return nil
}

func (e Evidence) unrendered() bool { return strings.HasPrefix(e.Render, "not_rendered: ") }

// adoptUnrendered gives each row that failed to render the environment of
// the row it was meant to replace. A page that never opened reports no
// Chrome version or media, which would otherwise read as a new example.
func (g *StateGraph) adoptUnrendered(old *StateGraph) {
	for i, e := range g.Evidence {
		if !e.unrendered() {
			continue
		}
		match := -1
		for j, o := range old.Evidence {
			if o.Example == e.Example && o.Label == e.Label && o.Origin == e.Origin && slices.Equal(o.Assignment, e.Assignment) {
				if match >= 0 {
					match = -1
					break
				}
				match = j
			}
		}
		if match >= 0 {
			g.Evidence[i].Env = old.Evidence[match].Env
		}
	}
}
