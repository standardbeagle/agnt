package designlib

import (
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

type matrixView struct {
	Components                            []Component
	High, Review                          int
	Findings                              []matrixFinding
	Coverage                              Coverage
	Reviews                               []Review
	Examples                              []matrixLink
	Transitions                           []transition
	Totals                                []axisCount
	PairScope                             string
	Form                                  url.Values
	ExtraOnly                             bool
	Plan                                  PlanOverview
	HasOpacity                            bool
	FocusSkipped                          map[ExampleIdentity]bool
	IssueRows                             map[int]Finding
	CompareURL                            string
	Recheck                               *Recheck
	GraphID, PreviousID                   string
	SourceMapHint                         string
	Frames                                []Evidence
	DefaultGrid                           bool
	Selected                              string
	CrawlComplete                         bool
	Limits                                string
	Family, Name, Model, Message          string
	LowShare, ThinShare                   float64
	Counts                                *StateCounts
	NotRendered                           int
	Gaps                                  []string
	Horizontal, Vertical, CompareExamples []matrixLink
	Filters                               [4][]matrixLink
	CompareSelected                       string
	Suggestions                           []string
	Rows                                  []matrixRow

	Grid        []matrixLine
	GridHeaders []string
	GridTitle   string
	IssueFilter matrixLink
}

type matrixLink struct {
	Label, Href      string
	Raw, Group       string
	Active, Disabled bool
	Value            string
}

type matrixRow struct {
	Findings []matrixFinding
	ID       string
	Evidence
	Status, Reason, Variant string
	Preview, Base           matrixCell
	Group                   string
	ShotURL, Label          string
	Diff                    []string
	Tags                    []axisTag
}

type transition struct {
	Condition     string
	Before, After matrixCell
	Diff          []string
}

type matrixLine struct {
	Label string
	Cells []matrixCell
}

type matrixCell struct {
	Detail                           string
	ShotURL, Status, Href, Label, ID string
	Number                           int
	Issue                            bool
	Severity, Warning, Missing, Note string
}

func RenderLibraryView(store *Store, name, nonce string, query url.Values) ([]byte, error) {
	summary := store.Summary()
	if id := query.Get("matrix"); id != "" {
		for _, component := range summary.Components {
			if component.Family == id {
				states := store.States()
				matrix := buildMatrixForCrawl(component, states, store.InspectionGraph(states), query, summary.Crawl)
				matrix.Components = summary.Components
				matrix.CrawlComplete = summary.Complete
				matrix.Gaps = summary.Gaps

				return renderLibrary(summary, name, nonce, matrix)
			}
		}
	}
	return RenderView(summary, name, nonce)
}

func buildMatrix(component Component, states StatesSummary, graph *StateGraph, query url.Values) *matrixView {
	return buildMatrixForCrawl(component, states, graph, query, nil)
}
func buildMatrixForCrawl(component Component, states StatesSummary, graph *StateGraph, query url.Values, crawl *Crawl) *matrixView {
	id := component.Family
	view := &matrixView{Family: id, Name: component.Name, Model: "no model bound", LowShare: states.LowShare, ThinShare: states.ThinShare}
	family := FamilyStates{Family: id}
	for _, source := range states.Families {
		if source.Family == id {
			family = source
			break
		}
	}
	view.Suggestions = family.ExclusiveSuggestions(states.Exclusive)
	dims := graph.FamilyDimensions(family)
	records, edges := graph.FamilyEvidence(id)
	bases := Bases(records)
	view.Coverage = crawl.StateCoverage(graph, id)
	view.Frames = records
	view.IssueRows = map[int]Finding{}
	view.FocusSkipped = map[ExampleIdentity]bool{}
	if graph != nil {
		view.Reviews = graph.Reviews[id]
		view.GraphID, view.PreviousID = graph.ID, graph.PreviousID
		view.SourceMapHint = graph.SourceHint(id)
		if r := graph.Recheck; r != nil && (len(r.Results) == 0 || slices.ContainsFunc(r.Results, func(result RecheckResult) bool { return result.Family == id })) {
			view.Recheck = r
		}
	}

	if graph != nil {
		view.Counts = graph.Skipped[id]
		view.Plan = graph.PlanOverview(component)
		view.Plan.addExclusive(states.Exclusive, dims)
		for _, finding := range graph.Findings[id] {
			finding.Status = OpenStatus(finding.Status)
			if finding.Severity == "high" {
				view.High++
			} else {
				view.Review++
			}
			for _, i := range finding.targets(records) {
				if finding.Kind == "no_visible_focus" && finding.Status != OpenNotRechecked {
					view.FocusSkipped[records[i].Example] = true
				}
				if prior, ok := view.IssueRows[i]; !ok || prior.Severity != "high" {
					view.IssueRows[i] = finding
				}
			}
			view.Findings = append(view.Findings, describeFinding(finding, records, bases, component))
		}
		view.Limits = ObservationLimits
	}
	if counts := view.Counts; counts != nil {
		if counts.StateCoverage != nil && counts.ModelBound {
			view.Model = "model bound"
		}
		view.NotRendered = view.Coverage.NotRendered
		if counts.Planned == 0 && counts.StateCoverage == nil {
			view.Message = "Run a crawl with states enabled to render this matrix."
		} else if counts.Planned == 0 {
			view.Message = view.Coverage.NoPlan + "."
		}
	} else {
		view.Message = view.Coverage.NoPlan + ". Run a crawl with states enabled to render this matrix."
	}
	if msg := crawl.StateMessage(); msg != "" {
		view.Message = msg
	}
	link := func(key, value, anchor string) string {
		params := url.Values{"matrix": {id}}
		for _, option := range []string{"x", "y", "filter", "example", "issues"} {
			if chosen := query.Get(option); len(chosen) <= 32 && chosen != "" {
				params.Set(option, chosen)
			}
		}
		params.Set(key, value)
		return "?" + params.Encode() + "#" + anchor
	}
	filter := query.Get("filter")
	view.Filters[0] = append(view.Filters[0], matrixLink{Label: "All", Href: link("filter", "", "records"), Active: filter == ""})
	view.Filters[0] = append(view.Filters[0], matrixLink{Label: "Findings only", Href: link("filter", "findings", "records"), Active: filter == "findings"})
	if view.Plan.Extra > 0 {
		view.ExtraOnly = filter == "extra"
		view.Filters[0] = append(view.Filters[0], matrixLink{Label: "Beyond core", Href: link("filter", "extra", "records"), Active: view.ExtraOnly})
	}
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
			group := map[string]int{"Variant": 1, "State": 2, "Media": 3}[axisGroup(dimension.ID)]
			view.Filters[group] = append(view.Filters[group], matrixLink{Label: matrixValue(dimension.ID, value), Raw: StatePair(dimension.ID, value), Href: link("filter", token, "records"), Active: token == filter})
		}
	}
	order := map[string]int{}
	for i, v := range component.Variants {
		order[v.FP] = i + 1
	}
	baseCells := map[ExampleIdentity]matrixCell{}
	for i, e := range records {
		if e.Origin == "rendered" && len(e.Assignment) == 0 {
			baseCells[e.Example] = view.Cell(i)
		}
	}
	for index, record := range records {
		if view.ExtraOnly && extraKind(record) == "" {
			continue
		}
		if filter == "findings" {
			if _, ok := view.IssueRows[index]; !ok {
				continue
			}
		}
		if selectedID != "" && record.Assignment.Value(selectedID) != selectedValue {
			continue
		}
		row := matrixRow{Base: baseCells[record.Example], Variant: component.VariantName(record), Preview: view.Cell(index), ID: record.StableID(), Evidence: record, Label: matrixState(record.Assignment), ShotURL: shotURL(record)}
		if view.ExtraOnly {
			row.Group = extraKind(record)
		}
		for _, finding := range view.Findings {
			if slices.Contains(finding.Evidence, index) {
				finding.Baseline = !slices.Contains(finding.targets(records), index)
				row.Findings = append(row.Findings, finding)
			}
		}
		view.HasOpacity = view.HasOpacity || row.Preview.Missing == "opacity below 1"
		row.Tags = axisTags(record.Assignment, record.Origin == "rendered")
		row.Status, row.Reason = renderLabel(record)
		row.Diff = styleChanges(bases[record.Example], record)
		view.Rows = append(view.Rows, row)
	}
	slices.SortStableFunc(view.Rows, func(a, b matrixRow) int {
		if a.Group != b.Group {
			return strings.Compare(a.Group, b.Group)
		}
		if len(a.Findings) == 0 && len(b.Findings) != 0 {
			return 1
		}
		if len(b.Findings) == 0 && len(a.Findings) != 0 {
			return -1
		}
		return order[a.Example.BaseFP] - order[b.Example.BaseFP]
	})
	for i := len(view.Rows) - 1; i > 0; i-- {
		if view.Rows[i].Group == view.Rows[i-1].Group {
			view.Rows[i].Group = ""
		}
	}
	view.graph(component, dims, edges, query)
	view.DefaultGrid = !query.Has("x") && !query.Has("y") || len(dims) < 2
	if view.DefaultGrid {
		view.variants(component)
		view.filterGrid(query.Get("issues") == "1")
	}
	if len(dims) < 2 {
		return view
	}
	axis := func(id string, fallback int) int {
		if i := slices.IndexFunc(dims, func(d Dimension) bool { return d.ID == id }); i >= 0 {
			return i
		}
		return fallback
	}
	x := axis("self.keyboard-focus", 0)
	y := axis("media.forced-colors", (x+1)%len(dims))
	view.CompareURL = fmt.Sprintf("?matrix=%s&x=%d&y=%d#compare", id, x, y)
	horizontal, _ := strconv.Atoi(query.Get("x"))
	vertical, _ := strconv.Atoi(query.Get("y"))
	if horizontal < 0 || horizontal >= len(dims) {
		horizontal = 0
	}
	if vertical < 0 || vertical >= len(dims) || vertical == horizontal {
		vertical = (horizontal + 1) % len(dims)
	}
	if view.DefaultGrid {
		horizontal, vertical = x, y
		if vertical == horizontal {
			vertical = (horizontal + 1) % len(dims)
		}
	}
	view.Form = url.Values{"matrix": {id}}
	for _, key := range []string{"example", "filter", "issues"} {
		if value := query.Get(key); value != "" && len(value) <= 32 {
			view.Form.Set(key, value)
		}
	}
	for index, dimension := range dims {
		option := matrixLink{Group: axisGroup(dimension.ID), Label: matrixAxis(dimension.ID), Raw: dimension.ID, Value: strconv.Itoa(index)}
		option.Active, option.Disabled = index == horizontal, index == vertical
		view.Horizontal = append(view.Horizontal, option)
		option.Active, option.Disabled = option.Disabled, option.Active
		view.Vertical = append(view.Vertical, option)
	}
	if !view.DefaultGrid {
		view.compare(dims[horizontal], dims[vertical], records, states.Exclusive, query.Get("example"), component, link)
	}
	return view
}

