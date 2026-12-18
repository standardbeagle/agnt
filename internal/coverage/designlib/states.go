package designlib

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
)

//go:embed js/parsel.min.js
var parselJS string

//go:embed js/css-states.js
var statesJS string

func StatesJS() string { return parselJS + "\n" + statesJS }

const (
	StatesVersion  = "designlib.states/1"
	MaxStateRules  = 50000
	MaxStatesBytes = 1536 << 10
	maxWitnesses   = 4000
	maxFamilyDims  = 32
	maxDimValues   = 16
)

// Dimension keeps selector evidence until confidence can be assigned across pages.
type Dimension struct {
	RuleKeys          []string `json:"ruleKeys,omitempty"`
	SourcesTotal      int      `json:"sourcesTotal"`
	AttrValue         bool     `json:"attrValue,omitempty"`
	BaseClass         string   `json:"baseClass,omitempty"`
	ID                string   `json:"id"`
	Kind              string   `json:"kind"`
	Anchor            string   `json:"anchor"`
	Values            []string `json:"values"`
	Rules             int      `json:"rules"`
	Sources           []string `json:"sources"`
	Confidence        string   `json:"confidence,omitempty"`
	ProbablyExclusive string   `json:"probablyExclusive,omitempty"`
	Row               any      `json:"row,omitempty"`
	PrefixOnly        bool     `json:"prefixOnly,omitempty"`
	ObservedHere      bool     `json:"observedHere,omitempty"`
	ContextOnly       bool     `json:"contextOnly,omitempty"`
	PseudoElement     string   `json:"pseudoElement,omitempty"`
	// ValueKeys stores exceptions to the default that every rule supports
	// the value, plus operator evidence pending attribute promotion.
	ValueKeys  map[string][]string `json:"valueKeys,omitempty"`
	ValueRules map[string]int      `json:"valueRules,omitempty"`

	// Temporary sets used only while merging pages and variants.
	seenValues  map[string]map[string]bool
	seenRules   map[string]bool
	seenSources map[string]bool
}

// Rule is an index in the containing page's (or summary's) RuleKeys table.
// Each All is one conjunction. Separate witnesses are alternatives.
type StateWitness struct {
	Rule          int      `json:"rule"`
	Selector      string   `json:"selector"`
	All           []string `json:"all"`
	At            []string `json:"at,omitempty"`
	PseudoElement string   `json:"pseudoElement,omitempty"`
}

type StateTemplate struct {
	ID            string   `json:"id"`
	Kind          string   `json:"kind"`
	Anchor        string   `json:"anchor"`
	Values        []string `json:"values"`
	Value         string   `json:"value"`
	AttrValue     bool     `json:"attrValue,omitempty"`
	OperatorValue string   `json:"operatorValue,omitempty"`
}

// StateRecord stores one matching branch before crawl-wide anchor selection.
// Matched counts class-free candidates. Carried counts their subject classes.
type StateRecord struct {
	StateWitness
	Classes   []string        `json:"classes,omitempty"`
	Carried   map[string]int  `json:"carried,omitempty"`
	Matched   int             `json:"matched"`
	Prefix    int             `json:"prefix,omitempty"`
	Shadow    string          `json:"shadow,omitempty"`
	Templates []StateTemplate `json:"templates,omitempty"`
}

type VariantStates struct {
	Family             string         `json:"family"`
	FP                 string         `json:"fp"`
	Examples           int            `json:"examples"`
	UnresolvedExamples int            `json:"unresolvedExamples,omitempty"`
	Unresolved         bool           `json:"unresolved,omitempty"`
	ClassCounts        map[string]int `json:"classCounts,omitempty"`
	AttrCounts         map[string]int `json:"attrCounts,omitempty"`
	Records            []StateRecord  `json:"records,omitempty"`
	Witnesses          []StateWitness `json:"witnesses,omitempty"`
	Anchors            []string       `json:"anchors,omitempty"`
	Dims               []Dimension    `json:"dims"`
}

type FailedStatePage struct {
	Route  string `json:"route"`
	Reason string `json:"reason"`
}

type FamilyStates struct {
	Family       string          `json:"family"`
	Variants     []VariantStates `json:"variants"`
	Dims         []Dimension     `json:"dims"`
	Cut          []string        `json:"cut,omitempty"`
	ThinVariants int             `json:"thinVariants"`
}

type StateSelector struct {
	Selector string `json:"selector"`
	Part     string `json:"part"`
}

const MaxSheetRefs = 200

type SheetRef struct {
	Sheet      string `json:"sheet"`
	Authored   string `json:"authored"`
	Resolved   string `json:"resolved"`
	SameOrigin bool   `json:"same_origin"`
}

type StateSheets struct {
	Refs    []SheetRef `json:"refs,omitempty"`
	RefsCut int        `json:"refs_cut,omitempty"`
	Read    int        `json:"read"`
	Unread  []string   `json:"unread"`
	ViaText []string   `json:"viaText"`
}

// StatesPage is one route's CSS observation, versioned independently of PageObs.
type StatesPage struct {
	Failure         string          `json:"failure,omitempty"`
	Oversize        int             `json:"oversize,omitempty"`
	Unresolved      []string        `json:"unresolved,omitempty"`
	MediaUnparsed   []string        `json:"media.unparsed,omitempty"`
	AtRulesSkipped  []string        `json:"atRulesSkipped,omitempty"`
	RuleKeys        []string        `json:"ruleKeys,omitempty"`
	ShadowLocal     []string        `json:"shadowLocal,omitempty"`
	ShadowScoped    []string        `json:"shadowScoped,omitempty"`
	Version         string          `json:"version"`
	Sheets          StateSheets     `json:"sheets"`
	Counts          map[string]int  `json:"counts"`
	Global          []StateSelector `json:"global"`
	Structural      []string        `json:"structural,omitempty"`
	UnmatchedStatic []string        `json:"unmatchedStatic,omitempty"`
	Unresolvable    []string        `json:"unresolvable"`
	PseudoElements  []StateSelector `json:"pseudoElements,omitempty"`
	AtRules         []string        `json:"atRules,omitempty"`
	Variants        []VariantStates `json:"variants"`
}

