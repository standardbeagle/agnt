package designlib

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"
)

const (
	MaxEvidence       = 600
	MaxFamilyEvidence = 128
	MaxStatePixels    = 4 << 20
	MaxEvidenceBytes  = 16 << 10
	MaxMatchedRules   = 128
)

// Assignment is sparse. Omitted dimensions retain the unchanged example.
// Escape '=' in IDs (selectors and container queries can contain it), never
// in values. JSON framing makes the canonical form unambiguous even for CSS
// strings containing separators.
type Assignment []string

var escapeStateID = strings.NewReplacer("%", "%25", "=", "%3D")

func StatePair(id, value string) string {
	return escapeStateID.Replace(id) + "=" + value
}

func pairOrder(a, b string) int {
	ai, _, _ := strings.Cut(a, "=")
	bi, _, _ := strings.Cut(b, "=")
	return cmp.Or(strings.Compare(ai, bi), strings.Compare(a, b))
}

func NewAssignment(pairs ...string) Assignment {
	a := append(Assignment{}, pairs...)
	slices.SortFunc(a, pairOrder)
	return slices.Compact(a)
}

func (a Assignment) Canonical() string {
	data, _ := json.Marshal(NewAssignment(a...))
	return string(data)
}

func (a Assignment) LogicalKey() string {
	h := sha256.Sum256([]byte(a.Canonical()))
	return hex.EncodeToString(h[:8])
}

// FitsEvidence leaves room for the concrete route, selector, environment
// and reason even when the measurement itself exceeds the record budget.
func (a Assignment) FitsEvidence() bool {
	if len(a) > maxGraphDims || len(a.Canonical()) > MaxEvidenceBytes/2 {
		return false
	}
	prev := ""
	for _, p := range a {
		id, value, ok := strings.Cut(p, "=")
		if !ok || id == "" || id == prev || !boundedText(id, 600) || !boundedText(value, 200) {
			return false
		}
		prev = id
	}
	return true
}

type ExampleIdentity struct {
	Persona  string `json:"persona,omitempty"`
	Fixture  string `json:"fixture,omitempty"`
	Route    string `json:"route"`
	Selector string `json:"selector"`
	Family   string `json:"family"`
	BaseFP   string `json:"base_fp"`
}

type Environment struct {
	ViewportW int               `json:"viewport_w"`
	Media     map[string]string `json:"media,omitempty"`
	Touch     bool              `json:"touch"`
	Chrome    string            `json:"chrome"`
}

type Declaration struct {
	Property string          `json:"property"`
	Value    string          `json:"value"`
	Line     int64           `json:"line,omitempty"`
	Edit     *SourceLocation `json:"edit,omitempty"`
}

type MatchedRule struct {
	// S1 hashes the stable stylesheet identity and CSSOM index path.
	RuleKey       string          `json:"rule_key,omitempty"`
	Source        string          `json:"source,omitempty"`
	SourceFile    string          `json:"source_file,omitempty"`
	Line          int64           `json:"line,omitempty"`
	Edit          *SourceLocation `json:"edit,omitempty"`
	Declarations  []Declaration   `json:"declarations,omitempty"`
	Selector      string          `json:"selector"`
	Index         int64           `json:"index"`
	At            []string        `json:"at,omitempty"`
	PseudoElement string          `json:"pseudo_element,omitempty"`
	Served        *ServedRule     `json:"-"`
}

// SameSelector includes the index within the authored selector list,
// subject pseudo-element and the enclosing at-rule path.
func (m MatchedRule) SameSelector(other MatchedRule) bool {
	return m.RuleKey == other.RuleKey && m.Index == other.Index && m.Selector == other.Selector && m.PseudoElement == other.PseudoElement && slices.Equal(m.At, other.At)
}

// Valid checks the wire bounds before a rule is used as evidence.
func (m MatchedRule) Valid() bool {
	return strings.TrimSpace(m.RuleKey) != "" && strings.TrimSpace(m.Source) != "" && m.ValidSelector()
}

