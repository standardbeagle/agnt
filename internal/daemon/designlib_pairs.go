package daemon

import (
	"slices"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

const maxPairCandidates = 2000

type pairValue struct {
	dimension int
	part      designlib.StateAssignment
	group     int
}

// Only materialize the quadratic pair inventory. The full Cartesian
// product can exceed int64. Generate one covering row at a time.
func (family *familyPlan) pairwise(remaining *int) {
	dimensions := family.independent
	if len(dimensions) < 2 {
		return
	}
	deadline := time.Now().Add(family.timeLeft)

	var values []pairValue
	choices := make([][]int, len(dimensions))
	for index, dimension := range dimensions {
		for _, value := range dimension.Values {
			point := pairValue{dimension: index, part: designlib.StateAssignment{ID: dimension.ID, Value: value}}
			for group, names := range family.groups {
				if value == "on" && slices.ContainsFunc(names, func(name string) bool { return dimension.ID == "self.class."+name }) {
					point.group = group + 1
				}
			}
			choices[index] = append(choices[index], len(values))
			values = append(values, point)
		}
	}
	const (
		excluded byte = iota
		uncovered
		covered
	)
	pairs := make([][]byte, len(values))
	report := &family.coverage.Pairs
	for index, first := range values {
		pairs[index] = make([]byte, len(values))
		for other, second := range values[:index] {
			if first.dimension == second.dimension || first.group != 0 && first.group == second.group || designlib.StateConflict(first.part, second.part) {
				continue
			}
			pairs[index][other], pairs[other][index] = uncovered, uncovered
			report.Total++
		}
	}
	mark := func(row []int) {
		for index, first := range row {
			for _, second := range row[:index] {
				if pairs[first][second] == uncovered {
					pairs[first][second], pairs[second][first] = covered, covered
					report.Covered++
				}
			}
		}
	}
	for _, example := range family.examples {
		for _, state := range example.states {
			var row []int
			for index, dimension := range dimensions {
				value := state.assignment.Value(dimension.ID)
				for _, choice := range choices[index] {
					if values[choice].part.Value == value {
						row = append(row, choice)
						break
					}
				}
			}
			mark(row)
		}
	}
	candidates := 0
	for first := range values {
		for second := range values[:first] {
			if pairs[first][second] != uncovered {
				continue
			}
			if *remaining == 0 || family.used >= designlib.MaxFamilyEvidence || candidates >= maxPairCandidates {
				return
			}
			if time.Now().After(deadline) {
				family.coverage.PlanningCut = true
				return
			}
			candidates++
			row := []int{first, second}
			for dimension, options := range choices {
				if dimension == values[first].dimension || dimension == values[second].dimension {
					continue
				}
				best, score := -1, -1
				for _, option := range options {
					gain := 0
					for _, selected := range row {
						if pairs[option][selected] == excluded {
							gain = -1
							break
						}
						if pairs[option][selected] == uncovered {
							gain++
						}
					}
					if gain > score {
						best, score = option, gain
					}
				}
				if best >= 0 {
					row = append(row, best)
				}
			}
			var parts []designlib.StateAssignment
			paths := map[string]designlib.ContextPath{}
			for _, choice := range row {
				point := values[choice]
				if point.part.Value == "base" {
					continue
				}
				parts = append(parts, point.part)
				if available := dimensions[point.dimension].Paths; len(available) > 0 {
					paths[point.part.ID] = available[0]
				}
			}
			state := family.synthetic("pairwise", parts, paths)
			// The first example may already carry an exclusive modifier.
			for index := range family.examples {
				if family.admit(stateBundle{example: index, states: []renderState{state}}, remaining) {
					mark(row)
					break
				}
				if time.Now().After(deadline) {
					family.coverage.PlanningCut = true
					return
				}
			}
		}
	}
}
