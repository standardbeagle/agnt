package designlib

import (
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
)

// Only for fixtures with simple identifiers. Production keeps IDs and
// values separate because either can contain an equals sign.
func assignmentsEqual(got []StateAssignment, want []string) bool {
	return slices.EqualFunc(got, want, func(a StateAssignment, text string) bool {
		id, value, ok := strings.Cut(text, "=")
		return ok && a.ID == id && a.Value == value
	})
}

func TestParseStatesPageHostile(t *testing.T) {
	for _, bad := range []string{"null", "{", "{}", "[]", `{"variants":"oops"}`, `{"oversize":-1}`, `{"oversize":-1,"variants":[]}`, `{"oversize":0}`, `{"oversize":0,"failure":" "}`} {
		if _, err := ParseStatesPage([]byte(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	long := strings.Repeat("a", 300)
	raw := fmt.Sprintf(`{"counts":{"rules":-1,"foo":9},"global":[{"selector":%q}],"variants":[{"family":"a","fp":"b","examples":1,"dims":[
 null,{},42,{"row":{}},{"id":"x","kind":"bogus","anchor":"self","values":["x"],"row":4,"rules":1},
 {"id":"y","kind":"pseudo","anchor":"self","values":["x"],"row":[],"rules":1},
 {"id":"z","kind":"pseudo","anchor":"self","values":["x"],"row":4,"rules":-1},
 {"id":"self.pseudo.hover","kind":"pseudo","anchor":"self","values":["on","off"],"row":4,"rules":2,
 "confidence":"high","sources":[%q,"b","c","d","e","f"]}]}]}`, long, long)
	p, err := ParseStatesPage([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Variants) != 1 || len(p.Variants[0].Dims) != 1 || len(p.Global[0].Selector) != 200 || p.Counts["rules"] != 0 {
		t.Fatalf("%+v", p)
	}
	d := p.Variants[0].Dims[0]
	if d.ID != "self.pseudo.hover" || len(d.Sources) != 5 || len(d.Sources[0]) != 200 || d.Confidence != "" {
		t.Fatalf("%+v", d)
	}
	good := StateRecord{StateWitness: StateWitness{Selector: ".btn"}, Matched: 1, Classes: []string{"btn"}, Carried: map[string]int{"btn": 1}}
	records := []StateRecord{good}
	for _, mutate := range []func(*StateRecord){
		func(r *StateRecord) { r.Shadow = "made-up" },
		func(r *StateRecord) { r.Shadow = long },
		func(r *StateRecord) { r.Carried = map[string]int{"btn": 1, "extra": 0} },
		func(r *StateRecord) { r.Carried = map[string]int{"btn": 2} },
		func(r *StateRecord) { r.Rule = 2 },
		func(r *StateRecord) { r.Matched = -1 },
		func(r *StateRecord) { r.Prefix = 1 },
	} {
		bad := good
		mutate(&bad)
		records = append(records, bad)
	}
	data, err := json.Marshal(stateRecordPage(1, good.Carried, records...))
	if err != nil {
		t.Fatal(err)
	}
	data = []byte(strings.Replace(string(data), `"records":[`, `"records":[{"shadow":42},`, 1))
	p, err = ParseStatesPage(data)
	if err != nil || p.Counts["rejectedDims"] != len(records) || !reflect.DeepEqual(p.Variants[0].Records, records[:1]) {
		t.Fatalf("hostile records: %+v %v", p, err)
	}

}

func stateStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return st
}
func stateFlag(name string, row int, observed bool) Dimension {
	return Dimension{ID: "self.class." + name, Anchor: "self", Kind: "class", Values: []string{"off", "on"}, Rules: 1, Row: row, ObservedHere: observed, PrefixOnly: row == 6 && !observed}
}
func addStatePage(t *testing.T, s *Store, path string, p StatesPage) {
	t.Helper()
	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	page, err := ParseStatesPage(raw)
	if err != nil {
		t.Fatal(err)
	}
	s.AddWithStates(PageObs{URL: path, V: 1}, time.Now(), page)
}
func TestStates_Merge(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for i, value := range []string{"open", "closed"} {
		d := Dimension{ID: "self.attr.data-state", Kind: "attr-value", Anchor: "self", BaseClass: "btn", Row: "attr", Rules: 2, Values: []string{"absent", value}, Sources: []string{"same", value, "a", "b", "c"}}
		addStatePage(t, st, "/"+value, StatesPage{Sheets: StateSheets{Unread: []string{"sheet"}}, Counts: map[string]int{"rules": 2}, Variants: []VariantStates{{Family: "a", FP: "b", Examples: i + 1, Dims: []Dimension{d}}}})
	}
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	st, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	sum := st.States()
	if sum.Version != StatesVersion || sum.Counts["rules"] != 4 || len(sum.Unread) != 1 || len(sum.Families) != 1 {
		t.Fatalf("%+v", sum)
	}
	f := sum.Families[0]
	d := f.Dims[0]
	if f.ThinVariants != 0 || len(f.Variants) != 1 || f.Variants[0].Examples != 3 || d.Rules != 4 || d.Confidence != "high" || len(d.Sources) != 5 || d.SourcesTotal != 6 || sum.Counts["variantSourcesCut"] != 1 || !slices.Equal(d.Values, []string{"absent", "closed", "open"}) {
		t.Fatalf("%+v", f)
	}
	st.Add(PageObs{V: 1, URL: "/open"}, time.Now())
	if got := st.States().Families[0]; got.ThinVariants != 1 || got.Dims[0].Confidence != "medium" || got.Dims[0].Rules != 2 {
		t.Fatalf("%+v", got)
	}
}
func TestStates_Confidence(t *testing.T) {
	st := stateStore(t)
	shared := stateFlag("x--shared", 6, true)
	ctx := Dimension{ID: "ancestor(.g).pseudo.hover", Kind: "context", Anchor: "ancestor(.g)", ContextOnly: true, Values: []string{"off", "on"}, Rules: 1, Row: "ctx"}
	addStatePage(t, st, "/", StatesPage{Global: []StateSelector{{Selector: "a:hover"}}, Variants: []VariantStates{
		{Family: "a", FP: "a1", Examples: 1, Dims: []Dimension{shared, stateFlag("x--only", 6, true), stateFlag("x--never", 6, false), stateFlag("thin", 5, true)}},
		{Family: "a", FP: "a2", Examples: 3, Dims: []Dimension{ctx, stateFlag("solid", 5, true), stateFlag("x--only", 6, false)}},
		{Family: "b", FP: "b1", Examples: 3, Dims: []Dimension{shared}},
	}})
	sum := st.States()
	got := map[string]string{}
	for _, d := range sum.Families[0].Dims {
		got[d.ID] = d.Confidence
	}
	want := map[string]string{"self.class.x--only": "high", "self.class.x--never": "low", "self.class.x--shared": "medium", "self.class.thin": "medium", "self.class.solid": "medium", ctx.ID: "low"}
	if !reflect.DeepEqual(got, want) || sum.LowShare != 3.0/8 || sum.ThinShare != 1.0/3 {
		t.Fatalf("%v %+v", got, sum)
	}
}

func TestStates_BoundsReported(t *testing.T) {
	st := stateStore(t)
	v := VariantStates{Family: "a", FP: "x", Examples: 3}
	for i := range 40 {
		d := stateFlag(fmt.Sprintf("d%02d", i), 5, true)
		d.Rules = i + 1
		v.Dims = append(v.Dims, d)
	}
	addStatePage(t, st, "/", StatesPage{Counts: map[string]int{"notIndexed": 7}, Variants: []VariantStates{v}})
	sum := st.States()
	f := sum.Families[0]
	if len(f.Dims) != 32 || len(f.Variants[0].Dims) != 32 || len(f.Cut) != 8 || f.Dims[0].ID != "self.class.d08" || sum.Cuts[0] != "7 rules not indexed" {
		t.Fatalf("%+v", sum)
	}
	d := Dimension{Kind: "attr-value", ID: "self.attr.data-x", Row: "attr", Anchor: "self", Rules: 210, ValueRules: map[string]int{}}
	for i := range 20 {
		val := fmt.Sprintf("v%02d", i)
		d.Values = append(d.Values, val)
		d.ValueRules[val] = i + 1
	}
	v.Dims = []Dimension{d}
	addStatePage(t, st, "/", StatesPage{Variants: []VariantStates{v}})
	f = st.States().Families[0]
	if len(f.Dims[0].Values) != 16 || len(f.Cut) != 4 || f.Dims[0].Values[0] != "v04" || !slices.Contains(f.Cut, "self.attr.data-x=v00") {
		t.Fatalf("%+v", f)
	}
}
func TestStates_Exclusive(t *testing.T) {
	cfg, err := config.ParseAgntConfig("design-library {\n exclusive \"a\" \"b\"\n}")
	if err != nil {
		t.Fatal(err)
	}
	st := stateStore(t)
	st.SetExclusive(cfg.DesignLibrary.Exclusive)
	addStatePage(t, st, "/", StatesPage{Variants: []VariantStates{{Family: "a", FP: "v", Examples: 1, Dims: []Dimension{stateFlag("x--md", 6, false), stateFlag("x--sm", 6, false)}}}})
	s := st.States()
	if !reflect.DeepEqual(s.Exclusive, [][]string{{"a", "b"}}) || len(s.Families[0].Dims) != 2 || s.Families[0].Dims[0].ProbablyExclusive != "naming" || s.Families[0].Dims[1].ProbablyExclusive != "naming" {
		t.Fatalf("%+v", s)
	}
}

func TestStates_ReloadEvidence(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for i, kind := range []string{"pseudo", "keyboard-focus"} {
		id := []string{"self.pseudo.focus", "self.keyboard-focus"}[i]
		d := Dimension{ID: id, Kind: kind, Anchor: "self", BaseClass: "btn", Row: 4, Rules: 1, Values: []string{"off", "on"}}
		addStatePage(t, st, []string{"/one", "/two"}[i], StatesPage{Variants: []VariantStates{
			{Family: "a", FP: "v", Examples: 2, Anchors: []string{"btn"}, Dims: []Dimension{d, stateFlag("btn--sm", 6, true)}},
			{Family: "b", FP: "other", Examples: 1, Anchors: []string{"btn"}},
		}})
	}
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	st, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	ds := st.States().Families[0].Dims
	if len(ds) != 2 || ds[0].Confidence != "high" || ds[1].ID != "self.keyboard-focus" || ds[1].Rules != 2 || ds[1].Confidence != "medium" {
		t.Fatalf("%+v", ds)
	}
}

func TestStates_SharedSheetCountedOnce(t *testing.T) {
	st := stateStore(t)
	index := StateRuleIndex{}
	remaining := MaxStateRules
	for i, path := range []string{"/first", "/second"} {
		d := stateFlag("active", 5, true)
		d.RuleKeys = []string{"sheet.1"}
		p := StatesPage{Counts: map[string]int{"rules": 2}, RuleKeys: []string{"sheet.0", "sheet.1"},
			Variants: []VariantStates{{Family: "btn", FP: "a", Examples: 2, Dims: []Dimension{d}}}}
		if i == 1 {
			p.Variants = append(p.Variants, VariantStates{Family: "btn", FP: "b", Examples: 1, Dims: []Dimension{d}})
		}
		remaining -= index.Add(&p)
		addStatePage(t, st, path, p)
	}
	sum := st.States()
	f := sum.Families[0]
	if remaining != MaxStateRules-2 || sum.Counts["rules"] != 2 || f.Dims[0].Rules != 1 || f.Variants[0].Dims[0].Rules != 1 || f.Variants[1].Dims[0].Rules != 1 {
		t.Fatalf("remaining %d, summary %+v", remaining, sum)
	}
}

func TestStates_TruncationsReported(t *testing.T) {
	st := stateStore(t)
	p := StatesPage{Sheets: StateSheets{Read: 2, ViaText: []string{"remote"}, Unread: []string{"missing"}}, AtRules: []string{"@layer ui"}}
	for i := range 82 {
		p.Variants = append(p.Variants, VariantStates{Family: "btn", FP: fmt.Sprint(i), Examples: 3})
	}
	for i := range 203 {
		sel := fmt.Sprintf("a%d:hover", i)
		p.Global = append(p.Global, StateSelector{Selector: sel})
		p.PseudoElements = append(p.PseudoElements, StateSelector{Selector: sel, Part: "before"})
		p.Unresolvable = append(p.Unresolvable, sel)
		p.Structural = append(p.Structural, sel)
		p.UnmatchedStatic = append(p.UnmatchedStatic, sel)
	}
	d := stateFlag("active", 5, true)
	d.Sources = []string{"1", "2", "3", "4", "5", "6", "7"}
	p.Variants[0].Dims = []Dimension{d, stateFlag(strings.Repeat("a", 201), 5, true)}
	addStatePage(t, st, "/", p)
	sum := st.States()
	for k, want := range map[string]int{"variantsCut": 2, "globalCut": 3, "pseudoElementsCut": 3, "unresolvableCut": 3, "structuralCut": 3, "unmatchedStaticCut": 3, "sourcesCut": 2, "overlong": 1} {
		if sum.Counts[k] != want {
			t.Errorf("%s want %d, got %v", k, want, sum.Counts)
		}
	}
	dims := sum.Families[0].Dims
	if len(dims) != 1 || dims[0].SourcesTotal != 7 || len(dims[0].Sources) != 5 || len(sum.PseudoElements) != 200 || len(sum.Global) != 200 || len(sum.Unresolvable) != 200 || len(sum.Structural) != 200 || len(sum.UnmatchedStatic) != 200 || !reflect.DeepEqual(sum.Sheets, p.Sheets) || !slices.Equal(sum.AtRules, p.AtRules) {
		t.Fatalf("dims %+v sheets %+v", dims, sum.Sheets)
	}
}

func TestStates_LowShareBeforeCut(t *testing.T) {
	st := stateStore(t)
	v := VariantStates{Family: "btn", FP: "a", Examples: 3}
	for i := range 32 {
		v.Dims = append(v.Dims, stateFlag(fmt.Sprint(i), 5, true))
	}
	v.Dims = append(v.Dims, stateFlag("btn--x", 6, false))
	addStatePage(t, st, "/", StatesPage{Variants: []VariantStates{v}})
	if sum := st.States(); sum.LowShare != 1.0/33 || sum.Counts["dimsCut"] != 1 {
		t.Fatalf("low share %v, counts %v", sum.LowShare, sum.Counts)
	}
}

func TestStates_WeakEvidenceAndContextAcrossPages(t *testing.T) {
	st := stateStore(t)
	for i, path := range []string{"/a", "/b"} {
		hover := Dimension{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Row: 4, Rules: 1, Values: []string{"off", "on"}, PrefixOnly: i == 0, ContextOnly: i == 1}
		attr := Dimension{ID: "ancestor(.group).attr.data-state", Kind: "context", Anchor: "ancestor(.group)", Row: "ctx", Rules: 1, Values: []string{"off", "on"}}
		if i == 1 {
			attr.AttrValue = true
			attr.Values = []string{"absent", "open"}
		}
		addStatePage(t, st, path, StatesPage{Variants: []VariantStates{{Family: "btn", FP: "v", Examples: 3, Dims: []Dimension{hover, attr}}}})
	}
	dims := st.States().Families[0].Dims
	if len(dims) != 2 || !slices.Equal(dims[0].Values, []string{"absent", "open", "present"}) || dims[1].Confidence != "low" {
		t.Fatalf("%+v", dims)
	}
}

func TestStates_DistinctValueRulesAndDiagnostics(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	for i, path := range []string{"/a", "/b", "/c"} {
		unique := "unique" + path
		d := Dimension{ID: "self.attr.data-state", Kind: "attr-value", Anchor: "self", Row: "attr",
			RuleKeys: []string{unique, "shared"}, Values: []string{"absent", "open", "closed"},
			ValueKeys: map[string][]string{"open": {"shared"}, "closed": {unique}}}
		p := StatesPage{RuleKeys: d.RuleKeys, Counts: map[string]int{"rules": 2, "pseudoElements": 1, "shadowScoped": 1, "shadowLocal": 1, "atRules": 1},
			PseudoElements: []StateSelector{{Selector: ".btn::before", Part: "before"}}, AtRules: []string{"@layer ui"}, ShadowLocal: []string{".x"}, ShadowScoped: []string{":host"},
			Variants: []VariantStates{{Family: "btn", FP: fmt.Sprint(i % 2), Examples: 1, Dims: []Dimension{d}}}}
		addStatePage(t, st, path, p)
	}
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	st, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	sum := st.States()
	f := sum.Families[0]
	if d := f.Dims[0]; d.Rules != 4 || !reflect.DeepEqual(d.ValueRules, map[string]int{"absent": 4, "open": 1, "closed": 3}) || f.Variants[0].Dims[0].ValueRules["open"] != 1 {
		t.Fatalf("%+v", f)
	}
	for k, n := range map[string]int{"pseudoElements": len(sum.PseudoElements), "atRules": len(sum.AtRules), "shadowLocal": len(sum.ShadowLocal), "shadowScoped": len(sum.ShadowScoped)} {
		if n != 1 || sum.Counts[k] != 3 {
			t.Errorf("%s listed %d times, totals %v", k, n, sum.Counts)
		}
	}
}

func TestStates_OperatorPromotionAcrossPages(t *testing.T) {
	for _, reverse := range []bool{false, true} {
		st := stateStore(t)
		for i, path := range []string{"/a", "/b"} {
			d := Dimension{ID: "self.attr.data-x", Kind: "attr-present", Anchor: "self", Row: "attr", RuleKeys: []string{path}, Values: []string{"off", "on"}, ValueKeys: map[string][]string{"^=prefix": {path}}}
			if (i == 0) == reverse {
				d.Kind = "attr-value"
				d.Values = []string{"absent", "blue"}
				d.ValueKeys = nil
			}
			addStatePage(t, st, path, StatesPage{Variants: []VariantStates{{Family: "btn", FP: "v", Examples: 1, Dims: []Dimension{d}}}})
		}
		if d := st.States().Families[0].Dims[0]; !slices.Equal(d.Values, []string{"^=prefix", "absent", "blue"}) || d.ValueRules["^=prefix"] != 1 {
			t.Fatalf("reverse=%t: %+v", reverse, d)
		}
	}
}

func TestStatesSheetRefsBoundedAcrossPages(t *testing.T) {
	st := stateStore(t)
	for _, path := range []string{"/first", "/second"} {
		addStatePage(t, st, path, StatesPage{Variants: []VariantStates{}, Sheets: StateSheets{Refs: make([]SheetRef, 110), RefsCut: 3}})
	}
	sheets := st.States().Sheets
	if len(sheets.Refs) != 200 || sheets.RefsCut != 26 {
		t.Fatalf("got %d refs, %d cut", len(sheets.Refs), sheets.RefsCut)
	}
}

func stateRecordPage(examples int, classes map[string]int, records ...StateRecord) StatesPage {
	return StatesPage{RuleKeys: []string{"sheet.1", "sheet.2"}, Variants: []VariantStates{{
		Family: "button", FP: "one", Examples: examples, ClassCounts: classes, Records: records,
	}}}
}

func TestStates_AnchorAcrossRoutes(t *testing.T) {
	st := stateStore(t)
	both := map[string]int{"btn": 2, "is-loading": 2}
	record := StateRecord{StateWitness: StateWitness{Selector: ".is-loading.btn"}, Classes: []string{"is-loading", "btn"}, Matched: 2, Carried: both}
	addStatePage(t, st, "/a", stateRecordPage(2, both, record))
	addStatePage(t, st, "/b", stateRecordPage(1, map[string]int{"btn": 1}))
	sum := st.States()
	v := sum.Families[0].Variants[0]
	if !sum.Complete || v.Examples != 3 || !slices.Equal(v.Anchors, []string{"btn"}) || len(v.Dims) != 1 || v.Dims[0].ID != "self.class.is-loading" || v.Dims[0].Row != 5 || v.Dims[0].BaseClass != "btn" || len(v.Witnesses) != 1 || !assignmentsEqual(v.Witnesses[0].All, []string{"self.class.is-loading=on"}) {
		t.Fatalf("%+v", sum)
	}
}

func TestStates_ModifierSeenOnOneRouteOnly(t *testing.T) {
	st := stateStore(t)
	classes := map[string]int{"btn": 1, "btn--big": 1, "other": 1}
	standalone := StateRecord{StateWitness: StateWitness{Selector: ".btn--big"}, Classes: []string{"btn--big"}, Matched: 1, Carried: map[string]int{"btn--big": 1}}
	pair := StateRecord{StateWitness: StateWitness{Selector: ".other.btn--big", Rule: 1}, Classes: []string{"other", "btn--big"}, Matched: 1, Carried: map[string]int{"other": 1, "btn--big": 1}}
	addStatePage(t, st, "/first", stateRecordPage(1, classes, standalone, pair))
	if v := st.States().Families[0].Variants[0]; len(v.Dims) != 1 || v.Dims[0].Row != 5 {
		t.Fatalf("uniform BEM class must anchor its standalone rule: %+v", v)
	}
	addStatePage(t, st, "/second", stateRecordPage(1, map[string]int{"btn": 1}))
	sum := st.States()
	ds := sum.Families[0].Dims
	if len(ds) != 1 || ds[0].Row != 6 || !ds[0].ObservedHere || ds[0].Confidence != "high" || sum.Counts["noAnchor"] != 1 || !slices.Equal(sum.NoAnchor, []string{pair.Selector}) {
		t.Fatalf("%+v", sum)
	}
}

func TestStates_ConfidenceOrderIndependent(t *testing.T) {
	classes := map[string]int{"shared": 1, "unique": 1}
	hover := StateTemplate{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Value: "on", Values: []string{"off", "on"}}
	makeRule := func(name string, rule int) StateRecord {
		return StateRecord{StateWitness: StateWitness{Rule: rule, Selector: "." + name + ":hover"}, Matched: 1, Carried: map[string]int{name: 1}, Classes: []string{name}, Templates: []StateTemplate{hover}}
	}
	var want string
	for i := range 4 {
		rules := []StateRecord{makeRule("unique", 0), makeRule("shared", 1)}
		if i&1 != 0 {
			slices.Reverse(rules)
		}
		pages := []StatesPage{stateRecordPage(1, classes, rules...), stateRecordPage(2, map[string]int{"shared": 2, "unique": 2}, rules[0])}
		pages[0].Variants = append(pages[0].Variants, VariantStates{Family: "link", FP: "link", Examples: 1, ClassCounts: map[string]int{"shared": 1}})
		if i&2 != 0 {
			slices.Reverse(pages)
		}
		st := stateStore(t)
		for j, page := range pages {
			addStatePage(t, st, fmt.Sprintf("/route-%d", j), page)
		}
		sum := st.States()
		v := sum.Families[0].Variants[0]
		if len(v.Dims) != 1 || v.Dims[0].Confidence != "high" || v.Dims[0].BaseClass != "unique" || len(v.Witnesses) != 2 {
			t.Fatalf("%+v", sum)
		}
		raw, err := json.Marshal(sum)
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			want = string(raw)
		} else if string(raw) != want {
			t.Fatalf("order %d: %s vs %s", i, raw, want)
		}
	}
}

func TestStates_AttrPromotionKeepsDomain(t *testing.T) {
	st := stateStore(t)
	for i, kind := range []string{"attr-present", "attr-value"} {
		attr := StateTemplate{ID: "self.attr.data-x", Anchor: "self", Kind: kind, Values: []string{"absent", "present"}, Value: "present"}
		if i == 1 {
			attr.Values = []string{"absent", "=open"}
			attr.Value = "=open"
			attr.AttrValue = true
		}
		p := stateRecordPage(1, map[string]int{"btn": 1}, StateRecord{StateWitness: StateWitness{Rule: i, Selector: ".btn[data-x]"}, Matched: 1, Classes: []string{"btn"}, Carried: map[string]int{"btn": 1}, Templates: []StateTemplate{attr}})
		p.Variants[0].FP = kind
		addStatePage(t, st, "/"+kind, p)
	}
	f := st.States().Families[0]
	v := f.Variants[0]
	if len(v.Dims) != 1 || v.Dims[0].Kind != "attr-value" || !slices.Equal(v.Dims[0].Values, []string{"absent", "present"}) || !slices.Equal(f.Dims[0].Values, []string{"=open", "absent", "present"}) || len(v.Witnesses) != 1 || !assignmentsEqual(v.Witnesses[0].All, []string{"self.attr.data-x=present"}) {
		t.Fatalf("%+v", f)
	}
}

func TestStates_ZeroWeightValueNotResurrected(t *testing.T) {
	st := stateStore(t)
	d := Dimension{ID: "self.attr.data-x", Kind: "attr-value", Row: "attr", Anchor: "self", RuleKeys: []string{"key"}, Values: []string{"open", "closed", "absent"}, ValueRules: map[string]int{"open": 0}, ValueKeys: map[string][]string{"closed": {}}}
	addStatePage(t, st, "/", StatesPage{Variants: []VariantStates{{Family: "btn", FP: "x", Examples: 3, Dims: []Dimension{d}}}})
	f := st.States().Families[0]
	for _, got := range []Dimension{f.Dims[0], f.Variants[0].Dims[0]} {
		if !reflect.DeepEqual(got.ValueRules, map[string]int{"absent": 1, "open": 0, "closed": 0}) {
			t.Fatalf("%+v", got)
		}
	}
}

func TestStates_RejectionsCounted(t *testing.T) {
	st := stateStore(t)
	addStatePage(t, st, "/", StatesPage{Variants: []VariantStates{
		{Family: "bad\u200b", FP: "fp"}, {Family: "ok"},
		{Family: "ok", FP: "fp", UnresolvedExamples: 1, Dims: []Dimension{{}, stateFlag(strings.Repeat("a", 201), 4, true)}},
	}, Counts: map[string]int{"unresolvedExamples": 1, "candidateErrors": 2, "witnessesCut": 3, "classCountsCut": 4}})
	sum := st.States()
	for k, n := range map[string]int{"rejectedDims": 2, "rejectedVariants": 2, "unresolvedExamples": 1, "candidateErrors": 2, "witnessesCut": 3, "classCountsCut": 4} {
		if sum.Counts[k] != n {
			t.Errorf("%s=%d, want %d", k, sum.Counts[k], n)
		}
	}
	if sum.Complete || sum.UnresolvedVariants != 1 || !sum.Families[0].Variants[0].Unresolved || sum.Families[0].ThinVariants != 0 {
		t.Fatalf("%+v", sum)
	}
}

func TestStates_FailedPageSurfaced(t *testing.T) {
	st := stateStore(t)
	addStatePage(t, st, "/bad", StatesPage{Failure: "evaluate failed"})
	addStatePage(t, st, "/large", StatesPage{Oversize: 2000000, RuleKeys: []string{"key"}, Counts: map[string]int{"rules": 1}})
	sum := st.States()
	if sum.Complete || sum.PagesFailed != 2 || sum.Counts["rules"] != 1 || len(sum.Cuts) < 2 || !slices.Equal(sum.FailedPages, []FailedStatePage{{"/bad", "evaluate failed"}, {"/large", "oversize (2000000 bytes)"}}) {
		t.Fatalf("%+v", sum)
	}
	addStatePage(t, st, "/bad", StatesPage{Variants: []VariantStates{}})
	addStatePage(t, st, "/large", StatesPage{Variants: []VariantStates{}})
	if sum = st.States(); !sum.Complete || sum.PagesFailed != 0 {
		t.Fatalf("%+v", sum)
	}
}

func TestStates_WitnessLimitsAcrossRoutes(t *testing.T) {
	st := stateStore(t)
	for page := range 2 {
		var records []StateRecord
		for i := range 40 {
			// Ten duplicate conditions are seen on both routes. Distinct import
			// contexts make 70 witnesses for one branch before the merged cap.
			records = append(records, StateRecord{
				StateWitness: StateWitness{Selector: ".btn:hover", At: []string{fmt.Sprintf("@layer x%d", page*30+i)}},
				Matched:      1, Classes: []string{"btn"}, Carried: map[string]int{"btn": 1},
				Templates: []StateTemplate{{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}},
			})
		}
		addStatePage(t, st, fmt.Sprintf("/route-%d", page), stateRecordPage(1, map[string]int{"btn": 1}, records...))
	}
	sum := st.States()
	v := sum.Families[0].Variants[0]
	if sum.Complete || len(v.Witnesses) != 64 || sum.Counts["witnessesDedup"] != 10 || sum.Counts["witnessesCut"] != 6 || v.Dims[0].Rules != 1 {
		t.Fatalf("witnesses=%d counts=%v", len(v.Witnesses), sum.Counts)
	}
}

func TestStates_NormalizeBeforeClassification(t *testing.T) {
	st := stateStore(t)
	classes := map[string]int{"btn": 2}
	flag := func(id, value string) StateTemplate {
		return StateTemplate{ID: id, Anchor: "self", Kind: "pseudo", Values: []string{"off", "on"}, Value: value}
	}
	width := func(value string) StateTemplate {
		return StateTemplate{ID: "media.width", Anchor: "media", Kind: "media", Values: []string{value}, Value: value}
	}
	attr := func(value string) StateTemplate {
		a := StateTemplate{ID: "self.attr.data-x", Anchor: "self", Kind: "attr-value", AttrValue: true, Values: []string{"absent", value}, Value: value}
		if value == "present" {
			a.Kind = "attr-present"
			a.AttrValue = false
		}
		if strings.HasPrefix(value, "^=") || strings.HasPrefix(value, "$=") {
			a.OperatorValue = value
		}
		return a
	}
	rule := func(selector string, terms ...StateTemplate) StateRecord {
		return StateRecord{StateWitness: StateWitness{Selector: selector}, Matched: 2, Classes: []string{"btn"}, Carried: classes, Templates: terms}
	}
	focus := flag("self.pseudo.focus", "on")
	keyboard := flag("self.keyboard-focus", "off")
	keyboard.Kind = "keyboard-focus"
	page := stateRecordPage(2, classes,
		rule(".btn"),
		rule(".btn:focus", focus),
		rule(".btn:not(:focus)", flag("self.pseudo.focus", "off")),
		rule("button.btn:focus", focus),
		rule(".btn:focus", focus),
		rule(".btn:focus:not(:focus-visible)", focus, keyboard),
		rule(".btn:hover:not(:hover)", flag("self.pseudo.hover", "on"), flag("self.pseudo.hover", "off")),
		rule(".btn[data-x][data-x=absent]", attr("present"), attr("=absent")),
		rule(".btn[data-x=present][data-x^=pre]", attr("=present"), attr("^=pre")),
		rule(".btn[data-x=a][data-x=b]", attr("=a"), attr("=b")),
		rule(".btn[data-x^=a][data-x$=b]", attr("^=a"), attr("$=b")),
		rule(".btn.range", width("max-width:1024px"), width("min-width:768px"), width("width>=600px")),
		rule(".btn.impossible", width("width>1024px"), width("width<=1024px")),
	)
	addStatePage(t, st, "/", page)
	sum := st.States()
	v := sum.Families[0].Variants[0]
	want := map[string][]string{
		".btn:focus":                        {"self.keyboard-focus=on"},
		".btn:not(:focus)":                  {"self.pseudo.focus=off"},
		"button.btn:focus":                  {"self.keyboard-focus=on"},
		".btn:focus:not(:focus-visible)":    {"self.keyboard-focus=off", "self.pseudo.focus=on"},
		".btn[data-x][data-x=absent]":       {"self.attr.data-x==absent"},
		".btn[data-x=present][data-x^=pre]": {"self.attr.data-x==present"},
		".btn.range":                        {"media.width=768px<=width<=1024px"},
	}
	for _, w := range v.Witnesses {
		if vals, ok := want[w.Selector]; !ok || !assignmentsEqual(w.All, vals) {
			t.Errorf("unexpected witness %+v", w)
		}
		delete(want, w.Selector)
	}
	if len(want) != 0 || sum.Complete || len(v.Dims) != 4 || sum.Counts["static"] != 1 || sum.Counts["unsatisfiable"] != 3 || len(sum.Unsatisfiable) != 3 || sum.Counts["unsupported"] != 1 || len(sum.Unsupported) != 1 || sum.Counts["witnessesDedup"] != 1 {
		t.Fatalf("missing %v summary %+v", want, sum)
	}
}

func TestStates_ClassUniformityBeyondCap(t *testing.T) {
	for _, unknown := range []bool{false, true} {
		st := stateStore(t)
		counts := map[string]int{"zz": 3}
		for i := range 64 {
			counts[fmt.Sprint(i)] = 3
		}
		page := stateRecordPage(3, counts, StateRecord{StateWitness: StateWitness{Selector: ".zz:hover"}, Matched: 3, Classes: []string{"zz"}, Carried: map[string]int{"zz": 3}, Templates: []StateTemplate{{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}}})
		page.Counts = map[string]int{"classCountsCut": 1}
		addStatePage(t, st, "/one", page)
		if unknown {
			second := stateRecordPage(1, map[string]int{"a": 1})
			second.Counts = map[string]int{"classCountsCut": 1}
			addStatePage(t, st, "/two", second)
		}
		sum := st.States()
		v := sum.Families[0].Variants[0]
		if unknown {
			if len(v.Dims) != 0 || sum.Counts["classUnknown"] != 1 {
				t.Fatalf("%+v", sum)
			}
		} else if len(v.Dims) != 1 || v.Dims[0].BaseClass != "zz" || v.Dims[0].ID != "self.pseudo.hover" {
			t.Fatalf("%+v", sum)
		}
	}
}

func TestStates_RejectInvalidRuleTable(t *testing.T) {
	for _, key := range []string{"", "bad\u200b", strings.Repeat("x", 201)} {
		raw, _ := json.Marshal(StatesPage{RuleKeys: []string{key, "good"}, Variants: []VariantStates{}})
		if _, err := ParseStatesPage(raw); err == nil {
			t.Errorf("accepted key %q", key)
		}
	}
	p, err := ParseStatesPage([]byte(`{"variants":[],"counts":{"sheetLookupCut":7,"disabledSheets":3}}`))
	if err != nil || p.Counts["sheetLookupCut"] != 7 || p.Counts["disabledSheets"] != 3 {
		t.Fatalf("%+v %v", p, err)
	}
}

func TestStates_WidthIntersections(t *testing.T) {
	for _, tc := range []struct{ a, b, value, problem string }{
		{"768px<=width<1024px", "width>=800px", "800px<=width<1024px", ""},
		{"1024px>=width>768px", "width:900px", "width:900px", ""},
		{"max-width:20em", "min-width:20em", "width:20em", ""},
		{"768px<width>1024px", "width>100px", "", "unsupported"},
		{"1024px>=width<=768px", "width>100px", "", "unsupported"},
		{"768px=width<1024px", "width>100px", "", "unsupported"},
		{"width<20em", "min-width:20em", "", "unsatisfiable"},
		{"max-width:20em", "min-width:100px", "", "unsupported"},
	} {
		value, problem := widthRange([]StateTemplate{{Value: tc.a}, {Value: tc.b}})
		if value != tc.value || problem != tc.problem {
			t.Errorf("%+v: %q, %q", tc, value, problem)
		}
	}
}

func TestStates_WitnessIdentityUsesFullSelector(t *testing.T) {
	st := stateStore(t)
	prefix := "." + strings.Repeat("x", 205) + " "
	record := StateRecord{StateWitness: StateWitness{Selector: prefix + ".btn:hover"}, Matched: 1, Templates: []StateTemplate{{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}}}
	other := record
	other.Selector = prefix + "button.btn:hover"
	pseudo := record
	pseudo.PseudoElement = "before"
	addStatePage(t, st, "/", stateRecordPage(1, nil, record, other, pseudo, record))
	sum := st.States()
	v := sum.Families[0].Variants[0]
	if len(v.Witnesses) != 3 || sum.Counts["witnessesDedup"] != 1 || !slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool { return w.Selector == other.Selector }) {
		t.Fatalf("%+v", sum)
	}
}

func TestStates_PseudoContradictions(t *testing.T) {
	flag := func(anchor, name, value string) StateTemplate {
		kind := "pseudo"
		if anchor != "self" {
			kind = "context"
		}
		return StateTemplate{ID: anchor + ".pseudo." + name, Anchor: anchor, Kind: kind, Values: []string{"off", "on"}, Value: value}
	}
	for _, pair := range [][2]string{
		{"enabled", "disabled"}, {"valid", "invalid"}, {"user-valid", "user-invalid"},
		{"playing", "paused"}, {"link", "visited"},
		{"read-only", "read-write"}, {"required", "optional"}, {"in-range", "out-of-range"},
	} {
		t.Run(pair[0], func(t *testing.T) {
			a, b := pair[0], pair[1]
			st := stateStore(t)
			r := StateRecord{StateWitness: StateWitness{Selector: ".btn:" + a + ":" + b}, Matched: 1, Classes: []string{"btn"}, Carried: map[string]int{"btn": 1},
				Templates: []StateTemplate{flag("self", b, "on"), flag("self", a, "on")}}
			addStatePage(t, st, "/", stateRecordPage(1, r.Carried, r))
			s := st.States()
			if s.Counts["unsatisfiable"] != 1 || !slices.Equal(s.Unsatisfiable, []string{r.Selector}) || len(s.Families[0].Dims)+len(s.Families[0].Variants[0].Witnesses) != 0 {
				t.Fatalf("%+v", s)
			}
			for _, tc := range []struct {
				other StateTemplate
				want  string
			}{
				{flag("ancestor(.g)", b, "on"), "unsatisfiable"},
				{flag("ancestor(.g)", b, "off"), ""},
				{flag("self", b, "on"), ""},
			} {
				if _, got := normalizeConditions([]StateTemplate{flag("ancestor(.g)", a, "on"), tc.other}); got != tc.want {
					t.Errorf("%+v got %q", tc, got)
				}
			}
		})
	}
}

func TestStates_ClassOwnershipUnknown(t *testing.T) {
	for _, absent := range []bool{false, true} {
		st := stateStore(t)
		r := StateRecord{StateWitness: StateWitness{Selector: ".sale"}, Matched: 2, Classes: []string{"sale"}, Carried: map[string]int{"sale": 1}}
		p := stateRecordPage(2, r.Carried, r, r)
		other := VariantStates{Family: "link", FP: "x", Examples: 1, ClassCountsCut: 1}
		if absent {
			other.ClassCounts = map[string]int{"sale": 0, "link": 1}
			other.Records = []StateRecord{{StateWitness: StateWitness{Selector: ".link.sale"}, Matched: 1, Classes: []string{"link", "sale"}, Carried: map[string]int{"link": 1}}}
		}
		p.Variants = append(p.Variants, other)
		addStatePage(t, st, "/", p)
		s := st.States()
		d := s.Families[0].Dims[0]
		want, n := "medium", 1
		if absent {
			want, n = "high", 0
		}
		if s.Complete || d.Confidence != want || d.OwnershipUncertain == absent || s.Counts["ownershipUncertain"] != n {
			t.Fatalf("absent %t: %+v", absent, s)
		}
	}
}

func TestStates_PrefixRequiresCrawlAnchor(t *testing.T) {
	st := stateStore(t)
	r := StateRecord{StateWitness: StateWitness{Selector: ".tile--big"}, Matched: 1, Classes: []string{"tile--big"}, Prefix: 1}
	addStatePage(t, st, "/one", stateRecordPage(1, map[string]int{"tile": 1}, r))
	if s := st.States(); len(s.Families[0].Dims) != 1 {
		t.Fatal(s)
	}
	addStatePage(t, st, "/two", stateRecordPage(1, map[string]int{"other": 1}))
	s := st.States()
	if s.Counts["prefixNotAnchor"] != 1 || !slices.Equal(s.PrefixNotAnchor, []string{r.Selector}) || len(s.Families[0].Dims) != 0 {
		t.Fatal(s)
	}
}

func TestStates_CanonicalIDBeforeValue(t *testing.T) {
	st := stateStore(t)
	r := StateRecord{StateWitness: StateWitness{Selector: ".btn.a-b.a"}, Matched: 1, Classes: []string{"btn", "a-b", "a"}, Carried: map[string]int{"btn": 1}}
	addStatePage(t, st, "/", stateRecordPage(1, r.Carried, r))
	w := st.States().Families[0].Variants[0].Witnesses
	if len(w) != 1 || !assignmentsEqual(w[0].All, []string{"self.class.a=on", "self.class.a-b=on"}) {
		t.Fatal(w)
	}
}

func TestStates_DisplayAndEvidenceBounds(t *testing.T) {
	st := stateStore(t)
	var records []StateRecord
	for i := range 7 {
		records = append(records, StateRecord{StateWitness: StateWitness{Selector: fmt.Sprintf(".s%d%s .btn:hover", i, strings.Repeat("x", 201))}, Matched: 1,
			Templates: []StateTemplate{{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}}})
	}
	p := stateRecordPage(1, nil, records...)
	url := "https://test/" + strings.Repeat("a", MaxSheetFieldBytes-13)
	p.Sheets.ViaText = []string{url}
	addStatePage(t, st, "/", p)
	s := st.States()
	if !s.Complete || s.Counts["variantSourcesCut"] != 2 || s.Counts["textCut"] == 0 || !slices.Equal(s.Sheets.ViaText, []string{url}) {
		t.Fatal(s)
	}
	p.Sheets.Unread = []string{url, "not reachable: " + url}
	records[0].At = []string{"@supports " + strings.Repeat("a", 201)}
	addStatePage(t, st, "/", p)
	s = st.States()
	ws := s.Families[0].Variants[0].Witnesses
	if s.Complete || !slices.Equal(s.Sheets.Unread, p.Sheets.Unread) || s.Counts["atCut"] != 1 || s.Counts["rejectedDims"] != 0 || len(ws) != 7 ||
		!slices.ContainsFunc(ws, func(w StateWitness) bool { return len(w.At) == 1 && len(w.At[0]) == 200 }) {
		t.Fatal(s)
	}
}

func TestStates_MergeWorkingSetDropsWholeRecords(t *testing.T) {
	st := stateStore(t)
	// Redundant conditions normalize to one dimension, but every input
	// still costs work. Reuse a single parsed page to exercise the crawl cap.
	hover := StateTemplate{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}
	r := StateRecord{StateWitness: StateWitness{Selector: "button" + strings.Repeat(":hover", 1000)}, Matched: 1, Templates: slices.Repeat([]StateTemplate{hover}, 1000)}
	page := stateRecordPage(1, nil, r)
	for i := range maxMergeTerms / 1000 {
		st.AddWithStates(PageObs{V: 1, URL: fmt.Sprintf("/route-%d", i)}, time.Now(), &page)
	}
	last := stateRecordPage(1, map[string]int{"btn": 1}, StateRecord{StateWitness: StateWitness{Selector: ".btn.active"}, Matched: 1, Carried: map[string]int{"btn": 1}, Classes: []string{"btn", "active"}})
	last.RuleKeys = []string{"new"}
	addStatePage(t, st, "/z", last)
	s := st.States()
	v := s.Families[0].Variants[0]
	if s.Complete || s.Counts["mergeRecordsCut"] != 1 || len(s.RuleKeys) != 3 || len(v.Dims) != 1 || v.Dims[0].ID != hover.ID || v.Examples != 129 {
		t.Fatalf("%+v", s.Counts)
	}
}

func TestStates_AlternativeContextPathsSurviveMerge(t *testing.T) {
	st := stateStore(t)
	id := "ancestor(.outer > .group).pseudo.hover"
	paths := []ContextPath{{"child", ":scope > *"}, {"descendant", ":scope .inner *"}}
	for i, path := range paths {
		d := StateTemplate{ID: id, Kind: "context", Anchor: "ancestor(.outer > .group)", Values: []string{"off", "on"}, Value: "on", Context: &path}
		r := StateRecord{StateWitness: StateWitness{Selector: ".outer > .group:hover " + strings.TrimPrefix(path.Path, ":scope ")}, Matched: 1, Templates: []StateTemplate{d}}
		addStatePage(t, st, fmt.Sprintf("/page-%d", i), stateRecordPage(1, nil, r))
	}
	f := st.States().Families[0]
	v := f.Variants[0]
	if !slices.Equal(f.Dims[0].Paths, paths) || !slices.Equal(v.Dims[0].Paths, paths) || len(v.Witnesses) != 2 {
		t.Fatal(f)
	}
	for _, path := range paths {
		if !slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool { return w.Contexts[id] == path }) {
			t.Fatal(v.Witnesses)
		}
	}
}

