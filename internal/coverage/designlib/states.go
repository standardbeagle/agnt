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
	StatesVersion = "designlib.states/1"
	MaxStateRules = 50000
	maxFamilyDims = 32
	maxDimValues  = 16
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
	Logic             string   `json:"logic,omitempty"`
	// ValueKeys stores exceptions to the default that every rule supports
	// the value, plus operator evidence pending attribute promotion.
	ValueKeys  map[string][]string `json:"valueKeys,omitempty"`
	ValueRules map[string]int      `json:"valueRules,omitempty"`

	// Temporary sets used only while merging pages and variants.
	seenValues  map[string]map[string]bool
	seenRules   map[string]bool
	seenSources map[string]bool
}

// VariantStates holds example counts for one style fingerprint. Anchors are
// page-level evidence for ownership of standalone modifiers.
type VariantStates struct {
	Family   string      `json:"family"`
	FP       string      `json:"fp"`
	Examples int         `json:"examples"`
	Anchors  []string    `json:"anchors,omitempty"`
	Dims     []Dimension `json:"dims"`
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
	Sheets          StateSheets     `json:"sheets"`
	PseudoElements  []StateSelector `json:"pseudoElements"`
	AtRules         []string        `json:"atRules"`
	ShadowLocal     []string        `json:"shadowLocal"`
	ShadowScoped    []string        `json:"shadowScoped"`
	Version         string          `json:"version"`
	Families        []FamilyStates  `json:"families"`
	Unread          []string        `json:"unread"`
	Counts          map[string]int  `json:"counts"`
	Global          []string        `json:"global"`
	Structural      []string        `json:"structural,omitempty"`
	UnmatchedStatic []string        `json:"unmatchedStatic,omitempty"`
	Unresolvable    []string        `json:"unresolvable"`
	LowShare        float64         `json:"lowShare"`
	ThinShare       float64         `json:"thinShare"`
	Cuts            []string        `json:"cuts"`
	Exclusive       [][]string      `json:"exclusive,omitempty"`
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
		}
	}
	return out
}

func parseDim(raw json.RawMessage, counts map[string]int) (Dimension, bool) {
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
	if d.ID == "" || d.Anchor == "" || d.Rules <= 0 || d.Rules > MaxStateRules || len(d.Values) == 0 {
		return Dimension{}, false
	}
	if d.Logic != "any-of" && d.Logic != "none-of" {
		d.Logic = ""
	}
	d.Confidence, d.ProbablyExclusive = "", ""
	weights := map[string]int{}
	for _, v := range d.Values {
		n := d.ValueRules[v]
		if n <= 0 || n > d.Rules {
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
			if !stateIdentity(value, counts) || (weights[value] == 0 && !operatorEvidence(d, value)) {
				delete(d.ValueKeys, value)
				continue
			}
			keys = slices.DeleteFunc(keys, func(k string) bool { return !valid[k] })
			slices.Sort(keys)
			d.ValueKeys[value] = slices.Compact(keys)
			if weights[value] > 0 {
				weights[value] = len(d.ValueKeys[value])
			}
		}
	}
	d.ValueRules = weights
	d.Values = slices.Sorted(maps.Keys(weights))
	return d, true
}

