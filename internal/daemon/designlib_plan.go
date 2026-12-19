package daemon

import (
	"cmp"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
)

type renderSummary struct {
	states     designlib.StatesSummary
	components []designlib.Component
}

// A bundle always belongs to one example. Touch emulation cannot be
// reversed reliably so those witnesses never share a bundle.
type Bundle struct {
	label            string
	example          designlib.ExampleIdentity
	path             string
	style            designlib.Style
	baseline         string
	states           []renderState
	overBudget       int
	invalidWitnesses int
}

type renderState struct {
	removal       *removalEdit
	prerequisites []prerequisite
	intent        string
	assignment    designlib.Assignment
	changes       []renderChange
	media         []designlib.MediaCondition
	witness       designlib.MatchedRule
	atHash        string
	invalid       bool
	touch         bool
	contradictory bool
}

type renderChange struct {
	Anchor, Kind, Name, Value string
	Operation, Path           string
	MinWidth, MaxWidth        int
	Exclusive                 []string `json:",omitempty"`
}

var mediaFeature = regexp.MustCompile(`^(?:prefers-color-scheme:(?:dark|light)|prefers-reduced-motion:(?:reduce|no-preference)|prefers-contrast:(?:more|less|custom|no-preference)|forced-colors:(?:active|none)|hover:(?:none|hover)|pointer:(?:fine|coarse|none))$`)

func mediaRequirementFor(raw string) designlib.MediaCondition {
	q := strings.Join(strings.Fields(raw), " ")
	m := designlib.MediaCondition{Query: q}
	for _, branch := range strings.Split(strings.ToLower(q), ",") {
		for _, part := range strings.Split(strings.TrimSpace(branch), " and ") {
			if part == "screen" || part == "all" || part == "only screen" || part == "only all" {
				continue
			}
			body, ok := strings.CutPrefix(part, "(")
			body, end := strings.CutSuffix(body, ")")
			if !ok || !end || (!mediaFeature.MatchString(strings.ReplaceAll(body, " ", "")) && renderWidth(body) == 0) {
				m.Unsupported = true
			}
		}
	}
	return m
}

func attributeOperation(tag string) (op, value string) {
	switch tag {
	case "absent", "present":
		return tag, ""
	}
	if strings.HasPrefix(tag, "=") {
		return "=", tag[1:]
	}
	if len(tag) >= 2 && tag[1] == '=' && strings.ContainsAny(tag[:1], "~|^$*") {
		return tag[:2], tag[2:]
	}
	return "", ""
}

