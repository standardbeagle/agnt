package crawlmodel

import (
	"strings"
	"testing"
)

type page struct {
	count int
	texts map[string][]string
}

func (page) Path() string { return "/orders/42" }
func (v page) Scope(sel string) int {
	if sel == "#slot" {
		return v.count
	}
	return 0
}
func (v page) Texts(scope, sel string) []string {
	if scope != "#slot" {
		return nil
	}
	return v.texts[sel]
}
func (v page) Visible(scope, sel string) int { return len(v.Texts(scope, sel)) }

func TestIdentify(t *testing.T) {
	ready := State{Beacon: "Ready", Redux: &Adapter{Path: "$.s", Eq: "ready"}, DOM: &Predicate{Route: "/orders/:id", Present: []string{"button"}, Absent: []string{"aside"}, Text: map[string]string{"h1": "^Ready [0-9]+$"}}}
	single := map[string]State{"Ready": ready}
	texts := map[string][]string{"button": {"Go"}, "h1": {"other", "Ready 3"}}
	for _, tc := range []struct {
		name       string
		states     map[string]State
		view       page
		want, note string
	}{
		{"one", single, page{1, texts}, "Ready", "layer redux: no data (C3)"},
		{"none", single, page{1, nil}, "?unmatched", "not visible"},
		{"many", map[string]State{"Ready": ready, "Also": {DOM: &Predicate{Route: "/orders/42"}}}, page{1, texts}, "?ambiguous", "Also"},
		{"missing scope", map[string]State{"Gone": {Absent: true}, "Ready": ready}, page{0, texts}, "Gone", "scope matched 0 elements"},
		{"present scope", map[string]State{"Gone": {Absent: true}}, page{1, texts}, "?unmatched", "no matching state"},
		{"two scopes", single, page{2, texts}, "?ambiguous", "scope matched 2 elements"},
		{"regex", single, page{1, map[string][]string{"button": {"Go"}, "h1": {"Ready"}}}, "?unmatched", "text did not match"},
		{"negative selector", single, page{1, map[string][]string{"button": {"Go"}, "aside": {"x"}}}, "?unmatched", "unexpected visible"},
		{"beacon", map[string]State{"Ready": {Beacon: "Ready"}}, page{1, texts}, "?unmatched", "layer beacon: no data (C3)"},
		{"adapter", map[string]State{"Ready": {XState: &Adapter{Path: "$.s"}}}, page{1, texts}, "?unmatched", "layer xstate: no data (C3)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			b := Bindings{Machines: map[string]Machine{"M": {Instances: map[string]Instance{"i": {Scope: "#slot"}}, States: tc.states}}}
			o := Identify(&b, "M", "i", tc.view)
			if o.State != tc.want || !strings.Contains(strings.Join(o.Evidence, " "), tc.note) || (!strings.HasPrefix(tc.want, "?") && o.Layer != "dom") {
				t.Fatal(o)
			}
		})
	}
}

func TestIdentifyFields(t *testing.T) {
	for _, tc := range []struct {
		kind, text string
		want       any
	}{
		{"int", "0", 0}, {"minutes", "12:05", 725}, {"money-minor", "$1,234.50", 123450}, {"money-minor", "2.1", 210}, {"string", " a ", " a "},
		{"minutes", "1:60", nil}, {"int", "1.5", nil}, {"money-minor", "1.005", nil}, {"money-minor", "free", nil},
	} {
		m := Machine{Instances: map[string]Instance{"i": {Scope: "#slot"}}, States: map[string]State{"Here": {DOM: &Predicate{Route: "/orders/:id"}}}, Fields: map[string]Field{"n": {DOM: &DOMField{Text: "#n", Parse: tc.kind}}}}
		b := Bindings{Machines: map[string]Machine{"M": m}}
		o := Identify(&b, "M", "i", page{1, map[string][]string{"#n": {tc.text, "42"}}})
		got, ok := o.Fields["n"]
		if got != tc.want || ok != (tc.want != nil) || !ok && !strings.Contains(strings.Join(o.Evidence, " "), "$.machines.M.fields.n.dom.parse: bindings issue") {
			t.Errorf("%+v: %+v", tc, o)
		}
	}
}