func TestStates_MergedSourceSamplingIsComplete(t *testing.T) {
	st := stateStore(t)
	var page StatesPage
	for i := range 2 {
		d := stateFlag("sale", 5, true)
		for j := range 5 {
			d.Sources = append(d.Sources, fmt.Sprintf(".v%d.s%d.sale", i, j))
		}
		page.Variants = append(page.Variants, VariantStates{Family: "btn", FP: fmt.Sprint(i), Examples: 1, Dims: []Dimension{d}})
	}
	addStatePage(t, st, "/", page)
	s := st.States()
	if !s.Complete || s.Counts["mergedSourcesCut"] != 5 || len(s.Families[0].Dims[0].Sources) != 5 {
		t.Fatal(s)
	}
}

func TestStates_BrowserTemplateContract(t *testing.T) {
	flags := []string{"off", "on"}
	hover := StateTemplate{ID: "self.pseudo.hover", Anchor: "self", Kind: "pseudo", Values: flags, Value: "on"}
	attr := StateTemplate{ID: "self.attr.data-x", Anchor: "self", Kind: "attr-value", Values: []string{"absent", "^=a"}, Value: "^=a", OperatorValue: "^=a", AttrValue: true}
	context := StateTemplate{ID: "ancestor(.group).pseudo.hover", Anchor: "ancestor(.group)", Kind: "context", Values: flags, Value: "on", Context: &ContextPath{"child", ":scope > *"}}
	media := StateTemplate{ID: "media.hover", Anchor: "media", Kind: "media", Values: []string{"hover", "none"}, Value: "hover"}
	container := StateTemplate{ID: "container.card.(width >= 400px)", Anchor: "card", Kind: "container", Values: flags, Value: "on"}
	for _, tc := range []struct {
		name    string
		good    StateTemplate
		breakIt func(*StateTemplate)
	}{
		{"anchor", hover, func(d *StateTemplate) { d.Anchor = "host" }},
		{"kind", hover, func(d *StateTemplate) { d.Kind = "class" }},
		{"pseudo name", hover, func(d *StateTemplate) { d.ID = "self.pseudo.unknown" }},
		{"logical focus", hover, func(d *StateTemplate) { d.ID = "self.pseudo.focus-visible" }},
		{"domain", hover, func(d *StateTemplate) { d.Values = []string{"no", "on"} }},
		{"operator on flag", hover, func(d *StateTemplate) { d.OperatorValue = "*=x" }},
		{"operator mismatch", attr, func(d *StateTemplate) { d.OperatorValue = "~=x" }},
		{"operator missing", attr, func(d *StateTemplate) { d.OperatorValue = "" }},
		{"attribute tag", attr, func(d *StateTemplate) { d.AttrValue = false }},
		{"uppercase attribute", attr, func(d *StateTemplate) { d.ID = "self.attr.data-STATE" }},
		{"leading combinator", context, func(d *StateTemplate) { d.Anchor = "ancestor(> .a)"; d.ID = d.Anchor + ".pseudo.hover" }},
		{"context list", context, func(d *StateTemplate) { d.Anchor = "ancestor(.a,.b)"; d.ID = d.Anchor + ".pseudo.hover" }},
		{"path list", context, func(d *StateTemplate) { d.Context = &ContextPath{"child", ":scope > *, body"} }},
		{"broken query", container, func(d *StateTemplate) { d.ID = "container.card.((width > 1px)" }},
		{"stable attribute", attr, func(d *StateTemplate) { d.ID = "self.attr.href" }},
		{"path absent", context, func(d *StateTemplate) { d.Context = nil }},
		{"path relation", context, func(d *StateTemplate) { d.Context = &ContextPath{"descendant", ":scope > *"} }},
		{"context prefix", context, func(d *StateTemplate) { d.ID = "ancestor(.other).pseudo.hover" }},
		{"feature domain", media, func(d *StateTemplate) { d.Values = append(d.Values, "maybe") }},
		{"container anchor", container, func(d *StateTemplate) { d.Anchor = "other" }},
		{"container value", container, func(d *StateTemplate) { d.Value = "off" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bad := tc.good
			tc.breakIt(&bad)
			record := func(d StateTemplate) StateRecord {
				return StateRecord{StateWitness: StateWitness{Selector: ".btn:hover"}, Matched: 1, Templates: []StateTemplate{d}}
			}
			p := stateRecordPage(1, nil, record(tc.good), record(bad))
			p.Variants[0].Dims = []Dimension{stateFlag("forged", 5, true)}
			p.Variants[0].Anchors = []string{"forged"}
			raw, err := json.Marshal(p)
			if err != nil {
				t.Fatal(err)
			}
			got, err := ParseBrowserStatesPage(raw)
			if err != nil {
				t.Fatal(err)
			}
			v := got.Variants[0]
			if got.Counts["rejectedDims"] != 1 || len(v.Dims)+len(v.Anchors) != 0 || !reflect.DeepEqual(v.Records, []StateRecord{record(tc.good)}) {
				t.Fatalf("%+v", got)
			}
		})
	}
}