// ValidSelector checks a request before a rule is bound. Stored proof
// always requires the key and CSSOM source as well.
func (m MatchedRule) ValidSelector() bool {
	if !boundedText(m.RuleKey, 200) || !boundedText(m.Source, 600) || !boundedText(m.SourceFile, 512) || m.Line < 0 || len(m.Declarations) > 32 || !m.Edit.valid("declaration", "rule") {
		return false
	}
	for _, d := range m.Declarations {
		// A declaration's own location is only ever its verified line.
		if !boundedText(d.Property, 100) || !boundedText(d.Value, 512) || d.Line < 0 || d.Edit != nil && d.Edit.Line == 0 || !d.Edit.valid("declaration") {
			return false
		}
	}
	if m.Index < 0 || m.Index > 1<<20 || m.Selector == "" || !boundedText(m.Selector, MaxSelectorLen) || !boundedText(m.PseudoElement, 200) || len(m.At) > 64 {
		return false
	}
	for _, at := range m.At {
		if strings.TrimSpace(at) == "" || !boundedText(at, 200) {
			return false
		}
	}
	return true
}

// S1 starts with CSSOM strings. Its selector parser elides space around
// explicit combinators and commas. Preserve descendant spaces, quoted
// strings and escapes. Storage cannot re-run Chrome's CSS parser.
func sameWitnessText(a, b string) bool {
	compact := func(s string) string {
		var out strings.Builder
		var quote byte
		combinator := false
		for i := 0; i < len(s); i++ {
			c := s[i]
			previous := combinator
			combinator = false
			if c == '\\' && i+1 < len(s) {
				out.WriteString(s[i : i+2])
				i++
				continue
			}
			if quote != 0 {
				if c == quote {
					quote = 0
				}
			} else if c == '"' || c == '\'' {
				quote = c
			} else if c == ' ' && (previous || i+1 < len(s) && strings.IndexByte(">+~,", s[i+1]) >= 0) {
				continue
			} else {
				combinator = strings.IndexByte(">+~,", c) >= 0
			}
			out.WriteByte(c)
		}
		return out.String()
	}
	return a == b || compact(a) == compact(b)
}

type Evidence struct {
	Label            string            `json:"label,omitempty"`
	Subject          Rect              `json:"subject"`
	Clamped          []string          `json:"clamped,omitempty"`
	Measurement      *StateMeasurement `json:"measurement,omitempty"`
	Intent           string            `json:"intent,omitempty"`
	CapturedStyle    *Style            `json:"captured_style,omitempty"`
	Assignment       Assignment        `json:"assignment"`
	Key              string            `json:"key"`
	Example          ExampleIdentity   `json:"example"`
	Env              Environment       `json:"env"`
	Witness          *MatchedRule      `json:"witness,omitempty"`
	CanonicalWitness *MatchedRule      `json:"canonical_witness,omitempty"`
	MatchedRules     []MatchedRule     `json:"matched_rules,omitempty"`
	Longhands        map[string]string `json:"longhands,omitempty"`
	Shot             string            `json:"shot,omitempty"`
	ShotUnavailable  string            `json:"shot_unavailable,omitempty"`
	PadRect          Rect              `json:"pad_rect"`
	Diagnostics      []string          `json:"diagnostics,omitempty"`
	Render           string            `json:"render"`
	Origin           string            `json:"origin"`
	Reachable        string            `json:"reachable"`
}

// Edge endpoints index Evidence, since logical keys can repeat.
type Edge struct {
	From int `json:"from"`
	To   int `json:"to"`
}

type StateCounts struct {
	*StateCoverage
	CapturesCut      int            `json:"captures_cut,omitempty"`
	Captured         int            `json:"captured,omitempty"`
	Planned          int            `json:"planned"`
	RenderedPure     int            `json:"rendered_pure"`
	UnmeasuredImpure map[string]int `json:"unmeasured_impure,omitempty"`
	RenderedImpure   map[string]int `json:"rendered_impure,omitempty"`
	NotRendered      map[string]int `json:"not_rendered,omitempty"`
}

