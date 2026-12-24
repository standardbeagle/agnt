package designlib

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strings"
)

// Counts come from the planner, including refusals before a measurement.
// Legacy graphs can also count omitted attempts without an evidence row.
const CoverageGloss = "Planned checks are the states selected for testing. Isolated (pure) means the intended change rendered without interference. Interference (impure) means something else changed. A check marked not rendered did not finish. Captured observations come from the page crawl and are counted separately."

// NoEligibleStates is Crawl.StatesSkipped when no component had a state to
// render.
const NoEligibleStates = "no eligible states"

const statesFromEarlierCrawl = "State results this crawl did not render are from an earlier crawl."

func (c *Crawl) StateMessage() string {
	msg := c.stateMessage()
	if msg != "" && c.StatesKept {
		msg += " " + statesFromEarlierCrawl
	}
	return msg
}

func (c *Crawl) stateMessage() string {
	if c == nil || c.StatesRendered {
		return ""
	}
	switch c.StatesSkipped {
	case "disabled":
		return "State rendering was disabled. Crawl with states enabled to render the matrix."
	case NoEligibleStates:
		return "No eligible CSS state examples in the current crawl."
	case "no CSS state observations":
		return "The crawl collected no CSS state observations."
	case "render interrupted", "crawl interrupted", "render failed", "crawl failed", "":
	default:
		return "State results unavailable (" + c.StatesSkipped + ")."
	}
	switch c.Stopped {
	case "timeout":
		if c.TimeoutSeconds > 0 {
			next := "Raise timeout_seconds (maximum 1800) and crawl again."
			if c.TimeoutSeconds >= 1800 {
				next = "Reduce max_pages and crawl again."
			}
			return fmt.Sprintf("Crawl stopped at its %d s limit before states finished rendering. %s", c.TimeoutSeconds, next)
		}
		return "Crawl timed out before states finished rendering. Check timeout_seconds (maximum 1800) and crawl again."
	case "running":
		return "Crawl in progress. Check status for state results."
	case "canceled":
		return "Crawl canceled before states finished rendering. Crawl again."
	case "error":
		return "Crawl failed before states finished rendering. Check status and crawl again."
	}
	if c.StatesSkipped != "" {
		return "Crawl stopped before states finished rendering. Check status and crawl again."
	}
	return ""
}

func (c *Crawl) StateCoverage(g *StateGraph, family string) Coverage {
	coverage := g.Coverage(family)
	if msg := c.StateMessage(); msg != "" && coverage.Planned == 0 {
		coverage.NoPlan = msg
	}
	return coverage
}

type Coverage struct {
	NotApplicable int            `json:"interactive_not_applicable,omitempty"`
	Planned       int            `json:"planned"`
	Pure          int            `json:"pure"`
	Impure        int            `json:"impure"`
	NotRendered   int            `json:"not_rendered"`
	Captured      int            `json:"captured"`
	Evidence      int            `json:"evidence_records"`
	Findings      int            `json:"finding_count"`
	Reasons       map[string]int `json:"reasons,omitempty"`
	NoPlan        string         `json:"no_plan,omitempty"`
}