func TestStates_TokenWhitespaceAndAssignmentIdentity(t *testing.T) {
	st := stateStore(t)
	op := "~=foo bar"
	r := StateRecord{StateWitness: StateWitness{Selector: `.btn[data-tags~="foo bar"]`}, Matched: 1,
		Templates: []StateTemplate{{ID: "self.attr.data-tags", Kind: "attr-value", Anchor: "self", AttrValue: true, Value: op, OperatorValue: op, Values: []string{"absent", op}}}}
	const id = "container.card.(width >= 400px)"
	valid := StateRecord{StateWitness: StateWitness{Selector: `.btn.a\=b`}, Matched: 1, Classes: []string{"btn", "a=b"}, Carried: map[string]int{"btn": 1},
		Templates: []StateTemplate{{ID: id, Kind: "container", Anchor: "card", Value: "on", Values: []string{"off", "on"}}}}
	addStatePage(t, st, "/", stateRecordPage(1, valid.Carried, r, valid))
	sum := st.States()
	ws := sum.Families[0].Variants[0].Witnesses
	if sum.Counts["unsatisfiable"] != 1 || len(ws) != 1 || !slices.Equal(ws[0].All, []StateAssignment{{id, "on"}, {"self.class.a=b", "on"}}) {
		t.Fatal(sum)
	}
}

