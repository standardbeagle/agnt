package designlib

import (
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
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
	Fonts                                 []Font // on the pages that show the component
	Horizontal, Vertical, CompareExamples []matrixLink
	Filters                               [4][]matrixLink
	CompareSelected                       string
	Suggestions                           []string
	FindingGroups                         []evidenceGroup
	OtherRows                             []matrixRow
	EvidenceTotal                         int
	EvidenceOverlap                       int

	Grid        []matrixLine
	GridHeaders []string
	GridTitle   string
	IssueFilter matrixLink

	// The header line: when this family was rendered and by what, and
	// the age of the others when a component crawl rendered it alone.
	RenderedAt, RenderedBy, OthersAt, RefreshedPages string
	CrawlURL, CrawlHint                              string
}

type evidenceGroup struct {
	Finding matrixFinding
	Rows    []matrixRow
}

// The page opens on three examples a finding; the rest wait behind a
// disclosure, so one finding never pushes the next off the screen.
const openRows = 3

func (g evidenceGroup) First() []matrixRow { return g.Rows[:min(openRows, len(g.Rows))] }
func (g evidenceGroup) More() []matrixRow  { return g.Rows[min(openRows, len(g.Rows)):] }

type matrixLink struct {
	Label, Href      string
	Raw, Group       string
	Active, Disabled bool
	Value            string
}

type matrixRow struct {
	Findings []matrixFinding
	ID       string
	AnchorID string
	Evidence
	Status, Reason, Variant string
	Preview, Base           matrixCell
	Group                   string
	ShotURL, Label          string
	Measurement             string
	Diff                    []string
	FullDiff                []string
	Tags                    []axisTag
}

type transition struct {
	Condition     string
	Before, After matrixCell
	NewIssue      bool
	Measurement   string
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
	FindingID                        string
	Severity, Warning, Missing, Note string
	Outcome                          string
	OutcomeLabel                     string
	OutcomeTitle                     string
	AriaOutcome                      string
}

func RenderLibraryView(store *Store, name, nonce string, query url.Values) ([]byte, error) {
	return RenderLibraryViewAt(store, name, nonce, query, time.Now())
}

// RenderLibraryViewAt renders the library page with now as the clock and
// now's zone for the times it shows.
func RenderLibraryViewAt(store *Store, name, nonce string, query url.Values, now time.Time) ([]byte, error) {
	summary := store.Summary()
	if id := query.Get("matrix"); id != "" {
		for _, component := range summary.Components {
			if component.Family == id {
				states := store.States()
				graph := store.InspectionGraph(states)
				matrix := buildMatrixForCrawl(component, states, graph, query, summary.Crawl)
				matrix.Components = summary.Components
				matrix.CrawlComplete = summary.Complete
				matrix.Gaps = summary.Gaps
				matrix.Fonts = fontsOn(summary, component)
				matrix.age(store.StateGraph(), summary, now, store.free)

				return renderLibrary(summary, name, nonce, matrix)
			}
		}
	}
	return RenderView(summary, name, nonce)
}

// fontsOn lists the fonts of the pages that show the component.
func fontsOn(s *Summary, c Component) []Font {
	routes := map[string]bool{}
	for _, v := range c.Variants {
		for _, r := range v.Routes {
			routes[r] = true
		}
	}
	return slices.DeleteFunc(slices.Clone(s.Fonts), func(f Font) bool {
		return !slices.ContainsFunc(f.Routes, func(r string) bool { return routes[r] })
	})
}