func (g *StateGraph) Coverage(family string) Coverage {
	c := Coverage{Reasons: map[string]int{}}
	if g == nil {
		return c
	}
	for id, n := range g.Skipped {
		if family != "" && family != id {
			continue
		}
		if n.StateCoverage != nil {
			c.NotApplicable += n.NotApplicable
		}
		c.Planned += n.Planned
		c.Captured += n.Captured
		c.Pure += n.RenderedPure
		c.Findings += len(g.Findings[id])
		for _, reasons := range []map[string]int{n.RenderedImpure, n.UnmeasuredImpure} {
			for k, v := range reasons {
				c.Impure += v
				c.Reasons[k] += v
			}
		}
		for k, v := range n.NotRendered {
			c.NotRendered += v
			c.Reasons[k] += v
		}
	}
	if c.Planned == 0 {
		c.NoPlan = "No state checks planned"
		if slices.Contains(g.BeyondBudget, family) {
			c.NoPlan = "Crawl render budget exhausted"
		}
		if n := g.Skipped[family]; n != nil {
			if n.StateCoverage == nil {
				c.NoPlan = "Only captured observations are available"
			}
			if n.StateCoverage != nil && n.PlanningCut {
				c.NoPlan = "Planning time limit reached"
			}
		}
	}
	for _, e := range g.Evidence {
		if family == "" || e.Example.Family == family {
			c.Evidence++
		}
	}
	return c
}
func (c Coverage) Gloss() string { return CoverageGloss }
func (c Coverage) Breakdown() string {
	return fmt.Sprintf("%d planned · %d isolated · %d with interference · %d not rendered", c.Planned, c.Pure, c.Impure, c.NotRendered)
}
func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func (c Coverage) Records() string {
	attempts := c.Evidence - c.Captured
	return fmt.Sprintf("%d evidence %s = %d planned %s + %d captured %s",
		c.Evidence, plural(c.Evidence, "record", "records"), attempts, plural(attempts, "attempt", "attempts"),
		c.Captured, plural(c.Captured, "observation", "observations"))
}
func (c Coverage) ReasonsText() string {
	if c.Planned == 0 {
		return c.NoPlan
	}
	keys := slices.Sorted(maps.Keys(c.Reasons))
	slices.SortStableFunc(keys, func(a, b string) int { return cmp.Compare(c.Reasons[b], c.Reasons[a]) })
	var reasons []string
	for _, k := range keys[:min(3, len(keys))] {
		name := k
		if k == "covered by unknown" {
			name = "hit test found an unidentified obstruction"
		}
		reasons = append(reasons, fmt.Sprintf("%d %s", c.Reasons[k], name))
	}
	if len(keys) > 3 {
		reasons = append(reasons, fmt.Sprintf("+%d more reasons", len(keys)-3))
	}
	return strings.Join(reasons, " · ")
}
func (g *StateGraph) Total() Coverage { return g.Coverage("") }

type Change struct {
	Before string `json:"before"`
	After  string `json:"after"`
}

// Keep raw computed styles intact for verification. Chrome can report
// medium (3px) and currentColor even when the corresponding line is off.
func paintedValue(style map[string]string, key string) string {
	prefix, _, ok := strings.Cut(key, "-")
	if ok {
		line := ""
		switch prefix {
		case "outline":
			if key != "outline-style" {
				line = style["outline-style"]
			}
		case "border":
			if strings.HasSuffix(key, "-width") || strings.HasSuffix(key, "-color") {
				line = style[key[:strings.LastIndexByte(key, '-')]+"-style"]
			}
		case "text":
			if strings.HasPrefix(key, "text-decoration-") && key != "text-decoration-line" {
				line = style["text-decoration-line"]
			}
		}
		if line == "none" || line == "hidden" {
			return "—"
		}
	}
	return style[key]
}

func Diff(base, e Evidence) map[string]Change {
	if !base.Measured() || !e.Measured() {
		return nil
	}
	changes := map[string]Change{}
	for _, style := range []map[string]string{base.Longhands, e.Longhands} {
		for key := range style {
			before, after := paintedValue(base.Longhands, key), paintedValue(e.Longhands, key)
			if before != after {
				changes[key] = Change{before, after}
			}
		}
	}
	return changes
}

func Bases(records []Evidence) map[ExampleIdentity]Evidence {
	out := map[ExampleIdentity]Evidence{}
	for _, e := range records {
		if e.Origin == "rendered" && len(e.Assignment) == 0 {
			out[e.Example] = e
		}
	}
	return out
}

func stableID(parts ...string) string {
	data, _ := json.Marshal(parts)
	h := sha256.Sum256(data)
	return fmt.Sprintf("%x", h[:12])
}

func (e Evidence) StableID() string {
	x := e.Example
	env, _ := json.Marshal(e.Env)
	// Keep the same address across style changes and reordering. A style
	// fingerprint is a result, not part of the identity of an example.
	return "e" + stableID(x.Family, x.Persona, x.Fixture, x.Route, x.Selector, e.Label, e.Origin, e.Assignment.Canonical(), string(env))[:12]
}