func TestStates_CrawlWideClassObservations(t *testing.T) {
	st := stateStore(t)
	prefix := StateRecord{StateWitness: StateWitness{Selector: ".tile--big"}, Matched: 1, Classes: []string{"tile--big"}, Prefix: 1}
	flag := func(name, value, selector, shadow string) StateRecord {
		return StateRecord{StateWitness: StateWitness{Selector: selector}, Matched: 1, Shadow: shadow,
			Templates: []StateTemplate{{ID: "self.class." + name, Kind: "class", Anchor: "self", Value: value, Values: []string{"off", "on"}}}}
	}
	addStatePage(t, st, "/one", stateRecordPage(1, map[string]int{"tile": 1, "tile--big": 0, "muted": 0, "dark": 0}, prefix,
		flag("muted", "off", "button:not(.muted)", ""), flag("dark", "on", ":host(.dark)", "host")))
	addStatePage(t, st, "/two", stateRecordPage(1, map[string]int{"tile--big": 1, "muted": 1, "dark": 1}))
	sum := st.States()
	v := sum.Families[0].Variants[0]
	if !sum.Complete || sum.Counts["prefixNotAnchor"] != 0 || len(v.Dims) != 3 {
		t.Fatal(sum)
	}
	for _, d := range v.Dims {
		if !d.ObservedHere || d.PrefixOnly {
			t.Error(d)
		}
	}
}

