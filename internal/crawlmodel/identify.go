package crawlmodel

import (
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/standardbeagle/agnt/internal/coverage"
)

// PageView represents a single document snapshot. An empty scope means the
// document. Texts returns visible matches in document order.
type PageView interface {
	Path() string
	Scope(sel string) int
	Visible(scope, sel string) int
	Texts(scope, sel string) []string
}

type Evidence []string
type Observation struct {
	State    string         `json:"state"`
	Layer    string         `json:"layer,omitempty"`
	Fields   map[string]any `json:"fields,omitempty"`
	Evidence Evidence       `json:"evidence"`
}

func (o *Observation) note(format string, args ...any) {
	o.Evidence = append(o.Evidence, fmt.Sprintf(format, args...))
}

func (o *Observation) unavailable(p, beacon string, redux, xstate *Adapter) {
	for _, layer := range []struct {
		name  string
		bound bool
	}{{"beacon", beacon != ""}, {"redux", redux != nil}, {"xstate", xstate != nil}} {
		if layer.bound {
			o.note("%s: layer %s: no data (C3)", p, layer.name)
		}
	}
}

// Identify falls back per state. Until C3, only the DOM has data. A
// missing scope can establish absence, but never a positive DOM match.
func Identify(b *Bindings, machine, instance string, v PageView) Observation {
	o := Observation{State: "?unmatched", Fields: map[string]any{}}
	p := "$.machines." + machine
	m, ok := b.Machines[machine]
	if !ok {
		o.note("%s: missing machine binding", p)
		return o
	}
	i, ok := m.Instances[instance]
	if !ok && len(m.Instances) > 0 {
		o.note("%s.instances.%s: missing instance binding", p, instance)
		return o
	}
	scope := i.Scope
	found := 1
	if scope != "" {
		found = v.Scope(scope)
		if found != 1 {
			o.note("%s.instances.%s.scope: scope matched %d elements", p, instance, found)
		}
		if found > 1 {
			o.State = "?ambiguous"
			return o
		}
	}
	var matches []string
	for _, name := range slices.Sorted(maps.Keys(m.States)) {
		s := m.States[name]
		q := p + ".states." + name
		o.unavailable(q, s.Beacon, s.Redux, s.XState)
		if s.Absent && scope == "" {
			o.unavailable(q, "", i.Redux, i.XState)
		}
		matched := s.Absent && scope != "" && found == 0
		if !s.Absent && found == 1 && s.DOM != nil {
			reason := s.DOM.mismatch(scope, v)
			matched = reason == ""
			if !matched {
				o.note("%s.dom: %s", q, reason)
			}
		}
		if matched {
			matches = append(matches, name)
			o.note("%s: layer dom: matched", q)
		}
	}
	switch len(matches) {
	case 0:
		o.note("%s: no matching state", p)
	case 1:
		o.State = matches[0]
		o.Layer = "dom"
	default:
		o.State = "?ambiguous"
	}
	if found == 1 {
		for _, name := range slices.Sorted(maps.Keys(m.Fields)) {
			f := m.Fields[name]
			q := p + ".fields." + name
			o.unavailable(q, "", f.Redux, f.XState)
			if f.DOM == nil {
				continue
			}
			texts := v.Texts(scope, f.DOM.Text)
			if len(texts) == 0 {
				o.note("%s.dom.text: no visible match", q)
				continue
			}
			value, ok := parseField(texts[0], f.DOM.Parse)
			if !ok {
				o.note("%s.dom.parse: bindings issue: cannot parse %s", q, f.DOM.Parse)
				continue
			}
			o.Fields[name] = value
		}
	}
	return o
}

// Matches also evaluates refusal predicates against the same snapshot.
func (d Predicate) Matches(scope string, v PageView) bool {
	return (scope == "" || v.Scope(scope) == 1) && d.mismatch(scope, v) == ""
}

func (d Predicate) mismatch(scope string, v PageView) string {
	if d.Route != "" && (v.Path() == "" || v.Path() != d.Route && coverage.Template(v.Path()) != d.Route) {
		return "route does not match " + d.Route
	}
	for _, sel := range d.Present {
		if v.Visible(scope, sel) == 0 {
			return "not visible: " + sel
		}
	}
	for _, sel := range d.Absent {
		if v.Visible(scope, sel) != 0 {
			return "unexpected visible match: " + sel
		}
	}
	for _, sel := range slices.Sorted(maps.Keys(d.Text)) {
		re, err := regexp.Compile(d.Text[sel])
		if err != nil || !slices.ContainsFunc(v.Texts(scope, sel), re.MatchString) {
			return "text did not match: " + sel
		}
	}
	return ""
}

var minutes = regexp.MustCompile(`^(\d+):([0-5]\d)$`)
var money = regexp.MustCompile(`^(-?)[\p{Sc}]?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$`)

// Parse money in decimal digits to avoid floating point rounding. Reject
// ambiguous separators or excess precision instead of guessing a locale.
func parseField(text, kind string) (any, bool) {
	s := strings.TrimSpace(text)
	switch kind {
	case "string":
		return text, true
	case "int":
		n, err := strconv.Atoi(s)
		return n, err == nil
	case "minutes":
		m := minutes.FindStringSubmatch(s)
		if m != nil {
			hours, err := strconv.Atoi(m[1])
			mins, _ := strconv.Atoi(m[2])
			if err == nil && hours <= (math.MaxInt-mins)/60 {
				return hours*60 + mins, true
			}
		}
	case "money-minor":
		m := money.FindStringSubmatch(s)
		if m != nil {
			n, err := strconv.Atoi(m[1] + strings.ReplaceAll(m[2], ",", "") + (m[3] + "00")[:2])
			return n, err == nil
		}
	}
	return nil, false
}