// StatesSummary reports LowShare over all family dimensions plus unique
// global selectors. ThinShare uses variants as its denominator.
type StatesSummary struct {
	Complete           bool              `json:"complete"`
	RuleKeys           []string          `json:"ruleKeys,omitempty"`
	PagesFailed        int               `json:"pagesFailed"`
	FailedPages        []FailedStatePage `json:"failedPages,omitempty"`
	UnresolvedVariants int               `json:"unresolvedVariants"`
	Unresolved         []string          `json:"unresolved,omitempty"`
	MediaUnparsed      []string          `json:"media.unparsed,omitempty"`
	AtRulesSkipped     []string          `json:"atRulesSkipped,omitempty"`
	NoAnchor           []string          `json:"noAnchor,omitempty"`
	Sheets             StateSheets       `json:"sheets"`
	PseudoElements     []StateSelector   `json:"pseudoElements"`
	AtRules            []string          `json:"atRules"`
	ShadowLocal        []string          `json:"shadowLocal"`
	ShadowScoped       []string          `json:"shadowScoped"`
	Version            string            `json:"version"`
	Families           []FamilyStates    `json:"families"`
	Unread             []string          `json:"unread"`
	Counts             map[string]int    `json:"counts"`
	Global             []string          `json:"global"`
	Structural         []string          `json:"structural,omitempty"`
	UnmatchedStatic    []string          `json:"unmatchedStatic,omitempty"`
	Unresolvable       []string          `json:"unresolvable"`
	LowShare           float64           `json:"lowShare"`
	ThinShare          float64           `json:"thinShare"`
	Cuts               []string          `json:"cuts"`
	Exclusive          [][]string        `json:"exclusive,omitempty"`
}

// StateRuleIndex belongs to one crawl (or one summary). Older stored pages
// without keys still contribute their reported number of rules.
type StateRuleIndex map[string]bool

// Add returns the number of newly indexed rules.
func (index StateRuleIndex) Add(p *StatesPage) int {
	before := len(index)
	for _, key := range p.RuleKeys {
		index[key] = true
	}
	return len(index) - before + max(0, p.Counts["rules"]-len(p.RuleKeys))
}

func stateLimit[T any](items []T, limit int, name string, counts map[string]int) []T {
	if len(items) > limit {
		counts[name+"Cut"] += len(items) - limit
		return items[:limit]
	}
	return items
}

func stateText(s string, counts map[string]int) string {
	if len(s) > 200 {
		counts["textCut"]++
	}
	return clean(s, 200)
}