// age fills the header line from the published graph.
func (view *matrixView) age(graph *StateGraph, summary *Summary, now time.Time, free bool) {
	var startPath string
	if graph != nil {
		startPath = graph.Refreshed[view.Family].StartPath
	}
	if free && startPath == "" {
		view.CrawlHint = "No start page recorded — crawl again from Inspect on a page that shows this component."
	} else {
		view.CrawlURL = CrawlURL(view.Family, startPath)
	}
	at, single := graph.FamilyAge(view.Family, summary.Crawl)
	if at.IsZero() || graph == nil || graph.Skipped[view.Family] == nil {
		return
	}
	view.RenderedAt, view.RenderedBy = When(at, now), "a full crawl"
	if !single {
		return
	}
	r := graph.Refreshed[view.Family]
	view.RenderedBy = "a component crawl"
	checked, total := r.CheckedComponentRoutes()
	view.RefreshedPages = fmt.Sprintf("%d of %d %s", checked, total, plural(total, "page", "pages"))
	if len(graph.Skipped) > 1 {
		others := graph.RenderedAt
		if others.IsZero() && summary.Crawl != nil {
			others = summary.Crawl.EndedAt
		}
		if !others.IsZero() {
			view.OthersAt = "full crawl, " + When(others, now)
		}
	}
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
		view.Reviews = slices.Clone(graph.Reviews[id])
		// Rechecked examples read in the Matrix's row order.
		row := func(i int) int {
			return slices.IndexFunc(component.Variants, func(v Variant) bool { return v.FP == records[i].Example.BaseFP })
		}
		for i := range view.Reviews {
			view.Reviews[i].Evidence = slices.SortedStableFunc(slices.Values(view.Reviews[i].Evidence), func(a, b int) int { return row(a) - row(b) })
		}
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
			view.Findings[len(view.Findings)-1].NeedsFullCrawl = graph.NeedsFullCrawl(id, finding)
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
	matchesFilter := func(index int, record Evidence) bool {
		if view.ExtraOnly && extraKind(record) == "" {
			return false
		}
		if filter == "findings" {
			if _, ok := view.IssueRows[index]; !ok {
				return false
			}
		}
		if selectedID != "" && record.Assignment.Value(selectedID) != selectedValue {
			return false
		}
		return true
	}
	makeRow := func(index int, record Evidence) matrixRow {
		base := bases[record.Example]
		row := matrixRow{
			Base:     baseCells[record.Example],
			Variant:  component.VariantName(record),
			Preview:  view.Cell(index),
			ID:       record.StableID(),
			Evidence: record,
			Label:    matrixState(record.Assignment),
			ShotURL:  shotURL(record),
		}
		if view.ExtraOnly {
			row.Group = extraKind(record)
		}
		row.Tags = axisTags(record.Assignment, record.Origin == "rendered")
		row.Status, row.Reason = renderLabel(record)
		row.Diff = styleChanges(base, record)
		row.FullDiff = fullStyleChanges(base, record)
		return row
	}
	// Group evidence by finding first, pairing base and state side by side
	// without repeating base as its own row inside finding groups.
	inFindingGroup := map[int]bool{}
	for _, finding := range view.Findings {
		var groupRows []matrixRow
		for _, index := range finding.targets(records) {
			record := records[index]
			if !matchesFilter(index, record) {
				continue
			}
			row := makeRow(index, record)
			if !inFindingGroup[index] {
				row.AnchorID = row.ID
				inFindingGroup[index] = true
			} else {
				view.EvidenceOverlap++
			}
			base := bases[record.Example]
			// Use the finding's partner baseline when one exists for this example.
			for _, ref := range finding.Evidence {
				cand := records[ref]
				if cand.Example == record.Example && !slices.Equal(cand.Assignment, record.Assignment) && len(cand.Assignment) < len(record.Assignment) && len(cand.Assignment) > len(base.Assignment) {
					base = cand
				}
			}
			row.Measurement = finding.PairMeasurement(base, record)
			row.Findings = []matrixFinding{finding}
			groupRows = append(groupRows, row)
		}
		if len(groupRows) == 0 {
			continue
		}
		slices.SortStableFunc(groupRows, func(a, b matrixRow) int {
			return order[a.Example.BaseFP] - order[b.Example.BaseFP]
		})
		view.FindingGroups = append(view.FindingGroups, evidenceGroup{Finding: finding, Rows: groupRows})
	}
	for index, record := range records {
		if inFindingGroup[index] || !matchesFilter(index, record) {
			continue
		}
		row := makeRow(index, record)
		row.AnchorID = row.ID
		view.OtherRows = append(view.OtherRows, row)
	}
	slices.SortStableFunc(view.OtherRows, func(a, b matrixRow) int {
		if a.Group != b.Group {
			return strings.Compare(a.Group, b.Group)
		}
		return order[a.Example.BaseFP] - order[b.Example.BaseFP]
	})
	for i := len(view.OtherRows) - 1; i > 0; i-- {
		if view.OtherRows[i].Group == view.OtherRows[i-1].Group {
			view.OtherRows[i].Group = ""
		}
	}
	view.EvidenceTotal = len(inFindingGroup) + len(view.OtherRows)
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
	view.GridTitle = matrixAxis(horizontal.ID) + " × " + matrixAxis(vertical.ID)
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
	return strings.Join(withoutContrast(row.Diff), " · ")
}

// withoutContrast drops the ratio line where the measurement is already shown.
func withoutContrast(lines []string) []string {
	if len(lines) > 0 && strings.HasPrefix(lines[0], "Text contrast ") {
		return lines[1:]
	}
	return lines
}

func styleChanges(base, e Evidence) []string {
	return formatDiffLines(base, e, CompactDiff(base, e))
}

func fullStyleChanges(base, e Evidence) []string {
	return formatDiffLines(base, e, Diff(base, e))
}