// ParseStatesPage isolates bad dimensions so one malformed entry cannot
// discard other variants. Family and value budgets apply after aggregation.
func ParseStatesPage(raw []byte) (*StatesPage, error) {
	if len(raw) > MaxFileBytes {
		return nil, fmt.Errorf("CSS state reading exceeds %d bytes", MaxFileBytes)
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
	if wire.StatesPage == nil || wire.Variants == nil {
		return nil, fmt.Errorf("missing CSS state variants")
	}
	p.Version = StatesVersion
	counts := map[string]int{}
	for _, k := range strings.Fields(`rules notIndexed unresolved structural structuralCut unmatched unmatchedStatic unmatchedStaticCut unread unresolvable shadowScoped shadowLocal
 global pseudoElements atRules overlong variantsCut globalCut unresolvableCut pseudoElementsCut
 shadowLocalCut shadowScopedCut atRulesCut`) {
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
	for _, item := range stateLimit(wire.Variants, MaxComponents, "variants", counts) {
		v := item.VariantStates
		if !stateIdentity(v.Family, counts) || !stateIdentity(v.FP, counts) {
			continue
		}
		if v.Family == "" || v.FP == "" || v.Examples < 0 {
			continue
		}
		counts["examplesCut"] += max(0, v.Examples-MaxStateRules)
		v.Examples = min(v.Examples, MaxStateRules)
		v.Anchors = stateNames(v.Anchors, "anchors", counts)
		for _, r := range stateLimit(item.Dims, MaxStateRules, "dims", counts) {
			if d, ok := parseDim(r, counts); ok {
				v.Dims = append(v.Dims, d)
			}
		}
		p.Variants = append(p.Variants, v)
	}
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
	if d.Row == 5 && dst.Row == 6 {
		dst.Row = 5
		dst.BaseClass = d.BaseClass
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
	// Combining two weak sources (naming and context) cannot create
	// evidence for an anchored subject.
	if !d.PrefixOnly && !d.ContextOnly {
		if dst.PrefixOnly || dst.ContextOnly {
			dst.BaseClass = d.BaseClass
		}
		dst.PrefixOnly, dst.ContextOnly = false, false
	}
	if stateRank[d.Confidence] > stateRank[dst.Confidence] {
		dst.Confidence = d.Confidence
	}
	if dst.PseudoElement == "" {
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
			if len(dst.Sources) < 5 {
				dst.Sources = append(dst.Sources, src)
			}
		}
	}
	if d.Kind == "attr-value" {
		d.AttrValue = true // Older stored observations predate the context flag.
	}
	if d.AttrValue && !dst.AttrValue {
		dst.AttrValue = true
		dst.Kind = d.Kind
		for _, flag := range []string{"off", "on"} {
			delete(dst.ValueRules, flag)
			delete(dst.seenValues, flag)
		}
		for value, keys := range dst.seenValues {
			dst.ValueRules[value] = len(keys)
		}
	}
	// Presence-only pages keep operator evidence hidden until equality
	// selectors turn the dimension into a set of values.
	mergeValue := func(value string, keys []string, n int, hidden bool) {
		if dst.seenValues[value] == nil {
			dst.seenValues[value] = map[string]bool{}
		}
		seen := dst.seenValues[value]
		before := len(seen)
		for _, key := range keys {
			seen[key] = true
		}
		if !hidden || dst.AttrValue {
			dst.ValueRules[value] += len(seen) - before + max(0, n-len(keys))
		}
	}
	if !d.AttrValue {
		for value, keys := range d.ValueKeys {
			if operatorEvidence(d, value) {
				mergeValue(value, keys, len(keys), true)
			}
		}
		for value, keys := range d.seenValues {
			if operatorEvidence(d, value) {
				mergeValue(value, slices.Collect(maps.Keys(keys)), len(keys), true)
			}
		}
		if dst.AttrValue {
			return
		}
	}
	for _, value := range d.Values {
		n := d.ValueRules[value]
		if n == 0 {
			n = d.Rules
		}
		keys, ok := d.ValueKeys[value]
		if seen := d.seenValues[value]; seen != nil {
			keys = slices.Collect(maps.Keys(seen))
		} else if !ok {
			// Older pages have only aggregate weights.
			keys = d.RuleKeys[:min(n, len(d.RuleKeys))]
		}
		mergeValue(value, keys, n, false)
	}
}

type variantIndex struct {
	VariantStates
	dims dimIndex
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

// States merges only the latest reading of each retained route. Stable route
// order also decides which five source selectors survive a tie.
func (s *Store) States() StatesSummary {
	s.mu.Lock()
	out := StatesSummary{Version: StatesVersion, Counts: map[string]int{}, Exclusive: cloneExclusive(s.data.Exclusive)}
	var pages []*StatesPage
	for _, route := range slices.Sorted(maps.Keys(s.data.Pages)) {
		if p := s.data.Pages[route].States; p != nil {
			pages = append(pages, p)
		}
	}
	s.mu.Unlock()

	families := map[string]map[string]*variantIndex{}
	owners := map[string]map[string]bool{}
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
				idx = &variantIndex{VariantStates: VariantStates{Family: v.Family, FP: v.FP}, dims: dimIndex{}}
				variants[v.FP] = idx
			}
			idx.Examples += v.Examples
			observe := func(name string) {
				if owners[name] == nil {
					owners[name] = map[string]bool{}
				}
				owners[name][v.Family] = true
			}
			for _, name := range v.Anchors {
				observe(name)
			}
			for _, d := range v.Dims {
				if d.Kind == "class" && d.ObservedHere {
					observe(strings.TrimPrefix(d.ID, "self.class."))
				}
				idx.dims.merge(d)
			}
		}
	}
	out.Unread = slices.Sorted(maps.Keys(unread))
	out.Sheets.Unread = out.Unread
	out.Sheets.ViaText = slices.Sorted(maps.Keys(viaText))
	out.PseudoElements = stateLimit(out.PseudoElements, 200, "pseudoElements", out.Counts)
	out.AtRules = stateLimit(out.AtRules, 200, "atRules", out.Counts)
	out.ShadowLocal = stateLimit(out.ShadowLocal, 200, "shadowLocal", out.Counts)
	out.ShadowScoped = stateLimit(out.ShadowScoped, 200, "shadowScoped", out.Counts)
	out.Structural = stateLimit(out.Structural, 200, "structural", out.Counts)
	out.UnmatchedStatic = stateLimit(out.UnmatchedStatic, 200, "unmatchedStatic", out.Counts)
	out.Global = stateLimit(slices.Sorted(maps.Keys(global)), 200, "global", out.Counts)
	out.Unresolvable = stateLimit(slices.Sorted(maps.Keys(unresolved)), 200, "unresolvable", out.Counts)
	if n := out.Counts["notIndexed"]; n > 0 {
		out.Cuts = append(out.Cuts, fmt.Sprintf("%d rules not indexed", n))
	}
	low, total := len(global), len(global)
	thin, variants := 0, 0
	for _, name := range slices.Sorted(maps.Keys(families)) {
		f, nLow, nTotal := familyStates(name, families[name], owners, out.Counts)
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
	return out
}

func familyStates(name string, variants map[string]*variantIndex, owners map[string]map[string]bool, counts map[string]int) (FamilyStates, int, int) {
	f := FamilyStates{Family: name}
	dims := dimIndex{}
	siblings := map[string]map[string]bool{}
	for _, fp := range slices.Sorted(maps.Keys(variants)) {
		v := variants[fp]
		if v.Examples < 3 {
			f.ThinVariants++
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
			d.Confidence = "high"
			if v.Examples < 3 || len(owners[d.BaseClass]) > 1 {
				d.Confidence = "medium"
			}
			if d.ContextOnly || d.PrefixOnly {
				d.Confidence = "low"
			}
			if d.Kind == "class" {
				class := strings.TrimPrefix(d.ID, "self.class.")
				if d.Row == 6 {
					switch seen := owners[class]; {
					case !seen[name]:
						d.Confidence = "low"
					case len(seen) > 1:
						d.Confidence = "medium"
					default:
						d.Confidence = "high"
					}
				}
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
				v.Dims = append(v.Dims, *d)
			}
		}
		f.Variants = append(f.Variants, v.VariantStates)
	}
	return f, low, len(dims)
}