type StateGraph struct {
	ID           string                  `json:"graph_id,omitempty"`
	PreviousID   string                  `json:"previous_graph_id,omitempty"`
	Recheck      *Recheck                `json:"recheck,omitempty"`
	Reviews      map[string][]Review     `json:"reviews,omitempty"`
	Findings     map[string][]Finding    `json:"findings,omitempty"`
	Dimensions   map[string][]Dimension  `json:"dimensions,omitempty"`
	BeyondBudget []string                `json:"beyond_budget,omitempty"`
	Version      string                  `json:"version"`
	Evidence     []Evidence              `json:"evidence"`
	Edges        []Edge                  `json:"edges"`
	Skipped      map[string]*StateCounts `json:"skipped"`
	ResetFailed  int                     `json:"resetFailed,omitempty"`
	// SourceMapHint names the build setting that adds CSS source maps,
	// found during the crawl. Show it through SourceHint.
	SourceMapHint string `json:"source_map_hint,omitempty"`
	// RenderedAt is when the whole crawl that started this graph published
	// it: the age of every family not in Refreshed.
	RenderedAt time.Time `json:"rendered_at,omitzero"`
	// Refreshed holds the families a component crawl rendered since.
	Refreshed map[string]Refresh `json:"refreshed,omitempty"`
}

func NewStateGraph() *StateGraph {
	return &StateGraph{Version: StatesVersion, Skipped: map[string]*StateCounts{}}
}

func (g *StateGraph) counts(family string) *StateCounts {
	c := g.Skipped[family]
	if c == nil {
		c = &StateCounts{}
		g.Skipped[family] = c
	}
	return c
}

func increment(m *map[string]int, reason string, n int) {
	if *m == nil {
		*m = map[string]int{}
	}
	(*m)[reason] += n
}

// Budget overflow is counted without allocating a record per skipped witness.
func (g *StateGraph) SkipBudget(family string, n int) {
	g.skip(family, "budget", n)
}

func (g *StateGraph) SkipInvalid(family string, n int) { g.skip(family, "invalid witness", n) }

func (g *StateGraph) skip(family, reason string, n int) {
	if n <= 0 {
		return
	}
	c := g.counts(family)
	c.Planned += n
	increment(&c.NotRendered, reason, n)
}

func (g *StateGraph) Add(e Evidence) {
	g.add(e, MaxFamilyEvidence)
}

// AddWithin appends e under a per-family cap of limit (clamped to
// MaxEvidence). A one-component crawl uses the library room rather than
// the full-crawl per-component cap.
func (g *StateGraph) AddWithin(e Evidence, limit int) {
	g.add(e, min(max(0, limit), MaxEvidence))
}

func (g *StateGraph) add(e Evidence, limit int) {
	// Keep live page data from invalidating unrelated records. Actual
	// shot metadata is checked against the store again on publication.
	c := g.counts(e.Example.Family)
	e.ClearRefusal()
	retained := c.Captured + c.Planned - c.NotRendered["budget"] - c.NotRendered["invalid witness"]
	if len(g.Evidence) >= MaxEvidence || retained >= limit || !e.FitsStorage() {
		if e.Origin == "captured" {
			c.CapturesCut++
		} else {
			g.SkipBudget(e.Example.Family, 1)
		}
		return
	}
	if e.Origin == "captured" {
		c.Captured++
		g.Evidence = append(g.Evidence, e)
		return
	}
	c.Planned++
	switch {
	case e.Render == "pure":
		c.RenderedPure++
	case strings.HasPrefix(e.Render, "impure: ") && !e.Measured():
		increment(&c.UnmeasuredImpure, strings.TrimPrefix(e.Render, "impure: "), 1)
	case strings.HasPrefix(e.Render, "impure: "):
		increment(&c.RenderedImpure, strings.TrimPrefix(e.Render, "impure: "), 1)
	default:
		increment(&c.NotRendered, strings.TrimPrefix(e.Render, "not_rendered: "), 1)
	}
	if e.Measured() {
		g.Edges = appendEdges(g.Edges, g.Evidence, e, false)
	}
	g.Evidence = append(g.Evidence, e)
}