func TestStates_CompletenessByOwnership(t *testing.T) {
	for _, tc := range []struct {
		name     string
		page     StatesPage
		complete bool
	}{
		{"unknown subject", StatesPage{Unresolvable: []string{":hover"}}, false},
		{"unsupported shadow", StatesPage{ShadowScoped: []string{"slot:hover::slotted(.btn)"}, Unsupported: []string{"unsupported: dynamic slot predicate"}}, false},
		{"unowned", StatesPage{Counts: map[string]int{"static": 1, "shadowLocal": 3, "shadowScoped": 2, "shadowLocalCut": 1}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st := stateStore(t)
			tc.page.Variants = []VariantStates{}
			addStatePage(t, st, "/", tc.page)
			sum := st.States()
			if sum.Complete != tc.complete || len(sum.Unsupported) != len(tc.page.Unsupported) || (len(sum.Cuts) == 0) != tc.complete {
				t.Fatal(sum)
			}
		})
	}
}

func TestStates_ClassTemplateWithPartialObservations(t *testing.T) {
	st := stateStore(t)
	r := StateRecord{StateWitness: StateWitness{Selector: ".btn:not(.muted)"}, Matched: 1, Classes: []string{"btn"}, Carried: map[string]int{"btn": 1},
		Templates: []StateTemplate{{ID: "self.class.muted", Anchor: "self", Kind: "class", Values: []string{"off", "on"}, Value: "off"}}}
	addStatePage(t, st, "/one", stateRecordPage(1, map[string]int{"btn": 1, "muted": 0}, r))
	partial := stateRecordPage(1, map[string]int{"btn": 1})
	partial.Variants[0].ClassCountsCut = 1
	addStatePage(t, st, "/partial", partial)
	s := st.States()
	if s.Counts["classUnknown"] != 1 || len(s.Families[0].Dims) != 0 {
		t.Fatal(s)
	}
	addStatePage(t, st, "/seen", stateRecordPage(1, map[string]int{"btn": 1, "muted": 1}))
	s = st.States()
	if s.Counts["classUnknown"] != 0 || len(s.Families[0].Dims) != 1 || !s.Families[0].Dims[0].ObservedHere {
		t.Fatal(s)
	}
}