func stateStrings(in []string, limit int, name string, counts map[string]int) []string {
	var out []string
	for _, s := range stateLimit(in, limit, name, counts) {
		if s = stateText(s, counts); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func stateIdentity(s string, counts map[string]int) bool {
	if len(s) > 200 {
		counts["overlong"]++
		return false
	}
	return clean(s, 200) == s
}

func stateNames(in []string, name string, counts map[string]int) []string {
	out := in[:0]
	for _, s := range stateLimit(in, MaxStateRules, name, counts) {
		if stateIdentity(s, counts) {
			out = append(out, s)
		} else {
			counts[name+"Cut"]++
		}
	}
	return out
}

func parseDim(raw json.RawMessage, counts map[string]int) (result Dimension, accepted bool) {
	defer func() {
		if !accepted {
			counts["rejectedDims"]++
		}
	}()
	var d Dimension
	if json.Unmarshal(raw, &d) != nil {
		return Dimension{}, false
	}
	switch d.Kind {
	case "class", "attr-value", "attr-present", "pseudo", "keyboard-focus", "context", "media", "container":
	default:
		return Dimension{}, false
	}
	switch d.Row {
	case float64(4), float64(5), float64(6):
		d.Row = int(d.Row.(float64))
	case "ctx", "at", "attr":
	default:
		return Dimension{}, false
	}
	if !stateIdentity(d.ID, counts) || !stateIdentity(d.Anchor, counts) || !stateIdentity(d.BaseClass, counts) {
		return Dimension{}, false
	}
	d.PseudoElement = stateText(d.PseudoElement, counts)
	d.SourcesTotal = max(len(d.Sources), min(d.SourcesTotal, 1<<30))
	counts["sourcesCut"] += max(0, d.SourcesTotal-len(d.Sources))
	d.Sources = stateStrings(d.Sources, 5, "sources", counts)
	d.Values = stateNames(d.Values, "values", counts)
	d.RuleKeys = stateLimit(d.RuleKeys, MaxStateRules, "ruleKeys", counts)
	if len(d.RuleKeys) > 0 {
		d.Rules = len(d.RuleKeys)
	}
	d.AttrValue = d.Kind == "attr-value" || (d.Kind == "context" && strings.Contains(d.ID, ".attr.") && (d.AttrValue || slices.Contains(d.Values, "absent")))
	if len(d.Values) == 0 {
		counts["emptyDims"]++
	}
	if d.ID == "" || d.Anchor == "" || d.Rules <= 0 || d.Rules > MaxStateRules || len(d.Values) == 0 {
		return Dimension{}, false
	}

	d.Confidence, d.ProbablyExclusive = "", ""
	weights := map[string]int{}
	for _, v := range d.Values {
		n, known := d.ValueRules[v]
		if !known || n < 0 || n > d.Rules {
			n = d.Rules
		}
		weights[v] = n
	}
	if len(d.ValueKeys) > 0 {
		valid := StateRuleIndex{}
		for _, key := range d.RuleKeys {
			valid[key] = true
		}
		for value, keys := range d.ValueKeys {
			if _, known := weights[value]; !stateIdentity(value, counts) || (!known && !operatorEvidence(d, value)) {
				counts["valueKeysCut"]++
				delete(d.ValueKeys, value)
				continue
			}
			keys = slices.DeleteFunc(keys, func(k string) bool { return !valid[k] })
			slices.Sort(keys)
			d.ValueKeys[value] = slices.Compact(keys)
			if n, ok := weights[value]; ok && n > 0 {
				weights[value] = len(d.ValueKeys[value])
			}
		}
	}
	d.ValueRules = weights
	d.Values = slices.Sorted(maps.Keys(weights))
	return d, true
}

func validateObservations(obs map[string]int, examples, limit int, name string, counts map[string]int) {
	for i, key := range slices.Sorted(maps.Keys(obs)) {
		if i >= limit || key == "" || !stateIdentity(key, counts) || obs[key] < 1 || obs[key] > examples {
			counts[name+"Cut"]++
			delete(obs, key)
		}
	}
}

func validRecord(r *StateRecord, examples, nKeys int, counts map[string]int) bool {
	if r.Rule < 0 || r.Rule >= nKeys || r.Matched < 1 || r.Matched > examples || r.Prefix < 0 || r.Prefix > r.Matched || r.Selector == "" {
		return false
	}
	r.Selector = stateText(r.Selector, counts)
	r.At = stateStrings(r.At, 64, "atRules", counts)
	r.PseudoElement = stateText(r.PseudoElement, counts)
	r.All = nil
	owned := len(r.Classes) == 0 || r.Prefix > 0
	for _, name := range r.Classes {
		if name == "" || !stateIdentity("self.class."+name, counts) || r.Carried[name] < 0 || r.Carried[name] > r.Matched {
			return false
		}
		owned = owned || r.Carried[name] > 0
	}
	for _, d := range r.Templates {
		switch d.Kind {
		case "class", "attr-present", "attr-value", "pseudo", "keyboard-focus", "context", "media", "container":
		default:
			return false
		}
		if d.ID == "" || d.Anchor == "" || !stateIdentity(d.ID, counts) || !stateIdentity(d.Anchor, counts) || !stateIdentity(d.OperatorValue, counts) || len(d.OperatorValue) == 1 || !slices.Contains(d.Values, d.Value) {
			return false
		}
		r.All = append(r.All, d.ID+"="+d.Value)
		for _, value := range d.Values {
			if !stateIdentity(value, counts) {
				return false
			}
		}
	}
	return owned
}

// ParseStatesPage isolates bad dimensions so one malformed entry cannot
// discard other variants. Family and value budgets apply after aggregation.
func ParseStatesPage(raw []byte) (*StatesPage, error) {
	if len(raw) > MaxStatesBytes {
		return nil, fmt.Errorf("CSS state reading exceeds %d bytes", MaxStatesBytes)
	}
	var p StatesPage
	var wire struct {
		*StatesPage
		Variants []struct {
			VariantStates
			Dims []json.RawMessage `json:"dims"`
		} `json:"variants"`
	}
	wire.StatesPage = &p
	if err := json.Unmarshal(raw, &wire); err != nil {
		return nil, err
	}
	if wire.StatesPage == nil || wire.Variants == nil && p.Oversize == 0 && p.Failure == "" {
		return nil, fmt.Errorf("missing CSS state variants")
	}
	p.Version = StatesVersion
	counts := map[string]int{}
	for _, k := range strings.Fields(`rules notIndexed unresolved structural structuralCut unmatched unmatchedStatic unmatchedStaticCut unread unresolvable shadowScoped shadowLocal
 global pseudoElements atRules overlong variantsCut globalCut unresolvableCut pseudoElementsCut
 shadowLocalCut shadowScopedCut atRulesCut unresolvedCut unresolvedExamples candidateErrors rejectedDims rejectedVariants
 witnessesCut classCountsCut depthCut sheetsCut atRulesSkipped atRulesSkippedCut media.unparsed media.unparsedCut unreadCut`) {
		counts[k] = max(0, min(p.Counts[k], 1<<30))
	}
	p.RuleKeys = stateLimit(p.RuleKeys, MaxStateRules, "ruleKeys", counts)
	counts["notIndexed"] += max(0, counts["rules"]-MaxStateRules)
	counts["rules"] = max(len(p.RuleKeys), min(counts["rules"], MaxStateRules))
	p.Counts = counts
	counts["sheetsCut"] += max(0, p.Sheets.Read-MaxStateRules)
	p.Sheets.Read = max(0, min(p.Sheets.Read, MaxStateRules))
	p.Sheets.Unread = stateStrings(p.Sheets.Unread, MaxStateRules, "unread", counts)
	p.Sheets.ViaText = stateStrings(p.Sheets.ViaText, MaxStateRules, "viaText", counts)
	p.Structural = stateStrings(p.Structural, 200, "structural", counts)
	p.UnmatchedStatic = stateStrings(p.UnmatchedStatic, 200, "unmatchedStatic", counts)
	counts["unread"] = max(counts["unread"], len(p.Sheets.Unread))
	p.Unresolvable = stateStrings(p.Unresolvable, 200, "unresolvable", counts)
	p.Failure = stateText(p.Failure, counts)
	if p.Oversize > 0 {
		p.Failure = fmt.Sprintf("oversize (%d bytes)", p.Oversize)
	}
	p.Unresolved = stateStrings(p.Unresolved, 200, "unresolved", counts)
	p.MediaUnparsed = stateStrings(p.MediaUnparsed, 200, "media.unparsed", counts)
	p.AtRulesSkipped = stateStrings(p.AtRulesSkipped, 200, "atRulesSkipped", counts)
	p.AtRules = stateStrings(p.AtRules, 200, "atRules", counts)
	p.ShadowLocal = stateStrings(p.ShadowLocal, 200, "shadowLocal", counts)
	p.ShadowScoped = stateStrings(p.ShadowScoped, 200, "shadowScoped", counts)
	p.Global = stateLimit(p.Global, 200, "global", counts)
	p.PseudoElements = stateLimit(p.PseudoElements, 200, "pseudoElements", counts)
	for _, list := range [][]StateSelector{p.Global, p.PseudoElements} {
		for i, r := range list {
			list[i] = StateSelector{stateText(r.Selector, counts), stateText(r.Part, counts)}
		}
	}
	unresolvedExamples := 0
	for _, item := range stateLimit(wire.Variants, MaxComponents, "variants", counts) {
		v := item.VariantStates
		if !stateIdentity(v.Family, counts) || !stateIdentity(v.FP, counts) || v.Family == "" || v.FP == "" || v.Examples < 0 || v.UnresolvedExamples < 0 {
			counts["rejectedVariants"]++
			continue
		}
		counts["examplesCut"] += max(0, v.Examples-MaxStateRules)
		v.Examples = min(v.Examples, MaxStateRules)
		v.Witnesses = nil // Derived only after the crawl.
		counts["examplesCut"] += max(0, v.UnresolvedExamples-MaxStateRules)
		v.UnresolvedExamples = min(v.UnresolvedExamples, MaxStateRules)
		unresolvedExamples += v.UnresolvedExamples
		validateObservations(v.ClassCounts, v.Examples, 64, "classCounts", counts)
		validateObservations(v.AttrCounts, v.Examples, MaxStateRules, "attrCounts", counts)
		records := v.Records
		v.Records = nil
		for _, record := range stateLimit(records, maxWitnesses, "witnesses", counts) {
			if !validRecord(&record, v.Examples, len(p.RuleKeys), counts) {
				counts["rejectedDims"]++
				continue
			}
			v.Records = append(v.Records, record)
		}
		v.Anchors = stateNames(v.Anchors, "anchors", counts)
		for _, r := range stateLimit(item.Dims, MaxStateRules, "dims", counts) {
			if d, ok := parseDim(r, counts); ok {
				v.Dims = append(v.Dims, d)
			}
		}
		p.Variants = append(p.Variants, v)
	}
	counts["unresolvedExamples"] = max(counts["unresolvedExamples"], unresolvedExamples)
	return &p, nil
}

// SetExclusive records the validated project declarations separately from naming hints.
func (s *Store) SetExclusive(groups [][]string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.Exclusive = cloneExclusive(groups)
}

func cloneExclusive(groups [][]string) [][]string {
	out := slices.Clone(groups)
	for i, g := range out {
		out[i] = slices.Clone(g)
	}
	return out
}

var stateRank = map[string]int{"high": 3, "medium": 2, "global": 1, "low": 0}

type dimIndex map[string]*Dimension

func operatorEvidence(d Dimension, value string) bool {
	return !d.AttrValue && (d.Kind == "attr-present" || d.Kind == "context" && strings.Contains(d.ID, ".attr.")) &&
		len(value) >= 2 && value[1] == '=' && strings.ContainsRune("^$*~|", rune(value[0]))
}

// Promote before merging, so even presence-only variants share the family's
// value model. Operator evidence describes a predicate, not arbitrary presence.
func promoteAttribute(d *Dimension) {
	if d.AttrValue {
		return
	}
	d.AttrValue = true
	if d.Kind == "attr-present" {
		d.Kind = "attr-value"
	}
	weights := map[string]int{}
	keys := map[string][]string{}
	for val, subset := range d.ValueKeys {
		if len(val) >= 2 && val[1] == '=' {
			weights[val] = len(subset)
			keys[val] = subset
		}
	}
	for flag, value := range map[string]string{"off": "absent", "on": "present"} {
		weight, ok := d.ValueRules[flag]
		if !ok {
			if !slices.Contains(d.Values, flag) {
				continue
			}
			weight = d.Rules
		}
		if flag == "on" && len(weights) > 0 {
			// Do not add a generic "present" when every rule was an operator.
			onlyOperators := StateRuleIndex{}
			for val, subset := range keys {
				if val != "absent" {
					for _, k := range subset {
						onlyOperators[k] = true
					}
				}
			}
			if len(onlyOperators) > 0 {
				subset := d.RuleKeys
				if actual, ok := d.ValueKeys[flag]; ok {
					subset = actual
				}
				for _, key := range subset {
					if !onlyOperators[key] {
						keys[value] = append(keys[value], key)
					}
				}
				weight = len(keys[value])
				if weight == 0 {
					continue
				}
			}
		}
		weights[value] = weight
		if subset, ok := d.ValueKeys[flag]; ok && keys[value] == nil {
			keys[value] = subset
		}
	}
	d.ValueRules, d.ValueKeys = weights, keys
	d.Values = slices.Sorted(maps.Keys(weights))
}

// Use the strongest single source for descriptive metadata. A deterministic
// tie-break prevents a shared base class from replacing stronger evidence.
func preferEvidence(a, b Dimension) bool {
	if a.Confidence != b.Confidence {
		return stateRank[a.Confidence] > stateRank[b.Confidence]
	}
	if a.Row != b.Row {
		return fmt.Sprint(a.Row) < fmt.Sprint(b.Row)
	}
	if a.BaseClass != b.BaseClass {
		return a.BaseClass < b.BaseClass
	}
	if a.PrefixOnly != b.PrefixOnly {
		return !a.PrefixOnly
	}
	return !a.ContextOnly && b.ContextOnly
}

func (index dimIndex) merge(d Dimension) {
	// The store JSON decoder restores numeric rows in the mixed string/number field as float64.
	if row, ok := d.Row.(float64); ok {
		d.Row = int(row)
	}
	dst := index[d.ID]
	if dst == nil {
		merged := d
		merged.Rules = 0
		merged.RuleKeys = nil
		merged.seenValues = map[string]map[string]bool{}
		merged.ValueKeys = nil
		merged.seenRules = map[string]bool{}
		merged.SourcesTotal = 0
		merged.seenSources = map[string]bool{}
		merged.Values = nil
		merged.Sources = nil
		merged.ValueRules = map[string]int{}
		dst = &merged
		index[d.ID] = dst
	}
	if preferEvidence(d, *dst) {
		dst.BaseClass, dst.Row, dst.Confidence = d.BaseClass, d.Row, d.Confidence
		dst.PrefixOnly, dst.ContextOnly = d.PrefixOnly, d.ContextOnly
	}
	previous := len(dst.RuleKeys)
	for _, key := range d.RuleKeys {
		if !dst.seenRules[key] {
			dst.seenRules[key] = true
			dst.RuleKeys = append(dst.RuleKeys, key)
		}
	}
	added := len(dst.RuleKeys) - previous + max(0, d.Rules-len(d.RuleKeys))
	dst.Rules += added
	dst.ObservedHere = dst.ObservedHere || d.ObservedHere
	if dst.PseudoElement == "" || d.PseudoElement != "" && d.PseudoElement < dst.PseudoElement {
		dst.PseudoElement = d.PseudoElement
	}
	// The page only retains five strings. Count its omitted sources once
	// when the page contributes new rules.
	if added > 0 {
		dst.SourcesTotal += max(0, d.SourcesTotal-len(d.Sources))
	}
	for _, src := range d.Sources {
		if !dst.seenSources[src] {
			dst.seenSources[src] = true
			dst.SourcesTotal++
			dst.Sources = append(dst.Sources, src)
			slices.Sort(dst.Sources)
			if len(dst.Sources) > 5 {
				dst.Sources = dst.Sources[:5]
			}
		}
	}
	for _, value := range d.Values {
		n, known := d.ValueRules[value]
		if !known {
			n = d.Rules
		}
		keys, ok := d.ValueKeys[value]
		if seen := d.seenValues[value]; seen != nil {
			keys = slices.Collect(maps.Keys(seen))
		} else if !ok {
			keys = d.RuleKeys[:min(n, len(d.RuleKeys))]
		}
		if n == 0 {
			keys = nil
		}
		if dst.seenValues[value] == nil {
			dst.seenValues[value] = map[string]bool{}
		}
		seen := dst.seenValues[value]
		before := len(seen)
		for _, key := range keys {
			seen[key] = true
		}
		dst.ValueRules[value] += len(seen) - before + max(0, n-len(keys))
	}
}

type indexedRecord struct {
	StateRecord
	key string
}

// Keep assignment parts separate until focus folding and promotion are
// known. CSS identifiers and attribute values can themselves contain "=".
type pendingWitness struct {
	witness    StateWitness
	conditions []StateTemplate
}

type variantIndex struct {
	VariantStates
	dims     dimIndex
	records  []indexedRecord
	evidence []Dimension
	pending  []pendingWitness
}

type classOwners map[string]map[string]bool

func (v *variantIndex) classify(r indexedRecord, out *StatesSummary) {
	// Prefer a plain block over a state-like class in a uniform pair.
	anchor := ""
	for _, name := range r.Classes {
		if v.ClassCounts[name] != v.Examples {
			continue
		}
		if anchor == "" {
			anchor = name
		}
		if !strings.Contains(name, "--") && !strings.HasPrefix(name, "is-") && !strings.HasPrefix(name, "has-") {
			anchor = name
			break
		}
	}
	standalone := anchor == "" && len(r.Classes) == 1
	if anchor == "" && len(r.Classes) > 1 {
		out.Counts["noAnchor"]++
		out.NoAnchor = append(out.NoAnchor, r.Selector)
		return
	}
	w := r.StateWitness
	w.All = []string{}
	pending := pendingWitness{witness: w}
	source := strings.Join(append(slices.Clone(w.At), w.Selector), " ")
	templates := slices.Clone(r.Templates)
	for _, name := range r.Classes {
		if name != anchor {
			templates = append(templates, StateTemplate{ID: "self.class." + name, Kind: "class", Anchor: "self", Values: []string{"off", "on"}, Value: "on"})
		}
	}
	for _, t := range templates {
		if t.Kind == "attr-present" && t.OperatorValue == "" && t.Value == "on" && v.AttrCounts[strings.TrimPrefix(t.ID, "self.attr.")] == v.Examples {
			continue
		}
		d := Dimension{
			ID: t.ID, Kind: t.Kind, Anchor: t.Anchor, Values: t.Values, AttrValue: t.AttrValue,
			Row: 4, BaseClass: anchor, ContextOnly: anchor == "" && !standalone && r.Shadow == "",
			Rules: 1, RuleKeys: []string{r.key}, ValueRules: map[string]int{},
			SourcesTotal: 1, Sources: []string{stateText(source, out.Counts)}, PseudoElement: w.PseudoElement,
		}
		for _, val := range d.Values {
			d.ValueRules[val] = 1
		}
		if standalone {
			d.Row = 6
			d.BaseClass = r.Classes[0]
			d.PrefixOnly = r.Carried[d.BaseClass] == 0
		}
		switch t.Kind {
		case "class":
			name := strings.TrimPrefix(t.ID, "self.class.")
			d.ObservedHere = r.Carried[name] > 0
			if !standalone || name != r.Classes[0] {
				d.Row = 5
			}
		case "context":
			d.Row = "ctx"
		case "media", "container":
			d.Row = "at"
		case "attr-present", "attr-value":
			d.Row = "attr"
		}
		if t.OperatorValue != "" {
			d.ValueKeys = map[string][]string{t.OperatorValue: {r.key}}
			d.Sources[0] = stateText(source+" [op="+t.OperatorValue[:2]+"]", out.Counts)
		}
		v.evidence = append(v.evidence, d)
		pending.conditions = append(pending.conditions, t)
	}
	v.pending = append(v.pending, pending)
}

func confidence(d Dimension, v *variantIndex, owners classOwners) string {
	if d.Row == 6 && d.Kind == "class" {
		seen := owners[strings.TrimPrefix(d.ID, "self.class.")]
		if !seen[v.Family] {
			return "low"
		}
		if len(seen) == 1 {
			return "high"
		}
		return "medium"
	}
	if d.ContextOnly || d.PrefixOnly {
		return "low"
	}
	if v.Examples < 3 || len(owners[d.BaseClass]) > 1 {
		return "medium"
	}
	return "high"
}

// Keep observation totals in Counts while listing each diagnostic once.
func appendUnique[T comparable](dst []T, items []T, seen map[T]bool) []T {
	for _, item := range items {
		if !seen[item] {
			seen[item] = true
			dst = append(dst, item)
		}
	}
	return dst
}

func diagnosticList(items []string, name string, counts map[string]int) []string {
	slices.Sort(items)
	return stateLimit(slices.Compact(items), 200, name, counts)
}

// States merges only the latest reading of each retained route.
func (s *Store) States() StatesSummary {
	s.mu.Lock()
	out := StatesSummary{Version: StatesVersion, Counts: map[string]int{}, Exclusive: cloneExclusive(s.data.Exclusive)}
	var pages []*StatesPage
	for _, route := range slices.Sorted(maps.Keys(s.data.Pages)) {
		if p := s.data.Pages[route].States; p != nil {
			pages = append(pages, p)
			if p.Failure != "" {
				out.PagesFailed++
				out.FailedPages = append(out.FailedPages, FailedStatePage{route, p.Failure})
			}
		}
	}
	s.mu.Unlock()

	families := map[string]map[string]*variantIndex{}
	owners := classOwners{}
	rules := StateRuleIndex{}
	viaText := map[string]bool{}
	unread, global, unresolved := map[string]bool{}, map[string]bool{}, map[string]bool{}
	unmatchedStatic := map[string]bool{}
	structural := map[string]bool{}
	shadowScoped := map[string]bool{}
	shadowLocal := map[string]bool{}
	atRules := map[string]bool{}
	pseudoElements := map[StateSelector]bool{}
	for _, p := range pages {
		for k, n := range p.Counts {
			if k != "rules" {
				out.Counts[k] += n
			}
		}
		out.Counts["rules"] += rules.Add(p)
		out.Sheets.Read += p.Sheets.Read
		n := min(MaxSheetRefs-len(out.Sheets.Refs), len(p.Sheets.Refs))
		out.Sheets.Refs = append(out.Sheets.Refs, p.Sheets.Refs[:n]...)
		out.Sheets.RefsCut += p.Sheets.RefsCut + len(p.Sheets.Refs) - n
		for _, u := range p.Sheets.ViaText {
			viaText[u] = true
		}

		out.Unresolved = append(out.Unresolved, p.Unresolved...)
		out.MediaUnparsed = append(out.MediaUnparsed, p.MediaUnparsed...)
		out.AtRulesSkipped = append(out.AtRulesSkipped, p.AtRulesSkipped...)
		out.PseudoElements = appendUnique(out.PseudoElements, p.PseudoElements, pseudoElements)
		out.AtRules = appendUnique(out.AtRules, p.AtRules, atRules)
		out.ShadowLocal = appendUnique(out.ShadowLocal, p.ShadowLocal, shadowLocal)
		out.ShadowScoped = appendUnique(out.ShadowScoped, p.ShadowScoped, shadowScoped)
		out.Structural = appendUnique(out.Structural, p.Structural, structural)
		out.UnmatchedStatic = appendUnique(out.UnmatchedStatic, p.UnmatchedStatic, unmatchedStatic)
		for _, u := range p.Sheets.Unread {
			unread[u] = true
		}
		for _, g := range p.Global {
			global[g.Selector] = true
		}
		for _, u := range p.Unresolvable {
			unresolved[u] = true
		}
		for _, v := range p.Variants {
			if families[v.Family] == nil {
				families[v.Family] = map[string]*variantIndex{}
			}
			variants := families[v.Family]
			idx := variants[v.FP]
			if idx == nil {
				idx = &variantIndex{
					VariantStates: VariantStates{Family: v.Family, FP: v.FP, ClassCounts: map[string]int{}, AttrCounts: map[string]int{}},
					dims:          dimIndex{},
				}
				variants[v.FP] = idx
			}
			idx.Examples += v.Examples
			observe := func(name string) {
				if owners[name] == nil {
					owners[name] = map[string]bool{}
				}
				owners[name][v.Family] = true
			}
			idx.UnresolvedExamples += v.UnresolvedExamples
			for name, n := range v.ClassCounts {
				idx.ClassCounts[name] += n
				observe(name)
			}
			for name, n := range v.AttrCounts {
				idx.AttrCounts[name] += n
			}
			for _, name := range v.Anchors {
				if v.ClassCounts == nil {
					idx.ClassCounts[name] += v.Examples
				}
				observe(name)
			}
			for _, r := range v.Records {
				if r.Rule < 0 || r.Rule >= len(p.RuleKeys) {
					out.Counts["rejectedDims"]++
					continue
				}
				for _, name := range r.Classes {
					if r.Carried[name] > 0 {
						observe(name)
					}
				}
				idx.records = append(idx.records, indexedRecord{r, p.RuleKeys[r.Rule]})
			}
			for _, d := range v.Dims {
				if d.Kind == "class" && d.ObservedHere {
					observe(strings.TrimPrefix(d.ID, "self.class."))
				}
				idx.evidence = append(idx.evidence, d)
			}
		}
	}
	out.RuleKeys = slices.Sorted(maps.Keys(rules))
	out.Unresolved = diagnosticList(out.Unresolved, "unresolved", out.Counts)
	out.MediaUnparsed = diagnosticList(out.MediaUnparsed, "media.unparsed", out.Counts)
	out.AtRulesSkipped = diagnosticList(out.AtRulesSkipped, "atRulesSkipped", out.Counts)
	out.FailedPages = stateLimit(out.FailedPages, 200, "failedPages", out.Counts)
	slices.SortFunc(out.PseudoElements, func(a, b StateSelector) int {
		if a.Selector != b.Selector {
			return strings.Compare(a.Selector, b.Selector)
		}
		return strings.Compare(a.Part, b.Part)
	})
	out.Unread = slices.Sorted(maps.Keys(unread))
	out.Sheets.Unread = out.Unread
	out.Sheets.ViaText = slices.Sorted(maps.Keys(viaText))
	out.PseudoElements = stateLimit(out.PseudoElements, 200, "pseudoElements", out.Counts)
	out.AtRules = diagnosticList(out.AtRules, "atRules", out.Counts)
	out.ShadowLocal = diagnosticList(out.ShadowLocal, "shadowLocal", out.Counts)
	out.ShadowScoped = diagnosticList(out.ShadowScoped, "shadowScoped", out.Counts)
	out.Structural = diagnosticList(out.Structural, "structural", out.Counts)
	out.UnmatchedStatic = diagnosticList(out.UnmatchedStatic, "unmatchedStatic", out.Counts)
	out.Global = stateLimit(slices.Sorted(maps.Keys(global)), 200, "global", out.Counts)
	out.Unresolvable = stateLimit(slices.Sorted(maps.Keys(unresolved)), 200, "unresolvable", out.Counts)
	if n := out.Counts["notIndexed"]; n > 0 {
		out.Cuts = append(out.Cuts, fmt.Sprintf("%d rules not indexed", n))
	}
	low, total := len(global), len(global)
	thin, variants := 0, 0
	for _, name := range slices.Sorted(maps.Keys(families)) {
		f, nLow, nTotal := familyStates(name, families[name], owners, &out)
		low += nLow
		total += nTotal
		thin += f.ThinVariants
		variants += len(f.Variants)
		for _, cut := range f.Cut {
			out.Cuts = append(out.Cuts, name+" "+cut)
		}
		out.Families = append(out.Families, f)
	}
	if total > 0 {
		out.LowShare = float64(low) / float64(total)
	}
	if variants > 0 {
		out.ThinShare = float64(thin) / float64(variants)
	}
	out.NoAnchor = diagnosticList(out.NoAnchor, "noAnchor", out.Counts)
	out.Counts["refsCut"] += out.Sheets.RefsCut
	out.Counts["unresolvedVariants"] = out.UnresolvedVariants
	out.Counts["pagesFailed"] = out.PagesFailed
	for _, failure := range out.FailedPages {
		out.Cuts = append(out.Cuts, failure.Route+" "+failure.Reason)
	}
	incomplete := []string{
		"unread", "unresolved", "unresolvedExamples", "unresolvedVariants", "candidateErrors",
		"rejectedDims", "rejectedVariants", "emptyDims", "overlong", "atRulesSkipped", "media.unparsed", "noAnchor",
	}
	for _, key := range slices.Sorted(maps.Keys(out.Counts)) {
		if n := out.Counts[key]; n > 0 && (strings.HasSuffix(key, "Cut") || slices.Contains(incomplete, key)) {
			out.Cuts = append(out.Cuts, fmt.Sprintf("%d %s", n, key))
		}
	}
	out.Complete = len(out.Cuts) == 0 && len(out.Unread) == 0
	return out
}

func familyStates(name string, variants map[string]*variantIndex, owners classOwners, out *StatesSummary) (FamilyStates, int, int) {
	counts := out.Counts
	promoted := map[string]bool{}
	for _, v := range variants {
		for class, n := range v.ClassCounts {
			if n == v.Examples && n > 0 {
				v.Anchors = append(v.Anchors, class)
			}
		}
		slices.Sort(v.Anchors)
		for _, r := range v.records {
			r.Rule, _ = slices.BinarySearch(out.RuleKeys, r.key)
			v.classify(r, out)
		}
		for _, d := range v.evidence {
			if d.AttrValue || d.Kind == "attr-value" {
				promoted[d.ID] = true
			}
		}
	}
	f := FamilyStates{Family: name}
	dims := dimIndex{}
	siblings := map[string]map[string]bool{}
	for _, fp := range slices.Sorted(maps.Keys(variants)) {
		v := variants[fp]
		if v.Examples == 0 {
			v.Unresolved = true
			out.UnresolvedVariants++
		} else if v.Examples < 3 {
			f.ThinVariants++
		}
		for _, d := range v.evidence {
			if row, ok := d.Row.(float64); ok {
				d.Row = int(row)
			}
			if promoted[d.ID] {
				promoteAttribute(&d)
			}
			if len(d.Values) == 0 {
				counts["emptyDims"]++
				continue
			}
			d.Confidence = confidence(d, v, owners)
			v.dims.merge(d)
		}
		// The two focus selectors can come from different pages of a variant.
		if focus := v.dims["self.pseudo.focus"]; focus != nil && v.dims["self.keyboard-focus"] != nil {
			focus.ID, focus.Kind = "self.keyboard-focus", "keyboard-focus"
			focus.Values = slices.Sorted(maps.Keys(focus.ValueRules))
			v.dims.merge(*focus)
			delete(v.dims, "self.pseudo.focus")
		}
		for _, d := range v.dims {
			counts["variantSourcesCut"] += max(0, len(d.seenSources)-5)
			d.Values = slices.Sorted(maps.Keys(d.ValueRules))
			if d.Kind == "class" {
				class := strings.TrimPrefix(d.ID, "self.class.")
				if base, _, ok := strings.Cut(class, "--"); ok {
					if siblings[base] == nil {
						siblings[base] = map[string]bool{}
					}
					siblings[base][class] = true
				}
			}
			dims.merge(*d)
		}
	}
	// Rank first, then present the retained set in canonical ID order.
	ids := slices.Sorted(maps.Keys(dims))
	slices.SortStableFunc(ids, func(a, b string) int {
		x, y := dims[a], dims[b]
		if x.Confidence != y.Confidence {
			return stateRank[y.Confidence] - stateRank[x.Confidence]
		}
		return y.Rules - x.Rules
	})
	low := 0
	for _, d := range dims {
		// The page counts already include sources lost before aggregation.
		counts["mergedSourcesCut"] += max(0, len(d.seenSources)-5)
		if d.Confidence == "low" {
			low++
		}
	}
	if len(ids) > maxFamilyDims {
		counts["dimsCut"] += len(ids) - maxFamilyDims
		f.Cut = append(f.Cut, ids[maxFamilyDims:]...)
		ids = ids[:maxFamilyDims]
	}
	slices.Sort(ids)
	for _, id := range ids {
		d := dims[id]
		if base, _, ok := strings.Cut(strings.TrimPrefix(id, "self.class."), "--"); ok && len(siblings[base]) > 1 && d.Kind == "class" {
			d.ProbablyExclusive = "naming"
		}
		d.Values = slices.Sorted(maps.Keys(d.ValueRules))
		if len(d.Values) > maxDimValues {
			counts["valuesCut"] += len(d.Values) - maxDimValues
			slices.SortStableFunc(d.Values, func(a, b string) int { return d.ValueRules[b] - d.ValueRules[a] })
			for _, value := range d.Values[maxDimValues:] {
				f.Cut = append(f.Cut, id+"="+value)
				delete(d.ValueRules, value)
			}
			d.Values = d.Values[:maxDimValues]
			slices.Sort(d.Values)
		}
		d.RuleKeys, d.seenRules, d.seenSources, d.seenValues = nil, nil, nil, nil
		f.Dims = append(f.Dims, *d)
	}
	for _, fp := range slices.Sorted(maps.Keys(variants)) {
		v := variants[fp]
		for _, id := range ids {
			if d := v.dims[id]; d != nil {
				d.RuleKeys, d.seenRules, d.seenSources, d.seenValues = nil, nil, nil, nil
				d.ProbablyExclusive = dims[id].ProbablyExclusive
				d.Values = slices.DeleteFunc(d.Values, func(value string) bool {
					if _, ok := dims[id].ValueRules[value]; ok {
						return false
					}
					delete(d.ValueRules, value)
					return true
				})
				if len(d.Values) == 0 {
					counts["emptyDims"]++
					continue
				}
				v.Dims = append(v.Dims, *d)
			}
		}
		v.finishWitnesses(promoted, counts)
		v.ClassCounts, v.AttrCounts = nil, nil
		f.Variants = append(f.Variants, v.VariantStates)
	}
	return f, low, len(dims)
}

// Remap assignments along with their dimensions. Never keep half a
// conjunction when a value or a whole dimension was removed by the caps.
func (v *variantIndex) finishWitnesses(promoted map[string]bool, counts map[string]int) {
	valid := map[string]bool{}
	for _, d := range v.Dims {
		for _, value := range d.Values {
			valid[d.ID+"="+value] = true
		}
	}
	unique := map[string]StateWitness{}
	for _, pending := range v.pending {
		w := pending.witness
		for _, condition := range pending.conditions {
			id, value := condition.ID, condition.Value
			if id == "self.pseudo.focus" && v.dims["self.keyboard-focus"] != nil {
				id = "self.keyboard-focus"
			}
			if promoted[id] && !condition.AttrValue && condition.Kind != "attr-value" {
				switch {
				case condition.OperatorValue != "":
					value = condition.OperatorValue
				case value == "on":
					value = "present"
				case value == "off":
					value = "absent"
				}
			}
			w.All = append(w.All, id+"="+value)
		}
		slices.Sort(w.All)
		w.All = slices.Compact(w.All)
		key := fmt.Sprintf("%d\x00%s\x00%s\x00%s", w.Rule, strings.Join(w.All, "\x00"), strings.Join(w.At, "\x00"), w.PseudoElement)
		if old, ok := unique[key]; !ok || w.Selector < old.Selector {
			unique[key] = w
		}
	}
	type branchKey struct {
		rule     int
		selector string
	}
	branches := map[branchKey]int{}
	for _, key := range slices.Sorted(maps.Keys(unique)) {
		w := unique[key]
		branch := branchKey{w.Rule, w.Selector}
		if len(v.Witnesses) >= maxWitnesses || branches[branch] >= 64 || slices.ContainsFunc(w.All, func(a string) bool { return !valid[a] }) {
			counts["witnessesCut"]++
			continue
		}
		branches[branch]++
		v.Witnesses = append(v.Witnesses, w)
	}
}