func appendEdges(edges []Edge, previous []Evidence, e Evidence, includeRefused bool) []Edge {
	for i, other := range previous {
		if !includeRefused && !other.Measured() {
			continue
		}
		if other.Example == e.Example && other.Env.ViewportW == e.Env.ViewportW &&
			other.Env.Chrome == e.Env.Chrome && other.Env.Touch == e.Env.Touch &&
			maps.Equal(other.Env.Media, e.Env.Media) && oneChange(other.Assignment, e.Assignment) {
			edges = append(edges, Edge{i, len(previous)})
		}
	}
	return edges
}

// Measured excludes refusals and impurities discovered before measurement.
func (e Evidence) Measured() bool {
	return len(e.Longhands) > 0 && (e.Render == "pure" || strings.HasPrefix(e.Render, "impure: "))
}

// Sorted sparse assignments allow a single insertion, deletion or value change.
func oneChange(a, b Assignment) bool {
	if len(a) > len(b) {
		a, b = b, a
	}
	if len(b)-len(a) > 1 {
		return false
	}
	for i, v := range b {
		if i == len(a) {
			return true
		}
		if a[i] == v {
			continue
		}
		if len(a) < len(b) {
			return slices.Equal(a[i:], b[i+1:])
		}
		id, _, _ := strings.Cut(v, "=")
		return strings.HasPrefix(a[i], id+"=") && slices.Equal(a[i+1:], b[i+1:])
	}
	return false
}

func TrackedLonghand(name string) bool {
	switch name {
	case "background-color", "background-image", "color", "box-shadow", "opacity", "filter", "cursor", "transform", "text-decoration", "visibility", "pointer-events", "width", "height", "line-height":
		return true
	}
	for _, prefix := range []string{"border-", "outline-", "font-", "padding-", "text-decoration-"} {
		if strings.HasPrefix(name, prefix) {
			return propRe.MatchString(name)
		}
	}
	return false
}

func StateText(s string, limit int) string  { return strings.TrimSpace(clean(s, limit)) }
func (s Style) Matches(observed Style) bool { return s == cleanStyle(observed) }

func boundedText(s string, n int) bool { return len(s) <= n && clean(s, n) == s }

// ClearRefusal retains the requested witness, provenance and diagnostics.
// A refused observation has no public measurement, even after a late error.
func (e *Evidence) ClearRefusal() {
	if !strings.HasPrefix(e.Render, "not_rendered: ") {
		return
	}
	e.Measurement = nil
	e.Subject = Rect{}
	e.Clamped = nil
	e.PadRect = Rect{}
	e.Shot = ""
	e.ShotUnavailable = ""
	e.Longhands = nil
	e.MatchedRules = nil
	e.CanonicalWitness = nil
}

