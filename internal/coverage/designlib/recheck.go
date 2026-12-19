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
	bad := errors.New("finding must be a nonempty ID or list of up to 64 IDs")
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

type RecheckResult struct {
	Finding string `json:"finding"`
	Family  string `json:"family"`
	Status  string `json:"status"`
}

type Recheck struct {
	Finding        string          `json:"finding,omitempty"`
	Results        []RecheckResult `json:"results,omitempty"`
	EvidenceIDs    []string        `json:"evidence_ids,omitempty"`
	BaselineIDs    []string        `json:"baseline_ids,omitempty"`
	StatesRendered int             `json:"states_re_rendered"`
	Retained       bool            `json:"previous_evidence_retained,omitempty"`
	Routes         int             `json:"routes"`
	Planned        int             `json:"planned"`
	Pure           int             `json:"pure"`
	Status         string          `json:"status"`
}

func (r Recheck) valid() bool {
	validStatus := func(v string) bool { return v == "persistent" || v == "resolved" || v == "not rechecked" }
	if r.Routes < 1 || r.Routes > MaxEvidence || r.Planned < 1 || r.Planned > MaxEvidence || r.Pure < 0 || r.Pure > r.Planned || len(r.Results) > MaxFamilyEvidence {
		return false
	}
	if len(r.Results) == 0 {
		return r.Finding != "" && boundedText(r.Finding, 64) && validStatus(r.Status)
	}
	if r.StatesRendered < r.Pure || r.StatesRendered > r.Planned || len(r.EvidenceIDs) > r.Planned || len(r.BaselineIDs) > len(r.EvidenceIDs) || !boundedText(r.Finding, 64) || !validStatus(r.Status) && r.Status != "mixed" {
		return false
	}
	for _, result := range r.Results {
		if !validStatus(result.Status) || !fpRe.MatchString(result.Family) || result.Finding == "" || !boundedText(result.Finding, 64) {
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

func (r Recheck) Summary() string {
	return fmt.Sprintf("Targeted recheck · %s · %d of %d checks pure. Other checks are from previous runs.", r.Status, r.Pure, r.Planned)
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
	fresh.comparePrevious(old)
	total := fresh.Total()
	result := &Recheck{Routes: routes, Planned: total.Planned, Pure: total.Pure, StatesRendered: total.Pure}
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
			result.Results = append(result.Results, RecheckResult{Finding: id, Family: family, Status: status})
			if result.Status == "" {
				result.Status = status
			} else if result.Status != status {
				result.Status = "mixed"
			}
		}
	}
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