func TestStates_LongAtIdentityBeforeDisplayCut(t *testing.T) {
	st := stateStore(t)
	record := func(suffix string) StateRecord {
		return StateRecord{StateWitness: StateWitness{Selector: ".btn:hover", At: []string{"@layer " + strings.Repeat("x", 210) + suffix}}, Matched: 1,
			Templates: []StateTemplate{{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}}}
	}
	addStatePage(t, st, "/", stateRecordPage(1, nil, record("a"), record("b"), record("a")))
	sum := st.States()
	ws := sum.Families[0].Variants[0].Witnesses
	if !sum.Complete || sum.Counts["witnessesDedup"] != 1 || sum.Counts["atCut"] != 3 || len(ws) != 2 ||
		!slices.Equal(ws[0].At, ws[1].At) || ws[0].AtHash == ws[1].AtHash {
		t.Fatal(sum)
	}
}

func TestStates_LiveBoundsReported(t *testing.T) {
	for _, values := range []bool{false, true} {
		p := stateRecordPage(3, map[string]int{"btn": 3})
		p.RuleKeys = nil
		n := 40
		if values {
			n = 20
		}
		for i := range n {
			name := fmt.Sprintf("v%02d", i)
			d := StateTemplate{Anchor: "self", ID: "self.class." + name, Kind: "class", Values: []string{"off", "on"}, Value: "on"}
			if values {
				d = StateTemplate{Anchor: "self", ID: "self.attr.data-x", Kind: "attr-value", AttrValue: true, Values: []string{"absent", "=" + name}, Value: "=" + name}
			}
			for j := 0; j <= i; j++ {
				r := StateRecord{StateWitness: StateWitness{Rule: len(p.RuleKeys), Selector: ".btn" + name}, Matched: 3, Classes: []string{"btn"}, Carried: map[string]int{"btn": 3}, Templates: []StateTemplate{d}}
				p.RuleKeys = append(p.RuleKeys, fmt.Sprintf("%d.%d", i, j))
				p.Variants[0].Records = append(p.Variants[0].Records, r)
			}
		}
		raw, err := json.Marshal(p)
		if err != nil {
			t.Fatal(err)
		}
		page, err := ParseBrowserStatesPage(raw)
		if err != nil {
			t.Fatal(err)
		}
		st := stateStore(t)
		st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
		sum := st.States()
		f := sum.Families[0]
		if sum.Complete || sum.Counts["rejectedDims"] != 0 {
			t.Fatal(sum.Counts)
		}
		if values {
			if len(f.Dims) != 1 || len(f.Dims[0].Values) != 16 || f.Dims[0].Values[0] != "=v05" || sum.Counts["valuesCut"] != 5 || sum.Counts["witnessesCut"] != 15 {
				t.Fatal(f.Dims, sum.Counts)
			}
		} else if len(f.Dims) != 32 || f.Dims[0].ID != "self.class.v08" || sum.Counts["dimsCut"] != 8 || sum.Counts["witnessesCut"] != 36 {
			t.Fatal(f.Cut, sum.Counts)
		}
	}
}