func (c Component) VariantName(e Evidence) string {
	for _, v := range c.Variants {
		if v.FP == e.Example.BaseFP {
			return v.Name
		}
	}
	return c.Name
}
func (e Evidence) Name() string {
	if e.Label != "" {
		return e.Label + " (" + e.Example.Route + ")"
	}
	return e.Example.Route + " " + e.Example.Selector
}

type Examples struct {
	Truncated bool     `json:"truncated,omitempty"`
	Count     int      `json:"count"`
	Names     []string `json:"names,omitempty"`
}

func (x *Examples) Add(name string) {
	x.Count++
	if len(x.Names) < 3 {
		x.Names = append(x.Names, name)
	} else {
		x.Truncated = true
	}
}
func (x Examples) String() string {
	label := "examples"
	if x.Count == 1 {
		label = "example"
	}
	s := fmt.Sprintf("%d %s", x.Count, label)
	if len(x.Names) > 0 {
		s += " · " + strings.Join(x.Names, ", ")
	}
	return s
}

func SourcePath(source string) string {
	if u, err := url.Parse(source); err == nil && (u.Scheme == "http" || u.Scheme == "https") {
		return u.EscapedPath()
	}
	return source
}

func location(source string, line int64) string {
	if source == "" {
		return ""
	}
	file := SourcePath(source)
	if line > 0 {
		return fmt.Sprintf("%s:%d", file, line)
	}
	return file
}
func (r MatchedRule) Location() string { return location(r.SourceFile, r.Line) }
func (f Finding) Location() string     { return location(f.Source, f.Line) }

// Where pairs the served location with the source to edit, or the reason
// there is no source line. A served line is never a source line.
func (r MatchedRule) Where() Where { return where(r.Edit, r.SourceFile, r.Line) }
func (f Finding) Where() Where {
	w := where(f.Edit, f.Source, f.Line)
	if f.Kind == "no_match" {
		// The finding is about the whole rule, so "(rule)" adds nothing.
		w.Edit = f.Edit.Path()
	}
	return w
}

// A declaration without its own verified line points at its rule's.
func (d Declaration) Where(r MatchedRule) Where {
	edit := d.Edit
	if edit == nil {
		edit = r.Edit
	}
	return where(edit, r.SourceFile, d.Line)
}

type MeasurementChange struct {
	EvidenceID string `json:"evidence_id"`
	Previous   string `json:"previous_measured"`
	Current    string `json:"current_measured"`
	Passed     bool   `json:"passed"`
}

func validChanges(changes []MeasurementChange, previous, passed int) bool {
	// Older snapshots predate measurement history.
	if len(changes) == 0 {
		return true
	}
	if len(changes) > MaxEvidence || previous != len(changes) {
		return false
	}
	for _, c := range changes {
		if c.Passed {
			passed--
		}
		if len(c.EvidenceID) != 13 || c.EvidenceID[0] != 'e' || !boundedText(c.Previous, 512) || !boundedText(c.Current, 512) {
			return false
		}
	}
	return passed == 0
}

// Keep a separate measurement per previously failing state. A stable
// finding ID can cover several examples with different contrast ratios.
func measuredValue(kind string, e Evidence, fallback string) string {
	if m := e.Measurement; m != nil {
		switch kind {
		case "contrast":
			if m.Ratio > 0 {
				return fmt.Sprintf("%.2f:1", m.Ratio)
			}
		case "target_size":
			return fmt.Sprintf("%.1f × %.1f CSS px", m.Width, m.Height)
		}
	}
	if fallback == "" {
		return "unavailable"
	}
	return fallback
}

