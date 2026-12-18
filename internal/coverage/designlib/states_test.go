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

func TestParseStatesPageHostile(t *testing.T) {
	for _, bad := range []string{"null", "{", "{}", "[]", `{"variants":"oops"}`} {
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
		d := Dimension{ID: "self.attr.data-state", Kind: "attr-value", Anchor: "self", Row: "attr", Rules: 2, Values: []string{"absent", value}, Sources: []string{"same", value, "a", "b", "c"}}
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
	want := map[string]string{"self.class.x--only": "high", "self.class.x--never": "low", "self.class.x--shared": "medium", "self.class.thin": "medium", "self.class.solid": "high", ctx.ID: "low"}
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
	if len(dims) != 2 || !slices.Equal(dims[0].Values, []string{"absent", "open"}) || dims[1].Confidence != "low" {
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
			PseudoElements: []StateSelector{{".btn::before", "before"}}, AtRules: []string{"@layer ui"}, ShadowLocal: []string{".x"}, ShadowScoped: []string{":host"},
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
