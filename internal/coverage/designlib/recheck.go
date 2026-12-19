package designlib

import (
	"errors"
	"fmt"
	"maps"
	"slices"
)

type Recheck struct {
	Finding string `json:"finding"`
	Routes  int    `json:"routes"`
	Planned int    `json:"planned"`
	Pure    int    `json:"pure"`
	Status  string `json:"status"`
}

func (r Recheck) Summary() string {
	return fmt.Sprintf("Targeted recheck · %s · %d of %d checks pure. Other checks are from previous runs.", r.Status, r.Pure, r.Planned)
}

// Compare only fresh rows. In particular, a passing row retained from an
// earlier graph is never evidence that a recheck succeeded.
func (s *Store) ApplyRecheck(old, fresh *StateGraph, id string, routes int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.StateGraph != old {
		return errors.New("library changed during recheck")
	}
	if err := fresh.validate(s.data.Shots); err != nil {
		return err
	}
	fresh.comparePrevious(old)
	result := &Recheck{Finding: id, Routes: routes, Planned: fresh.Total().Planned, Pure: fresh.Total().Pure, Status: "not rechecked"}
	next := *old
	next.ID, next.PreviousID, next.Recheck = fresh.ID, old.ID, result
	next.Evidence = slices.Clone(old.Evidence)
	next.Findings = map[string][]Finding{}
	next.Reviews = map[string][]Review{}
	// One stable finding ID can have multiple rows when examples have
	// different measured ratios. Publish each fresh row exactly once and
	// require a positive result for every old row before closing the ID.
	for family, list := range old.Findings {
		var targets []Finding
		for _, finding := range list {
			finding.Status = "not rechecked"
			if finding.ID == id {
				targets = append(targets, finding)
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
		var passed []Review
		for _, r := range fresh.Reviews[family] {
			if r.ID == id && r.Status == "resolved" {
				r.Evidence = remap(r.Evidence)
				passed = append(passed, r)
			}
		}
		for _, f := range fresh.Findings[family] {
			if f.ID == id {
				result.Status = "persistent"
				f.Evidence = remap(f.Evidence)
				next.Findings[family] = append(next.Findings[family], f)
			}
		}
		if len(passed) == len(targets) {
			result.Status = "resolved"
			next.Reviews[family] = passed
		} else if result.Status == "not rechecked" {
			next.Findings[family] = append(next.Findings[family], targets...)
		}
	}
	// Keep the prior evidence together for an inconclusive check. A new
	// environment, changed identity or missing baseline requires a crawl.
	if result.Status != "not rechecked" {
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