func TestStates_DiagnosticCountsAndCompleteness(t *testing.T) {
	for _, key := range []string{"unresolved", "media.unparsed", "atRulesSkipped", "unsupported", "unresolvable", "unsatisfiable", "mediaSkipped", "shadowScoped", "shadowLocal", "structural", "atRules", "unmatchedStatic", "pseudoElements", "global"} {
		items := `["x"]`
		if key == "global" || key == "pseudoElements" {
			items = `[{"selector":"x"}]`
		}
		raw := fmt.Sprintf(`{"variants":[],"%s":%s}`, key, items)
		if key == "mediaSkipped" {
			raw = `{"variants":[],"counts":{"mediaSkipped":1}}`
		}
		p, err := ParseStatesPage([]byte(raw))
		if err != nil {
			t.Fatal(err)
		}
		st := stateStore(t)
		st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), p)
		sum := st.States()
		complete := slices.Contains([]string{"shadowScoped", "shadowLocal", "structural", "atRules", "unmatchedStatic", "pseudoElements", "global"}, key)
		if p.Counts[key] != 1 || sum.Complete != complete {
			t.Errorf("%s: %v %v", key, p.Counts, sum.Cuts)
		}
	}
}

func TestStates_DiagnosticTextAndRefCleaning(t *testing.T) {
	st := stateStore(t)
	r := StateRecord{StateWitness: StateWitness{Selector: strings.Repeat(".a.b", 1000)}, Classes: []string{"a", "b"}, Carried: map[string]int{"a": 1}, Matched: 1}
	p := stateRecordPage(2, map[string]int{"a": 1, "b": 0}, r)
	p.Sheets.Refs = []SheetRef{{Sheet: "s\u202Ee", Authored: "a\r\nb", Resolved: "u\u2066r"}}
	addStatePage(t, st, "/", p)
	sum := st.States()
	if sum.Complete || !slices.Equal(sum.NoAnchor, []string{r.Selector[:200]}) || sum.Counts["textCut"] != 1 ||
		!slices.Equal(sum.Sheets.Refs, []SheetRef{{Sheet: "se", Authored: "ab", Resolved: "ur"}}) {
		t.Fatal(sum)
	}
}

func TestStates_PersistedGlobalWitnesses(t *testing.T) {
	prefix := "button" + strings.Repeat(":hover", 35)
	raw := fmt.Sprintf(`{"ruleKeys":["b","a"],"variants":[],"global":[
 {"selector":%q,"part":":hover","rule":0,"matched":1,"at":["@layer demo"],"atHash":"a-b","templates":[{"id":"self.pseudo.hover","kind":"pseudo","anchor":"self","values":["off","on"],"value":"on"}]},
 {"selector":%q,"part":":active","rule":1,"matched":1,"templates":[{"id":"self.pseudo.active","kind":"pseudo","anchor":"self","values":["off","on"],"value":"on"}]}]}`, prefix, prefix+":active")
	page, err := ParseBrowserStatesPage([]byte(raw))
	if err != nil || len(page.GlobalWitnesses) != 2 {
		t.Fatalf("%v %+v", err, page)
	}
	saved, err := json.Marshal(page)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := ParseStatesPage(saved)
	if err != nil || !reflect.DeepEqual(restored.GlobalWitnesses, page.GlobalWitnesses) {
		t.Fatalf("round trip: %v %+v", err, restored)
	}
	st := stateStore(t)
	addStatePage(t, st, "/first", *restored)
	addStatePage(t, st, "/second", *restored)
	addStatePage(t, st, "/variant", StatesPage{Variants: []VariantStates{{Family: "f", FP: "v", Examples: 1, Dims: []Dimension{stateFlag("x", 5, true)}}}})
	sum := st.States()
	if !sum.Complete || len(sum.Global) != 2 || sum.Global[0] == sum.Global[1] || sum.LowShare != 2.0/3 || len(sum.GlobalWitnesses) != 2 || sum.GlobalWitnesses[0].Rule != 1 {
		t.Fatal(sum)
	}
	good := page.GlobalWitnesses[0]
	for _, bad := range []StateWitness{
		{Selector: prefix, At: []string{" "}, All: good.All},
		{Selector: prefix, Rule: 2, All: good.All}, {Selector: prefix, All: good.All, At: good.At, AtHash: "invalid"},
		{Selector: prefix, All: []StateAssignment{{"self.pseudo.hover", "bad"}}},
		{Selector: prefix, All: []StateAssignment{{"self.class.x", "on"}}},
		{Selector: prefix, All: append(slices.Clone(good.All), good.All...)},
		{Selector: prefix, All: good.All, Contexts: map[string]ContextPath{"x": {}}},
		{Selector: prefix, All: good.All, PseudoElement: strings.Repeat("x", 201)},
	} {
		page.GlobalWitnesses = []StateWitness{good, bad}
		saved, _ := json.Marshal(page)
		got, err := ParseStatesPage(saved)
		if err != nil || got.Counts["rejectedDims"] != 1 || !reflect.DeepEqual(got.GlobalWitnesses, []StateWitness{good}) {
			t.Fatalf("%v %+v", err, got)
		}
	}
}