// FitsStorage checks one wire record. The store checks that its shot
// exists when accepting the graph.
func (e Evidence) FitsStorage() bool {
	x := e.Example
	if !boundedText(x.Persona, 200) || !boundedText(x.Fixture, 200) || !fpRe.MatchString(x.Family) || !fpRe.MatchString(x.BaseFP) || !strings.HasPrefix(x.Route, "/") || strings.HasPrefix(x.Route, "//") || strings.ContainsAny(x.Route, "?#") || !boundedText(x.Route, maxPathLen) || x.Selector == "" || !boundedText(x.Selector, MaxSelectorLen) {
		return false
	}
	if !boundedText(e.Label, 64) || len(e.Clamped) > 4 {
		return false
	}
	for _, side := range e.Clamped {
		if side != "left" && side != "right" && side != "top" && side != "bottom" {
			return false
		}
	}
	if !e.Measurement.valid() || !e.Assignment.FitsEvidence() || !slices.Equal(e.Assignment, NewAssignment(e.Assignment...)) || e.Key != e.Assignment.LogicalKey() {
		return false
	}
	if len(e.Diagnostics) > 16 || e.Render == "pure" && len(e.Diagnostics) > 0 {
		return false
	}
	for _, d := range e.Diagnostics {
		if !boundedText(d, 214) || !(strings.HasPrefix(d, "impure: ") || strings.HasPrefix(d, "not_rendered: ")) {
			return false
		}
	}
	if e.Origin == "captured" {
		if e.Reachable != "captured" || e.Render != "not_rendered: captured" || e.CapturedStyle == nil || !e.CapturedStyle.Matches(*e.CapturedStyle) || e.Witness != nil || len(e.Longhands) > 0 {
			return false
		}
	} else if e.Origin != "rendered" || e.CapturedStyle != nil || (e.Reachable != "unknown" && e.Reachable != "model" && e.Reachable != "not-in-model") {
		return false
	}
	switch e.Intent {
	case "", "probe", "partner", "pairwise", "model":
	default:
		return false
	}
	if e.Env.ViewportW < 0 || e.Env.ViewportW > 10000 || !boundedText(e.Env.Chrome, 200) || len(e.Env.Media) > maxFamilyDims {
		return false
	}
	for k, v := range e.Env.Media {
		if k == "" || !boundedText(k, 200) || !boundedText(v, 200) {
			return false
		}
	}
	if e.Render == "not_rendered: budget" || e.Render == "not_rendered: invalid witness" {
		return false
	} // reserved for omitted assignments
	if e.Render != "pure" {
		kind, reason, ok := strings.Cut(e.Render, ": ")
		if !ok || kind != "impure" && kind != "not_rendered" || reason == "" || !boundedText(reason, 200) {
			return false
		}
	}
	if strings.HasPrefix(e.Render, "not_rendered: ") && (e.Measurement != nil || e.Subject != (Rect{}) || len(e.Clamped) > 0 || e.PadRect != (Rect{}) || e.Shot != "" || len(e.Longhands) > 0 || len(e.MatchedRules) > 0 || e.CanonicalWitness != nil) {
		return false
	}
	r := e.PadRect
	// Earlier S2 files omit the subject. A supplied box must fit the PNG.
	if s := e.Subject; s != (Rect{}) && (s.X < 0 || s.Y < 0 || s.W <= 0 || s.H <= 0 || s.W > r.W || s.H > r.H || s.X > r.W-s.W || s.Y > r.H-s.H) {
		return false
	}
	if r.X < -1000000 || r.Y < -1000000 || r.X > 1000000 || r.Y > 1000000 || r.W < 0 || r.H < 0 || r.W > 10000 || r.H > 10000 || r.W*r.H > MaxStatePixels {
		return false
	}
	if (e.Render == "pure" || e.Measured()) && (len(e.Longhands) == 0 || e.Env.Chrome == "" || e.Env.ViewportW == 0 || r.W*r.H == 0) {
		return false
	}
	if e.Shot != "" && (!e.Measured() || !stateShotRe.MatchString(e.Shot) || r.W*r.H == 0) {
		return false
	}
	if e.ShotUnavailable != "" && (!e.Measured() || e.Shot != "" || e.ShotUnavailable != "shot budget" && e.ShotUnavailable != "shot storage failed") {
		return false
	}
	if len(e.MatchedRules) > MaxMatchedRules || len(e.Longhands) > 200 {
		return false
	}
	proof := e.Witness
	if proof != nil && !proof.Valid() {
		return false
	}
	if c := e.CanonicalWitness; c != nil {
		if proof == nil || !c.Valid() || c.RuleKey != proof.RuleKey || c.Source != proof.Source || c.Index != proof.Index || c.PseudoElement != proof.PseudoElement ||
			!sameWitnessText(c.Selector, proof.Selector) || !slices.EqualFunc(c.At, proof.At, sameWitnessText) {
			return false
		}
		proof = c
	}
	if e.Origin == "rendered" && len(e.Assignment) > 0 && !strings.HasPrefix(e.Render, "not_rendered: ") && proof == nil && e.Intent == "" {
		return false
	}
	if proof != nil && e.Measured() && !slices.ContainsFunc(e.MatchedRules, func(m MatchedRule) bool {
		return proof.Source == m.Source && proof.SameSelector(m)
	}) {
		return false
	}
	for _, m := range e.MatchedRules {
		if !m.Valid() {
			return false
		}
	}
	for k, v := range e.Longhands {
		if !TrackedLonghand(k) || !boundedText(v, 1024) {
			return false
		}
	}
	raw, err := json.Marshal(e)
	return err == nil && len(raw) <= MaxEvidenceBytes
}