// Keep S1's ID and value separate through validation and application.
// Only the graph's canonical evidence key uses escaped id=value strings.
func witnessState(v designlib.VariantStates, w designlib.StateWitness, groups [][]string) (renderState, bool) {
	s := renderState{
		witness: designlib.MatchedRule{Source: w.RulePath, Selector: w.Selector, Index: w.SelectorIndex, At: slices.Clone(w.At), PseudoElement: w.PseudoElement},
		atHash:  w.AtHash,
		invalid: w.AtTruncated || len(w.Selector) > designlib.MaxSelectorLen,
	}
	if w.Confidence != "" && w.Confidence != "high" && w.Confidence != "medium" {
		return s, false
	}
	var pairs []string
	seen := map[string]string{}
	add := func(id, value string, d designlib.Dimension) {
		if old, ok := seen[id]; ok {
			if old != value && id == "media.width" {
				// S1 normally intersects nested widths. Older witnesses can
				// still supply one bound per enclosing media rule.
				both := widthQuery(old) + " and " + widthQuery(value)
				if renderWidth(both) == 0 {
					s.contradictory = true
				}
				seen[id] = both
				for i := range s.changes {
					if s.changes[i].Kind == "media" && s.changes[i].Name == "width" {
						s.changes[i].Value = both
						pairs[i] = designlib.StatePair(id, both)
					}
				}
			} else if old != value {
				s.contradictory = true
			}
			return
		}
		seen[id] = value
		pairs = append(pairs, designlib.StatePair(id, value))
		c := renderChange{Anchor: d.Anchor, Kind: d.Kind, Name: strings.TrimPrefix(id, d.Anchor+"."), Value: value, Path: w.Contexts[id].Path}
		switch d.Kind {
		case "media":
			if c.Name == "hover" && value == "none" || c.Name == "pointer" && value == "coarse" {
				s.touch = true
			}
		case "container":
			c.Name = strings.TrimPrefix(id, "container."+d.Anchor+".")
			c.MinWidth, c.MaxWidth = widthBounds(strings.TrimSpace(strings.TrimPrefix(c.Name, c.Anchor+" ")))
		case "keyboard-focus":
		default:
			c.Kind, c.Name, _ = strings.Cut(c.Name, ".")
			if c.Kind == "class" && c.Anchor == "self" && value == "on" {
				for _, group := range groups {
					if slices.Contains(group, c.Name) {
						c.Exclusive = group
						break
					}
				}
			}
			if c.Kind == "attr" {
				c.Operation, c.Value = attributeOperation(value)
			}
		}
		s.changes = append(s.changes, c)
	}
	for _, pair := range w.All {
		found := false
		for _, d := range v.Dims {
			if d.ID != pair.ID || !slices.Contains(d.Values, pair.Value) {
				continue
			}
			if w.Confidence == "" && d.Confidence != "high" && d.Confidence != "medium" {
				return s, false
			}
			add(pair.ID, pair.Value, d)
			found = true
			break
		}
		if !found {
			s.invalid = true
			return s, true
		}
	}
	// Keep the full query as well as the S1-selected branch. Never
	// let the recognised half of a compound stand in for the whole.
	for i, at := range w.At {
		if q, ok := strings.CutPrefix(at, "@media "); ok {
			m := mediaRequirementFor(q)
			if len(w.Media) > 0 {
				index := len(s.media)
				if index >= len(w.Media) || w.Media[index].Query != m.Query {
					s.invalid = true
				} else {
					// S1 understands boolean features and list expansion.
					// The text parser is only a fallback for older records.
					m = w.Media[index]
				}
			}
			s.witness.At[i] = "@media " + m.Query
			s.media = append(s.media, m)
			if m.Unsupported || len(pairs) == 0 && m.Query != "screen" && m.Query != "all" {
				pairs = append(pairs, designlib.StatePair("media.condition."+m.Query, "on"))
			}
			if len(m.Query) > 200 || designlib.StateText(m.Query, 200) != m.Query {
				s.invalid = true
			}
		}
	}
	if len(w.Media) > 0 && len(w.Media) != len(s.media) {
		s.invalid = true
	}
	if len(pairs) == 0 || len(w.All) == 0 {
		s.invalid = true
		return s, true
	}
	for _, group := range groups {
		n := 0
		for _, name := range group {
			if seen["self.class."+name] == "on" {
				n++
			}
		}
		if n > 1 {
			s.contradictory = true
		}
	}
	if s.touch && (seen["media.hover"] == "hover" || seen["media.pointer"] == "fine") {
		s.contradictory = true
	}
	// Check the chosen branch too. A different alternative in a media
	// list can make the whole condition true without realizing this witness.
	for _, c := range s.changes {
		if c.Kind == "media" {
			body := c.Name + ":" + c.Value
			if c.Name == "width" {
				s.media = append(s.media, mediaRequirementFor(widthQuery(c.Value)))
				continue
			}
			s.media = append(s.media, mediaRequirementFor("("+body+")"))
		}
	}
	s.assignment = designlib.NewAssignment(pairs...)
	return s, true
}

// Synthetic probes have no authored rule. Bind extracted witnesses to
// the summary's remapped S1 rule table before deduplication or admission.
func (s *renderState) bindRule(w designlib.StateWitness, keys []string) {
	if len(keys) > 0 {
		if w.Rule < 0 || w.Rule >= len(keys) || !designlib.ValidStateRuleKey(keys[w.Rule]) {
			s.invalid = true
			return
		}
		s.witness.RuleKey = keys[w.Rule]
	}
	if w.Confidence != "" && !s.witness.ValidSelector() {
		s.invalid = true
	}
}

func sortedVariants(variants []designlib.Variant) []designlib.Variant {
	vs := slices.Clone(variants)
	slices.SortFunc(vs, func(a, b designlib.Variant) int {
		return cmp.Or(strings.Compare(a.FP, b.FP), strings.Compare(a.Example.Route, b.Example.Route), strings.Compare(a.Example.Sel, b.Example.Sel))
	})
	return vs
}