func (view *matrixView) compare(horizontal, vertical Dimension, records []Evidence, groups [][]string, example string, component Component, link func(string, string, string) string) {
	header := func(d Dimension, value string) string {
		if value == "base" && (slices.Contains(d.Values, "on") || d.ID == "media.forced-colors") {
			value = "off"
		}
		return matrixAxis(d.ID) + ": " + strings.TrimPrefix(value, "=")
	}
	for _, value := range horizontal.Values {
		view.GridHeaders = append(view.GridHeaders, header(horizontal, value))
	}
	view.GridTitle = matrixAxis(vertical.ID) + " × " + matrixAxis(horizontal.ID)
	cells := map[string]matrixCell{}
	if len(records) == 0 {
		return
	}
	var selected ExampleIdentity
	for _, e := range records {
		if e.StableID() == example && e.Origin == "rendered" {
			selected = e.Example
			break
		}
	}
	// Use the same representative as the first relevant finding card.
	if selected.Family == "" {
		for _, f := range view.Findings {
			if f.StateCell.Number == 0 {
				continue
			}
			e := records[f.StateCell.Number-1]
			if e.Origin == "rendered" && (e.Assignment.Value(horizontal.ID) != "base" || e.Assignment.Value(vertical.ID) != "base") {
				selected = e.Example
				break
			}
		}
	}
	seen := map[ExampleIdentity]bool{}
	for _, e := range records {
		if e.Origin != "rendered" || seen[e.Example] {
			continue
		}
		seen[e.Example] = true
		if selected.Family == "" {
			selected = e.Example
		}
		label := component.VariantName(e) + " · " + e.Name()
		view.CompareExamples = append(view.CompareExamples, matrixLink{Label: label, Href: link("example", e.StableID(), "compare"), Active: e.Example == selected})
		if e.Example == selected {
			view.CompareSelected = label
		}
	}
	for index, record := range records {
		if record.Origin != "rendered" || record.Example != selected {
			continue
		}
		cell := view.Cell(index)
		cells[record.Assignment.Canonical()] = cell
	}
	for _, row := range vertical.Values {
		line := matrixLine{Label: header(vertical, row)}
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

// Prefer an actual CSS change over the derived contrast measurement.
func (row matrixRow) InlineDiff() string {
	lines := row.Diff
	if len(lines) > 0 && strings.HasPrefix(lines[0], "Text contrast ") {
		lines = lines[1:]
	}
	return strings.Join(lines, " · ")
}

func styleChanges(base, e Evidence) []string {
	diff := CompactDiff(base, e)
	if diff == nil {
		return nil
	}
	if len(diff) == 0 {
		return []string{"No tracked changes"}
	}
	var lines []string
	keys := slices.Sorted(maps.Keys(diff))
	rank := func(k string) int {
		switch k {
		case "color":
			return 0
		case "background-color", "background-image", "opacity":
			return 1
		case "outline-style", "outline-width", "box-shadow":
			return 2
		}
		return 3
	}
	slices.SortStableFunc(keys, func(a, b string) int { return rank(a) - rank(b) })
	if x, y := base.Measurement, e.Measurement; x != nil && y != nil && x.Ratio > 0 && y.Ratio > 0 && x.Ratio != y.Ratio {
		lines = append(lines, fmt.Sprintf("Text contrast   %.2f:1 → %.2f:1", x.Ratio, y.Ratio))
	}
	for _, k := range keys {
		lines = append(lines, fmt.Sprintf("%s   %s → %s", k, displayColors(diff[k].Before), displayColors(diff[k].After)))
	}
	return lines
}

func renderLabel(e Evidence) (string, string) {
	if e.Origin == "captured" {
		return "captured", ""
	}
	status, reason, _ := strings.Cut(e.Render, ": ")
	switch status {
	case "pure":
		status = "Isolated"
	case "impure":
		status = "Interference"
	case "not_rendered":
		status = "not rendered"
	}
	return status, reason
}

func (v *matrixView) Cell(i int) matrixCell {
	e := v.Frames[i]
	status, reason := renderLabel(e)
	if reason != "" {
		status += ": " + reason
	}
	if e.Shot == "" && e.Measured() {
		status += " · screenshot not saved"
	}
	c := matrixCell{Number: i + 1, Status: status, Label: matrixState(e.Assignment), ShotURL: shotURL(e), ID: e.StableID(), Href: fmt.Sprintf("?matrix=%s#%s", v.Family, e.StableID())}
	if m := e.Measurement; m != nil {
		if m.Ratio == 0 {
			c.Missing = m.ContrastReason
		}
		switch {
		case e.Assignment.Value("self.pseudo.disabled") == "on" || e.Assignment.Value("self.attr.aria-disabled") == "=true":
			c.Detail = "disabled: contrast exempt"
		case m.Ratio > 0:
			c.Detail = fmt.Sprintf("contrast %.2f:1", m.Ratio)
			if m.Threshold > 0 {
				if m.Ratio >= m.Threshold {
					c.Detail += ", passes"
				} else {
					c.Detail += ", fails"
				}
			}
		case m.ContrastReason != "":
			c.Detail = "not measured: " + m.ContrastReason
		}
	}
	if len(e.Assignment) == 2 && e.Assignment.Value("media.forced-colors") == "active" && e.Assignment.Value("self.keyboard-focus") == "on" && v.FocusSkipped[e.Example] && e.Measured() {
		c.Note = "Focus loss check skipped. No visible focus detected in normal colours."
	}
	if f, ok := v.IssueRows[i]; ok {
		c.Issue = true
		c.Severity = "Review"
		if f.Severity == "high" {
			c.Severity = "High"
		}
		c.Warning = f.ShortLabel()
		if f.Kind == "no_visible_focus" {
			if c.Detail != "" {
				c.Detail += " · "
			}
			c.Detail += "no change detected around the control; a scripted or distant indicator is possible"
		}
		if f.Kind == "no_match" {
			c.Detail = f.ShortLabel() + " · " + f.Rule
			if context, ok := strings.CutPrefix(f.Measured, "Rule not tested "); ok {
				c.Warning = "Not tested " + context
			}
		}
	}
	return c
}

func (v *matrixView) GridHasOpacity() bool {
	for _, row := range v.Grid {
		if slices.ContainsFunc(row.Cells, func(c matrixCell) bool { return c.Missing == "opacity below 1" }) {
			return true
		}
	}
	return false
}

func (v *matrixView) variants(component Component) {
	// Keep single-condition checks separate from combinations. Prefer
	// the interactive columns, then the most populated remaining ones.
	byVariant := map[string]map[string]int{}
	frequency := map[string]int{}
	labels := map[string]string{}
	for i, e := range v.Frames {
		if e.Origin != "rendered" || len(e.Assignment) > 1 {
			continue
		}
		fp := e.Example.BaseFP
		if byVariant[fp] == nil {
			byVariant[fp] = map[string]int{}
		}
		key := e.Assignment.Canonical()
		byVariant[fp][key] = i
		frequency[key]++
		labels[key] = matrixState(e.Assignment)
	}
	if len(frequency) == 0 {
		return
	}
	var columns []string
	for _, assignment := range []Assignment{nil, {"self.pseudo.hover=on"}, {"self.keyboard-focus=on"}, {"self.pseudo.disabled=on"}, {"self.attr.aria-disabled==true"}, {"media.forced-colors=active"}} {
		key := assignment.Canonical()
		if frequency[key] > 0 {
			columns = append(columns, key)
			delete(frequency, key)
		}
	}
	more := slices.Sorted(maps.Keys(frequency))
	slices.SortStableFunc(more, func(a, b string) int { return frequency[b] - frequency[a] })
	columns = append(columns, more[:min(len(more), 6-len(columns))]...)
	for _, key := range columns {
		v.GridHeaders = append(v.GridHeaders, labels[key])
	}
	v.GridTitle = "Variant × state"
	for _, variant := range component.Variants {
		line := matrixLine{Label: variant.Name}
		for _, key := range columns {
			cell := matrixCell{Status: "Not planned"}
			if i, ok := byVariant[variant.FP][key]; ok {
				cell = v.Cell(i)
			}
			line.Cells = append(line.Cells, cell)
		}
		v.Grid = append(v.Grid, line)
	}
}

// Keep the default grid intact. In the focused view retain the
// relative order of just the rows and columns with a finding.
func (v *matrixView) filterGrid(only bool) {
	columns := make([]bool, len(v.GridHeaders))
	for _, line := range v.Grid {
		for i, cell := range line.Cells {
			columns[i] = columns[i] || cell.Issue
		}
	}
	if !slices.Contains(columns, true) {
		return
	}
	base := "?matrix=" + v.Family
	v.IssueFilter = matrixLink{Label: "Findings only", Href: base + "&issues=1#compare"}
	if !only {
		return
	}
	v.IssueFilter = matrixLink{Label: "All states", Href: base + "#compare"}
	headers, lines := v.GridHeaders, v.Grid
	v.GridHeaders, v.Grid = nil, nil
	for i, label := range headers {
		if columns[i] {
			v.GridHeaders = append(v.GridHeaders, label)
		}
	}
	for _, line := range lines {
		if !slices.ContainsFunc(line.Cells, func(c matrixCell) bool { return c.Issue }) {
			continue
		}
		filtered := matrixLine{Label: line.Label}
		for i, c := range line.Cells {
			if !columns[i] {
				continue
			}
			if !c.Issue {
				c = matrixCell{Status: "—"}
			}
			filtered.Cells = append(filtered.Cells, c)
		}
		v.Grid = append(v.Grid, filtered)
	}
}

func (v *matrixView) graph(component Component, dimensions []Dimension, edges []Edge, q url.Values) {
	records := v.Frames
	// Stored edges are restricted to identical environments. For display
	// also pair measured examples that differ only in forced colours.
	edges = withForcedColors(records, edges)
	if len(edges) == 0 {
		return
	}
	exampleID := q.Get("example")
	selected := records[edges[0].From].Example
	available := map[ExampleIdentity]bool{}
	variants := map[string]bool{}
	for _, edge := range edges {
		available[records[edge.From].Example] = true
		variants[records[edge.From].Example.BaseFP] = true
	}
	v.PairScope = fmt.Sprintf("measured pairs across %d of %d variants", len(variants), len(component.Variants))
	if len(variants) == len(component.Variants) {
		v.PairScope = fmt.Sprintf("measured pairs across all %d variants", len(variants))
		if len(variants) == 1 {
			v.PairScope = "measured pairs for one variant"
		}
	}
	// A direct contrast failure gives a useful before/after transition.
	priority := -100
	for _, f := range v.Findings {
		for _, i := range f.targets(records) {
			e := records[i]
			score := -len(e.Assignment)
			if f.Kind == "contrast" {
				score += 10
			}
			if available[e.Example] && score > priority {
				selected = e.Example
				priority = score
			}
		}
	}
	for _, e := range records {
		if exampleID == e.StableID() && available[e.Example] {
			selected = e.Example
			break
		}
	}
	for _, e := range records {
		if !available[e.Example] {
			continue
		}
		delete(available, e.Example)
		label := component.VariantName(e) + " · " + e.Name()
		v.Examples = append(v.Examples, matrixLink{Label: label, Href: fmt.Sprintf("?matrix=%s&example=%s#graph", v.Family, e.StableID()), Active: e.Example == selected})
		if e.Example == selected {
			v.Selected = label
		}
	}
	counts := map[string]int{}
	for _, edge := range edges {
		left, right := records[edge.From], records[edge.To]
		for _, d := range dimensions {
			from, to := left.Assignment.Value(d.ID), right.Assignment.Value(d.ID)
			if from == to {
				continue
			}
			counts[d.ID]++
			if left.Example == selected {
				before, after := matrixState(left.Assignment), matrixState(right.Assignment)
				if d.ID == "media.forced-colors" && to == "active" {
					after = "with forced colours"
				}
				start := []rune(before)
				if len(start) > 0 {
					start[0] = unicode.ToUpper(start[0])
				}
				condition := string(start) + " → " + after
				v.Transitions = append(v.Transitions, transition{Condition: condition, Before: v.Cell(edge.From), After: v.Cell(edge.To), Diff: styleChanges(left, right)})
			}
			break
		}
	}
	slices.SortStableFunc(v.Transitions, func(a, b transition) int {
		if a.After.Issue != b.After.Issue {
			if a.After.Issue {
				return -1
			}
			return 1
		}
		return len(b.Diff) - len(a.Diff)
	})
	for _, k := range slices.Sorted(maps.Keys(counts)) {
		group := axisGroup(k)
		v.Totals = append(v.Totals, axisCount{group, matrixAxis(k), counts[k]})
	}
}

func (v *matrixView) CountGroups() [][]axisCount {
	var groups [][]axisCount
	for _, group := range []string{"Variant", "State", "Media"} {
		var row []axisCount
		for _, count := range v.Totals {
			if count.Group == group {
				row = append(row, count)
			}
		}
		if len(row) > 0 {
			groups = append(groups, row)
		}
	}
	return groups
}

func withForcedColors(records []Evidence, edges []Edge) []Edge {
	type key struct {
		example    ExampleIdentity
		assignment string
	}
	normal := map[key]int{}
	for i, e := range records {
		if e.Measured() && e.Assignment.Value("media.forced-colors") != "active" {
			normal[key{e.Example, e.Assignment.Canonical()}] = i
		}
	}
	out := slices.Clone(edges)
	for i, e := range records {
		if !e.Measured() || e.Assignment.Value("media.forced-colors") != "active" {
			continue
		}
		a := slices.DeleteFunc(slices.Clone(e.Assignment), func(p string) bool { return p == "media.forced-colors=active" })
		j, ok := normal[key{e.Example, a.Canonical()}]
		if !ok {
			continue
		}
		left, right := records[j].Env, e.Env
		if left.ViewportW != right.ViewportW || left.Touch != right.Touch || left.Chrome != right.Chrome || right.Media["forced-colors"] != "active" {
			continue
		}
		media := maps.Clone(right.Media)
		delete(media, "forced-colors")
		other := maps.Clone(left.Media)
		delete(other, "forced-colors")
		if maps.Equal(media, other) && !slices.Contains(edges, Edge{From: j, To: i}) && !slices.Contains(edges, Edge{From: i, To: j}) {
			out = append(out, Edge{From: j, To: i})
		}
	}
	return out
}