func formatDiffLines(base, e Evidence, diff map[string]Change) []string {
	if diff == nil {
		return nil
	}
	var lines []string
	if x, y := base.Measurement, e.Measurement; x != nil && y != nil && x.Ratio > 0 && y.Ratio > 0 && x.Ratio != y.Ratio {
		lines = append(lines, fmt.Sprintf("Text contrast   %.2f:1 → %.2f:1", x.Ratio, y.Ratio))
	}
	if len(diff) == 0 {
		if len(lines) == 0 {
			return []string{"No tracked changes"}
		}
		return lines
	}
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
	fullStatus := status
	if reason != "" {
		fullStatus += ": " + reason
	}
	if e.Shot == "" && e.Measured() {
		fullStatus += " · screenshot not saved"
	}
	c := matrixCell{Number: i + 1, Status: fullStatus, Label: matrixState(e.Assignment), ShotURL: shotURL(e), ID: e.StableID(), Href: fmt.Sprintf("?matrix=%s#%s", v.Family, e.StableID())}
	isDisabled := e.Assignment.Value("self.pseudo.disabled") == "on" || e.Assignment.Value("self.attr.aria-disabled") == "=true"
	if m := e.Measurement; m != nil {
		if m.Ratio == 0 {
			c.Missing = m.ContrastReason
		}
		switch {
		case isDisabled:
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
		c.Note = "Focus loss check skipped. No visible focus detected in normal colors."
	}
	if f, ok := v.IssueRows[i]; ok {
		c.Issue = true
		c.FindingID = f.ID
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
		c.Outcome = "finding"
		c.OutcomeLabel = c.Warning
		c.OutcomeTitle = c.Severity + " finding: " + c.Warning
		c.AriaOutcome = c.Severity + " finding · " + c.Warning
		return c
	}
	if strings.HasPrefix(e.Render, "not_rendered: ") && e.Origin != "captured" {
		c.Outcome = "not_rendered"
		c.OutcomeLabel = "Not rendered"
		if reason != "" {
			short := reason
			if r := []rune(short); len(r) > 36 {
				short = string(r[:36]) + "…"
			}
			c.OutcomeLabel = "Not rendered · " + short
			c.OutcomeTitle = "Not rendered: " + reason
			c.AriaOutcome = "Not rendered · " + reason
		} else {
			c.OutcomeTitle = "Not rendered"
			c.AriaOutcome = "Not rendered"
		}
		return c
	}
	if e.Assignment.Value("self.attr.aria-disabled") == "=true" && e.Assignment.Value("self.pseudo.disabled") != "on" {
		// The attribute says the control is inactive. Only the app's own
		// code can make it so.
		c.Outcome = "exempt"
		c.OutcomeLabel = "Exempt if inactive"
		c.OutcomeTitle = "Exempt if inactive: aria-disabled does not stop the control from working"
		c.AriaOutcome = "Exempt if inactive · aria-disabled does not stop the control from working"
		return c
	}
	if isDisabled {
		c.Outcome = "exempt"
		c.OutcomeLabel = "Exempt"
		c.OutcomeTitle = "Exempt: WCAG has no contrast minimum for inactive controls"
		c.AriaOutcome = "Exempt · WCAG has no contrast minimum for inactive controls"
		return c
	}
	if m := e.Measurement; m != nil && m.Ratio > 0 {
		ratio := fmt.Sprintf("%.2f:1", m.Ratio)
		c.Outcome = "measured"
		c.OutcomeLabel = ratio
		c.OutcomeTitle = "Contrast " + ratio
		c.AriaOutcome = "Contrast " + ratio
		if m.Threshold > 0 {
			verdict := fmt.Sprintf("below the %.2f:1 minimum", m.Threshold)
			if m.Ratio >= m.Threshold {
				verdict = "passes"
			}
			c.OutcomeTitle += ", " + verdict
			c.AriaOutcome += ", " + verdict
		}
		return c
	}
	c.Outcome = "not_measured"
	why := "measurement unavailable"
	if e.Measurement != nil && e.Measurement.ContrastReason != "" {
		why = e.Measurement.ContrastReason
	} else if e.Origin == "captured" {
		why = "captured from page crawl"
	} else if reason != "" {
		why = reason
	}
	c.OutcomeLabel = "Not measured"
	c.OutcomeTitle = "Not measured: " + why
	c.AriaOutcome = "Not measured · " + why
	return c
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
	// also pair measured examples that differ only in forced colors.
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
					after = "with forced colors"
				}
				start := []rune(before)
				if len(start) > 0 {
					start[0] = unicode.ToUpper(start[0])
				}
				condition := string(start) + " → " + after
				beforeCell, afterCell := v.Cell(edge.From), v.Cell(edge.To)
				newIssue := afterCell.Issue && (!beforeCell.Issue || afterCell.FindingID != beforeCell.FindingID)
				measurement := ""
				if newIssue {
					if f, ok := v.IssueRows[edge.To]; ok {
						measurement = f.PairMeasurement(left, right)
					}
				}
				diff := styleChanges(left, right)
				if measurement != "" {
					diff = withoutContrast(diff)
				}
				v.Transitions = append(v.Transitions, transition{Condition: condition, Before: beforeCell, After: afterCell, NewIssue: newIssue, Measurement: measurement, Diff: diff})
			}
			break
		}
	}
	slices.SortStableFunc(v.Transitions, func(a, b transition) int {
		if a.NewIssue != b.NewIssue {
			if a.NewIssue {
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
