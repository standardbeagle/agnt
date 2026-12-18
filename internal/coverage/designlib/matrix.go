package designlib

import (
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

type matrixFinding struct {
	Finding
	Links []matrixLink
}
type matrixView struct {
	Findings                      []matrixFinding
	Limits                        string
	Family, Name, Model, Message  string
	LowShare, ThinShare           float64
	Counts                        *StateCounts
	Rendered                      int
	Filters, Horizontal, Vertical []matrixLink
	Columns                       []string
	Rows                          []matrixRow
	Collapsed                     bool
	Nodes                         []matrixNode
	Grid                          []matrixLine
	GridHeaders                   []string
	GridTitle                     string
}

type matrixLink struct {
	Label, Href string
	Active      bool
}

type matrixRow struct {
	Findings []matrixFinding
	Number   int
	Evidence
	Values         []string
	ShotURL, Label string
	Diff           []string
}

type matrixNode struct {
	Label string
	Links []matrixLink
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
	if graph != nil {
		view.Counts = graph.Skipped[id]
		for _, finding := range graph.Findings[id] {
			display := matrixFinding{Finding: finding}
			for _, i := range finding.Evidence {
				display.Links = append(display.Links, matrixLink{Label: fmt.Sprintf("#%d", i+1), Href: fmt.Sprintf("?matrix=%s#record-%d", id, i+1)})
			}
			view.Findings = append(view.Findings, display)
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
	view.Filters = append(view.Filters, matrixLink{"All", link("filter", "", "matrix"), filter == ""})
	selectedID, selectedValue := "", ""
	for index, dimension := range dims {
		view.Columns = append(view.Columns, dimension.ID)
		for valueIndex, value := range dimension.Values {
			if value == "base" {
				continue
			}
			token := fmt.Sprintf("%d-%d", index, valueIndex)
			if token == filter {
				selectedID, selectedValue = dimension.ID, value
			}
			label := dimension.ID
			if value != "on" || len(dimension.Values) > 2 {
				label += " · " + value
			}
			view.Filters = append(view.Filters, matrixLink{label, link("filter", token, "matrix"), token == filter})
		}
	}
	bases := map[ExampleIdentity]Evidence{}
	for _, record := range records {
		if len(record.Assignment) == 0 {
			bases[record.Example] = record
		}
	}
	for index, record := range records {
		if selectedID != "" && record.Assignment.Value(selectedID) != selectedValue {
			continue
		}
		row := matrixRow{Number: index + 1, Evidence: record, Label: record.Example.Selector}
		for _, finding := range view.Findings {
			if slices.Contains(finding.Evidence, index) {
				row.Findings = append(row.Findings, finding)
			}
		}
		for _, dimension := range dims {
			value := record.Assignment.Value(dimension.ID)
			if value == "base" {
				value = "—"
			}
			row.Values = append(row.Values, value)
		}
		if record.Shot != "" {
			row.ShotURL = ShotsPath + record.Shot + ".png"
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
		view.Horizontal = append(view.Horizontal, matrixLink{dimension.ID, link("x", strconv.Itoa(index), "compare"), horizontal == index})
		if index != horizontal {
			view.Vertical = append(view.Vertical, matrixLink{dimension.ID, link("y", strconv.Itoa(index), "compare"), vertical == index})
		}
	}
	view.compare(dims[horizontal], dims[vertical], records, states.Exclusive)
	return view
}

func (view *matrixView) compare(horizontal, vertical Dimension, records []Evidence, groups [][]string) {
	view.GridHeaders = horizontal.Values
	view.GridTitle = vertical.ID + " × " + horizontal.ID
	cells := map[string]matrixCell{}
	for _, record := range records {
		if record.Origin != "rendered" || record.Example != records[0].Example {
			continue
		}
		status := record.Render
		if record.Shot == "" && record.Measured() {
			status += " · screenshot not saved"
		}
		cell := matrixCell{Status: status}
		if record.Shot != "" {
			cell.ShotURL = ShotsPath + record.Shot + ".png"
		}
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
			label := strings.Join(record.Assignment, ", ")
			if label == "" {
				label = "base"
			}
			view.Nodes = append(view.Nodes, matrixNode{Label: fmt.Sprintf("#%d · %s · %s", index+1, record.Example.Selector, label)})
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
		node := matrixNode{Label: label}
		for _, other := range slices.Sorted(maps.Keys(neighbors[label])) {
			node.Links = append(node.Links, matrixLink{Label: other})
		}
		view.Nodes = append(view.Nodes, node)
	}
}