func (g *StateGraph) changes(f Finding, prior, records []Evidence, bases map[ExampleIdentity]Evidence, current map[string]int) []MeasurementChange {
	var out []MeasurementChange
	for _, i := range f.targets(prior) {
		ref := prior[i].StableID()
		change := MeasurementChange{EvidenceID: ref, Previous: measuredValue(f.Kind, prior[i], f.Measured), Current: "unavailable"}
		if j, ok := current[ref]; ok && g.Eligible(records[j]) {
			e := records[j]
			change.Passed = g.passed(f, bases[e.Example], e)
			value := ""
			if change.Passed {
				switch f.Kind {
				case "no_visible_focus", "forced_colours":
					value = "Visible outline and paint change"
				case "disabled_looks_enabled":
					value = "Disabled style differs from enabled"
				case "no_match":
					value = "Selector matched"
				}
			}
			for _, n := range g.Findings[e.Example.Family] {
				if n.ID == f.ID && slices.Contains(n.targets(records), j) {
					value = n.Measured
					break
				}
			}
			change.Current = measuredValue(f.Kind, e, value)
		}
		out = append(out, change)
	}
	return out
}

type Review struct {
	Measurements []MeasurementChange `json:"measurements,omitempty"`
	ID           string              `json:"id"`
	Kind         string              `json:"kind"`
	Rule         string              `json:"rule,omitempty"`
	Status       string              `json:"status"`
	Rechecked    int                 `json:"rechecked"`
	Previous     int                 `json:"previous"`
	Evidence     []int               `json:"evidence"`
}

func (r Review) Title() string {
	if r.Kind == "no_match" {
		return ContextFindingTitle
	}
	if r.Kind == "no_visible_focus" {
		return "Keyboard focus"
	}
	return strings.ReplaceAll(r.Kind, "_", " ")
}

// Only an affirmative measurement can close a previous issue. A lost
// example, an unavailable prerequisite or inconclusive paint stays open.
func (g *StateGraph) passed(f Finding, base, e Evidence) bool {
	if !g.Eligible(e) {
		return false
	}
	if f.Kind == "no_match" {
		// A rule disappearing is inconclusive. Require a positive match
		// in the original context, including any media or container rules.
		return slices.ContainsFunc(e.MatchedRules, func(r MatchedRule) bool {
			return strings.TrimSpace(strings.Join(r.At, " ")+" "+r.Selector) == f.Rule
		})
	}
	if !g.Eligible(base) {
		return false
	}
	m := e.Measurement
	switch f.Kind {
	case "no_visible_focus":
		return m.FocusPaintChanged && e.Intent == "probe" && base.Measurement.Enabled && m.TabReachable && e.visibleOutline() && (base.Longhands["outline-style"] != e.Longhands["outline-style"] || base.Longhands["outline-width"] != e.Longhands["outline-width"])
	case "contrast":
		return m.Ratio > 0 && m.Ratio >= m.Threshold && base.Measurement.Ratio > 0 && base.Measurement.Ratio >= base.Measurement.Threshold
	case "target_size":
		return m.Interactive && m.Width >= 24 && m.Height >= 24
	case "forced_colours":
		plain := g.sibling(e, NewAssignment("media.forced-colors=active"))
		return plain != nil && g.Eligible(*plain) && plain.Env.Media["forced-colors"] == "active" && e.Env.Media["forced-colors"] == "active" &&
			m.FocusPaintChanged && m.TabReachable && e.visibleOutline() &&
			(plain.Longhands["outline-style"] != e.Longhands["outline-style"] || plain.Longhands["outline-width"] != e.Longhands["outline-width"])
	case "disabled_looks_enabled":
		return base.Measurement.Enabled && base.Measurement.DisabledStyle != "" && m.DisabledStyle != "" && base.Measurement.DisabledStyle != m.DisabledStyle
	}
	return false
}

// Recheckable says whether a targeted recheck can resolve this kind. The
// others need a full crawl: a new example for an untested rule, for one, is
// not among the states a recheck repeats.
func (f Finding) Recheckable() bool {
	switch f.Kind {
	case "contrast", "no_visible_focus", "forced_colours", "target_size", "disabled_looks_enabled":
		return true
	}
	return false
}

func (e Evidence) visibleOutline() bool {
	style := e.Longhands["outline-style"]
	return style != "" && style != "none" && style != "hidden" && px(e.Longhands["outline-width"]) > 0
}

