package designlib

import (
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

//go:embed js/parsel.min.js
var parselJS string

//go:embed js/css-states.js
var statesJS string

func StatesJS() string {
	return parselJS + "\n" + strings.Replace(statesJS, "__STATE_ATTRIBUTE__", stateAttribute.String(), 1)
}

const (
	StatesVersion  = "designlib.states/1"
	MaxStateRules  = 50000
	MaxStatesBytes = 1536 << 10
	maxCandidates  = 8192 // raw candidates per input bucket in css-states.js
	maxWitnesses   = 4000
	maxFamilyDims  = 32
	maxDimValues   = 16
	// Bound the expanded evidence retained for a family during aggregation.
	// Count each input before allocating the per-condition rule/value maps.
	maxMergeTerms = maxWitnesses * maxFamilyDims
)

// ContextPath binds :scope to the state-bearing compound. Path runs
// from that compound through the stable intermediate selectors to the example.
type ContextPath struct {
	Combinator string `json:"combinator"`
	Path       string `json:"path"`
}

// Dimension keeps selector evidence until confidence can be assigned across pages.
type Dimension struct {
	Paths              []ContextPath `json:"paths,omitempty"`
	OwnershipUncertain bool          `json:"ownershipUncertain,omitempty"`
	RuleKeys           []string      `json:"ruleKeys,omitempty"`
	SourcesTotal       int           `json:"sourcesTotal"`
	AttrValue          bool          `json:"attrValue,omitempty"`
	BaseClass          string        `json:"baseClass,omitempty"`
	ID                 string        `json:"id"`
	Kind               string        `json:"kind"`
	Anchor             string        `json:"anchor"`
	Values             []string      `json:"values"`
	Rules              int           `json:"rules"`
	Sources            []string      `json:"sources"`
	Confidence         string        `json:"confidence,omitempty"`
	ProbablyExclusive  string        `json:"probablyExclusive,omitempty"`
	Row                any           `json:"row,omitempty"`
	PrefixOnly         bool          `json:"prefixOnly,omitempty"`
	ObservedHere       bool          `json:"observedHere,omitempty"`
	ContextOnly        bool          `json:"contextOnly,omitempty"`
	PseudoElement      string        `json:"pseudoElement,omitempty"`
	// ValueKeys stores exceptions to the default that every rule supports
	// the value, plus operator evidence pending attribute promotion.
	ValueKeys  map[string][]string `json:"valueKeys,omitempty"`
	ValueRules map[string]int      `json:"valueRules,omitempty"`

	// Temporary sets used only while merging pages and variants.
	seenPaths     map[ContextPath]bool
	seenValues    map[string]map[string]bool
	seenRules     map[string]bool
	seenSources   map[string]bool
	separateFocus bool
}

type StateAssignment struct {
	ID    string `json:"id"`
	Value string `json:"value"`
}

// MediaCondition describes the entire query, including any alternatives
// that did not contribute a supported environment to this witness.
type MediaCondition struct {
	Query       string `json:"query"`
	Unsupported bool   `json:"unsupported,omitempty"`
}

// Rule is an index in the containing page's (or summary's) RuleKeys table.
// Each All is one conjunction. Separate witnesses are alternatives.
type StateWitness struct {
	RulePath       string                 `json:"rulePath,omitempty"` // CSSOM path hashed into RuleKeys[Rule]
	Declaration    string                 `json:"declaration,omitempty"`
	Source         string                 `json:"source,omitempty"`
	Line           int64                  `json:"line,omitempty"`
	SubjectClasses []string               `json:"subjectClasses,omitempty"`
	Requires       string                 `json:"requires,omitempty"`
	Candidate      string                 `json:"candidate,omitempty"`
	Contexts       map[string]ContextPath `json:"contexts,omitempty"`
	Rule           int                    `json:"rule"`
	Selector       string                 `json:"selector"`
	All            []StateAssignment      `json:"all,omitempty"`
	AtHash         string                 `json:"atHash,omitempty"`
	At             []string               `json:"at,omitempty"`
	PseudoElement  string                 `json:"pseudoElement,omitempty"`
	SelectorIndex  int64                  `json:"selectorIndex,omitempty"`
	AtTruncated    bool                   `json:"atTruncated,omitempty"`
	Media          []MediaCondition       `json:"media,omitempty"`
	Confidence     string                 `json:"confidence,omitempty"`
}

type StateTemplate struct {
	Context       *ContextPath `json:"context,omitempty"`
	ID            string       `json:"id"`
	Kind          string       `json:"kind"`
	Anchor        string       `json:"anchor"`
	Values        []string     `json:"values"`
	Value         string       `json:"value"`
	AttrValue     bool         `json:"attrValue,omitempty"`
	OperatorValue string       `json:"operatorValue,omitempty"`
}

// StateRecord stores one matching branch before crawl-wide anchor selection.
// Matched counts class-free candidates. Carried counts their subject classes.
type StateRecord struct {
	// Original subjects satisfying the static relationship, before forcing a state.
	Eligible []string `json:"eligible,omitempty"`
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
	ClassCountsCut     int            `json:"classCountsCut,omitempty"`
	AttrCounts         map[string]int `json:"attrCounts,omitempty"`
	AttrCountsCut      int            `json:"attrCountsCut,omitempty"`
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
	SelectorHash string `json:"selectorHash,omitempty"`
	Selector     string `json:"selector"`
	Part         string `json:"part"`
}

const (
	MaxSheetRefs       = 200
	MaxSheetFieldBytes = 2 << 10
	MaxSheetRefBytes   = 256 << 10
)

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

// AppendRef charges the serialized size, including JSON escaping, so the
// same bound holds in the lookup, the persisted page and the crawl summary.
func (s *StateSheets) AppendRef(ref SheetRef, used *int, limit int) {
	if len(s.Refs) < min(limit, MaxSheetRefs) && len(ref.Sheet) <= MaxSheetFieldBytes &&
		len(ref.Authored) <= MaxSheetFieldBytes && len(ref.Resolved) <= MaxSheetFieldBytes {
		ref.Sheet = clean(ref.Sheet, MaxSheetFieldBytes)
		ref.Authored = clean(ref.Authored, MaxSheetFieldBytes)
		ref.Resolved = clean(ref.Resolved, MaxSheetFieldBytes)
		raw, err := json.Marshal(ref)
		if err == nil && *used+len(raw)+2 <= MaxSheetRefBytes {
			*used += len(raw) + 2
			s.Refs = append(s.Refs, ref)
			return
		}
	}
	s.RefsCut++
}

// StatesPage is one route's CSS observation, versioned independently of PageObs.
type StatesPage struct {
	GlobalWitnesses []StateWitness  `json:"globalWitnesses,omitempty"`
	Unsatisfiable   []string        `json:"unsatisfiable,omitempty"`
	Failure         string          `json:"failure,omitempty"`
	Oversize        int             `json:"oversize,omitempty"`
	Unsupported     []string        `json:"unsupported,omitempty"`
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
// global selectors. ThinShare uses resolved variants as its denominator.
type StatesSummary struct {
	RuleOrder          map[string]int    `json:"-"`
	GlobalWitnesses    []StateWitness    `json:"globalWitnesses,omitempty"`
	Complete           bool              `json:"complete"`
	RuleKeys           []string          `json:"ruleKeys,omitempty"`
	PagesFailed        int               `json:"pagesFailed"`
	MissingPages       []string          `json:"missingPages,omitempty"`
	FailedPages        []FailedStatePage `json:"failedPages,omitempty"`
	UnresolvedVariants int               `json:"unresolvedVariants"`
	Unresolved         []string          `json:"unresolved,omitempty"`
	MediaUnparsed      []string          `json:"media.unparsed,omitempty"`
	AtRulesSkipped     []string          `json:"atRulesSkipped,omitempty"`
	PrefixNotAnchor    []string          `json:"prefixNotAnchor,omitempty"`
	NoAnchor           []string          `json:"noAnchor,omitempty"`
	Unsatisfiable      []string          `json:"unsatisfiable,omitempty"`
	Unsupported        []string          `json:"unsupported,omitempty"`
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

func sheetStrings(in []string, name string, counts map[string]int) []string {
	var out []string
	for _, s := range stateLimit(in, MaxStateRules, name, counts) {
		limit := MaxSheetFieldBytes
		// Unread messages prefix the URL with a short error description.
		// Keep the same URL allowance on both success and failure.
		if name == "unread" {
			if reason, _, ok := strings.Cut(s, ": "); ok && len(reason) <= 160 && !strings.Contains(reason, "://") {
				limit += len(reason) + 2
			}
		}
		if len(s) > limit {
			counts[name+"Cut"]++
		}
		if s = clean(s, limit); s != "" {
			out = append(out, s)
		}
	}
	return out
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

// ValidStateRuleKey is shared with the daemon before charging a reservation.
func ValidStateRuleKey(key string) bool {
	return key != "" && stateIdentity(key, map[string]int{})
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

// Reject malformed fragments and top-level lists before they reach a
// selector API. Preserve delimiters inside CSS strings and escapes.
func validFragment(text string, path bool) bool {
	if text == "" || strings.TrimSpace(text) != text {
		return false
	}
	var stack []rune
	var quote rune
	escaped, needTerm := false, true
	for _, ch := range text {
		if escaped {
			escaped = false
			continue
		}
		if ch == '\\' {
			escaped = true
			needTerm = false
			continue
		}
		if quote != 0 {
			if ch == quote {
				quote = 0
			}
			continue
		}
		switch ch {
		case '"', '\'':
			if len(stack) == 0 {
				return false
			}
			quote = ch
		case '(', '[':
			if len(stack) >= 64 {
				return false
			}
			stack = append(stack, ch)
		case ')', ']':
			if len(stack) == 0 || (ch == ')') != (stack[len(stack)-1] == '(') {
				return false
			}
			stack = stack[:len(stack)-1]
		case '{', '}', ';':
			return false
		case ',':
			if len(stack) == 0 {
				return false
			}
		case '>', '+', '~':
			if len(stack) == 0 {
				if needTerm || path && ch != '>' {
					return false
				}
				needTerm = true
				continue
			}
		}
		if ch != ' ' {
			needTerm = false
		}
	}
	return !needTerm && len(stack) == 0 && quote == 0 && !escaped
}

func validPath(p ContextPath, counts map[string]int) bool {
	rest, ok := strings.CutPrefix(p.Path, ":scope ")
	if !ok || !stateIdentity(p.Path, counts) || rest == "" || !validFragment(p.Path, true) {
		return false
	}
	if p.Combinator == "child" {
		return strings.HasPrefix(rest, "> ") && len(rest) > 2
	}
	return p.Combinator == "descendant" && !strings.ContainsAny(rest[:1], " >+~")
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
	d.OwnershipUncertain = false
	for _, path := range d.Paths {
		if d.Kind != "context" || !validPath(path, counts) {
			return Dimension{}, false
		}
	}
	d.PseudoElement = stateText(d.PseudoElement, counts)
	d.SourcesTotal = max(len(d.Sources), min(d.SourcesTotal, 1<<30))
	counts["sourcesCut"] += max(0, d.SourcesTotal-len(d.Sources))
	d.Sources = stateStrings(d.Sources, 5, "sources", counts)
	d.Values = stateNames(d.Values, "values", counts)
	for _, key := range d.RuleKeys {
		if !ValidStateRuleKey(key) {
			return Dimension{}, false
		}
	}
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

func validateObservations(obs map[string]int, examples, limit int, required map[string]bool, name string, counts map[string]int) {
	for _, key := range slices.Sorted(maps.Keys(obs)) {
		if key == "" || !stateIdentity(key, counts) || obs[key] < 0 || obs[key] > examples || !required[key] && limit == 0 {
			counts[name+"Cut"]++
			delete(obs, key)
		} else if !required[key] {
			limit--
		}
	}
}

var statePseudos = strings.Fields(`hover focus focus-visible focus-within active disabled enabled checked
 indeterminate invalid valid user-valid user-invalid required optional in-range out-of-range
 placeholder-shown open popover-open target visited read-only read-write autofill fullscreen
 modal picture-in-picture playing paused target-within link buffering stalled`)

// StateAttributePattern is shared by extraction and the isolated renderer.
const StateAttributePattern = `^(?:(?:aria|data)-[-a-z0-9_\p{L}]+|open|disabled|checked|selected|hidden|required|readonly|multiple|inert|dir|popover|contenteditable)$`

var stateAttribute = regexp.MustCompile(StateAttributePattern)
var atFingerprint = regexp.MustCompile(`^(?:[a-z0-9]{1,7}-[a-z0-9]{1,7}|[a-f0-9]{64})$`)

var mediaDomains = map[string][]string{
	"media.prefers-color-scheme":   {"absent", "dark", "light"},
	"media.prefers-reduced-motion": {"no-preference", "reduce"},
	"media.prefers-contrast":       {"custom", "less", "more", "no-preference"},
	"media.forced-colors":          {"active", "none"},
	"media.hover":                  {"hover", "none"},
	"media.pointer":                {"coarse", "fine", "none"},
}

func validAttribute(d StateTemplate) bool {
	if !d.AttrValue {
		return d.OperatorValue == "" && slices.Equal(d.Values, []string{"absent", "present"})
	}
	if !slices.Equal(d.Values, []string{"absent", d.Value}) {
		return false
	}
	op, _, ok := strings.Cut(d.Value, "=")
	if !ok {
		return false
	}
	if op == "" {
		return d.OperatorValue == ""
	}
	return len(op) == 1 && strings.Contains("^$*~|", op) && d.OperatorValue == d.Value
}

func validContext(d StateTemplate, counts map[string]int) bool {
	a := d.Anchor
	switch {
	case a == "host":
		return d.Context != nil && validPath(*d.Context, counts)
	case strings.HasPrefix(a, "ancestor(") && strings.HasSuffix(a, ")"):
		target := a[len("ancestor(") : len(a)-1]
		return validFragment(target, false) && d.Context != nil && validPath(*d.Context, counts)
	case strings.HasPrefix(a, "sibling("):
		for _, suffix := range []string{", adjacent)", ", general)"} {
			if strings.HasSuffix(a, suffix) && len(a) > len("sibling(")+len(suffix) {
				target := a[len("sibling(") : len(a)-len(suffix)]
				return validFragment(target, false) && d.Context == nil
			}
		}
	}
	return false
}

// Validate the reader's pre-merge domains. The caller rejects the entire
// conjunction if a condition is invalid, so it cannot become weaker.
func validTemplate(d StateTemplate, counts map[string]int) bool {
	if d.Anchor == "" || !stateIdentity(d.Anchor, counts) || !stateIdentity(d.ID, counts) ||
		!stateIdentity(d.OperatorValue, counts) || !slices.Contains(d.Values, d.Value) {
		return false
	}
	for _, value := range d.Values {
		if value == "" || !stateIdentity(value, counts) {
			return false
		}
	}
	if d.Kind != "context" && d.Context != nil {
		return false
	}
	flags := slices.Equal(d.Values, []string{"off", "on"})
	plain := !d.AttrValue && d.OperatorValue == ""
	switch d.Kind {
	case "media":
		if !plain || d.Anchor != "media" || d.Value == "absent" {
			return false
		}
		if d.ID == "media.width" {
			_, problem := widthRange([]StateTemplate{d})
			return len(d.Values) == 1 && problem != "unsupported"
		}
		return slices.Equal(d.Values, mediaDomains[d.ID])
	case "container":
		query, ok := strings.CutPrefix(d.ID, "container."+d.Anchor+".")
		return ok && !strings.ContainsAny(d.Anchor, " (){};,") && validFragment(query, false) && strings.Contains(query, "(") &&
			strings.HasSuffix(query, ")") && strings.TrimSpace(strings.TrimSuffix(strings.TrimPrefix(query, "("), ")")) != "" && plain && flags && d.Value == "on"
	case "keyboard-focus":
		return d.Anchor == "self" && d.ID == "self.keyboard-focus" && plain && flags
	case "context":
		if !validContext(d, counts) {
			return false
		}
	default:
		if d.Anchor != "self" {
			return false
		}
	}

	suffix, ok := strings.CutPrefix(d.ID, d.Anchor+".")
	part, name, found := strings.Cut(suffix, ".")
	if !ok || !found || name == "" || strings.ContainsAny(name, " \t\r\n\f") {
		return false
	}
	context := d.Kind == "context"
	switch part {
	case "class":
		return (context || d.Kind == "class") && flags && plain
	case "pseudo":
		return (context || d.Kind == "pseudo" && name != "focus-visible") && flags && plain && slices.Contains(statePseudos, name)
	case "attr":
		kind := "attr-present"
		if d.AttrValue {
			kind = "attr-value"
		}
		return (context || d.Kind == kind) && stateAttribute.MatchString(name) && strings.IndexFunc(name, func(r rune) bool { return r >= 'A' && r <= 'Z' }) < 0 && validAttribute(d)
	}
	return false
}

func bemBlock(name string) string {
	block, modifier, _ := strings.Cut(name, "--")
	if modifier == "" {
		return ""
	}
	return block
}

func validSelector(text string) bool {
	units := 0
	for _, r := range text {
		units += utf16.RuneLen(r)
		if units > 65536 {
			return false
		}
	}
	return clean(text, len(text)) == text
}

func validRecord(r *StateRecord, examples, nKeys int, counts map[string]int) bool {
	if !boundedText(r.RulePath, 600) {
		return false
	}
	r.Source = StateText(r.Source, 512)
	r.Declaration = StateText(r.Declaration, 512)
	if len(r.Eligible) > MaxComponents {
		return false
	}
	for _, sel := range r.Eligible {
		if !boundedText(sel, MaxSelectorLen) {
			return false
		}
	}
	if len(r.SubjectClasses) > 32 || r.Line < 0 {
		return false
	}
	for _, name := range r.SubjectClasses {
		if !boundedText(name, 200) {
			return false
		}
	}
	if !boundedText(r.Requires, 180) || !boundedText(r.Candidate, MaxSelectorLen) {
		return false
	}
	if r.SelectorIndex < 0 || r.SelectorIndex > 1<<20 || len(r.Media) > len(r.At) {
		return false
	}
	if r.Rule < 0 || r.Rule >= nKeys || r.Matched < 1 || r.Matched > examples || r.Prefix < 0 || r.Prefix > r.Matched || r.Selector == "" {
		return false
	}
	// Selectors participate in witness identity. Keep the reader's nesting
	// bound and shorten only the display string in Dimension.Sources.
	if !validSelector(r.Selector) || !stateIdentity(r.PseudoElement, counts) || len(r.At) > 64 {
		return false
	}
	switch r.Shadow {
	case "", "host", "slotted":
	default:
		return false
	}
	if r.AtHash != "" && (len(r.At) == 0 || !atFingerprint.MatchString(r.AtHash)) {
		return false
	}
	// Older readers may send unshortened entries without a hash.
	if r.AtHash == "" && slices.ContainsFunc(r.At, func(at string) bool { return len(at) > 200 }) {
		raw, _ := json.Marshal(r.At)
		r.AtHash = fmt.Sprintf("%x", sha256.Sum256(raw))
	}
	media := 0
	for i, at := range r.At {
		if len(at) > 200 {
			counts["atCut"]++
			r.AtTruncated = true
		}
		if query, ok := strings.CutPrefix(at, "@media "); ok {
			if len(r.Media) != 0 {
				if media >= len(r.Media) || r.Media[media].Query != query {
					return false
				}
				r.Media[media].Query = strings.Join(strings.Fields(query), " ")
				media++
			}
			at = strings.Join(strings.Fields(at), " ")
		}
		r.At[i] = clean(at, 200)
		if r.At[i] != at {
			r.AtTruncated = true
		}
	}
	if media != len(r.Media) {
		return false
	}
	if r.AtTruncated {
		r.Media = nil
	}
	r.All, r.Contexts, r.Confidence = nil, nil, ""
	names := make(map[string]bool, len(r.Classes))
	for _, name := range r.Classes {
		if name == "" || strings.ContainsAny(name, " \t\n\r\f") || names[name] || !stateIdentity("self.class."+name, counts) {
			return false
		}
		names[name] = true
	}
	if r.Prefix > 0 && (len(r.Classes) != 1 || bemBlock(r.Classes[0]) == "") {
		return false
	}
	owned := len(names) == 0 || r.Prefix > 0
	for name, n := range r.Carried {
		if !names[name] || n < 0 || n > r.Matched {
			return false
		}
		owned = owned || n > 0
	}
	for _, d := range r.Templates {
		if !validTemplate(d, counts) {
			return false
		}
	}
	return owned
}

// Persisted globals have assignments instead of browser templates. Rebuild
// the domains so both formats pass the same predicate and conjunction checks.
func validGlobalWitness(w *StateWitness, nKeys int, counts map[string]int) bool {
	if len(w.All) == 0 || len(w.All) > 4096 || len(w.Contexts) != 0 ||
		slices.ContainsFunc(w.At, func(at string) bool { return clean(at, 200) == "" }) {
		return false
	}
	r := StateRecord{StateWitness: *w, Matched: 1}
	for i, a := range w.All {
		if i > 0 && w.All[i-1].ID >= a.ID {
			return false
		}
		d := StateTemplate{ID: a.ID, Anchor: "self", Value: a.Value, Values: []string{"off", "on"}}
		switch {
		case a.ID == "self.keyboard-focus":
			d.Kind = "keyboard-focus"
		case strings.HasPrefix(a.ID, "self.pseudo."):
			d.Kind = "pseudo"
		case strings.HasPrefix(a.ID, "self.attr."):
			d.Kind = "attr-present"
			d.Values = []string{"absent", "present"}
			if a.Value != "absent" && a.Value != "present" {
				d.Kind = "attr-value"
				d.Values[1] = a.Value
				d.AttrValue = true
				if !strings.HasPrefix(a.Value, "=") {
					d.OperatorValue = a.Value
				}
			}
		case strings.HasPrefix(a.ID, "media."):
			d.Kind, d.Anchor, d.Values = "media", "media", mediaDomains[a.ID]
			if a.ID == "media.width" {
				d.Values = []string{a.Value}
			}
		case strings.HasPrefix(a.ID, "container."):
			d.Kind = "container"
			nameAndQuery := strings.TrimPrefix(a.ID, "container.")
			// A CSS name can contain escaped dots. The query begins at the
			// separator preceding its first feature, not at the first name dot.
			end := strings.IndexByte(nameAndQuery, '(')
			if end < 1 {
				return false
			}
			sep := strings.LastIndexByte(nameAndQuery[:end], '.')
			if sep < 1 {
				return false
			}
			d.Anchor = nameAndQuery[:sep]
		default:
			return false
		}
		r.Templates = append(r.Templates, d)
	}
	if !validRecord(&r, 1, nKeys, counts) {
		return false
	}
	terms, problem := normalizeConditions(r.Templates)
	if problem != "" || !slices.EqualFunc(terms, w.All, func(t StateTemplate, a StateAssignment) bool { return t.ID == a.ID && t.Value == a.Value }) {
		return false
	}
	w.AtHash, w.AtTruncated, w.Media, w.Confidence = r.AtHash, r.AtTruncated, r.Media, ""
	return true
}

// ParseStatesPage isolates bad dimensions so one malformed entry cannot
// discard other variants. Family and value budgets apply after aggregation.
func ParseStatesPage(raw []byte) (*StatesPage, error) {
	return parseStatesPage(raw, false)
}

// ParseBrowserStatesPage derives anchors, dimensions and witnesses solely
// from observations and validated records. Legacy pages can still use Dims.
func ParseBrowserStatesPage(raw []byte) (*StatesPage, error) {
	return parseStatesPage(raw, true)
}

func parseStatesPage(raw []byte, live bool) (*StatesPage, error) {
	if len(raw) > MaxStatesBytes {
		return nil, fmt.Errorf("CSS state reading exceeds %d bytes", MaxStatesBytes)
	}
	var p StatesPage
	var wire struct {
		*StatesPage
		GlobalWitnesses []json.RawMessage `json:"globalWitnesses"`
		Global          []json.RawMessage `json:"global"`
		Variants        []struct {
			VariantStates
			Dims    json.RawMessage   `json:"dims"`
			Records []json.RawMessage `json:"records"`
		} `json:"variants"`
	}
	wire.StatesPage = &p
	if err := json.Unmarshal(raw, &wire); err != nil {
		return nil, err
	}
	if p.Oversize < 0 {
		return nil, fmt.Errorf("negative CSS state oversize")
	}
	if wire.StatesPage == nil || wire.Variants == nil && p.Oversize == 0 && clean(p.Failure, 200) == "" {
		return nil, fmt.Errorf("missing CSS state variants")
	}
	p.Version = StatesVersion
	counts := map[string]int{}
	for _, k := range strings.Fields(`rules notIndexed unresolved structural structuralCut unmatched unmatchedScopedGlobal unmatchedStatic unmatchedStaticCut unread unresolvable shadowScoped shadowLocal
 ruleKeysCut viaTextCut examplesCut anchorsCut dimsCut valuesCut valueKeysCut emptyDims sourcesCut textCut
 candidatesCut globalCandidatesCut unmatchedShadowType global pseudoElements atRules overlong variantsCut globalCut unresolvableCut pseudoElementsCut
 shadowLocalCut shadowScopedCut atRulesCut unresolvedCut unresolvedExamples candidateErrors rejectedDims rejectedVariants
 headerDiscoveryCut compoundTermsCut observationEntriesCut nestingCut globalWitnessesCut witnessesDedup witnessesCut classCountsCut attrCountsCut depthCut sheetsCut atRulesSkipped atRulesSkippedCut media.unparsed media.unparsedCut unreadCut
 static mediaSkipped unsatisfiable unsatisfiableCut disabledSheets sheetLookupCut atCut unsupported unsupportedCut`) {
		counts[k] = max(0, min(p.Counts[k], 1<<30))
	}
	// Records address this table by position. Filtering would retarget them.
	for _, key := range p.RuleKeys {
		if !ValidStateRuleKey(key) {
			return nil, fmt.Errorf("invalid CSS rule key")
		}
	}
	p.RuleKeys = stateLimit(p.RuleKeys, MaxStateRules, "ruleKeys", counts)
	counts["notIndexed"] += max(0, counts["rules"]-MaxStateRules)
	counts["rules"] = max(len(p.RuleKeys), min(counts["rules"], MaxStateRules))
	p.Counts = counts
	refs := p.Sheets.Refs
	p.Sheets.Refs = nil
	refBytes := 0
	p.Sheets.RefsCut = max(0, min(p.Sheets.RefsCut, 1<<30))
	for _, ref := range refs {
		p.Sheets.AppendRef(ref, &refBytes, MaxSheetRefs)
	}
	counts["sheetsCut"] += max(0, p.Sheets.Read-MaxStateRules)
	p.Sheets.Read = max(0, min(p.Sheets.Read, MaxStateRules))
	p.Sheets.Unread = sheetStrings(p.Sheets.Unread, "unread", counts)
	p.Sheets.ViaText = sheetStrings(p.Sheets.ViaText, "viaText", counts)
	p.Structural = stateStrings(p.Structural, 200, "structural", counts)
	p.UnmatchedStatic = stateStrings(p.UnmatchedStatic, 200, "unmatchedStatic", counts)
	p.Unresolvable = stateStrings(p.Unresolvable, 200, "unresolvable", counts)
	p.Failure = stateText(p.Failure, counts)
	if p.Oversize > 0 {
		p.Failure = fmt.Sprintf("oversize (%d bytes)", p.Oversize)
	}
	p.Unsupported = stateStrings(p.Unsupported, 200, "unsupported", counts)
	p.Unresolved = stateStrings(p.Unresolved, 200, "unresolved", counts)
	p.MediaUnparsed = stateStrings(p.MediaUnparsed, 200, "media.unparsed", counts)
	p.AtRulesSkipped = stateStrings(p.AtRulesSkipped, 200, "atRulesSkipped", counts)
	p.AtRules = stateStrings(p.AtRules, 200, "atRules", counts)
	p.ShadowLocal = stateStrings(p.ShadowLocal, 200, "shadowLocal", counts)
	p.ShadowScoped = stateStrings(p.ShadowScoped, 200, "shadowScoped", counts)
	p.Unsatisfiable = stateStrings(p.Unsatisfiable, 200, "unsatisfiable", counts)
	seenGlobal := map[string]int{}
	parts := map[string][]string{}
	var globals globalLimits
	for _, raw := range stateLimit(wire.Global, maxCandidates, "globalCandidates", counts) {
		var g struct {
			StateRecord
			Part         string
			SelectorHash string
		}
		if json.Unmarshal(raw, &g) != nil {
			counts["rejectedDims"]++
			continue
		}
		if live || g.Templates != nil {
			if !validRecord(&g.StateRecord, 1, len(p.RuleKeys), counts) || len(g.Templates) == 0 ||
				len(g.Classes) != 0 || g.Shadow != "" || slices.ContainsFunc(g.Templates, func(t StateTemplate) bool {
				return t.Kind == "class" || t.Kind == "context"
			}) {
				counts["rejectedDims"]++
				continue
			}
			terms, problem := normalizeConditions(g.Templates)
			if problem != "" {
				counts[problem]++
				if problem == "unsatisfiable" {
					p.Unsatisfiable = append(p.Unsatisfiable, stateText(g.Selector, counts))
				} else {
					p.Unsupported = append(p.Unsupported, stateText("unsupported: conjunction: "+g.Selector, counts))
				}
				continue
			}
			for _, term := range terms {
				g.All = append(g.All, StateAssignment{term.ID, term.Value})
			}
			if !globals.admit(g.StateWitness, counts) {
				continue
			}
			p.GlobalWitnesses = append(p.GlobalWitnesses, g.StateWitness)
			branch := g.Selector
			if !slices.Contains(parts[branch], g.Part) {
				parts[branch] = append(parts[branch], g.Part)
			}
			if _, seen := seenGlobal[branch]; seen {
				continue
			}
			seenGlobal[branch] = len(p.Global)
		}
		entry := StateSelector{Selector: g.Selector, Part: g.Part}
		if len(g.Selector) > 200 {
			entry.SelectorHash = fmt.Sprintf("%x", sha256.Sum256([]byte(g.Selector)))
		} else if !live && g.Templates == nil && g.SelectorHash != "" {
			if len(g.SelectorHash) != 64 || !atFingerprint.MatchString(g.SelectorHash) {
				counts["rejectedDims"]++
				continue
			}
			entry.SelectorHash = g.SelectorHash
		}
		p.Global = append(p.Global, entry)
	}
	for branch, index := range seenGlobal {
		p.Global[index].Part = strings.Join(parts[branch], ", ")
	}
	if !live && len(wire.GlobalWitnesses) > 0 {
		for _, raw := range stateLimit(wire.GlobalWitnesses, maxWitnesses-len(p.GlobalWitnesses), "globalWitnesses", counts) {
			var w StateWitness
			if json.Unmarshal(raw, &w) != nil || !validGlobalWitness(&w, len(p.RuleKeys), counts) {
				counts["rejectedDims"]++
				continue
			}
			if globals.admit(w, counts) {
				p.GlobalWitnesses = append(p.GlobalWitnesses, w)
			}
		}
	}
	if live {
		// The browser counts unvalidated alternatives. Keep the page's
		// accepted rule occurrences plus any omitted by its reporting cap.
		counts["global"] = len(p.Global) + max(0, counts["global"]-len(wire.Global))
	}
	p.Global = stateLimit(p.Global, 200, "global", counts)
	p.Unsupported = stateLimit(p.Unsupported, 200, "unsupported", counts)
	p.Unsatisfiable = stateLimit(p.Unsatisfiable, 200, "unsatisfiable", counts)
	p.PseudoElements = stateLimit(p.PseudoElements, 200, "pseudoElements", counts)
	for _, list := range [][]StateSelector{p.Global, p.PseudoElements} {
		for i, r := range list {
			list[i].Selector = stateText(r.Selector, counts)
			list[i].Part = stateText(r.Part, counts)
		}
	}
	for key, n := range map[string]int{
		"unread": len(p.Sheets.Unread), "viaText": len(p.Sheets.ViaText), "structural": len(p.Structural),
		"unmatchedStatic": len(p.UnmatchedStatic), "unresolvable": len(p.Unresolvable), "unsupported": len(p.Unsupported),
		"unsatisfiable": len(p.Unsatisfiable), "unresolved": len(p.Unresolved), "media.unparsed": len(p.MediaUnparsed),
		"atRulesSkipped": len(p.AtRulesSkipped), "atRules": len(p.AtRules), "shadowLocal": len(p.ShadowLocal),
		"shadowScoped": len(p.ShadowScoped), "global": len(p.Global), "pseudoElements": len(p.PseudoElements),
	} {
		counts[key] = max(counts[key], n)
	}
	if wire.Variants != nil {
		p.Variants = make([]VariantStates, 0, min(len(wire.Variants), MaxComponents))
	}
	unresolvedExamples, classCuts, attrCuts := 0, 0, 0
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
		required := map[string]bool{}
		for _, raw := range stateLimit(item.Records, 2*maxCandidates, "candidates", counts) {
			var record StateRecord
			if json.Unmarshal(raw, &record) != nil || !validRecord(&record, v.Examples, len(p.RuleKeys), counts) {
				counts["rejectedDims"]++
				continue
			}
			for _, name := range record.Classes {
				required[name] = true
			}
			if record.Prefix > 0 {
				block, _, _ := strings.Cut(record.Classes[0], "--")
				required[block] = true
			}
			for _, template := range record.Templates {
				if template.Kind == "class" {
					required[strings.TrimPrefix(template.ID, "self.class.")] = true
				}
			}
			v.Records = append(v.Records, record)
		}
		before := counts["classCountsCut"]
		validateObservations(v.ClassCounts, v.Examples, 64, required, "classCounts", counts)
		v.ClassCountsCut = max(0, min(v.ClassCountsCut, 1<<30)) + counts["classCountsCut"] - before
		classCuts += v.ClassCountsCut
		before = counts["attrCountsCut"]
		validateObservations(v.AttrCounts, v.Examples, MaxStateRules, nil, "attrCounts", counts)
		v.AttrCountsCut = max(0, min(v.AttrCountsCut, 1<<30)) + counts["attrCountsCut"] - before
		attrCuts += v.AttrCountsCut
		if live {
			v.Anchors, v.Unresolved = nil, false
		} else {
			v.Anchors = stateNames(v.Anchors, "anchors", counts)
			var dims []json.RawMessage
			if len(item.Dims) > 0 {
				if err := json.Unmarshal(item.Dims, &dims); err != nil {
					return nil, err
				}
			}
			for _, r := range stateLimit(dims, MaxStateRules, "dims", counts) {
				if d, ok := parseDim(r, counts); ok {
					v.Dims = append(v.Dims, d)
				}
			}
		}
		p.Variants = append(p.Variants, v)
	}
	counts["classCountsCut"] = max(counts["classCountsCut"], classCuts)
	counts["attrCountsCut"] = max(counts["attrCountsCut"], attrCuts)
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
	if slices.Contains(d.Values, "absent") {
		return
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

func (d *Dimension) clearMergeSets() {
	d.RuleKeys, d.seenRules, d.seenSources, d.seenValues, d.seenPaths = nil, nil, nil, nil, nil
	slices.SortFunc(d.Paths, func(a, b ContextPath) int {
		if a.Combinator != b.Combinator {
			return strings.Compare(a.Combinator, b.Combinator)
		}
		return strings.Compare(a.Path, b.Path)
	})
}

func (index dimIndex) merge(d Dimension) {
	// The store JSON decoder restores numeric rows in the mixed string/number field as float64.
	if row, ok := d.Row.(float64); ok {
		d.Row = int(row)
	}
	dst := index[d.ID]
	if dst == nil {
		merged := d
		merged.Paths = nil
		merged.seenPaths = nil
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
		dst.OwnershipUncertain = d.OwnershipUncertain
	} else if !preferEvidence(*dst, d) {
		dst.OwnershipUncertain = dst.OwnershipUncertain || d.OwnershipUncertain
	}
	for _, path := range d.Paths {
		if dst.seenPaths == nil {
			dst.seenPaths = map[ContextPath]bool{}
		}
		if !dst.seenPaths[path] {
			dst.seenPaths[path] = true
			dst.Paths = append(dst.Paths, path)
		}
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
	dims           dimIndex
	records        []indexedRecord
	evidence       []Dimension
	pending        []pendingWitness
	partialClasses []map[string]int
	partialAttrs   []map[string]int
}

type classOwners struct {
	seen    map[string]map[string]bool
	partial map[string][]map[string]int
}

// Explicit zeroes on truncated pages prove absence. Missing keys cannot.
func (o classOwners) uncertain(name, family string) bool {
	for other, samples := range o.partial {
		if other == family {
			continue
		}
		for _, sample := range samples {
			if _, known := sample[name]; !known {
				return true
			}
		}
	}
	return false
}

// CSS pseudo-class matches, not IDL properties. An indeterminate
// checkbox can have checked=true without matching :checked.
var impliedPseudos = map[string][]string{
	"focus-visible": {"focus", "focus-within"},
	"focus":         {"focus-within"},
	"user-valid":    {"valid"},
	"user-invalid":  {"invalid"},
}

var oppositePseudos = [][2]string{
	{"enabled", "disabled"}, {"valid", "invalid"}, {"user-valid", "user-invalid"},
	{"playing", "paused"}, {"link", "visited"}, {"checked", "indeterminate"},
	{"read-only", "read-write"}, {"required", "optional"}, {"in-range", "out-of-range"},
	{"user-valid", "invalid"}, {"user-invalid", "valid"},
}

// Normalize before adding any evidence. Attribute promotion uses the same
// tagged domain for every variant. Focus folding can then only rename an ID
// when its target is absent from this conjunction.
func normalizeConditions(in []StateTemplate) ([]StateTemplate, string) {
	groups := map[string][]StateTemplate{}
	paths := map[string]ContextPath{}
	for _, t := range in {
		if t.Context != nil {
			if prior, ok := paths[t.Anchor]; ok && prior != *t.Context {
				return nil, "unsupported"
			}
			paths[t.Anchor] = *t.Context
		}
		if t.Kind == "attr-present" || t.Kind == "attr-value" || t.Kind == "context" && strings.HasPrefix(t.ID, t.Anchor+".attr.") {
			// Older page records used flags until a family supplied equality.
			switch {
			case t.OperatorValue != "":
				t.Value, t.AttrValue = t.OperatorValue, true
				if t.Kind == "attr-present" {
					t.Kind = "attr-value"
				}
			case t.AttrValue || t.Kind == "attr-value":
				if !strings.HasPrefix(t.Value, "=") {
					t.Value = "=" + t.Value
				}
			case t.Value == "on":
				t.Value = "present"
			case t.Value == "off":
				t.Value = "absent"
			}
			t.Values = []string{"absent", "present"}
			if t.AttrValue || t.Kind == "attr-value" {
				t.Values[1] = t.Value
			}
		}
		groups[t.ID] = append(groups[t.ID], t)
	}
	var out []StateTemplate
	for _, id := range slices.Sorted(maps.Keys(groups)) {
		group := groups[id]
		t := group[0]
		switch {
		case id == "media.width":
			value, problem := widthRange(group)
			if problem != "" {
				return nil, problem
			}
			if len(value) > 200 {
				return nil, "unsupported"
			}
			t.Value, t.Values = value, []string{value}
		case strings.HasPrefix(id, t.Anchor+".attr."):
			// An equality can prove several overlapping operator predicates.
			for _, other := range group {
				if strings.HasPrefix(other.Value, "~=") && strings.ContainsAny(other.Value, " \t\r\n\f") {
					return nil, "unsatisfiable"
				}
				if other.Value == "^=" || other.Value == "$=" || other.Value == "*=" || other.Value == "~=" {
					return nil, "unsatisfiable"
				}
				if t.Value == "present" || strings.HasPrefix(other.Value, "=") {
					t = other
				}
			}
			for _, other := range group {
				if t.Value == other.Value {
					continue
				}
				if t.Value == "absent" || other.Value == "absent" {
					return nil, "unsatisfiable"
				}
				if other.Value == "present" {
					continue
				}
				if !strings.HasPrefix(t.Value, "=") {
					return nil, "unsupported"
				}
				if !attributeMatches(t.Value[1:], other.Value) {
					return nil, "unsatisfiable"
				}
			}
		default:
			for _, other := range group[1:] {
				if t.Value != other.Value {
					return nil, "unsatisfiable"
				}
			}
		}
		out = append(out, t)
	}
	// Exclusivity is local to one element. Neither predicate need be
	// true (e.g. a div is neither enabled nor disabled).
	for _, t := range out {
		prefix := t.Anchor + ".pseudo."
		if t.Value != "on" {
			continue
		}
		name, pseudo := strings.CutPrefix(t.ID, prefix)
		if t.ID == "self.keyboard-focus" {
			name = "focus-visible"
		} else if !pseudo {
			continue
		}
		for _, implied := range impliedPseudos[name] {
			if other := groups[prefix+implied]; len(other) > 0 && other[0].Value == "off" {
				return nil, "unsatisfiable"
			}
		}
		for _, pair := range oppositePseudos {
			if t.ID != prefix+pair[0] {
				continue
			}
			if other := groups[prefix+pair[1]]; len(other) > 0 && other[0].Value == "on" {
				return nil, "unsatisfiable"
			}
		}
	}
	return out, ""
}

func attributeMatches(value, predicate string) bool {
	op, arg, ok := strings.Cut(predicate, "=")
	if !ok {
		return false
	}
	switch op {
	case "":
		return value == arg
	case "^":
		return arg != "" && strings.HasPrefix(value, arg)
	case "$":
		return arg != "" && strings.HasSuffix(value, arg)
	case "*":
		return arg != "" && strings.Contains(value, arg)
	case "~":
		return slices.Contains(strings.FieldsFunc(value, func(r rune) bool { return strings.ContainsRune(" \t\r\n\f", r) }), arg)
	case "|":
		return value == arg || strings.HasPrefix(value, arg+"-")
	}
	return false
}

var widthTest = regexp.MustCompile(`^(?:(min-|max-)?width:([.0-9]+)(px|r?em)?|(?:([.0-9]+)(px|r?em)?([<>]=?|=))?width(?:([<>]=?|=)([.0-9]+)(px|r?em)?)?)$`)

// Intersect both legacy min/max and MQ4 range syntax, including nested
// media and import conditions. Comparing mixed units would require layout.
func widthRange(group []StateTemplate) (string, string) {
	type bound struct {
		value  float64
		strict bool
		set    bool
	}
	var lower, upper bound
	unit := ""
	add := func(op, number, suffix string) bool {
		if number == "" {
			return true
		}
		n, err := strconv.ParseFloat(number, 64)
		if err != nil || suffix == "" && n != 0 {
			return false
		}
		if n != 0 {
			if unit != "" && unit != suffix {
				return false
			}
			unit = suffix
		}
		if (op == "=" || strings.HasPrefix(op, ">")) && (!lower.set || n > lower.value || n == lower.value && op == ">") {
			lower = bound{n, op == ">", true}
		}
		if (op == "=" || strings.HasPrefix(op, "<")) && (!upper.set || n < upper.value || n == upper.value && op == "<") {
			upper = bound{n, op == "<", true}
		}
		return true
	}
	for _, t := range group {
		m := widthTest.FindStringSubmatch(t.Value)
		if m == nil || m[6] != "" && m[7] != "" && (m[6][0] != m[7][0] || m[6] == "=") {
			return "", "unsupported"
		}
		if m[2] != "" {
			if !add(map[string]string{"min-": ">=", "max-": "<=", "": "="}[m[1]], m[2], m[3]) {
				return "", "unsupported"
			}
		} else {
			reverse := strings.NewReplacer("<", ">", ">", "<").Replace(m[6])
			if !add(reverse, m[4], m[5]) || !add(m[7], m[8], m[9]) {
				return "", "unsupported"
			}
		}
	}
	if unit == "" {
		unit = "px"
	}
	length := func(b bound) string { return strconv.FormatFloat(b.value, 'f', -1, 64) + unit }
	if lower.set && upper.set {
		if lower.value > upper.value || lower.value == upper.value && (lower.strict || upper.strict) {
			return "", "unsatisfiable"
		}
		if lower.value == upper.value {
			return "width:" + length(lower), ""
		}
		left, right := "<=", "<="
		if lower.strict {
			left = "<"
		}
		if upper.strict {
			right = "<"
		}
		return length(lower) + left + "width" + right + length(upper), ""
	}
	switch {
	case lower.strict:
		return "width>" + length(lower), ""
	case lower.set:
		return "min-width:" + length(lower), ""
	case upper.strict && upper.value == 0:
		return "", "unsatisfiable"
	case upper.strict:
		return "width<" + length(upper), ""
	case upper.set:
		return "max-width:" + length(upper), ""
	}
	return "", "unsupported"
}

func (v *variantIndex) classify(r indexedRecord, out *StatesSummary, owners classOwners) {
	unknown := func(name string) bool {
		for _, sample := range v.partialClasses {
			if _, known := sample[name]; !known {
				return true
			}
		}
		return false
	}
	// Missing attribute counts cannot prove nonuniform presence. Skip
	// the whole record before committing any other part of its conjunction.
	for _, t := range r.Templates {
		if t.Kind == "attr-present" && t.Value == "present" {
			name := strings.TrimPrefix(t.ID, "self.attr.")
			for _, sample := range v.partialAttrs {
				if _, ok := sample[name]; !ok {
					out.Counts["attrUnknown"]++
					return
				}
			}
		}
	}
	// Uniformity needs every count. Observation of a template class is
	// existential, so one known positive is enough even on a partial crawl.
	if slices.ContainsFunc(r.Classes, unknown) || slices.ContainsFunc(r.Templates, func(t StateTemplate) bool {
		name, class := strings.CutPrefix(t.ID, "self.class.")
		return class && v.ClassCounts[name] == 0 && unknown(name)
	}) {
		out.Counts["classUnknown"]++
		return
	}
	if r.Prefix > 0 && len(r.Classes) == 1 && v.ClassCounts[r.Classes[0]] == 0 {
		block, _, _ := strings.Cut(r.Classes[0], "--")
		if unknown(block) {
			out.Counts["classUnknown"]++
			return
		}
		if _, ok := slices.BinarySearch(v.Anchors, block); !ok {
			out.Counts["prefixNotAnchor"]++
			out.PrefixNotAnchor = append(out.PrefixNotAnchor, stateText(r.Selector, out.Counts))
			return
		}
	}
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
		out.NoAnchor = append(out.NoAnchor, stateText(r.Selector, out.Counts))
		return
	}
	w := r.StateWitness
	w.All = nil
	pending := pendingWitness{witness: w}
	source := strings.Join(append(slices.Clone(w.At), w.Selector), " ")
	templates := slices.Clone(r.Templates)
	for _, name := range r.Classes {
		if name != anchor {
			templates = append(templates, StateTemplate{ID: "self.class." + name, Kind: "class", Anchor: "self", Values: []string{"off", "on"}, Value: "on"})
		}
	}
	templates, problem := normalizeConditions(templates)
	if anchor != "" && slices.ContainsFunc(templates, func(t StateTemplate) bool {
		return t.ID == "self.class."+anchor && t.Value == "off"
	}) {
		problem = "unsatisfiable"
	}
	if problem != "" {
		out.Counts[problem]++
		if problem == "unsatisfiable" {
			out.Unsatisfiable = append(out.Unsatisfiable, stateText(source, out.Counts))
		} else {
			out.Unsupported = append(out.Unsupported, stateText("unsupported: conjunction: "+source, out.Counts))
		}
		return
	}
	contextOnly := anchor == "" && !standalone && r.Shadow == "" && slices.ContainsFunc(templates, func(t StateTemplate) bool {
		return t.Kind == "context"
	})
	// Rank this rule's own anchor before stronger sources of the same
	// dimensions merge. Standalone classes use the row 6 ownership test.
	sourceDim := Dimension{BaseClass: anchor, ContextOnly: contextOnly}
	if standalone {
		sourceDim = Dimension{Row: 6, Kind: "class", ID: "self.class." + r.Classes[0]}
	}
	pending.witness.Confidence = confidence(&sourceDim, v, owners)
	separate := slices.ContainsFunc(templates, func(t StateTemplate) bool { return t.ID == "self.keyboard-focus" })
	for _, t := range templates {
		if t.Kind == "attr-present" && t.OperatorValue == "" && t.Value == "present" && v.AttrCounts[strings.TrimPrefix(t.ID, "self.attr.")] == v.Examples {
			continue
		}
		d := Dimension{
			separateFocus: separate || t.Value != "on",
			ID:            t.ID, Kind: t.Kind, Anchor: t.Anchor, Values: t.Values, AttrValue: t.AttrValue,
			Row: 4, BaseClass: anchor, ContextOnly: contextOnly,
			Rules: 1, RuleKeys: []string{r.key}, ValueRules: map[string]int{},
			SourcesTotal: 1, Sources: []string{stateText(source, out.Counts)}, PseudoElement: w.PseudoElement,
		}
		// An absence test says nothing about arbitrary positive values.
		if t.Value == "absent" && strings.HasPrefix(t.ID, t.Anchor+".attr.") {
			d.Values = []string{"absent"}
		}
		for _, val := range d.Values {
			d.ValueRules[val] = 1
		}
		if standalone {
			d.Row = 6
			d.BaseClass = r.Classes[0]
			d.PrefixOnly = v.ClassCounts[d.BaseClass] == 0
		}
		switch t.Kind {
		case "class":
			name := strings.TrimPrefix(t.ID, "self.class.")
			d.ObservedHere = v.ClassCounts[name] > 0
			if !standalone || name != r.Classes[0] {
				d.Row = 5
			}
		case "context":
			d.Row = "ctx"
			if t.Context != nil {
				d.Paths = []ContextPath{*t.Context}
				if pending.witness.Contexts == nil {
					pending.witness.Contexts = map[string]ContextPath{}
				}
				pending.witness.Contexts[t.ID] = *t.Context
			}
		case "media", "container":
			d.Row = "at"
		case "attr-present", "attr-value":
			d.Row = "attr"
		}
		if t.OperatorValue != "" {
			d.ValueKeys = map[string][]string{t.OperatorValue: {r.key}}
			d.Sources[0] = stateText(source+" [op="+t.OperatorValue[:2]+"]", out.Counts)
		}
		if rank := confidence(&d, v, owners); stateRank[rank] < stateRank[pending.witness.Confidence] {
			pending.witness.Confidence = rank
		}
		v.evidence = append(v.evidence, d)
		pending.conditions = append(pending.conditions, t)
	}
	if len(pending.conditions) == 0 {
		out.Counts["static"]++
		return
	}
	v.pending = append(v.pending, pending)
}

func confidence(d *Dimension, v *variantIndex, owners classOwners) string {
	if d.Row == 6 && d.Kind == "class" {
		name := strings.TrimPrefix(d.ID, "self.class.")
		seen := owners.seen[name]
		if !seen[v.Family] {
			return "low"
		}
		if len(seen) == 1 {
			d.OwnershipUncertain = owners.uncertain(name, v.Family)
			if !d.OwnershipUncertain {
				return "high"
			}
		}
		return "medium"
	}
	if d.ContextOnly || d.PrefixOnly {
		return "low"
	}
	if d.BaseClass != "" && len(owners.seen[d.BaseClass]) <= 1 {
		d.OwnershipUncertain = owners.uncertain(d.BaseClass, v.Family)
	}
	if d.OwnershipUncertain || d.BaseClass == "" || v.Examples < 3 || len(owners.seen[d.BaseClass]) > 1 {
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

// Bound distinct conjunctions after validation, both on a page and
// after remapping rule IDs across routes. The selector list has its own cap.
type globalLimits struct {
	seen     map[string]bool
	branches map[branchKey]int
}
type branchKey struct {
	rule     int
	selector string
}

// Selector-list position and confidence describe the source, not the
// conjunction. All is sorted before this key is built.
func witnessKey(w StateWitness) string {
	key, _ := json.Marshal(StateWitness{Rule: w.Rule, Selector: w.Selector, All: w.All, Contexts: w.Contexts, At: w.At, AtHash: w.AtHash, PseudoElement: w.PseudoElement})
	return string(key)
}

func (g *globalLimits) admit(w StateWitness, counts map[string]int) bool {
	if g.seen == nil {
		g.seen = map[string]bool{}
		g.branches = map[branchKey]int{}
	}
	key := witnessKey(w)
	if g.seen[key] {
		counts["witnessesDedup"]++
		return false
	}
	branch := branchKey{w.Rule, w.Selector}
	if g.branches[branch] >= 64 {
		counts["witnessesCut"]++
		return false
	}
	if len(g.seen) >= maxWitnesses {
		counts["globalWitnessesCut"]++
		return false
	}
	g.seen[key] = true
	g.branches[branch]++
	return true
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
				out.FailedPages = append(out.FailedPages, FailedStatePage{stateText(route, out.Counts), stateText(p.Failure, out.Counts)})
			}
		} else {
			out.MissingPages = append(out.MissingPages, stateText(route, out.Counts))
		}
	}
	s.mu.Unlock()
	if n := len(out.MissingPages); n > 0 {
		out.Counts["pagesMissing"] = n
		out.Cuts = append(out.Cuts, fmt.Sprintf("%d routes without CSS reading", n))
		out.MissingPages = stateLimit(out.MissingPages, 200, "missingPages", out.Counts)
	}

	families := map[string]map[string]*variantIndex{}
	mergeTerms := map[string]int{}
	owners := classOwners{seen: map[string]map[string]bool{}, partial: map[string][]map[string]int{}}
	rules := StateRuleIndex{}
	viaText := map[string]bool{}
	unread, unresolved := map[string]bool{}, map[string]bool{}
	global := map[string]string{}
	unmatchedStatic := map[string]bool{}
	structural := map[string]bool{}
	shadowScoped := map[string]bool{}
	shadowLocal := map[string]bool{}
	atRules := map[string]bool{}
	pseudoElements := map[StateSelector]bool{}
	refBytes := 0
	out.RuleOrder = map[string]int{}
	for _, p := range pages {
		for _, key := range p.RuleKeys {
			if _, seen := out.RuleOrder[key]; !seen {
				out.RuleOrder[key] = len(out.RuleOrder)
			}
		}
		for k, n := range p.Counts {
			if k != "rules" {
				out.Counts[k] += n
			}
		}
		out.Counts["rules"] += rules.Add(p)
		out.Sheets.Read += p.Sheets.Read
		for _, ref := range p.Sheets.Refs {
			out.Sheets.AppendRef(ref, &refBytes, MaxSheetRefs)
		}
		out.Sheets.RefsCut += p.Sheets.RefsCut
		for _, u := range p.Sheets.ViaText {
			viaText[u] = true
		}

		out.Unsatisfiable = append(out.Unsatisfiable, p.Unsatisfiable...)
		out.Unresolved = append(out.Unresolved, p.Unresolved...)
		out.Unsupported = append(out.Unsupported, p.Unsupported...)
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
		// The display sample is independently capped. Include full validated
		// identities and also legacy pages that only supplied the sample.
		addGlobal := func(g StateSelector) {
			key := g.SelectorHash
			if len(key) != 64 {
				key = fmt.Sprintf("%x", sha256.Sum256([]byte(g.Selector)))
			}
			display := g.Selector
			if g.SelectorHash != "" || len(display) > 200 {
				display = clean(display, 184) + "…#" + key[:12]
			}
			global[key] = display
		}
		for _, g := range p.Global {
			addGlobal(g)
		}
		for _, w := range p.GlobalWitnesses {
			addGlobal(StateSelector{Selector: w.Selector})
		}
		for _, u := range p.Unresolvable {
			unresolved[u] = true
		}
		// Older pages reported only a page-wide count of omitted classes.
		legacyCut := p.Counts["classCountsCut"] > 0 && !slices.ContainsFunc(p.Variants, func(v VariantStates) bool { return v.ClassCountsCut > 0 })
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
				if owners.seen[name] == nil {
					owners.seen[name] = map[string]bool{}
				}
				owners.seen[name][v.Family] = true
			}
			idx.UnresolvedExamples += v.UnresolvedExamples
			if v.Examples > 0 && (v.ClassCountsCut > 0 || legacyCut) {
				idx.partialClasses = append(idx.partialClasses, v.ClassCounts)
				owners.partial[v.Family] = append(owners.partial[v.Family], v.ClassCounts)
			}
			for name, n := range v.ClassCounts {
				idx.ClassCounts[name] += n
				if n > 0 {
					observe(name)
				}
			}
			if v.Examples > 0 && v.AttrCountsCut > 0 {
				idx.partialAttrs = append(idx.partialAttrs, v.AttrCounts)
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
				if slices.ContainsFunc(r.Classes, func(name string) bool { return r.Carried[name] > v.ClassCounts[name] }) {
					out.Counts["classUnknown"]++
					continue
				}
				for _, name := range r.Classes {
					if r.Carried[name] > 0 {
						observe(name)
					}
				}
				// Account for the entire conjunction or skip it. All routes
				// still contribute their observations and distinct keys.
				cost := max(1, len(r.Classes)+len(r.Templates))
				if mergeTerms[v.Family]+cost > maxMergeTerms {
					out.Counts["mergeRecordsCut"]++
					continue
				}
				mergeTerms[v.Family] += cost
				idx.records = append(idx.records, indexedRecord{r, p.RuleKeys[r.Rule]})
			}
			for _, d := range v.Dims {
				if d.Kind == "class" && d.ObservedHere {
					observe(strings.TrimPrefix(d.ID, "self.class."))
				}
				if mergeTerms[v.Family] >= maxMergeTerms {
					out.Counts["mergeRecordsCut"]++
					continue
				}
				mergeTerms[v.Family]++
				idx.evidence = append(idx.evidence, d)
			}
		}
	}
	out.RuleKeys = slices.Sorted(maps.Keys(rules))
	var globals globalLimits
	for _, p := range pages {
		for _, w := range p.GlobalWitnesses {
			if w.Rule < 0 || w.Rule >= len(p.RuleKeys) {
				out.Counts["rejectedDims"]++
				continue
			}
			w.Rule, _ = slices.BinarySearch(out.RuleKeys, p.RuleKeys[w.Rule])
			if !globals.admit(w, out.Counts) {
				continue
			}
			out.GlobalWitnesses = append(out.GlobalWitnesses, w)
		}
	}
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
	out.Global = slices.Sorted(maps.Values(global))
	if len(out.Global) > 200 {
		out.Counts["globalCut"] = max(out.Counts["globalCut"], len(out.Global)-200)
		out.Global = out.Global[:200]
	}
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
		delete(families, name) // release temporary evidence before the next family
	}
	if total > 0 {
		out.LowShare = float64(low) / float64(total)
	}
	variants -= out.UnresolvedVariants
	if variants > 0 {
		out.ThinShare = float64(thin) / float64(variants)
	}
	out.PrefixNotAnchor = diagnosticList(out.PrefixNotAnchor, "prefixNotAnchor", out.Counts)
	out.NoAnchor = diagnosticList(out.NoAnchor, "noAnchor", out.Counts)
	out.Unsatisfiable = diagnosticList(out.Unsatisfiable, "unsatisfiable", out.Counts)
	out.Unsupported = diagnosticList(out.Unsupported, "unsupported", out.Counts)
	out.Counts["refsCut"] += out.Sheets.RefsCut
	out.Counts["unresolvedVariants"] = out.UnresolvedVariants
	out.Counts["pagesFailed"] = out.PagesFailed
	for _, failure := range out.FailedPages {
		out.Cuts = append(out.Cuts, failure.Route+" "+failure.Reason)
	}
	incomplete := []string{
		"unread", "unmatchedShadowType", "unmatchedScopedGlobal", "unresolved", "unresolvable", "unresolvedExamples", "unresolvedVariants", "candidateErrors",
		"rejectedDims", "rejectedVariants", "emptyDims", "overlong", "atRulesSkipped", "media.unparsed", "mediaSkipped", "noAnchor", "prefixNotAnchor", "classUnknown", "attrUnknown", "unsupported", "unsatisfiable",
	}
	for _, key := range slices.Sorted(maps.Keys(out.Counts)) {
		// Display samples do not remove any assignment or supporting rule.
		switch key {
		case "globalCut", "atCut", "shadowLocalCut", "shadowScopedCut", "sourcesCut", "mergedSourcesCut", "variantSourcesCut", "textCut",
			"structuralCut", "unmatchedStaticCut", "atRulesCut", "pseudoElementsCut":
			continue
		}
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
			v.classify(r, out, owners)
		}
		v.records = nil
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
		keyboard := slices.ContainsFunc(v.evidence, func(d Dimension) bool { return d.ID == "self.keyboard-focus" })
		for _, d := range v.evidence {
			if keyboard && !d.separateFocus && d.ID == "self.pseudo.focus" {
				d.ID, d.Kind = "self.keyboard-focus", "keyboard-focus"
			}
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
			d.Confidence = confidence(&d, v, owners)
			v.dims.merge(d)
		}
		v.evidence = nil
		for _, d := range v.dims {
			if d.OwnershipUncertain {
				counts["ownershipUncertain"]++
			}
			counts["variantSourcesCut"] += max(0, len(d.seenSources)-5)
			d.Values = slices.Sorted(maps.Keys(d.ValueRules))
			if d.Kind == "class" {
				class := strings.TrimPrefix(d.ID, "self.class.")
				if base := bemBlock(class); base != "" {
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
		if base := bemBlock(strings.TrimPrefix(id, "self.class.")); base != "" && len(siblings[base]) > 1 && d.Kind == "class" {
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
		d.clearMergeSets()
		f.Dims = append(f.Dims, *d)
	}
	for _, fp := range slices.Sorted(maps.Keys(variants)) {
		v := variants[fp]
		for _, id := range ids {
			if d := v.dims[id]; d != nil {
				d.clearMergeSets()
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
		v.finishWitnesses(counts)
		// A retained negative predicate can legitimately be absence-only.
		// Remove a synthetic absence left by pruning the last positive value.
		if len(v.pending) > 0 {
			used := map[string]bool{}
			for _, w := range v.Witnesses {
				for _, a := range w.All {
					used[a.ID] = true
				}
			}
			v.Dims = slices.DeleteFunc(v.Dims, func(d Dimension) bool { return !used[d.ID] && len(d.Values) == 1 && d.Values[0] == "absent" })
		}
		v.pending = nil
		v.ClassCounts, v.AttrCounts = nil, nil
		f.Variants = append(f.Variants, v.VariantStates)
	}
	return f, low, len(dims)
}

// Remap assignments along with their dimensions. Never keep half a
// conjunction when a value or a whole dimension was removed by the caps.
func (v *variantIndex) finishWitnesses(counts map[string]int) {
	valid := map[StateAssignment]bool{}
	for _, d := range v.Dims {
		for _, value := range d.Values {
			valid[StateAssignment{d.ID, value}] = true
		}
	}
	unique := map[string]StateWitness{}
	for _, pending := range v.pending {
		w := pending.witness
		separate := slices.ContainsFunc(pending.conditions, func(t StateTemplate) bool { return t.ID == "self.keyboard-focus" })
		if !separate && v.dims["self.keyboard-focus"] != nil {
			for i, condition := range pending.conditions {
				if condition.ID == "self.pseudo.focus" && condition.Value == "on" {
					pending.conditions[i].ID = "self.keyboard-focus"
				}
			}
		}
		slices.SortFunc(pending.conditions, func(a, b StateTemplate) int {
			if a.ID != b.ID {
				return strings.Compare(a.ID, b.ID)
			}
			return strings.Compare(a.Value, b.Value)
		})
		for _, condition := range pending.conditions {
			w.All = append(w.All, StateAssignment{condition.ID, condition.Value})
		}
		key := witnessKey(w)
		if prev, ok := unique[key]; ok {
			counts["witnessesDedup"]++
			if stateRank[prev.Confidence] > stateRank[w.Confidence] || prev.Confidence == w.Confidence && prev.SelectorIndex <= w.SelectorIndex {
				continue
			}
		}
		unique[key] = w
	}
	branches := map[branchKey]int{}
	for _, key := range slices.Sorted(maps.Keys(unique)) {
		w := unique[key]
		branch := branchKey{w.Rule, w.Selector}
		if len(v.Witnesses) >= maxWitnesses || branches[branch] >= 64 || slices.ContainsFunc(w.All, func(a StateAssignment) bool { return !valid[a] }) {
			counts["witnessesCut"]++
			continue
		}
		branches[branch]++
		v.Witnesses = append(v.Witnesses, w)
	}
}

// ExclusiveSuggestions are hints only. A size and an appearance can coexist,
// and a class already assigned to a project group cannot be reused.
func (f FamilyStates) ExclusiveSuggestions(declared [][]string) []string {
	used := map[string]bool{}
	for _, group := range declared {
		for _, class := range group {
			used[class] = true
		}
	}
	groups := map[string][]string{}
	for _, d := range f.Dims {
		class, ok := strings.CutPrefix(d.ID, "self.class.")
		block := bemBlock(class)
		if !ok || block == "" || used[class] || d.ProbablyExclusive != "naming" || !suggestibleClass.MatchString(class) {
			continue
		}
		switch strings.TrimPrefix(class, block+"--") {
		case "xs", "sm", "md", "lg", "xl", "xxl", "small", "medium", "large":
			block += ":size"
		}
		groups[block] = append(groups[block], class)
	}
	var suggestions []string
	for _, key := range slices.Sorted(maps.Keys(groups)) {
		var group []string
		for _, class := range groups[key] {
			conflict := slices.ContainsFunc(f.Variants, func(v VariantStates) bool {
				return v.ClassCounts[class] > 0 && slices.ContainsFunc(group, func(other string) bool { return v.ClassCounts[other] > 0 })
			})
			if !conflict {
				group = append(group, class)
			}
		}
		if len(group) > 1 {
			suggestions = append(suggestions, `exclusive "`+strings.Join(group, `" "`)+`"`)
		}
	}
	return suggestions
}

var suggestibleClass = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
