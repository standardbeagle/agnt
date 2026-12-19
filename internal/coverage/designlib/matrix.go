package designlib

import (
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

type matrixView struct {
	Findings                      []matrixFinding
	Limits                        string
	Family, Name, Model, Message  string
	LowShare, ThinShare           float64
	Counts                        *StateCounts
	Rendered, NotRendered         int
	Gaps                          []string
	Filters, Horizontal, Vertical []matrixLink
	Rows                          []matrixRow
	Collapsed                     bool
	Nodes                         []matrixNode
	Grid                          []matrixLine
	GridHeaders                   []string
	GridTitle                     string
}

type matrixLink struct {
	Label, Href string
	Raw         string
	Active      bool
}

type matrixRow struct {
	Findings []matrixFinding
	Number   int
	Evidence
	Status, Reason string
	ShotURL, Label string
	Diff           []string
}

type matrixNode struct {
	Label, Raw string
	Links      []matrixLink
}

type matrixLine struct {
	Label string
	Cells []matrixCell
}

type matrixCell struct {
	ShotURL, Status string
}

func RenderLibraryView(store *Store, name, nonce string, query url.Values) ([]byte, error) {
	summary := store.Summary()
	if id := query.Get("matrix"); id != "" {
		for _, component := range summary.Components {
			if component.Family == id {
				states := store.States()
				matrix := buildMatrix(component, states, store.InspectionGraph(states), query)
				matrix.Gaps = summary.Gaps
				if summary.Crawl != nil && (matrix.Counts == nil || matrix.Counts.StateCoverage == nil) && summary.Crawl.StatesSkipped != "" {
					matrix.Message = "Rendering skipped (" + summary.Crawl.StatesSkipped + "). " + matrix.Message
				}
				return renderLibrary(summary, name, nonce, matrix)
			}
		}
	}
	return RenderView(summary, name, nonce)
}

func buildMatrix(component Component, states StatesSummary, graph *StateGraph, query url.Values) *matrixView {
	id := component.Family
	view := &matrixView{Family: id, Name: component.Name, Model: "no model bound", LowShare: states.LowShare, ThinShare: states.ThinShare}
	family := FamilyStates{Family: id}
	for _, source := range states.Families {
		if source.Family == id {
			family = source
			break
		}
	}
	dims := graph.FamilyDimensions(family)
	records, edges := graph.FamilyEvidence(id)
	bases := map[ExampleIdentity]Evidence{}
	for _, record := range records {
		if len(record.Assignment) == 0 {
			bases[record.Example] = record
		}
	}

	if graph != nil {
		view.Counts = graph.Skipped[id]
		for _, finding := range graph.Findings[id] {
			view.Findings = append(view.Findings, describeFinding(finding, records, bases, id))
		}
		view.Limits = ObservationLimits
	}
	if counts := view.Counts; counts != nil {
		if counts.StateCoverage != nil && counts.ModelBound {
			view.Model = "model bound"
		}
		view.Rendered = counts.RenderedPure
		for _, number := range counts.RenderedImpure {
			view.Rendered += number
		}
		view.NotRendered = counts.Planned - view.Rendered
		if counts.Planned == 0 && counts.StateCoverage == nil {
			view.Message = "Run a crawl with states enabled to render this matrix."
		} else if counts.Planned == 0 {
			view.Message = "Crawl render budget exhausted."
		}
	} else {
		view.Message = "Run a crawl with states enabled to render this matrix."
	}
	link := func(key, value, anchor string) string {
		params := url.Values{"matrix": {id}}
		for _, option := range []string{"x", "y", "filter"} {
			if chosen := query.Get(option); len(chosen) <= 32 && chosen != "" {
				params.Set(option, chosen)
			}
		}
		params.Set(key, value)
		return "?" + params.Encode() + "#" + anchor
	}
	filter := query.Get("filter")
	view.Filters = append(view.Filters, matrixLink{Label: "All", Href: link("filter", "", "records"), Active: filter == ""})
	selectedID, selectedValue := "", ""
	for index, dimension := range dims {
		for valueIndex, value := range dimension.Values {
			if value == "base" {
				continue
			}
			token := fmt.Sprintf("%d-%d", index, valueIndex)
			if token == filter {
				selectedID, selectedValue = dimension.ID, value
			}
			view.Filters = append(view.Filters, matrixLink{Label: matrixValue(dimension.ID, value), Raw: StatePair(dimension.ID, value), Href: link("filter", token, "records"), Active: token == filter})
		}
	}
	for index, record := range records {
		if selectedID != "" && record.Assignment.Value(selectedID) != selectedValue {
			continue
		}
		row := matrixRow{Number: index + 1, Evidence: record, Label: matrixState(record.Assignment), ShotURL: shotURL(record)}
		for _, finding := range view.Findings {
			if slices.Contains(finding.Evidence, index) {
				row.Findings = append(row.Findings, finding)
			}
		}
		row.Status, row.Reason, _ = strings.Cut(record.Render, ": ")
		if row.Status == "not_rendered" {
			row.Status = "not rendered"
		}
		if record.Origin == "captured" {
			row.Status = "captured"
		}
		if base := bases[record.Example]; base.Measured() && record.Measured() {
			keys := slices.Sorted(maps.Keys(record.Longhands))
			for key := range base.Longhands {
				if _, exists := record.Longhands[key]; !exists {
					keys = append(keys, key)
				}
			}
			slices.Sort(keys)
			for _, key := range keys {
				if base.Longhands[key] != record.Longhands[key] {
					row.Diff = append(row.Diff, fmt.Sprintf("%s   %s → %s", key, base.Longhands[key], record.Longhands[key]))
				}
			}
			if len(row.Diff) == 0 {
				row.Diff = []string{"No tracked changes"}
			}
		}
		view.Rows = append(view.Rows, row)
	}
	view.graph(dims, records, edges)
	if len(dims) < 2 {
		return view
	}
	horizontal, _ := strconv.Atoi(query.Get("x"))
	vertical, _ := strconv.Atoi(query.Get("y"))
	if horizontal < 0 || horizontal >= len(dims) {
		horizontal = 0
	}
	if vertical < 0 || vertical >= len(dims) || horizontal == vertical {
		vertical = (horizontal + 1) % len(dims)
	}
	for index, dimension := range dims {
		view.Horizontal = append(view.Horizontal, matrixLink{Label: matrixAxis(dimension.ID), Raw: dimension.ID, Href: link("x", strconv.Itoa(index), "compare"), Active: horizontal == index})
		if index != horizontal {
			view.Vertical = append(view.Vertical, matrixLink{Label: matrixAxis(dimension.ID), Raw: dimension.ID, Href: link("y", strconv.Itoa(index), "compare"), Active: vertical == index})
		}
	}
	view.compare(dims[horizontal], dims[vertical], records, states.Exclusive)
	return view
}

func (view *matrixView) compare(horizontal, vertical Dimension, records []Evidence, groups [][]string) {
	view.GridHeaders = horizontal.Values
	view.GridTitle = matrixAxis(vertical.ID) + " × " + matrixAxis(horizontal.ID)
	cells := map[string]matrixCell{}
	for _, record := range records {
		if record.Origin != "rendered" || record.Example != records[0].Example {
			continue
		}
		status := record.Render
		if record.Shot == "" && record.Measured() {
			status += " · screenshot not saved"
		}
		cell := matrixCell{Status: status, ShotURL: shotURL(record)}
		cells[record.Assignment.Canonical()] = cell
	}
	for _, row := range vertical.Values {
		line := matrixLine{Label: row}
		for _, column := range horizontal.Values {
			var parts []string
			if column != "base" {
				parts = append(parts, StatePair(horizontal.ID, column))
			}
			if row != "base" {
				parts = append(parts, StatePair(vertical.ID, row))
			}
			cell, found := cells[NewAssignment(parts...).Canonical()]
			if !found {
				cell.Status = "Not planned"
				if view.Message != "" {
					cell.Status = view.Message
				}
				if StateConflict(StateAssignment{horizontal.ID, column}, StateAssignment{vertical.ID, row}) {
					cell.Status = "Opposite states"
				}
				for _, group := range groups {
					if row == "on" && column == "on" && slices.Contains(group, strings.TrimPrefix(horizontal.ID, "self.class.")) && slices.Contains(group, strings.TrimPrefix(vertical.ID, "self.class.")) {
						cell.Status = "Exclusive"
					}
				}
			}
			line.Cells = append(line.Cells, cell)
		}
		view.Grid = append(view.Grid, line)
	}
}

func (view *matrixView) graph(dimensions []Dimension, records []Evidence, edges []Edge) {
	view.Collapsed = len(records) > 40
	if !view.Collapsed {
		for index, record := range records {
			label := matrixState(record.Assignment)
			view.Nodes = append(view.Nodes, matrixNode{Label: fmt.Sprintf("#%d · %s · %s", index+1, label, record.Example.Route), Raw: record.Example.Selector + " " + strings.Join(record.Assignment, ", ")})
		}
		connect := func(from, to int) {
			number := strconv.Itoa(to + 1)
			node := &view.Nodes[from]
			node.Links = append(node.Links, matrixLink{Label: "#" + number, Href: "?matrix=" + view.Family + "#record-" + number})
		}
		for _, edge := range edges {
			connect(edge.From, edge.To)
			connect(edge.To, edge.From)
		}
		return
	}
	// Project each actual edge onto its changed axis. Keep isolated
	// values visible and deduplicate repeated transitions across examples.
	neighbors := map[string]map[string]bool{}
	for _, dimension := range dimensions {
		for _, value := range dimension.Values {
			neighbors[StatePair(dimension.ID, value)] = map[string]bool{}
		}
		for _, edge := range edges {
			left := records[edge.From].Assignment.Value(dimension.ID)
			right := records[edge.To].Assignment.Value(dimension.ID)
			if left == right {
				continue
			}
			from, to := StatePair(dimension.ID, left), StatePair(dimension.ID, right)
			if neighbors[from] != nil && neighbors[to] != nil {
				neighbors[from][to] = true
				neighbors[to][from] = true
			}
		}
	}
	for _, label := range slices.Sorted(maps.Keys(neighbors)) {
		node := matrixNode{Label: matrixState(Assignment{label}), Raw: label}
		for _, other := range slices.Sorted(maps.Keys(neighbors[label])) {
			node.Links = append(node.Links, matrixLink{Label: matrixState(Assignment{other}), Raw: other})
		}
		view.Nodes = append(view.Nodes, node)
	}
}