// sibling finds the render of the same example in another state.
func (g *StateGraph) sibling(e Evidence, want Assignment) *Evidence {
	for i := range g.Evidence {
		if o := &g.Evidence[i]; o.Origin == "rendered" && o.Example == e.Example && slices.Equal(o.Assignment, want) {
			return o
		}
	}
	return nil
}

func (g *StateGraph) comparePrevious(previous *StateGraph) {
	g.ID = rand.Text()
	if previous != nil {
		g.PreviousID = previous.ID
		for id, c := range g.Skipped {
			old := previous.Skipped[id]
			if old == nil || old.StateCoverage == nil || c.StateCoverage == nil || old.Possible() == c.Possible() {
				continue
			}
			before, after := old.Possible(), c.Possible()
			direction := "changed"
			if before != "unknown" && after != "unknown" {
				direction = "rose"
				if len(before) > len(after) || len(before) == len(after) && before > after {
					direction = "fell"
				}
			}
			var changes []string
			if old.Examples != c.Examples {
				changes = append(changes, fmt.Sprintf("%d → %d examples", old.Examples, c.Examples))
			}
			for _, d := range previous.Dimensions[id] {
				if !slices.ContainsFunc(g.Dimensions[id], func(n Dimension) bool { return n.ID == d.ID }) {
					label := matrixAxis(d.ID) + " axis removed"
					if d.ID == "self.pseudo.focus" {
						label = "plain :focus axis removed (:focus-visible uses keyboard focus)"
					}
					changes = append(changes, label)
				}
			}
			for _, d := range g.Dimensions[id] {
				if !slices.ContainsFunc(previous.Dimensions[id], func(n Dimension) bool { return n.ID == d.ID }) {
					changes = append(changes, matrixAxis(d.ID)+" axis added")
				}
			}
			if len(changes) == 0 {
				changes = append(changes, "values or class exclusions changed")
			}
			rendered := fmt.Sprintf("The crawls rendered %d and %d states respectively.", old.Checked(), c.Checked())
			if old.Checked() == c.Checked() {
				rendered = fmt.Sprintf("Both crawls rendered %d %s.", c.Checked(), plural(c.Checked(), "state", "states"))
			}
			reason := strings.Join(changes, ", ")
			if strings.HasPrefix(reason, "plain :focus axis removed") && len(changes) == 1 {
				reason = "the CSS changed (plain :focus axis removed)"
			} else {
				reason = "the model changed (" + reason + ")"
			}
			c.SpaceChange = StateText(fmt.Sprintf("Possible combinations %s from %s to %s because %s. %s", direction, grouped(before), grouped(after), reason, rendered), 512)
		}
	}
	if previous == nil {
		return
	}
	g.Reviews = map[string][]Review{}
	for family, old := range previous.Findings {
		records, _ := g.FamilyEvidence(family)
		prior, _ := previous.FamilyEvidence(family)
		bases := Bases(records)
		current := map[string]int{}
		for i, e := range records {
			current[e.StableID()] = i
		}
		for _, f := range old {
			if f.ID == "" {
				continue
			}
			persistent := false
			for i, n := range g.Findings[family] {
				if n.ID == f.ID {
					g.Findings[family][i].Status = "persistent"
					persistent = true
				}
			}
			if persistent {
				continue
			}
			r := Review{ID: f.ID, Rule: f.Rule, Kind: f.Kind, Status: "not rechecked"}
			r.Measurements = g.changes(f, prior, records, bases, current)
			r.Previous = len(r.Measurements)
			for _, change := range r.Measurements {
				if change.Passed {
					r.Rechecked++
					r.Evidence = append(r.Evidence, current[change.EvidenceID])
				}
			}
			if r.Previous > 0 && r.Rechecked == r.Previous {
				r.Status = "resolved"
			}
			g.Reviews[family] = append(g.Reviews[family], r)
		}
	}
	for family, list := range g.Findings {
		prior, _ := previous.FamilyEvidence(family)
		measured := map[string]bool{}
		for _, e := range prior {
			if e.Render == "pure" {
				measured[e.StableID()] = true
			}
		}
		records, _ := g.FamilyEvidence(family)
		for i := range list {
			if list[i].Status == "" {
				list[i].Status = "new"
				for _, j := range list[i].targets(records) {
					if !measured[records[j].StableID()] {
						list[i].Status = "newly_checked"
						break
					}
				}
			}
		}
	}
}