func planS2(summary renderSummary) []Bundle {
	families := slices.Clone(summary.components)
	slices.SortFunc(families, func(a, b designlib.Component) int {
		return cmp.Or(strings.Compare(a.Name, b.Name), strings.Compare(a.Family, b.Family))
	})
	variants := map[[2]string]designlib.VariantStates{}
	for _, f := range summary.states.Families {
		for _, v := range f.Variants {
			variants[[2]string{f.Family, v.FP}] = v
		}
	}
	var plan []Bundle
	total := 0
	for _, f := range families {
		used, skips, invalid := 0, 0, 0
		var lastFP string
		for _, v := range sortedVariants(f.Variants) {
			dims := variants[[2]string{f.Family, v.FP}]
			if dims.Examples < 1 || v.Example.Sel == "" || v.FP == lastFP {
				continue
			}
			lastFP = v.FP
			b := Bundle{example: designlib.ExampleIdentity{Family: f.Family, BaseFP: v.FP, Route: v.Example.Route, Selector: v.Example.Sel, Persona: v.Example.Persona, Fixture: v.Example.Fixture}, path: v.Example.Path, style: v.Style, baseline: v.Baseline}
			var touch []Bundle
			seen := map[string]bool{}
			schedule := func(s renderState) {
				if s.invalid {
					invalid++
					return
				}
				requirements, _ := json.Marshal([]any{s.assignment, s.media, s.witness, s.atHash, s.changes, s.contradictory, s.invalid})
				key := string(requirements)
				if seen[key] {
					return
				}
				seen[key] = true
				if used >= designlib.MaxFamilyEvidence || total >= designlib.MaxEvidence || !s.assignment.FitsEvidence() {
					skips++
					return
				}
				used++
				total++
				if s.touch {
					single := b
					single.states = []renderState{s}
					touch = append(touch, single)
				} else {
					b.states = append(b.states, s)
				}
			}
			schedule(renderState{assignment: designlib.NewAssignment()})
			for _, w := range dims.Witnesses {
				if s, ok := witnessState(dims, w, summary.states.Exclusive); ok {
					s.bindRule(w, summary.states.RuleKeys)
					schedule(s)
				}
			}
			if len(b.states) > 0 {
				plan = append(plan, b)
			}
			plan = append(plan, touch...)
		}
		if skips > 0 || invalid > 0 {
			plan = append(plan, Bundle{example: designlib.ExampleIdentity{Family: f.Family}, overBudget: skips, invalidWitnesses: invalid})
		}
	}
	return plan
}

// Choose an interior CSS pixel where possible. The actual browser query
// (or matched container rule) remains authoritative.
func widthQuery(value string) string {
	parts := strings.Split(value, " and ")
	for i, part := range parts {
		part = strings.TrimSpace(part)
		if !strings.HasPrefix(part, "(") {
			part = "(" + part + ")"
		}
		parts[i] = part
	}
	return strings.Join(parts, " and ")
}

const cssLength = `([0-9]*\.[0-9]+|[0-9]+)(px|em|rem)?`

var widthBound = regexp.MustCompile(`^(?:` + cssLength + `\s*([<>]=?|=)\s*)?(min-|max-)?(?:width|inline-size)(?:\s*([:<>]=?|=)\s*` + cssLength + `)?$`)

func renderWidth(query string) int {
	lo, hi := widthBounds(query)
	return max(lo, min(hi, designViewportW))
}

func widthBounds(query string) (int, int) {
	q := strings.ToLower(strings.Join(strings.Fields(query), " "))
	lo, hi := 1, 10000
	bound := func(op, num, unit string) {
		n := cssNumber(num)
		if unit == "" && n != 0 || math.IsInf(n, 0) {
			hi = 0
			return
		}
		if unit != "px" {
			n *= 16
		}
		n = min(n, 10001)
		switch op {
		case ">":
			lo = max(lo, int(n)+1)
		case ">=":
			lo = max(lo, int(math.Ceil(n)))
		case "<":
			hi = min(hi, int(math.Ceil(n))-1)
		case "<=":
			hi = min(hi, int(n))
		case ":", "=":
			lo = max(lo, int(math.Ceil(n)))
			hi = min(hi, int(n))
		}
	}
	for _, part := range strings.Split(q, " and ") {
		if strings.HasPrefix(part, "(") && strings.HasSuffix(part, ")") {
			part = strings.TrimSpace(part[1 : len(part)-1])
		}
		m := widthBound.FindStringSubmatch(part)
		if m == nil || m[1] == "" && m[6] == "" {
			return 0, 0
		}
		if m[1] != "" {
			bound(strings.NewReplacer("<", ">", ">", "<").Replace(m[3]), m[1], m[2])
		}
		op := m[5]
		if m[4] != "" {
			if m[1] != "" || op != ":" {
				return 0, 0
			}
			if m[4] == "min-" {
				op = ">="
			} else {
				op = "<="
			}
		}
		if m[6] != "" {
			bound(op, m[6], m[7])
		}
	}
	if lo > hi {
		return 0, 0
	}
	return lo, hi
}