func TestStates_PartialPrefixAndResolvedThinShare(t *testing.T) {
	st := stateStore(t)
	r := StateRecord{StateWitness: StateWitness{Selector: ".tile--big"}, Matched: 1, Classes: []string{"tile--big"}, Prefix: 1}
	addStatePage(t, st, "/one", stateRecordPage(1, map[string]int{"tile": 1}, r))
	partial := stateRecordPage(1, map[string]int{"tile--big": 0})
	partial.Variants[0].ClassCountsCut = 1
	partial.Variants = append(partial.Variants, VariantStates{Family: "button", FP: "missing"})
	addStatePage(t, st, "/two", partial)
	s := st.States()
	if s.Counts["classUnknown"] != 1 || s.Counts["prefixNotAnchor"] != 0 || s.ThinShare != 1 || s.UnresolvedVariants != 1 {
		t.Fatal(s)
	}
}

func TestStates_PartialAttributeCannotProveVariation(t *testing.T) {
	st := stateStore(t)
	r := StateRecord{StateWitness: StateWitness{Selector: ".btn[data-x]:hover"}, Matched: 1, Classes: []string{"btn"}, Carried: map[string]int{"btn": 1}, Templates: []StateTemplate{
		{ID: "self.attr.data-x", Kind: "attr-present", Anchor: "self", Value: "present", Values: []string{"absent", "present"}},
		{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Value: "on", Values: []string{"off", "on"}},
	}}
	p := stateRecordPage(1, r.Carried, r)
	p.Variants[0].AttrCounts = map[string]int{"data-x": 1}
	addStatePage(t, st, "/one", p)
	other := stateRecordPage(1, r.Carried)
	other.Variants[0].AttrCountsCut = 1
	addStatePage(t, st, "/two", other)
	s := st.States()
	if s.Complete || s.Counts["attrUnknown"] != 1 || len(s.Families[0].Dims) != 0 {
		t.Fatal(s)
	}
}

func TestStates_R4MissingAndUncertain(t *testing.T) {
	for _, known := range []bool{false, true} {
		st := stateStore(t)
		st.Add(PageObs{V: 1, URL: "/old"}, time.Now())
		if s := st.States(); s.Complete || s.Counts["pagesMissing"] != 1 {
			t.Fatal(s)
		}
		r := StateRecord{StateWitness: StateWitness{Selector: ".btn.big:hover"}, Matched: 3, Classes: []string{"btn", "big"}, Carried: map[string]int{"btn": 3}, Templates: []StateTemplate{{ID: "self.pseudo.hover", Kind: "pseudo", Anchor: "self", Values: []string{"off", "on"}, Value: "on"}}}
		p := stateRecordPage(3, r.Carried, r)
		other := VariantStates{Family: "link", FP: "x", Examples: 1, ClassCountsCut: 1}
		if known {
			other.ClassCounts = map[string]int{"btn": 0}
		}
		p.Variants = append(p.Variants, other)
		addStatePage(t, st, "/", p)
		s := st.States()
		v := s.Families[0].Variants[0]
		want := "medium"
		if known {
			want = "high"
		}
		if s.Complete || s.Counts["pagesMissing"] != 1 || len(v.Dims) != 2 || v.Witnesses[0].Confidence != want {
			t.Fatal(s)
		}
		for _, d := range v.Dims {
			if d.OwnershipUncertain == known || d.Confidence != want {
				t.Fatal(d)
			}
		}
	}
}

func TestStates_R4GlobalMerge(t *testing.T) {
	st := stateStore(t)
	for i, route := range []string{"/a", "/b"} {
		p := StatesPage{RuleKeys: []string{"sheet.1"}, Variants: []VariantStates{}}
		for n := i; n < 64+i; n++ {
			p.GlobalWitnesses = append(p.GlobalWitnesses, StateWitness{Selector: "button", All: []StateAssignment{{"self.attr.data-x", fmt.Sprintf("=%d", n)}}})
		}
		addStatePage(t, st, route, p)
	}
	s := st.States()
	if len(s.GlobalWitnesses) != 64 || s.Counts["witnessesCut"] != 1 || s.Counts["witnessesDedup"] != 63 {
		t.Fatal(s.Counts)
	}
}

func TestStates_R4Validation(t *testing.T) {
	counts := map[string]int{}
	for _, query := range []string{"()", "( )"} {
		if validTemplate(StateTemplate{ID: "container.card." + query, Anchor: "card", Kind: "container", Value: "on", Values: []string{"off", "on"}}, counts) {
			t.Error(query)
		}
	}
	for _, class := range []string{"--big", "btn--"} {
		r := StateRecord{StateWitness: StateWitness{Selector: "." + class}, Matched: 1, Classes: []string{class}, Prefix: 1}
		if validRecord(&r, 1, 1, counts) {
			t.Error(class)
		}
	}
	w := StateWitness{Selector: "button", All: []StateAssignment{{"container.card.wide.(width > 2.5px)", "on"}}}
	if !validGlobalWitness(&w, 1, counts) {
		t.Error(w)
	}
	for _, tc := range []struct {
		n     int
		valid bool
	}{{32768, true}, {32769, false}} {
		if validSelector(strings.Repeat("💡", tc.n)) != tc.valid {
			t.Error(tc)
		}
	}
}

func TestStates_R4PrunedValue(t *testing.T) {
	st := stateStore(t)
	p := stateRecordPage(1, nil)
	p.Variants = nil
	for i := 0; i < 17; i++ {
		value := fmt.Sprintf("=v%02d", i)
		d := StateTemplate{ID: "self.attr.data-x", Kind: "attr-value", Anchor: "self", Value: value, Values: []string{"absent", value}, AttrValue: true}
		r := StateRecord{StateWitness: StateWitness{Selector: "button[data-x" + value + "]"}, Matched: 1, Templates: []StateTemplate{d}}
		p.Variants = append(p.Variants, VariantStates{Family: "button", FP: value[1:], Examples: 1, Records: []StateRecord{r}})
	}
	addStatePage(t, st, "/", p)
	s := st.States()
	v := s.Families[0].Variants[16]
	if s.Counts["valuesCut"] == 0 || len(v.Witnesses) != 0 || len(v.Dims) != 0 {
		t.Fatal(s.Counts, v)
	}
}

func TestStates_GlobalStatisticsBeforeDisplayLimit(t *testing.T) {
	st := stateStore(t)
	p := StatesPage{RuleKeys: []string{"a"}, Variants: []VariantStates{{Family: "f", FP: "v", Examples: 1, Dims: []Dimension{stateFlag("x", 5, true)}}}}
	for i := range 201 {
		sel := fmt.Sprintf("x-%d:hover", i)
		p.Global = append(p.Global, StateSelector{Selector: sel})
		p.GlobalWitnesses = append(p.GlobalWitnesses, StateWitness{Selector: sel, All: []StateAssignment{{"self.pseudo.hover", "on"}}})
	}
	addStatePage(t, st, "/", p)
	s := st.States()
	if !s.Complete || s.LowShare != 201.0/202 || len(s.Global) != 200 || s.Counts["globalCut"] != 1 {
		t.Fatal(s.Cuts, s.LowShare, s.Counts)
	}
}
func TestStates_CutPersistence(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	p := &StatesPage{Version: StatesVersion, Counts: map[string]int{}, Variants: []VariantStates{}}
	for _, k := range strings.Fields("ruleKeysCut viaTextCut examplesCut anchorsCut dimsCut valuesCut valueKeysCut emptyDims sourcesCut textCut candidatesCut globalCandidatesCut unmatchedShadowType") {
		p.Counts[k] = 1
	}
	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseStatesPage(raw)
	if err != nil {
		t.Fatal(err)
	}
	for k, n := range p.Counts {
		if parsed.Counts[k] != n {
			t.Errorf("parser lost %s", k)
		}
	}
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), p)
	if err := st.Save(); err != nil {
		t.Fatal(err)
	}
	reloaded, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	s := reloaded.States()
	if s.Complete || !slices.Equal(st.States().Cuts, s.Cuts) {
		t.Fatal(s.Cuts)
	}
	for k, n := range p.Counts {
		if n != s.Counts[k] {
			t.Error(k, n, s.Counts[k])
		}
	}
}

func TestStates_OwnershipFollowsWinningAnchor(t *testing.T) {
	strong, weak := stateFlag("x", 5, true), stateFlag("x", 5, true)
	strong.Confidence, weak.Confidence, weak.OwnershipUncertain = "high", "medium", true
	for _, ds := range [][]Dimension{{strong, weak}, {weak, strong}} {
		dims := dimIndex{}
		for _, d := range ds {
			dims.merge(d)
		}
		if d := dims[strong.ID]; d.OwnershipUncertain || d.Confidence != "high" {
			t.Fatal(d)
		}
	}
}