// StatesJSON preserves the order of the actionable fields after the
// daemon's IPC map round trip. The remaining keys sort deterministically.
func StatesJSON(result map[string]any) ([]byte, error) {
	keys := slices.Sorted(maps.Keys(result))
	first := []string{"verification", "open_findings_remaining", "recheck", "summary", "scope", "findings_scope", "findings", "graph_id", "previous_graph_id", "graph_version", "plan", "since_last_crawl", "family", "name", "evidence_next_offset", "evidence_total"}
	var data []byte
	data = append(data, '{')
	for i, key := range append(first, keys...) {
		if i >= len(first) && slices.Contains(first, key) {
			continue
		}
		v, ok := result[key]
		if !ok {
			continue
		}
		raw, err := json.Marshal(v)
		if err != nil {
			return nil, err
		}
		if len(data) > 1 {
			data = append(data, ',')
		}
		k, _ := json.Marshal(key)
		data = append(data, k...)
		data = append(data, ':')
		data = append(data, raw...)
	}
	return append(data, '}'), nil
}

func ValidateStateFilters(status string, ids []string) error {
	if status != "" && status != "pure" && status != "impure" && status != "not_rendered" {
		return fmt.Errorf("status must be pure, impure or not_rendered")
	}
	if len(ids) > 2*MaxEvidence {
		return fmt.Errorf("too many evidence_ids")
	}
	for _, id := range ids {
		if id == "" || len(id) > 64 {
			return fmt.Errorf("invalid evidence ID")
		}
	}
	return nil
}

func EvidenceIDs(records []Evidence, indices []int) []string {
	ids := make([]string, len(indices))
	for n, i := range indices {
		ids[n] = records[i].StableID()
	}
	return ids
}

// CompactDiff groups only equivalent changes and hides forced-colors browser
// noise (font-variant-emoji). The complete longhands remain in Diff and
// full-detail measurements.
func CompactDiff(base, e Evidence) map[string]Change {
	changes := Diff(base, e)
	if changes == nil {
		return nil
	}
	if forcedColorsActive(base) || forcedColorsActive(e) {
		delete(changes, "font-variant-emoji")
	}
	for _, part := range []string{"color", "width", "style"} {
		var keys []string
		for _, side := range []string{"top", "right", "bottom", "left", "inline-start", "inline-end", "block-start", "block-end"} {
			key := "border-" + side + "-" + part
			if _, ok := changes[key]; ok {
				keys = append(keys, key)
			}
		}
		// Two changed physical sides can have four entries with aliases.
		// Only use a shorthand when every physical side actually changed.
		if !slices.Contains(keys, "border-top-"+part) || !slices.Contains(keys, "border-right-"+part) || !slices.Contains(keys, "border-bottom-"+part) || !slices.Contains(keys, "border-left-"+part) {
			continue
		}
		change := changes[keys[0]]
		if slices.ContainsFunc(keys, func(k string) bool { return changes[k] != change }) {
			continue
		}
		for _, key := range keys {
			delete(changes, key)
		}
		changes["border-"+part] = change
	}
	return changes
}

func forcedColorsActive(e Evidence) bool {
	return e.Env.Media["forced-colors"] == "active" || e.Assignment.Value("media.forced-colors") == "active"
}

func ValidateFindingFilters(kind, severity string) error {
	if severity != "" && severity != "high" && severity != "review" {
		return fmt.Errorf("severity must be high or review")
	}
	switch kind {
	case "", "contrast", "no_visible_focus", "no_match", "forced_colours", "disabled_looks_enabled", "target_size", "rule_no_effect", "declaration_no_effect", "not_in_model", "off_system":
		return nil
	}
	return fmt.Errorf("unknown finding kind %q", kind)
}