// Rebuild the derived data rather than trusting edge indices or totals.
func (g *StateGraph) validate(shots map[string]int) error {
	return g.checkGraph(shots, false)
}

func (g *StateGraph) checkGraph(shots map[string]int, loading bool) error {
	bad := errors.New("invalid design library state graph")
	if !boundedText(g.SourceMapHint, maxSourceHint) || !boundedText(g.ID, 64) || !boundedText(g.PreviousID, 64) || g.Version != StatesVersion || len(g.Edges) > MaxEvidence*(MaxEvidence-1)/2 || len(g.Evidence) > MaxEvidence || len(g.Skipped) > MaxPages*MaxComponents || g.ResetFailed < 0 || g.ResetFailed > MaxEvidence {
		return bad
	}
	if r := g.Recheck; r != nil && !r.valid() {
		return bad
	}
	if !g.validRefreshed() {
		return bad
	}
	check := NewStateGraph()
	for f, c := range g.Skipped {
		if !fpRe.MatchString(f) || c == nil || c.NotRendered["budget"] < 0 || c.NotRendered["budget"] > MaxPages*MaxComponents*(maxWitnesses+1) {
			return bad
		}
		if c.StateCoverage != nil {
			if err := c.CheckIdentities(); err != nil {
				return err
			}
			check.counts(f).StateCoverage = c.StateCoverage
		}
		if c.CapturesCut < 0 || c.CapturesCut > 2*MaxPages*MaxComponents {
			return bad
		}
		if c.CapturesCut > 0 {
			check.counts(f).CapturesCut = c.CapturesCut
		}
		check.SkipBudget(f, c.NotRendered["budget"])
		if n := c.NotRendered["invalid witness"]; n < 0 || n > MaxPages*MaxComponents*maxWitnesses {
			return bad
		} else {
			check.SkipInvalid(f, n)
		}
	}
	for i, e := range g.Evidence {
		if !e.FitsStorage() || e.Shot != "" && (shots[e.Shot] <= 0 || shots[e.Shot] > MaxShotBytes) {
			return bad
		}
		check.add(e, MaxEvidence)
		if len(check.Evidence) != i+1 {
			return bad
		}
	}
	if loading && !reflect.DeepEqual(g.Skipped, check.Skipped) {
		// Earlier S2 files counted all impurities together. Accept only the
		// exact derived legacy counts and upgrade them on read.
		legacy := map[string]*StateCounts{}
		for family, c := range check.Skipped {
			old := *c
			old.RenderedImpure = maps.Clone(c.RenderedImpure)
			for reason, n := range c.UnmeasuredImpure {
				increment(&old.RenderedImpure, reason, n)
			}
			old.UnmeasuredImpure = nil
			legacy[family] = &old
		}
		if reflect.DeepEqual(legacy, g.Skipped) {
			g.Skipped = check.Skipped
		}
	}
	if !g.validFindings() {
		return bad
	}
	if err := g.checkDomains(); err != nil {
		return err
	}
	if !reflect.DeepEqual(g.Skipped, check.Skipped) {
		return bad
	}
	if !slices.Equal(g.Edges, check.Edges) {
		if !loading {
			return bad
		}
		// Earlier S2 files also connected refused records. Accept only
		// that exact derived edge list and replace it with measured edges.
		var legacy []Edge
		for i, e := range g.Evidence {
			legacy = appendEdges(legacy, g.Evidence[:i], e, true)
		}
		if !slices.Equal(g.Edges, legacy) {
			return bad
		}
		g.Edges = check.Edges
	}
	return nil
}
