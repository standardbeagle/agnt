//go:build chromee2e

package designlib

import (
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
)

func stateHTML(t *testing.T, body string) s0Page {
	t.Helper()
	return s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, "<!doctype html>"+body)
	}))
}
func stateRead(t *testing.T, p s0Page, texts map[string]string, examples ...[]string) *StatesPage {
	t.Helper()
	var variants []s0Params
	for i, selectors := range examples {
		variants = append(variants, s0Params{"family": "buttons", "fp": fmt.Sprintf("v%d", i), "examples": selectors})
	}
	p.js(StatesJS() + "\ntrue")
	raw := p.js("window.__agnt_cssstates.extract(" + s0JSON(s0Params{"variants": variants, "texts": texts}) + ")")
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	if len(page.Variants) != len(examples) {
		t.Fatalf("variants: %s", raw)
	}
	return classifiedPage(t, page)
}

// Browser pages contain rule records. Exercise the same merge as a crawl
// before checking variant dimensions, retaining page-local diagnostics.
func classifiedPage(t *testing.T, page *StatesPage) *StatesPage {
	t.Helper()
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	sum := st.States()
	if len(page.Variants) > 0 {
		page.Variants = sum.Families[0].Variants
		// Keep the page's CSSOM order for known-rule budget tests.
		for _, v := range page.Variants {
			for i, w := range v.Witnesses {
				v.Witnesses[i].Rule = slices.Index(page.RuleKeys, sum.RuleKeys[w.Rule])
			}
		}
	}
	return page
}

func hasWitness(v VariantStates, all ...string) bool {
	slices.Sort(all)
	return slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool { return assignmentsEqual(w.All, all) })
}
func stateFixture(t *testing.T, css string) *StatesPage {
	t.Helper()
	p := stateHTML(t, "<style>"+css+"</style><button id=b class=btn>OK</button>")
	return stateRead(t, p, nil, []string{"#b"})
}
func stateIDs(t *testing.T, v VariantStates, want ...string) {
	t.Helper()
	var ids []string
	for _, d := range v.Dims {
		ids = append(ids, d.ID)
		if d.Kind == "attr-present" && slices.Equal(d.Values, []string{"absent", "present"}) {
			continue
		}
		if d.Kind != "media" && !d.AttrValue && d.Kind != "attr-value" && !slices.Equal(d.Values, []string{"off", "on"}) {
			t.Errorf("bad flag: %+v", d)
		}
	}
	if !slices.Equal(ids, want) {
		t.Fatalf("%s: got %v, want %v", v.FP, ids, want)
	}
}

func TestStates_ClassifyTable(t *testing.T) {
	p := stateFixture(t, `.btn:active::before{content:"x"}
 :host{display:block}
 a:hover{color:red}
 .btn:hover{color:red}
 .btn.is-loading{color:red}
 .btn--sm{color:red}
 [aria-busy]{color:red}
 .btn:has(.x):disabled{color:red}`)
	v := p.Variants[0]
	stateIDs(t, v, "self.class.btn--sm", "self.class.is-loading", "self.pseudo.active", "self.pseudo.hover")
	if v.Dims[2].PseudoElement != "before" || v.Dims[3].Row != 4 || v.Dims[1].Row != 5 || v.Dims[0].Row != 6 ||
		p.Counts["rules"] != 8 || p.Counts["shadowScoped"] != 1 || p.Counts["structural"] != 1 || p.Counts["global"] != 1 ||
		p.Global[0].Selector != "a:hover" || !slices.Equal(p.Unresolvable, []string{"[aria-busy]"}) {
		t.Fatalf("%+v", p)
	}
}

func TestStates_PerVariantUtilityAnchors(t *testing.T) {
	p := s0Load(t, http.FileServer(http.Dir("testdata/s0/tailwind")), s0HoverFine...)
	page := stateRead(t, p, nil, []string{"#hov"}, []string{"#grpchild"}, []string{"#peerlabel"}, []string{"#ghchild"})
	stateIDs(t, page.Variants[0], "media.hover", "self.keyboard-focus", "self.pseudo.disabled", "self.pseudo.hover")
	stateIDs(t, page.Variants[1], "ancestor(.group).pseudo.hover", "media.hover")
	stateIDs(t, page.Variants[2], "sibling(.peer, general).pseudo.checked")
	stateIDs(t, page.Variants[3])
	for i, anchors := range [][]string{
		{"bg-blue-500", "disabled:opacity-50", "focus-visible:outline-2", "hover:bg-blue-700"},
		{"group-hover:text-red-600", "text-gray-500"},
		{"peer-checked:text-green-600", "text-gray-500"},
		{"group-has-[input:checked]:text-purple-600", "text-gray-500"},
	} {
		v := page.Variants[i]
		if !slices.Equal(v.Anchors, anchors) {
			t.Errorf("%s anchors %v, want %v", v.FP, v.Anchors, anchors)
		}
		for _, d := range v.Dims {
			if d.Confidence != "medium" {
				t.Errorf("%s thin utility confidence %+v", v.FP, d)
			}
		}
	}
	if page.Counts["structural"] == 0 {
		t.Fatal("missing group-has")
	}
}
func TestStates_UniformModifierStillState(t *testing.T) {
	p := stateHTML(t, `<style>.btn.is-loading{opacity:.5}</style><button id=a class="btn is-loading"></button><button id=b class="btn is-loading"></button>`)
	v := stateRead(t, p, nil, []string{"#a", "#b", "#b"}).Variants[0]
	stateIDs(t, v, "self.class.is-loading")
	if v.Examples != 2 || v.Dims[0].BaseClass != "btn" || v.Dims[0].Row != 5 || !v.Dims[0].ObservedHere {
		t.Fatalf("%+v", v)
	}
}
func TestStates_StandaloneModifierPrefixIndex(t *testing.T) {
	p := stateFixture(t, `.btn--primary{color:red}.btn2--sm{color:green}`)
	v := p.Variants[0]
	stateIDs(t, v, "self.class.btn--primary")
	if d := v.Dims[0]; d.Row != 6 || !d.PrefixOnly || d.ObservedHere || d.Confidence != "low" {
		t.Fatalf("%+v", d)
	}
}
func TestStates_AttrValueDimension(t *testing.T) {
	p := stateHTML(t, `<style>.btn[data-state]{color:gray}.btn[data-state=open]{color:red}.btn[data-state=closed]{color:blue}</style><button class=btn data-state=open></button>`)
	v := stateRead(t, p, nil, []string{".btn"}).Variants[0]
	stateIDs(t, v, "self.attr.data-state")
	if d := v.Dims[0]; d.Kind != "attr-value" || d.Rules != 2 || !slices.Equal(d.Values, []string{"=closed", "=open", "absent"}) {
		t.Fatalf("%+v", d)
	}
}
func TestStates_GlobalTypeRule(t *testing.T) {
	p := stateFixture(t, "a:hover{color:blue}")
	stateIDs(t, p.Variants[0])
	if p.Counts["global"] != 1 || p.Counts["unresolvable"] != 0 || !slices.Equal(p.Global, []StateSelector{{Selector: "a:hover", Part: ":hover"}}) {
		t.Fatalf("%+v", p)
	}
}
func TestStates_UnresolvableStateOnly(t *testing.T) {
	p := stateFixture(t, ".is-active{color:red}[aria-busy]{color:red}")
	stateIDs(t, p.Variants[0])
	if p.Counts["unresolvable"] != 2 || !slices.Equal(p.Unresolvable, []string{".is-active", "[aria-busy]"}) {
		t.Fatalf("%+v", p)
	}
}
func TestStates_PseudoElementAndShadow(t *testing.T) {
	p := stateHTML(t, `<style>.btn::before{content:'x'}.btn:hover::after{content:'y'}</style>
 <button class=btn></button><div id=host></div><script>
 const root=document.querySelector('#host').attachShadow({mode:'open'});
 root.innerHTML='<style>:host(.x){color:red}.btn:disabled{color:green}</style>';
 const sheet=new CSSStyleSheet();sheet.replaceSync('::slotted(.btn){color:red}');root.adoptedStyleSheets=[sheet];
 </script>`)
	page := stateRead(t, p, nil, []string{".btn"})
	v := page.Variants[0]
	stateIDs(t, v, "self.pseudo.hover")
	if page.Counts["shadowScoped"] != 2 || !slices.Equal(page.ShadowScoped, []string{":host(.x)", "::slotted(.btn)"}) ||
		page.Counts["shadowLocal"] != 1 || !slices.Equal(page.ShadowLocal, []string{".btn:disabled"}) || page.Counts["unresolvable"] != 0 || page.Sheets.Read != 3 || v.Dims[0].PseudoElement != "after" || page.PseudoElements[0] != (StateSelector{Selector: ".btn::before", Part: "before"}) {
		t.Fatalf("%+v", page)
	}
}
func TestStates_UnreadSheetListed(t *testing.T) {
	const css = ".btn:hover{color:red}"
	href := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, css)
	})) + "/x.css"
	p := stateHTML(t, `<link rel=stylesheet href="`+href+`"><button class=btn></button>`)
	before := stateRead(t, p, nil, []string{".btn"})
	stateIDs(t, before.Variants[0])
	if !slices.Equal(before.Sheets.Unread, []string{href}) || before.Sheets.Read != 0 {
		t.Fatalf("%+v", before)
	}
	imports := stateRead(t, p, map[string]string{href: `@import "lost.css"; @import url(another.css);` + css, strings.TrimSuffix(href, "x.css") + "another.css": ".btn:active{}"}, []string{".btn"})
	stateIDs(t, imports.Variants[0], "self.pseudo.active", "self.pseudo.hover")
	if !slices.Equal(imports.Sheets.Unread, []string{strings.TrimSuffix(href, "x.css") + "lost.css"}) {
		t.Fatalf("%+v", imports)
	}
	after := stateRead(t, p, map[string]string{href: css}, []string{".btn"})
	stateIDs(t, after.Variants[0], "self.pseudo.hover")
	if !slices.Equal(after.Sheets.ViaText, []string{href}) || after.Sheets.Read != 1 || len(after.Sheets.Unread) != 0 {
		t.Fatalf("%+v", after)
	}
}
func TestStates_UnreadInlineSheetListed(t *testing.T) {
	p := stateHTML(t, `<style>.btn{}</style><script>
 document.adoptedStyleSheets = [new CSSStyleSheet()];
 for (const s of [document.styleSheets[0],document.adoptedStyleSheets[0]]) {
   Object.defineProperty(s,'cssRules',{get(){throw new DOMException('unread','SecurityError')}});
 }
 </script>`)
	page := stateRead(t, p, nil)
	if page.Counts["unread"] != 2 || !slices.Equal(page.Sheets.Unread, []string{"inline:style#0", "inline:constructed#1"}) {
		t.Fatalf("%+v", page)
	}
}

func TestStates_NestingResolved(t *testing.T) {
	p := stateHTML(t, `<style>.btn{&:hover{color:red}> .x{color:blue;&:active{color:green}}}</style>
 <div class=btn><span class=x></span></div><span class=x id=other></span>`)
	page := stateRead(t, p, nil, []string{".btn"}, []string{".btn > .x"}, []string{"#other"})
	stateIDs(t, page.Variants[0], "self.pseudo.hover")
	stateIDs(t, page.Variants[1], "self.pseudo.active")
	stateIDs(t, page.Variants[2])
	if page.Counts["unresolved"] != 0 || !strings.Contains(page.Variants[1].Dims[0].Sources[0], ":is(.btn)") {
		t.Fatalf("%+v", page)
	}
	p.css()
	p.force(".btn", "hover")
	p.force(".btn > .x", "active")
	for i, tc := range []struct{ node, nested, expected string }{
		{".btn", "&:hover", ":is(.btn):hover"},
		{".btn > .x", "&:active", ":is(:is(.btn) > .x):active"},
	} {
		ws := page.Variants[i].Witnesses
		if len(ws) != 1 || ws[0].Selector != tc.expected {
			t.Fatalf("resolved selector %s: %+v", tc.expected, ws)
		}
		if !slices.ContainsFunc(p.matches(tc.node), func(m s0Match) bool {
			if m.Rule.SelectorList.Text != tc.nested {
				return false
			}
			resolved := tc.nested
			for _, parent := range m.Rule.NestingSelectors {
				if strings.HasPrefix(parent, ">") {
					parent = "& " + parent
				}
				resolved = strings.ReplaceAll(resolved, "&", ":is("+parent+")")
			}
			return resolved == ws[0].Selector
		}) {
			t.Fatalf("CDP nesting does not resolve to %s: %+v", ws[0].Selector, p.matches(tc.node))
		}
	}
}

func TestStates_LogicalAndContext(t *testing.T) {
	p := stateHTML(t, `<style>
 .btn:is(:hover,:active){color:red}
 .btn:not(:disabled){color:blue}
 .btn:focus,.btn:focus-visible{outline:solid}
 .btn:is(:where(.group):hover *){color:green}
 .btn:where(.peer:checked + *){color:yellow}
 .btn:empty,.btn:is(:nth-child(2)){color:pink}
 </style><div class=group><input class=peer><button class=btn></button></div>`)
	page := stateRead(t, p, nil, []string{".btn"})
	v := page.Variants[0]
	stateIDs(t, v, "ancestor(.group).pseudo.hover", "self.keyboard-focus", "self.pseudo.active", "self.pseudo.disabled", "self.pseudo.hover", "sibling(.peer, adjacent).pseudo.checked")
	if page.Counts["structural"] != 2 || v.Dims[1].Rules != 1 || !hasWitness(v, "self.pseudo.active=on") ||
		!hasWitness(v, "self.pseudo.disabled=off") || !hasWitness(v, "ancestor(.group).pseudo.hover=on") ||
		!hasWitness(v, "sibling(.peer, adjacent).pseudo.checked=on") {
		t.Fatalf("%+v", page)
	}
}

func TestStates_EnvironmentAndLimit(t *testing.T) {
	p := stateHTML(t, `<style>
 @layer ui { @supports (display: grid) {
 @media (prefers-color-scheme:dark) and (pointer:fine) { .btn {color:red} }
 @container card (width > 20px) { .btn {color:blue} }
 }}
 </style><button class=btn></button>`)
	page := stateRead(t, p, nil, []string{".btn"})
	v := page.Variants[0]
	if len(v.Dims) != 3 || v.Dims[0].Kind != "container" || v.Dims[0].Anchor != "card" || !strings.Contains(v.Dims[0].ID, "20px") || v.Dims[1].ID != "media.pointer" || v.Dims[2].ID != "media.prefers-color-scheme" || len(page.AtRules) != 2 {
		t.Fatalf("%+v", page)
	}
	counts := s0Decode[map[string]int](t, p.js("window.__agnt_cssstates.extract({maxRules:1}).counts"))
	if counts["rules"] != 1 || counts["notIndexed"] != 1 {
		t.Fatalf("%v", counts)
	}
}

func TestStates_PrefixIndexOwnership(t *testing.T) {
	p := stateHTML(t, `<style>.btn--primary{color:red}.zz--x{color:blue}.is-active{color:green}</style><button class="btn is-active"></button><button class=btn></button><a class=link></a>`)
	page := stateRead(t, p, nil, []string{".btn", "button:nth-of-type(2)"}, []string{".link"})
	stateIDs(t, page.Variants[0], "self.class.btn--primary", "self.class.is-active")
	stateIDs(t, page.Variants[1])
	if d := page.Variants[0].Dims[1]; d.Row != 6 || !d.ObservedHere || d.PrefixOnly || len(page.Unresolvable) != 0 || !slices.Equal(page.UnmatchedStatic, []string{".zz--x"}) {
		t.Fatalf("%+v", page)
	}
}

func TestStates_NamingEvidenceInherited(t *testing.T) {
	p := stateHTML(t, `<style>.btn--primary:hover{color:red}.dark button:active{color:red}</style><button class=btn id=a></button><button class=btn id=b></button><button class=btn id=c></button>`)
	page := stateRead(t, p, nil, []string{"#a", "#b", "#c"})
	v := page.Variants[0]
	stateIDs(t, v, "ancestor(.dark).class.dark", "self.class.btn--primary", "self.pseudo.active", "self.pseudo.hover")
	if !v.Dims[3].PrefixOnly {
		t.Fatalf("%+v", v)
	}
	for _, d := range v.Dims {
		if d.Confidence != "low" {
			t.Fatalf("%+v", d)
		}
	}
}

func TestStates_MediaValues(t *testing.T) {
	page := stateFixture(t, `@media (prefers-color-scheme: dark) and (hover: hover) {.btn{color:red}}
 @media (prefers-color-scheme: light) {.btn{color:blue}}
 @media (min-width: 768px) {.btn{color:green}}`)
	v := page.Variants[0]
	stateIDs(t, v, "media.hover", "media.prefers-color-scheme", "media.width")
	if !slices.Equal(v.Dims[0].Values, []string{"hover", "none"}) || !slices.Equal(v.Dims[1].Values, []string{"absent", "dark", "light"}) || !slices.Equal(v.Dims[2].Values, []string{"min-width:768px"}) || !strings.Contains(v.Dims[0].Sources[0], "prefers-color-scheme: dark") {
		t.Fatalf("%+v", v)
	}
}

func TestStates_NestedAtRuleAndDeclarations(t *testing.T) {
	p := stateFixture(t, `.btn { @media (hover:hover) { &:hover{color:green} } color:red; @media (pointer:fine) {color:blue} }`)
	v := p.Variants[0]
	stateIDs(t, v, "media.hover", "media.pointer", "self.pseudo.hover")
	if p.Counts["unresolved"] != 0 || p.Counts["rules"] != 4 || !slices.Equal(v.Dims[1].Values, []string{"coarse", "fine", "none"}) || !strings.Contains(v.Dims[2].Sources[0], "@media") {
		t.Fatalf("%+v", p)
	}
}

func TestStates_NotClassIsNegatedModifier(t *testing.T) {
	p := stateFixture(t, `.btn:not(.muted){color:red}.btn:not(:first-child){color:blue}`)
	stateIDs(t, p.Variants[0], "self.class.muted")
	if d := p.Variants[0].Dims[0]; !hasWitness(p.Variants[0], "self.class.muted=off") || d.Row != 5 || p.Counts["structural"] != 1 {
		t.Fatalf("%+v", p)
	}
}

func TestStates_ContextAttributePromotion(t *testing.T) {
	p := stateHTML(t, `<style>.group[data-x^=a] .btn{color:red}.group[data-x=b] .btn{color:blue}.btn[data-y~=word]{color:green}</style><div class=group><button class=btn></button></div>`)
	v := stateRead(t, p, nil, []string{".btn"}).Variants[0]
	stateIDs(t, v, "ancestor(.group).attr.data-x", "self.attr.data-y")
	if !slices.Equal(v.Dims[0].Values, []string{"=b", "^=a", "absent"}) || !strings.Contains(strings.Join(v.Dims[0].Sources, " "), "op=^=") || v.Dims[1].Kind != "attr-value" || !strings.Contains(v.Dims[1].Sources[0], "op=~=") {
		t.Fatalf("%+v", v)
	}
}

func TestStates_ShadowHostOwnership(t *testing.T) {
	p := stateHTML(t, `<style>.btn:focus{color:red}</style><div id=host class=btn><button class=btn id=child slot=a></button></div>
 <button class=btn id=other></button><script>
 document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<style>.btn:active{color:red}.btn:hover{}:host(.is-open){color:red}:host:focus-within{}slot[name=a]::slotted(.btn:disabled){color:red}slot[name=b]::slotted(.btn:checked){}</style><slot name=a></slot><slot name=b></slot><button class=btn></button>'
 </script>`)
	page := stateRead(t, p, nil, []string{"#host"}, []string{"#child"}, []string{"#other"})
	stateIDs(t, page.Variants[0], "self.class.is-open", "self.pseudo.focus", "self.pseudo.focus-within")
	stateIDs(t, page.Variants[1], "self.pseudo.disabled", "self.pseudo.focus")
	stateIDs(t, page.Variants[2], "self.pseudo.focus")
	if page.Counts["shadowScoped"] != 1 || page.Counts["shadowLocal"] != 2 || !slices.Equal(page.ShadowLocal, []string{".btn:active", ".btn:hover"}) || page.Counts["unresolvable"] != 0 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_StructuralBeforeShadow(t *testing.T) {
	p := stateHTML(t, `<div id=host></div><script>
 document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<style>:host(:first-child){}::slotted(.btn:nth-child(2)){}.btn:empty{}</style>'
 </script>`)
	page := stateRead(t, p, nil)
	if len(page.Structural) != 3 || page.Counts["structural"] != 3 || len(page.ShadowLocal)+len(page.ShadowScoped) != 0 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_StaticRuleNotUnresolvable(t *testing.T) {
	page := stateFixture(t, `.footer{}.p-4{}.btn{}:hover{}`)
	if page.Counts["unmatchedStatic"] != 2 || !slices.Equal(page.UnmatchedStatic, []string{".footer", ".p-4"}) || !slices.Equal(page.Unresolvable, []string{":hover"}) {
		t.Fatalf("%+v", page)
	}
}

func TestStates_ThemeContextOnRoot(t *testing.T) {
	p := stateHTML(t, `<style>html.dark .btn{} body.theme-dark .btn{} .card.is-open .btn{} .card.has-error + .btn{}</style>
 <div class=card><div class=card></div><button class=btn></button></div>`)
	page := stateRead(t, p, nil, []string{".btn"})
	stateIDs(t, page.Variants[0], "ancestor(.card).class.is-open", "ancestor(body).class.theme-dark", "ancestor(html).class.dark", "sibling(.card, adjacent).class.has-error")
}

func TestStates_ObservedBEMWithoutBlock(t *testing.T) {
	p := stateHTML(t, `<style>@media(hover:hover){.btn--large{color:red}}</style><button class=btn></button><button class=btn--large></button>`)
	page := stateRead(t, p, nil, []string{".btn"}, []string{".btn--large"})
	inferred, observed := page.Variants[0], page.Variants[1]
	stateIDs(t, inferred, "media.hover", "self.class.btn--large")
	stateIDs(t, observed, "media.hover")
	if !inferred.Dims[0].PrefixOnly || !inferred.Dims[1].PrefixOnly || inferred.Dims[1].Row != 6 || inferred.Dims[1].Confidence != "high" ||
		observed.Dims[0].BaseClass != "btn--large" || observed.Dims[0].PrefixOnly {
		t.Fatalf("%+v", page)
	}
}

func TestStates_KnownRulesAtLimit(t *testing.T) {
	p := stateHTML(t, `<style>.other{}@media(hover:hover){.btn:hover{color:red}}</style><button class=btn></button>`)
	page := stateRead(t, p, nil, []string{".btn"})
	raw := p.js("window.__agnt_cssstates.extract(" + s0JSON(s0Params{"maxRules": 0, "knownRules": page.RuleKeys[1:], "variants": []s0Params{{"family": "button", "fp": "v", "examples": []string{".btn"}}}}) + ")")
	got, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	stateIDs(t, classifiedPage(t, got).Variants[0], "media.hover", "self.pseudo.hover")
	if got.Counts["notIndexed"] != 1 || got.Counts["rules"] != 1 {
		t.Fatalf("%+v", got)
	}
}

func TestStates_IsKeepsCombinators(t *testing.T) {
	p := stateHTML(t, `<style>.outer > :is(.group .btn):hover{color:red}</style>
 <div class=group><div class=outer><button class=btn id=real></button></div></div>
 <div class=outer><div class=group><button class=btn id=decoy></button></div></div>`)
	page := stateRead(t, p, nil, []string{"#real"}, []string{"#decoy"})
	stateIDs(t, page.Variants[0], "self.pseudo.hover")
	stateIDs(t, page.Variants[1])
}

func TestStates_NotStateIsOffWitness(t *testing.T) {
	v := stateFixture(t, `.btn:not(:hover,:focus):not(.is-open)[data-state=open]::before{content:"x"}`).Variants[0]
	if len(v.Witnesses) != 1 || v.Witnesses[0].PseudoElement != "before" ||
		!hasWitness(v, "self.pseudo.hover=off", "self.pseudo.focus=off", "self.class.is-open=off", "self.attr.data-state==open") {
		t.Fatalf("%+v", v)
	}
}

func TestStates_IsAlternativesAreSeparateWitnesses(t *testing.T) {
	v := stateFixture(t, `.btn:is(:hover,:focus-visible):where(:active,:disabled){}`).Variants[0]
	if len(v.Witnesses) != 4 {
		t.Fatalf("%+v", v)
	}
	for _, a := range []string{"self.pseudo.hover=on", "self.keyboard-focus=on"} {
		for _, b := range []string{"self.pseudo.active=on", "self.pseudo.disabled=on"} {
			if !hasWitness(v, a, b) {
				t.Fatalf("missing %s + %s: %+v", a, b, v)
			}
		}
	}
}

func TestStates_MixedNegation(t *testing.T) {
	page := stateFixture(t, `.btn:not(.group:hover *){} .btn:not(a:hover){} .btn:not([type=submit]:hover){} .btn:not(:active){}`)
	v := page.Variants[0]
	if len(page.Unsupported) != 3 || !hasWitness(v, "self.pseudo.active=off") || len(v.Witnesses) != 1 {
		t.Fatalf("%+v", page)
	}
	for _, msg := range page.Unsupported {
		if !strings.Contains(msg, "mixed negation") {
			t.Error(msg)
		}
	}
}

func TestStates_TailwindV4ShapesWitnesses(t *testing.T) {
	p := s0Load(t, http.FileServer(http.Dir("testdata/s0/tailwind")), s0HoverFine...)
	page := stateRead(t, p, nil, []string{"#grpchild"}, []string{"#peerlabel"}, []string{"#dark"})
	if !hasWitness(page.Variants[0], "ancestor(.group).pseudo.hover=on", "media.hover=hover") ||
		!hasWitness(page.Variants[1], "sibling(.peer, general).pseudo.checked=on") ||
		!hasWitness(page.Variants[2], "self.attr.data-state==open") {
		t.Fatalf("%+v", page)
	}
}

func TestStates_NativeStateAttributes(t *testing.T) {
	p := stateHTML(t, `<style>input.field[required]{}input.field[readonly]{}input.field[inert]{}</style><input class=field>`)
	v := stateRead(t, p, nil, []string{".field"}).Variants[0]
	stateIDs(t, v, "self.attr.inert", "self.attr.readonly", "self.attr.required")
}

func TestStates_HrefOperatorIsStable(t *testing.T) {
	p := stateHTML(t, `<style>a.link[href^="https"]:hover{}</style><a class=link href=https://example.test id=a></a><a class=link href=/ id=b></a>`)
	page := stateRead(t, p, nil, []string{"#a"}, []string{"#b"})
	stateIDs(t, page.Variants[0], "self.pseudo.hover")
	stateIDs(t, page.Variants[1])
}

func TestStates_ConditionalImportKeepsMedia(t *testing.T) {
	const parent = `@import "child.css" layer(ui) supports(display: grid) (min-width: 500px);
 @import url(child.css) (max-width: 1200px);`
	const child = `.btn:hover{color:blue}`
	check := func(t *testing.T, v VariantStates) {
		t.Helper()
		stateIDs(t, v, "media.width", "self.pseudo.hover")
		if !hasWitness(v, "media.width=min-width:500px", "self.pseudo.hover=on") || !hasWitness(v, "media.width=max-width:1200px", "self.pseudo.hover=on") ||
			!slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool {
				return slices.Contains(w.At, "@layer ui") && strings.Contains(strings.Join(w.At, " "), "@supports")
			}) ||
			!slices.ContainsFunc(v.Dims[1].Sources, func(s string) bool { return strings.Contains(s, "@layer ui") && strings.Contains(s, "@supports") }) {
			t.Fatalf("%+v", v)
		}
	}
	t.Run("CSSOM", func(t *testing.T) {
		p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/child.css" {
				w.Header().Set("Content-Type", "text/css")
				fmt.Fprint(w, child)
				return
			}
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, "<!doctype html><style>"+parent+"</style><button class=btn></button>")
		}))
		check(t, stateRead(t, p, nil, []string{".btn"}).Variants[0])
	})
	t.Run("text", func(t *testing.T) {
		base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/css")
			fmt.Fprint(w, ".btn{}")
		}))
		p := stateHTML(t, `<link rel=stylesheet href="`+base+`/a.css"><button class=btn></button>`)
		check(t, stateRead(t, p, map[string]string{base + "/a.css": parent, base + "/child.css": child}, []string{".btn"}).Variants[0])
	})
}

func TestStates_ImportInCommentIgnored(t *testing.T) {
	href := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, ".btn{}")
	})) + "/a.css"
	p := stateHTML(t, `<link rel=stylesheet href="`+href+`"><button class=btn></button>`)
	page := stateRead(t, p, map[string]string{href: `/* @import "missing.css"; */ .btn:hover{content:'@import url(fake.css);'} @import "late.css";`}, []string{".btn"})
	stateIDs(t, page.Variants[0], "self.pseudo.hover")
	if len(page.Sheets.Unread) != 0 {
		t.Fatalf("%+v", page.Sheets)
	}
}

func TestStates_SharedAdoptedSheetCountedOnce(t *testing.T) {
	p := stateHTML(t, `<div></div><div></div><div></div><script>
 const shared=new CSSStyleSheet(); shared.replaceSync(".btn:hover{}:host(.active){}");
 for (const el of document.querySelectorAll("div")) el.attachShadow({mode:"open"}).adoptedStyleSheets=[shared];
 </script>`)
	page := stateRead(t, p, nil, []string{"div"})
	if page.Counts["rules"] != 2 || page.Sheets.Read != 3 || page.Counts["shadowLocal"] != 3 {
		t.Fatalf("%+v", page)
	}
	stateIDs(t, page.Variants[0], "self.class.active")
}

func TestStates_NestedBudgetCountsDescendants(t *testing.T) {
	p := stateHTML(t, `<style>.keep{} .skip{ &:hover{} @media (hover:hover){ &.mod{ &:active{} } } }</style>`)
	counts := s0Decode[map[string]int](t, p.js(StatesJS()+"\nwindow.__agnt_cssstates.extract({maxRules:1}).counts"))
	if counts["rules"] != 1 || counts["notIndexed"] != 4 {
		t.Fatal(counts)
	}
}

func TestStates_OversizeReturnsAccounting(t *testing.T) {
	p := stateHTML(t, `<button class=btn></button><script>
 const style=document.createElement('style');
 style.textContent=('.btn:hover:active:focus:disabled:checked{color:red}').repeat(3000);
 document.head.append(style);
 </script>`)
	raw := p.js(StatesJS() + `
 window.__agnt_cssstates.extract({variants:[{family:"button",fp:"v",examples:[".btn"]}]})`)
	report := s0Decode[struct {
		Spent, Oversize int
		RuleKeys        []string
		Variants        []VariantStates
		Counts          map[string]int
	}](t, raw)
	if len(raw) > MaxStatesBytes || report.Oversize <= MaxStatesBytes || report.Spent != 3000 || len(report.RuleKeys) != 3000 || report.Counts["rules"] != 3000 || report.Variants != nil {
		t.Fatalf("size=%d spent=%d oversize=%d", len(raw), report.Spent, report.Oversize)
	}
}

func TestStates_ExpansionAndBranchIsolation(t *testing.T) {
	// Nine independent binary choices would expand to 512 terms.
	tooMany := ".btn" + strings.Repeat(":is(:hover,:focus)", 9)
	page := stateFixture(t, tooMany+",.btn:active{}"+tooMany+"{&:disabled{color:red}}")
	stateIDs(t, page.Variants[0], "self.pseudo.active")
	if page.Counts["unresolved"] != 3 || !strings.Contains(strings.Join(page.Unresolved, " "), "expansion") || !strings.Contains(strings.Join(page.Unresolved, " "), "unresolved parent") {
		t.Fatalf("%+v", page)
	}
}

func TestStates_ExampleAndWitnessCuts(t *testing.T) {
	var classes, states []string
	for i := range 66 {
		classes = append(classes, fmt.Sprintf("c%d", i))
		states = append(states, fmt.Sprintf("[data-x=v%d]", i))
	}
	p := stateHTML(t, "<style>.c0:is("+strings.Join(states, ",")+"){}</style><button class='"+strings.Join(classes, " ")+"'></button>")
	page := stateRead(t, p, nil, []string{"button", "[", "#missing", ""})
	v := page.Variants[0]
	if v.Examples != 1 || v.UnresolvedExamples != 3 || page.Counts["unresolvedExamples"] != 3 || page.Counts["classCountsCut"] != 1 || len(v.Witnesses) != maxDimValues || page.Counts["witnessesCut"] != 0 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_AtRuleDiagnostics(t *testing.T) {
	page := stateFixture(t, `@starting-style{.btn:active{color:red}}
 @media not (hover:hover) {.btn:hover{color:red}}
 @scope (body) { @layer ui { @supports (display:grid) { .btn:focus{color:blue} } } }`)
	v := page.Variants[0]
	stateIDs(t, v, "self.pseudo.focus")
	if len(page.MediaUnparsed) != 1 || page.Counts["media.unparsed"] != 1 || len(page.AtRulesSkipped) != 1 || page.Counts["atRulesSkipped"] != 1 {
		t.Fatalf("%+v", page)
	}
	for _, at := range []string{"@scope", "@layer ui", "@supports"} {
		if !strings.Contains(v.Dims[0].Sources[0], at) || !slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool {
			return slices.Contains(w.All, StateAssignment{"self.pseudo.focus", "on"}) && strings.Contains(strings.Join(w.At, " "), at)
		}) {
			t.Fatalf("missing %s: %+v", at, v)
		}
	}
}

func TestStates_ScopeOwnership(t *testing.T) {
	p := stateHTML(t, `<style>@scope (.dialog) to (.stop) { @media (hover:hover) {.btn:hover{color:red}} }</style>
	<div class=dialog><button id=in class=btn></button><div class=stop><button id=past class=btn></button></div></div>
	<button id=out class=btn></button>`)
	page := stateRead(t, p, nil, []string{"#in"}, []string{"#past"}, []string{"#out"})
	stateIDs(t, page.Variants[0], "media.hover", "self.pseudo.hover")
	stateIDs(t, page.Variants[1])
	stateIDs(t, page.Variants[2])
}

func TestStates_MediaAlternatives(t *testing.T) {
	page := stateFixture(t, `@media (hover:hover), print {.btn:hover{}}
	@media only screen and (min-width:768px) { @media (max-width:1024px) {.btn:active{}} }
	@media only all and (pointer:fine) {.btn:checked{}}
	@media print {.btn:disabled{}}
	@media not (hover:hover) {.btn:invalid{}}
	@media (unknown-feature:one) {.btn:valid{}}`)
	v := page.Variants[0]
	if len(v.Witnesses) != 3 || !hasWitness(v, "media.hover=hover", "self.pseudo.hover=on") ||
		!hasWitness(v, "media.width=768px<=width<=1024px", "self.pseudo.active=on") ||
		!hasWitness(v, "media.pointer=fine", "self.pseudo.checked=on") ||
		page.Counts["media.unparsed"] != 4 || page.Counts["mediaSkipped"] != 3 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_GlobalEffectiveSubject(t *testing.T) {
	page := stateFixture(t, `button:is(:hover,:focus){} :where(button):active{} a { &:hover{} } button[type=submit]:disabled{}`)
	stateIDs(t, page.Variants[0])
	if len(page.Global) != 3 || slices.ContainsFunc(page.Global, func(g StateSelector) bool { return strings.Contains(g.Selector, "submit") }) {
		t.Fatalf("constrained type was made global: %+v", page.Global)
	}
	for _, part := range []string{"button:is(", ":where(button)", ":is(a):hover"} {
		if !slices.ContainsFunc(page.Global, func(g StateSelector) bool { return strings.HasPrefix(g.Selector, part) }) {
			t.Fatalf("missing %s: %+v", part, page)
		}
	}
}

func TestStates_UnknownMultiHopContext(t *testing.T) {
	p := stateHTML(t, `<style>.peer:checked + .wrap .btn{} .wrap .btn:hover{}</style>
	<input class=peer><div class=wrap><button class=btn></button></div>`)
	page := stateRead(t, p, nil, []string{".btn"})
	stateIDs(t, page.Variants[0], "self.pseudo.hover")
	if len(page.Unsupported) != 1 || !strings.Contains(page.Unsupported[0], "multi-hop context") {
		t.Fatalf("%+v", page)
	}
}

func TestStates_AttributeTagsAndFocus(t *testing.T) {
	p := stateHTML(t, `<style>.btn[data-x][data-x=absent]{} .btn[data-x=present]{} .btn:not([data-x]){}
	.btn:focus:not(:focus-visible){} .btn[data-x^=pre]{}</style>
	<button class=btn id=a data-x=absent></button><button class=btn id=b></button>`)
	v := stateRead(t, p, nil, []string{"#a", "#b"}).Variants[0]
	for _, value := range []string{"=absent", "=present", "absent", "^=pre"} {
		if !hasWitness(v, "self.attr.data-x="+value) {
			t.Fatalf("missing %q: %+v", value, v)
		}
	}
	if len(v.Witnesses) != 5 || !hasWitness(v, "self.pseudo.focus=on", "self.keyboard-focus=off") {
		t.Fatalf("%+v", v)
	}
}

func TestStates_ReferencedClassBeyondCapAndStaticRules(t *testing.T) {
	p := stateHTML(t, `<style>.btn{} .flex{} .late:hover{} .btn.is-loading{}</style>
	<button class="btn flex"></button><script>
	const b=document.querySelector('button');
	for(let i=0;i<80;i++) b.classList.add('c'+i);
	b.classList.add('late');
	</script>`)
	raw := p.js(StatesJS() + `
	window.__agnt_cssstates.extract({variants:[{family:"button",fp:"v",examples:["button"]}]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	v := page.Variants[0]
	if page.Counts["static"] != 0 || page.Counts["classCountsCut"] == 0 || v.ClassCounts["late"] != 1 || len(v.Records) != 4 {
		t.Fatalf("%s", raw)
	}
	stateIDs(t, classifiedPage(t, page).Variants[0], "self.class.is-loading", "self.pseudo.hover")
}

func TestStates_ShadowContextAndSlotSuffix(t *testing.T) {
	p := stateHTML(t, `<div id=h><button id=light class=btn slot=a></button></div><script>
	const root=document.querySelector('#h').attachShadow({mode:'open'});
	root.innerHTML='<style>:host(.a){} :host(.dark) .btn{} slot[name=a]::slotted(.btn:hover)::before{content:"x"}</style><slot name=a></slot><button class=btn></button>';
	// Some Chrome versions reject lists in :host(). Exercise the reader
	// with the original selector spelling even on those versions.
	Object.defineProperty(root.styleSheets[0].cssRules[0],"selectorText",{value:":HOST(.a, .b)"});
	</script>`)
	page := stateRead(t, p, nil, []string{"#h"}, []string{"#light"})
	stateIDs(t, page.Variants[0], "self.class.a", "self.class.b")
	stateIDs(t, page.Variants[1], "self.pseudo.hover")
	if len(page.ShadowLocal) != 1 || len(page.Variants[1].Witnesses) != 1 || page.Variants[1].Witnesses[0].PseudoElement != "before" {
		t.Fatalf("%+v", page)
	}
	raw := p.js(`window.__agnt_cssstates.extract({variants:[{family:"button",fp:"inside",examples:[{host:"#h",selector:".btn"}]}]})`)
	local, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	stateIDs(t, classifiedPage(t, local).Variants[0], "host.class.dark")
}

func TestStates_ScannerAndDisabledSheets(t *testing.T) {
	p := stateHTML(t, `<style>.btn:disabled{}</style><style>.btn{} .btn{} .btn{&:active{}} .btn{}</style>
	<button class=btn></button><script>
	document.styleSheets[0].disabled=true;
	const rs=document.styleSheets[1].cssRules;
	for(const [r,s] of [[rs[0],'.btn:Is(:HOVER,:NOT(:ACTIVE))'],[rs[1],'.btn:checked, :is('],[rs[2].cssRules[0],'&:hover)'],[rs[3],'.btn:HAS(.x)']]){
		Object.defineProperty(r,'selectorText',{value:s});
	}
	</script>`)
	page := stateRead(t, p, nil, []string{".btn"})
	v := page.Variants[0]
	if !hasWitness(v, "self.pseudo.hover=on") || !hasWitness(v, "self.pseudo.active=off") || !hasWitness(v, "self.pseudo.checked=on") || len(v.Witnesses) != 3 || page.Counts["disabledSheets"] != 1 || len(page.Structural) != 1 || len(page.Unresolved) != 2 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_AdoptedSheetIdentityAcrossRoots(t *testing.T) {
	p := stateHTML(t, `<div></div><div></div><script>
	const [one,two]=Array.from(document.querySelectorAll("div"),el=>el.attachShadow({mode:"open"}));
	const shared=new CSSStyleSheet(), other=new CSSStyleSheet();
	for(const sheet of [shared,other]) sheet.replaceSync(':host(.ready){}');
	one.adoptedStyleSheets=[shared];two.adoptedStyleSheets=[other,shared];
	</script>`)
	page := stateRead(t, p, nil, []string{"div", "div+div"})
	if len(page.RuleKeys) != 2 || page.Sheets.Read != 3 || page.Variants[0].Dims[0].Rules != 2 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_MalformedAndEscapedTextImports(t *testing.T) {
	base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, ".btn{}")
	}))
	p := stateHTML(t, `<link rel=stylesheet href="`+base+`/a.css"><button class=btn></button>`)
	page := stateRead(t, p, map[string]string{
		base + "/a.css":     `@import "\63 hild.css"; @import "bad.css" supports((color:red);`,
		base + "/child.css": ".btn:active{}",
		base + "/bad.css":   ".btn:disabled{}",
	}, []string{".btn"})
	stateIDs(t, page.Variants[0], "self.pseudo.active")
	if len(page.Sheets.Unread) != 1 || !strings.Contains(page.Sheets.Unread[0], "import parse error") {
		t.Fatalf("%+v", page)
	}
}

func TestStates_UniformSaleAcrossRoutes(t *testing.T) {
	p := s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		class := ""
		if r.URL.Path == "/" {
			class = "sale"
		}
		fmt.Fprintf(w, `<!doctype html><style>.sale{color:red}</style><button class="%s"></button>`, class)
	}))
	dir := t.TempDir()
	st, err := Open(dir)
	s0Check(t, err)
	for _, route := range []string{"/", "/regular"} {
		if route != "/" {
			p.nav(s0Decode[string](t, p.js("location.origin")) + route)
		}
		raw := p.js(StatesJS() + `
        window.__agnt_cssstates.extract({variants:[{family:"buttons",fp:"same",examples:["button"]}]})`)
		page, err := ParseBrowserStatesPage(raw)
		s0Check(t, err)
		st.AddWithStates(PageObs{V: 1, URL: route}, time.Now(), page)
		if route == "/" {
			stateIDs(t, st.States().Families[0].Variants[0])
		}
	}
	s0Check(t, st.Save())
	st, err = Open(dir)
	s0Check(t, err)
	v := st.States().Families[0].Variants[0]
	stateIDs(t, v, "self.class.sale")
	if v.Examples != 2 || v.Dims[0].Row != 6 || v.Dims[0].Confidence != "high" || !hasWitness(v, "self.class.sale=on") {
		t.Fatalf("%+v", v)
	}
}

func TestStates_AncestorPaths(t *testing.T) {
	p := stateHTML(t, `<style>
    html.dark .card .btn{}
    .group:hover .inner .btn{}
    .group:hover > .inner > .btn{}
    [data-theme=dark] .modal .btn{}
    .outer > .group:active .btn{}
    :where(.dark) .btn{}
    .group:disabled .inner + .btn{} .group .inner:disabled + .btn{}
    </style><div class=outer><div class=group><div class="card inner modal"><button class=btn></button></div></div></div>`)
	page := stateRead(t, p, nil, []string{".btn"})
	v := page.Variants[0]
	want := map[string][]ContextPath{
		"ancestor(html).class.dark":               {{"descendant", ":scope .card *"}},
		"ancestor(.group).pseudo.hover":           {{"descendant", ":scope .inner *"}, {"child", ":scope > .inner > *"}},
		"ancestor(*).attr.data-theme":             {{"descendant", ":scope .modal *"}},
		"ancestor(.outer > .group).pseudo.active": {{"descendant", ":scope *"}},
		"ancestor(.dark).class.dark":              {{"descendant", ":scope *"}},
	}
	if len(page.Unsupported) != 2 || !strings.Contains(page.Unsupported[0], "multi-hop context") || len(v.Witnesses) != 6 || len(v.Dims) != len(want) {
		t.Fatalf("%+v", page)
	}
	for _, d := range v.Dims {
		if d.Kind != "context" || !strings.HasPrefix(d.ID, d.Anchor+".") || len(d.Paths) != len(want[d.ID]) {
			t.Fatalf("%+v", d)
		}
		for _, path := range want[d.ID] {
			if !slices.Contains(d.Paths, path) || !slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool { return w.Contexts[d.ID] == path }) {
				t.Fatalf("%s missing %+v in %+v", d.ID, path, v)
			}
		}
	}
}

func TestStates_ScopeRootAndRelativeLimit(t *testing.T) {
	p := stateHTML(t, `<style>
    @scope (.dialog) { :scope > .btn:hover{} }
    @scope (.dialog) to (> .stop) { .btn:active{} }
    </style><div class=dialog><button id=in class=btn></button><div class=stop><button id=past class=btn></button></div></div>
    <button id=out class=btn></button>`)
	page := stateRead(t, p, nil, []string{"#in"}, []string{"#past"}, []string{"#out"})
	stateIDs(t, page.Variants[0], "self.pseudo.hover")
	stateIDs(t, page.Variants[1])
	stateIDs(t, page.Variants[2])
	if page.Counts["candidateErrors"] != 0 || len(page.Unsupported) != 1 || !strings.Contains(page.Unsupported[0], "unsupported: scope") {
		t.Fatalf("%+v", page)
	}
}

func TestStates_HostForms(t *testing.T) {
	p := stateHTML(t, `<div id=h></div><script>
    const root=document.querySelector('#h').attachShadow({mode:'open'});
    root.innerHTML='<style>:host{} :host(.dark) > .btn{} :host:hover .btn{} :host(div.light) .btn{} :host(section.wrong) .btn{}</style><button class=btn></button><div><button class=btn id=nested></button></div>';
    Object.defineProperty(root.styleSheets[0].cssRules[0],"selectorText",{value:":is(:host(.a)):hover"});
    </script>`)
	raw := p.js(StatesJS() + `
    window.__agnt_cssstates.extract({variants:[
        {family:"button",fp:"a",examples:["#h"]},
        {family:"button",fp:"b",examples:[{host:"#h",selector:".btn"}]},
        {family:"button",fp:"c",examples:[{host:"#h",selector:"#nested"}]}
    ]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	v := classifiedPage(t, page).Variants
	stateIDs(t, v[0], "self.class.a", "self.pseudo.hover")
	stateIDs(t, v[1], "host.class.dark", "host.class.light", "host.pseudo.hover")
	stateIDs(t, v[2], "host.class.light", "host.pseudo.hover")
	if !hasWitness(v[0], "self.class.a=on", "self.pseudo.hover=on") || len(page.ShadowScoped) != 1 || !strings.Contains(page.ShadowScoped[0], "section.wrong") || len(page.UnmatchedStatic) != 0 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_TextImportCyclesAndEscapes(t *testing.T) {
	base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, ".btn{}")
	}))
	parent := base + "/a.css"
	p := stateHTML(t, `<link rel=stylesheet href="`+parent+`"><button class=btn></button>`)
	for _, prelude := range []string{`@layer foo\2d bar; @import "b.css";`, `@\69 mport "b.css";`} {
		page := stateRead(t, p, map[string]string{parent: prelude + ".btn:hover{}"}, []string{".btn"})
		stateIDs(t, page.Variants[0], "self.pseudo.hover")
		if !slices.Equal(page.Sheets.Unread, []string{"unparsed prelude: " + parent}) {
			t.Fatalf("%+v", page)
		}
	}
	page := stateRead(t, p, map[string]string{
		parent: `@import "\0 \d800 \ffffff .css"; @import "b.css" layer(ui); .btn:hover{}`,
		base + "/%EF%BF%BD%EF%BF%BD%EF%BF%BD.css": ".btn:focus{}",
		base + "/b.css": `@import "a.css" (hover:hover); .btn:active{}`,
	}, []string{".btn"})
	stateIDs(t, page.Variants[0], "self.pseudo.active", "self.pseudo.focus", "self.pseudo.hover")
	if page.Sheets.Read != 3 || len(page.Sheets.Unread) != 0 || page.Counts["depthCut"] != 0 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_PseudoPairsAndLiveValue(t *testing.T) {
	p := stateHTML(t, `<style>.btn:user-valid:user-invalid{} .btn:optional:required{} .btn:in-range:out-of-range{}
    .btn:checked:not(:checked){} .btn[value=x]:placeholder-shown{}</style>
    <input class=btn value=x placeholder=hint><script>document.querySelector('input').value=''</script>`)
	raw := p.js(StatesJS() + `
    window.__agnt_cssstates.extract({variants:[{family:"button",fp:"a",examples:[".btn"]}]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	sum := st.States()
	stateIDs(t, sum.Families[0].Variants[0], "self.pseudo.placeholder-shown")
	if sum.Counts["unsatisfiable"] != 4 || len(sum.Unsatisfiable) != 4 {
		t.Fatalf("%+v", sum)
	}
}

func TestStates_FingerprintRuleBudget(t *testing.T) {
	p := stateHTML(t, `<style>.btn:hover{}</style><script>
    const sheet=document.styleSheets[0], first=sheet.cssRules[0];
    let reads=0;
    // The final entry may be counted, but fingerprinting it would read
    // cssText beyond the 50,000-rule budget.
    Object.defineProperty(first,"cssText",{get(){reads++;return '.btn:hover{}'}});
    Object.defineProperty(sheet,"cssRules",{value:Array(50001).fill(first)});
    </script>`)
	report := s0Decode[struct {
		Reads  int
		Counts map[string]int
	}](t, p.js(StatesJS()+`
    (()=>{const {counts}=window.__agnt_cssstates.extract({maxRules:1});return {counts,reads}})()`))
	if report.Reads > MaxStateRules || report.Counts["rules"] != 1 || report.Counts["notIndexed"] != 50000 {
		t.Fatalf("%+v", report)
	}
}

func TestStates_LongAtRuleKeepsWitness(t *testing.T) {
	page := stateFixture(t, "@layer "+strings.Repeat("a", 210)+"{.btn:hover{}}")
	v := page.Variants[0]
	stateIDs(t, v, "self.pseudo.hover")
	if len(v.Witnesses) != 1 || len(v.Witnesses[0].At) != 1 || len(v.Witnesses[0].At[0]) != 200 || page.Counts["atCut"] != 1 || page.Counts["rejectedDims"] != 0 {
		t.Fatal(page)
	}
}

func TestStates_StableNegationAndNegativeFocus(t *testing.T) {
	p := stateHTML(t, `<style>
	.btn:not(.modal .btn):hover{} .btn:not(.muted){} .btn:not(:focus){} .btn:focus-visible{}
	:not(.dark) .btn:disabled{} .card:not(.primary) .btn:active{}
	</style><div class=card><button id=a class="btn muted"></button>
	<div class=modal><button id=b class=btn></button></div></div>`)
	page := stateRead(t, p, nil, []string{"#a"}, []string{"#b"})
	a, b := page.Variants[0], page.Variants[1]
	stateIDs(t, a, "self.class.muted", "self.keyboard-focus", "self.pseudo.focus", "self.pseudo.hover")
	stateIDs(t, b, "self.class.muted", "self.keyboard-focus", "self.pseudo.focus")
	if !a.Dims[0].ObservedHere || b.Dims[0].ObservedHere || !hasWitness(a, "self.class.muted=off") ||
		!hasWitness(a, "self.pseudo.focus=off") || hasWitness(a, "self.keyboard-focus=off") ||
		len(page.Unsupported) != 2 || page.Counts["unsupported"] != 2 || len(page.Unresolved) != 0 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_ChainWithTwoStateAnchors(t *testing.T) {
	p := stateHTML(t, `<style>.dark .group:hover .btn{} .group:hover .btn{}</style>
	<div><div class=group><button class=btn></button></div></div>`)
	v := stateRead(t, p, nil, []string{".btn"}).Variants[0]
	const outer = "ancestor(.dark).class.dark"
	const inner = "ancestor(.group).pseudo.hover"
	stateIDs(t, v, outer, inner)
	if v.Dims[1].Rules != 2 || !slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool {
		return assignmentsEqual(w.All, []string{outer + "=on", inner + "=on"}) &&
			w.Contexts[outer] == (ContextPath{"descendant", ":scope .group *"}) &&
			w.Contexts[inner] == (ContextPath{"descendant", ":scope *"})
	}) {
		t.Fatal(v)
	}
}

func TestStates_PseudoGrammar(t *testing.T) {
	// Keep the unknown name visible to the reader even on versions of
	// Chrome which would discard the entire rule during CSS parsing.
	p := stateHTML(t, `<style>.field{} input.field:autofill{} .field:fullscreen{}
	.field:modal{} .field:picture-in-picture{} .field:user-invalid{} .field:popover-open{}
	.field:lang(fr):active{} .field:first-child:disabled{}</style>
	<input class=field lang=en><script>
	Object.defineProperty(document.styleSheets[0].cssRules[0],"selectorText",
	 {value:".field:future-state, .field:playing, .field:paused, .field:target-within, .field:open"});
	</script>`)
	page := stateRead(t, p, nil, []string{".field"})
	stateIDs(t, page.Variants[0], "self.pseudo.autofill", "self.pseudo.fullscreen", "self.pseudo.modal",
		"self.pseudo.open", "self.pseudo.paused", "self.pseudo.picture-in-picture", "self.pseudo.playing",
		"self.pseudo.popover-open", "self.pseudo.target-within", "self.pseudo.user-invalid")
	if len(page.Unsupported) != 1 || !strings.Contains(page.Unsupported[0], ":future-state") ||
		page.Counts["candidateErrors"] != 0 || len(page.Structural) != 1 {
		t.Fatal(page)
	}
}

func TestStates_HostChainAndDynamicSlot(t *testing.T) {
	p := stateHTML(t, `<div class=dark id=h><button class=btn id=light></button></div><script>
	const root=document.querySelector('#h').attachShadow({mode:'open'});
	root.innerHTML='<style>:host[aria-expanded=true]{} :host(.dark){} :host(.dark) .wrap .btn{} slot:hover::slotted(.btn){}</style><slot></slot><div class=wrap><button class=btn id=inside></button></div><button class=btn id=decoy></button>';
	</script>`)
	raw := p.js(StatesJS() + `
	window.__agnt_cssstates.extract({variants:[
		{family:"button",fp:"a",examples:["#h"]},
		{family:"button",fp:"b",examples:["#light"]},
		{family:"button",fp:"c",examples:[{host:"#h",selector:"#inside"}]},
		{family:"button",fp:"d",examples:[{host:"#h",selector:"#decoy"}]}
	]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	sum := st.States()
	v := sum.Families[0].Variants
	stateIDs(t, v[0], "self.attr.aria-expanded", "self.class.dark")
	stateIDs(t, v[1])
	stateIDs(t, v[2], "host.class.dark")
	stateIDs(t, v[3])
	if !v[0].Dims[1].ObservedHere || !hasWitness(v[0], "self.attr.aria-expanded==true") ||
		len(v[2].Witnesses) != 1 || v[2].Witnesses[0].Contexts["host.class.dark"] != (ContextPath{"descendant", ":scope .wrap *"}) ||
		sum.Complete || len(sum.ShadowScoped) != 1 || len(sum.Unsupported) != 1 || !strings.Contains(sum.Unsupported[0], "dynamic slot") {
		t.Fatal(sum)
	}
}

func TestStates_OrderedScopesAndScopedGlobals(t *testing.T) {
	p := stateHTML(t, `<style>@scope (.outer) to (.stop) { @scope (.inner) to (.end) {
		.btn:hover{} :scope:focus{} button:active{} input:disabled{}
	}}</style>
	<div class=outer><div class=inner id=root><button class=btn id=in></button>
	<div class=end><button class=btn id=end></button></div></div>
	<div class=stop><div class=inner><button class=btn id=stop></button></div></div></div>
	<div class=inner><div class=outer><button class=btn id=reversed></button><input id=outside></div></div>`)
	page := stateRead(t, p, nil, []string{"#in"}, []string{"#end"}, []string{"#stop"}, []string{"#reversed"}, []string{"#root"}, []string{"#outside"})
	stateIDs(t, page.Variants[0], "self.pseudo.hover")
	for _, i := range []int{1, 2, 3, 5} {
		stateIDs(t, page.Variants[i])
	}
	stateIDs(t, page.Variants[4], "self.pseudo.focus")
	if !slices.Equal(page.Global, []StateSelector{{Selector: "button:active", Part: ":active"}}) || page.Counts["candidateErrors"] != 0 {
		t.Fatal(page)
	}
}

func TestStates_GlobalEnvironmentAndIndependentParents(t *testing.T) {
	page := stateFixture(t, `@media (hover:hover){ *{} button{} }
	@container card (width >= 400px){button{}}
	.a:has(.x), .btn { &:hover{color:red} }
	:host(.theme-x), .btn { &:active{color:blue} }`)
	v := page.Variants[0]
	stateIDs(t, v, "self.pseudo.active", "self.pseudo.hover")
	if len(page.Global) != 2 || len(page.GlobalWitnesses) != 3 || len(v.Witnesses) != 2 || page.Counts["rules"] != 7 || len(page.Structural) != 2 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_OverlongConditionIsLocal(t *testing.T) {
	long := strings.Repeat("界", 68)
	page := stateFixture(t, fmt.Sprintf(`.btn.%[1]s:hover, .btn:active{}
	.btn:is([data-x="%[1]s"],:focus){} .btn[data-%[1]s]{} .%[1]s:hover .btn{}
	@container %[1]s (width > 1px){.btn:checked{}}`, long))
	stateIDs(t, page.Variants[0], "self.pseudo.active", "self.pseudo.focus")
	if page.Counts["rejectedDims"] != 0 || len(page.Unresolved) != 5 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_TextImportIdentityAndQualifiers(t *testing.T) {
	base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, ".btn{}")
	}))
	parent, child := base+"/parent.css", base+"/child.css"
	p := stateHTML(t, `<link rel=stylesheet href="`+parent+`"><button class=btn></button>`)
	layer := strings.Repeat("a", 220)
	prelude := fmt.Sprintf(`@import "child.css" layer();
	@import "child.css" supports(  );
	@import "child.css" layer(%[1]sx);
	@import "child.css" layer(%[1]sy);
	`, layer) + "@import url(\\63\r\nhild.css) (prefers-reduced-motion) and(hover);"
	raw := p.js(StatesJS() + "\nwindow.__agnt_cssstates.extract(" + s0JSON(s0Params{
		"texts":      map[string]string{parent: prelude, child: ".btn:hover{}"},
		"headerKeys": []string{parent, child, child},
		"variants":   []s0Params{{"family": "button", "fp": "a", "examples": []string{".btn"}}},
	}) + ")")
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	if !slices.Equal(page.Sheets.Unread, []string{"empty layer(): " + parent, "empty supports(): " + parent, "not reachable: " + child}) ||
		page.Counts["atCut"] != 2 || page.Counts["media.unparsed"] != 0 {
		t.Fatalf("%+v", page)
	}
	v := classifiedPage(t, page).Variants[0]
	if len(v.Witnesses) != 3 || !hasWitness(v, "media.hover=hover", "media.prefers-reduced-motion=reduce", "self.pseudo.hover=on") {
		t.Fatalf("%+v", v)
	}
	seen := map[string]bool{}
	for _, w := range v.Witnesses {
		if len(w.At) != 1 || w.AtHash == "" {
			t.Fatal(w)
		}
		if w.At[0] == "@layer "+layer[:193] {
			seen[w.AtHash] = true
		}
	}
	if len(seen) != 2 {
		t.Fatalf("truncated contexts collided: %+v", v.Witnesses)
	}
}

func TestStates_NonStyleRulesAreComplete(t *testing.T) {
	p := stateHTML(t, `<style>
	@keyframes ping { from {opacity:0} to {opacity:1} }
	@font-face {font-family:Test;src:local(Test)}
	@page { margin:1cm; @top-left {content:'Title'} }
	@property --color { syntax:"*"; inherits:false }
	@counter-style special { system:cyclic; symbols:"a" }
	@font-feature-values Test { @styleset {nice:1} }
	@font-palette-values --test { font-family: Test; base-palette: 0 }
	@view-transition {navigation:auto}
	.btn:hover{}
	</style><button class=btn></button>`)
	sum := stateSummary(t, p)
	if !sum.Complete || len(sum.AtRulesSkipped) != 0 || sum.Counts["atRulesSkipped"] != 0 || sum.Counts["rules"] != 1 {
		t.Fatal(sum)
	}
}

func stateSummary(t *testing.T, p s0Page) StatesSummary {
	t.Helper()
	raw := p.js(StatesJS() + "\n" + `window.__agnt_cssstates.extract({variants:[{family:"button",fp:"a",examples:[".btn"]}]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	return st.States()
}

func TestStates_NegatedParentList(t *testing.T) {
	p := stateHTML(t, `<style>.a,.b { .btn:not(&):hover { color:red } }</style><button class="btn a"></button>`)
	sum := stateSummary(t, p)
	if sum.Complete || len(sum.Unsupported) != 1 || !strings.Contains(sum.Unsupported[0], "negated nesting") || len(sum.Families[0].Dims) != 0 {
		t.Fatal(sum)
	}
}

func TestStates_NegatedParentWithUnsupportedSibling(t *testing.T) {
	p := stateHTML(t, `<style>.a[data-x=a i],.b { .btn:not(&):active { color:red } }</style>
		<button class="btn a" data-x=a></button>`)
	sum := stateSummary(t, p)
	if sum.Complete || len(sum.Unsupported) != 2 || len(sum.Families[0].Dims) != 0 {
		t.Fatal(sum)
	}
}

func TestStates_AlternativePermutations(t *testing.T) {
	p := stateHTML(t, `<style></style><button class=btn></button>`)
	args := []string{":hover", "[data-x=a i]", "[data-x=" + strings.Repeat("x", 210) + "]"}
	for _, order := range [][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}} {
		css := fmt.Sprintf(".btn:is(%s,%s,%s){}", args[order[0]], args[order[1]], args[order[2]])
		p.js("document.querySelector('style').textContent=" + s0JSON(css))
		sum := stateSummary(t, p)
		v := sum.Families[0].Variants[0]
		if sum.Complete || len(sum.Unsupported) != 1 || sum.Counts["unsupported"] != 1 || len(sum.Unresolved) != 1 || sum.Counts["rejectedDims"] != 0 || len(v.Witnesses) != 1 || !hasWitness(v, "self.pseudo.hover=on") {
			t.Fatalf("%s: %+v", css, sum)
		}
	}
}

func TestStates_GlobalConjunctions(t *testing.T) {
	p := stateHTML(t, `<style>
	button[data-x=a i]{} a:focus-visible:not(:focus){} button:disabled:enabled{}
	@media (hover:hover){@container card (width > 1px){button:hover{}}}
	@media (pointer:fine){button:hover{}}
	</style><button class=btn></button>`)
	sum := stateSummary(t, p)
	if sum.Complete || !slices.Equal(sum.Global, []string{"button:hover"}) || len(sum.GlobalWitnesses) != 2 ||
		len(sum.Unsatisfiable) != 2 || len(sum.Unsupported) != 1 || sum.Counts["rejectedDims"] != 0 || len(sum.Families[0].Dims) != 0 {
		t.Fatal(sum)
	}
	for _, w := range sum.GlobalWitnesses {
		if w.AtHash == "" || !slices.Contains(w.All, StateAssignment{"self.pseudo.hover", "on"}) ||
			!(len(w.At) == 1 && len(w.All) == 2 && slices.Contains(w.All, StateAssignment{"media.pointer", "fine"}) ||
				len(w.At) == 2 && strings.HasPrefix(w.At[0], "@media") && strings.HasPrefix(w.At[1], "@container card") && len(w.All) == 3 && slices.Contains(w.All, StateAssignment{"media.hover", "hover"})) {
			t.Fatal(w)
		}
	}
}

func TestStates_ContextFocusAndScope(t *testing.T) {
	p := stateHTML(t, `<style>
	.group:focus-visible:not(:focus) .btn{} .peer:not(:focus):focus-visible + .btn{}
	@scope (.dark){.btn:active{}} @scope (.card.is-open){.btn:hover{}}
	@scope (body) to (.theme-dark){.btn:checked{}}
	:where(.peer + .wrap):hover .btn{}
	#pay:hover{}
	</style><div class=group><span class=peer></span><button class=btn id=pay></button></div>`)
	sum := stateSummary(t, p)
	v := sum.Families[0].Variants[0]
	stateIDs(t, v, "self.pseudo.hover")
	if sum.Complete || len(sum.Unsatisfiable) != 2 || sum.Counts["unsupported"] != 4 || len(sum.Unsupported) != 4 || sum.Counts["notIndexed"] != 0 || v.Dims[0].ContextOnly || v.Dims[0].Confidence != "medium" {
		t.Fatal(sum)
	}
}

func TestStates_ClassAndAttributeNegation(t *testing.T) {
	p := stateFixture(t, `button:not(.muted){} button:not(.muted):hover{}
	.btn:not([data-x]){} .btn[data-x=open]{}
	.btn:is([data-foo\.bar],:active){} .btn[data-💡]{} .btn[data-]{}`)
	v := p.Variants[0]
	stateIDs(t, v, "self.attr.data-x", "self.class.muted", "self.pseudo.active", "self.pseudo.hover")
	if len(p.Global) != 0 || len(p.Unsupported) != 3 || p.Counts["rejectedDims"] != 0 || !slices.Equal(v.Dims[0].Values, []string{"=open", "absent"}) ||
		!hasWitness(v, "self.attr.data-x=absent") || !hasWitness(v, "self.class.muted=off") || !hasWitness(v, "self.class.muted=off", "self.pseudo.hover=on") {
		t.Fatal(p)
	}
}

func TestStates_ShadowNegationAndOwnership(t *testing.T) {
	p := stateHTML(t, `<div id=h></div><script>
	document.querySelector("#h").attachShadow({mode:"open"}).innerHTML=
	'<style>:host(:not(.x)){} ::slotted(.is-active){} :host(:focus-visible:not(:focus)) .btn{}</style><slot></slot><button class=btn></button>'
	</script>`)
	raw := p.js(StatesJS() + "\n" + `window.__agnt_cssstates.extract({variants:[
	{family:"button",fp:"a",examples:["#h"]},{family:"button",fp:"b",examples:[{host:"#h",selector:".btn"}]}]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	sum := st.States()
	if !slices.Equal(sum.ShadowScoped, []string{"::slotted(.is-active)"}) || len(sum.Unresolvable) != 0 || len(sum.Unsatisfiable) != 1 ||
		!hasWitness(sum.Families[0].Variants[0], "self.class.x=off") || len(sum.Families[0].Variants[1].Dims) != 0 {
		t.Fatal(sum)
	}
}

func TestStates_NamedGroupAndElementPrefix(t *testing.T) {
	p := stateHTML(t, `<style>
	.group\/card:hover .btn{} :where(.group\/card):hover .btn{} :is(.group\/card):hover .btn{}
	.btn:is(:where(.group\/card):hover *){} .card__button--busy{} .card__other--busy{}
	</style><div class="group/card"><button class="btn card__button"></button></div>`)
	v := stateRead(t, p, nil, []string{".btn"}).Variants[0]
	stateIDs(t, v, `ancestor(.group\/card).pseudo.hover`, "self.class.card__button--busy")
	if v.Dims[0].Rules != 4 || !v.Dims[1].PrefixOnly || v.Dims[1].Confidence != "low" {
		t.Fatal(v)
	}
}

func TestStates_DirectAndImportedHeaders(t *testing.T) {
	base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, ".btn{}")
	}))
	parent, child := base+"/parent.css", base+"/child.css"
	for _, order := range [][2]string{{parent, child}, {child, parent}} {
		p := stateHTML(t, fmt.Sprintf(`<link rel=stylesheet href="%s"><link rel=stylesheet href="%s"><button class=btn></button>`, order[0], order[1]))
		raw := p.js(StatesJS() + "\nwindow.__agnt_cssstates.extract(" + s0JSON(s0Params{
			"headerKeys": []string{parent, child, child},
			"texts":      map[string]string{parent: `@import "child.css" layer(foo bar); @import "child.css" supports(bad syntax); @import "child.css" layer(foo.bar);`, child: ".btn:hover{}"},
			"variants":   []s0Params{{"family": "button", "fp": "a", "examples": []string{".btn"}}},
		}) + ")")
		page, err := ParseBrowserStatesPage(raw)
		s0Check(t, err)
		v := classifiedPage(t, page).Variants[0]
		if !slices.Equal(page.Sheets.Unread, []string{"invalid layer(): " + parent, "invalid supports(): " + parent}) || len(v.Witnesses) != 2 || !slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool { return slices.Equal(w.At, []string{"@layer foo.bar"}) }) {
			t.Fatal(page)
		}
	}
}

func TestStates_MediaExpansionBound(t *testing.T) {
	page := stateFixture(t, "@media "+strings.Repeat("(pointer),", 128)+"(hover){.btn:hover{}} .btn:active{}")
	stateIDs(t, page.Variants[0], "self.pseudo.active")
	if page.Counts["mediaSkipped"] != 1 || page.Counts["media.unparsed"] != 1 || page.Counts["witnessesCut"] != 0 {
		t.Fatal(page)
	}
}

func TestStates_TextTraversalBounds(t *testing.T) {
	base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, ".btn{}")
	}))
	p := stateHTML(t, `<link rel=stylesheet href="`+base+`/main.css">`)
	// Observe retained traversal keys in the reader's own realm. Long
	// contexts are distinct but must not remain in a Set as serialized CSS.
	raw := p.js(StatesJS() + "\n" + `(()=>{
	const add=Set.prototype.add;
	let longKeys=0;
	Set.prototype.add=function(k) {
	  if(typeof k==='string' && k.includes('@layer ') && k.length>200) longKeys++;
	  return add.call(this,k);
	};
	try {
	  const texts={},base=new URL('.',document.styleSheets[0].href);
	  texts[base+'main.css']=Array.from({length:17},(_,i)=>'@import "child.css" layer('+'a'.repeat(300)+i+');').join('');
	  texts[base+'child.css']=' '.repeat(1024*1024);
	  const page=window.__agnt_cssstates.extract({texts});
	  return {longKeys,cut:page.counts.sheetsCut,read:page.sheets.read};
	} finally { Set.prototype.add=add; }
	})()`)
	got := s0Decode[map[string]int](t, raw)
	if got["longKeys"] != 0 || got["cut"] != 2 || got["read"] != 16 {
		t.Fatal(got)
	}
}

func TestStates_QualifiedFunctionalContext(t *testing.T) {
	p := stateHTML(t, `<style>.panel:is(.outer .group):hover .btn{} :where(.outer .group:active).panel > .btn{}</style>
 <section class=outer><div class="panel group"><button id=in class=btn></button><div class=group><button id=nested class=btn></button></div></div>
 <div class=group><button id=out class=btn></button></div></section>`)
	v := stateRead(t, p, nil, []string{"#in"}, []string{"#nested"}, []string{"#out"}).Variants
	hover, active := "ancestor(.panel:is(.outer .group)).pseudo.hover", "ancestor(:where(.outer .group).panel).pseudo.active"
	stateIDs(t, v[0], hover, active)
	stateIDs(t, v[1], hover)
	stateIDs(t, v[2])
	for _, d := range v[0].Dims {
		want := ContextPath{"descendant", ":scope *"}
		if d.ID == active {
			want = ContextPath{"child", ":scope > *"}
		}
		if !slices.Equal(d.Paths, []ContextPath{want}) || !slices.ContainsFunc(v[0].Witnesses, func(w StateWitness) bool { return w.Contexts[d.ID] == want }) {
			t.Fatal(v)
		}
	}
}

func TestStates_RecursiveNegationAndStructuralPrecedence(t *testing.T) {
	p := stateHTML(t, `<style>
 .card:not(.is-open) .btn:hover{} .card:not(:where(.is-open)) .btn:hover{}
 .card:not(:is(:where(.primary))) .btn:focus{}
 .btn:empty[data-💡]{} .btn[data-💡]:where(:first-child){}
 .btn[title=":empty"]:active{}
 </style><div class=card><button class=btn title=":empty"></button></div>`)
	sum := stateSummary(t, p)
	stateIDs(t, sum.Families[0].Variants[0], "self.pseudo.active")
	if sum.Complete || sum.Counts["unsupported"] != 3 || sum.Counts["structural"] != 2 || sum.Counts["unresolved"] != 0 {
		t.Fatal(sum)
	}
	p.js(`document.querySelector('style').textContent='.btn:empty[data-💡]{}'`)
	if s := stateSummary(t, p); !s.Complete || len(s.Structural) != 1 {
		t.Fatal(s)
	}
}

func TestStates_IndependentBranchBudgets(t *testing.T) {
	p := stateHTML(t, `<style>.btn{}</style><button class=btn></button>`)
	// Supply CSSOM text directly to avoid parser-specific stylesheet length limits.
	for _, reverse := range []bool{false, true} {
		selectors := []string{".btn:hover", "#" + strings.Repeat("a", 40000), "." + strings.Repeat("b", 65536), "#" + strings.Repeat("c", 40000), "." + strings.Repeat("d", 65536), ".btn:active"}
		if reverse {
			slices.Reverse(selectors)
		}
		p.js(`Object.defineProperty(document.styleSheets[0].cssRules[0],"selectorText",{configurable:true,value:` + s0JSON(strings.Join(selectors, ", ")) + `}) && true`)
		sum := stateSummary(t, p)
		stateIDs(t, sum.Families[0].Variants[0], "self.pseudo.active", "self.pseudo.hover")
		if sum.Complete || sum.Counts["unresolved"] != 2 || sum.Counts["unmatchedStatic"] != 2 || sum.Counts["rules"] != 1 {
			t.Fatal(sum.Counts)
		}
	}
}

func TestStates_ObservationAndCompoundBudgets(t *testing.T) {
	p := stateHTML(t, `<style>.btn:active{}</style><button class=btn></button>
 <script>
 const b=document.querySelector('button');
 b.className+=' '+Array.from({length:50010},(_,i)=>'x'+i).join(' ');
 b.setAttribute('data-extra','1');
 Object.defineProperty(document.styleSheets[0].cssRules[0],'selectorText',{value:'.btn'+':hover'.repeat(4097)+',.btn:active'});
 </script>`)
	s := stateSummary(t, p)
	if s.Complete || s.Counts["compoundTermsCut"] != 1 || s.Counts["observationEntriesCut"] != 12 || s.Counts["attrCountsCut"] != 1 || s.Counts["unresolved"] != 1 {
		t.Fatal(s.Counts)
	}
	stateIDs(t, s.Families[0].Variants[0], "self.pseudo.active")
}

func TestStates_AttributeASCIIOnly(t *testing.T) {
	p := stateHTML(t, `<style>.btn[DATA-Ä]{} .btn[data-ä]{} .btn[DATA-Ä=A]{} .btn[data-ä=B]{} .btn[DATA-Ö]{}</style>
 <button id=a class=btn data-Ä=A data-Ö></button><button id=b class=btn data-Ä=A data-ä=B data-Ö></button>`)
	v := stateRead(t, p, nil, []string{"#a", "#b"}).Variants[0]
	stateIDs(t, v, "self.attr.data-Ä", "self.attr.data-ä")
	if !hasWitness(v, "self.attr.data-Ä==A") || !hasWitness(v, "self.attr.data-ä==B") || hasWitness(v, "self.attr.data-Ä=present") || !hasWitness(v, "self.attr.data-ä=present") {
		t.Fatal(v)
	}
}

func TestStates_ScopeBacktrackingAndUnmatched(t *testing.T) {
	p := stateHTML(t, `<style>@scope (.outer) { @scope (.inner) to (.stop) {
 :scope > .inner > .btn:hover{} input:active{}
 }} div.is-active{} div.has-x:hover{}</style>
 <div class=outer><div class=inner><div class=inner><button class=btn></button></div></div></div>`)
	sum := stateSummary(t, p)
	stateIDs(t, sum.Families[0].Variants[0], "self.pseudo.hover")
	if sum.Counts["unmatched"] != 3 || sum.Counts["unmatchedScopedGlobal"] != 1 || len(sum.UnmatchedStatic)+len(sum.Unresolvable)+len(sum.Global) != 0 || sum.Complete {
		t.Fatal(sum)
	}
	p.js(`document.querySelector('style').textContent="div.is-active{}"`)
	if sum = stateSummary(t, p); !sum.Complete || sum.Counts["unmatched"] != 1 || sum.Counts["unresolvable"] != 0 {
		t.Fatal(sum)
	}
}

func TestStates_TypeOnlyConfidenceAndFocusConjunction(t *testing.T) {
	p := stateHTML(t, `<style>button:not(.muted){} button[type=submit]:disabled{} .btn:focus:focus-visible{}</style>
 <button type=submit class=btn id=a></button><button type=submit class=btn id=b></button><button type=submit class=btn id=c></button>`)
	v := stateRead(t, p, nil, []string{"#a", "#b", "#c"}).Variants[0]
	for _, d := range v.Dims {
		if d.BaseClass == "" && d.Confidence != "medium" {
			t.Error(d)
		}
	}
	if len(v.Dims) != 4 || !hasWitness(v, "self.class.muted=off") || !hasWitness(v, "self.pseudo.disabled=on") || !hasWitness(v, "self.pseudo.focus=on", "self.keyboard-focus=on") {
		t.Fatal(v)
	}
}

func TestStates_MediaRangeAndNegatedSupportsImports(t *testing.T) {
	base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, ".btn{}")
	}))
	parent, child := base+"/parent.css", base+"/child.css"
	p := stateHTML(t, `<link rel=stylesheet href="`+parent+`"><button class=btn></button>`)
	page := stateRead(t, p, map[string]string{
		parent: `@layer été; @import "child.css" supports(content: ")"); @import "child.css" supports(not selector(:focus-visible));
  @import "child.css" supports(not font-tech(color-COLRv1));
  @import "child.css" supports(not font-format(woff2));
  @import "child.css" (768px < width > 1024px);
  @import "child.css" (1024px >= width > 768px);`,
		child: ".btn:hover{}",
	}, []string{".btn"})
	v := page.Variants[0]
	if len(page.Sheets.Unread) != 0 || len(page.MediaUnparsed) != 1 || !strings.Contains(page.MediaUnparsed[0], "768px") || len(v.Witnesses) != 5 || !hasWitness(v, "media.width=768px<width<=1024px", "self.pseudo.hover=on") {
		t.Fatalf("%+v %+v", page, v)
	}
}

func TestStates_EmptyFunctionsAndInvalidContainer(t *testing.T) {
	p := stateHTML(t, `<style>.btn{} @container card (width > 1px){.btn:checked{}}</style>
 <button class=btn></button><script>
 const rules=document.styleSheets[0].cssRules;
 Object.defineProperty(rules[0],"selectorText",{value:".btn:is():hover,.btn:where():focus,::slotted(),.btn:active"});
 Object.defineProperty(rules[1],"containerQuery",{value:"()"});
 </script>`)
	s := stateSummary(t, p)
	stateIDs(t, s.Families[0].Variants[0], "self.pseudo.active")
	if s.Complete || s.Counts["unsupported"] != 4 || s.Counts["rejectedDims"] != 0 {
		t.Fatal(s)
	}
}

func TestStates_ParentProductCuts(t *testing.T) {
	p := stateHTML(t, `<style>.btn { &:hover, &:active {color:red} }</style><button class=btn></button>
 <script>
 const parents=['.btn',...Array.from({length:259},(_,i)=>'.p'+i)];
 Object.defineProperty(document.styleSheets[0].cssRules[0],'selectorText',{value:parents.join(',')});
 </script>`)
	sum := stateSummary(t, p)
	stateIDs(t, sum.Families[0].Variants[0], "self.pseudo.active", "self.pseudo.hover")
	if sum.Complete || sum.Counts["nestingCut"] != 8 || sum.Counts["rules"] != 2 || sum.Counts["unmatchedStatic"] != 259 {
		t.Fatal(sum.Counts)
	}
}

func TestStates_GlobalBrowserRoundTrip(t *testing.T) {
	p := stateHTML(t, `<style>@container card (width > 1px) { @media (768px < width <= 1024px) and (hover:hover) {
 button[data-key^=abc]:focus-visible::before{} button:not([hidden]):active{}
 }}</style>`)
	raw := p.js(StatesJS() + "\nwindow.__agnt_cssstates.extract()")
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	if len(page.GlobalWitnesses) != 2 {
		t.Fatalf("%s", raw)
	}
	saved, err := json.Marshal(page)
	s0Check(t, err)
	restored, err := ParseStatesPage(saved)
	s0Check(t, err)
	if !reflect.DeepEqual(page.GlobalWitnesses, restored.GlobalWitnesses) || restored.Counts["rejectedDims"] != 0 {
		t.Fatalf("before %+v after %+v", page, restored)
	}
	st := stateStore(t)
	st.AddWithStates(PageObs{URL: "/", V: 1}, time.Now(), restored)
	if sum := st.States(); !sum.Complete || sum.LowShare != 1 || len(sum.Global) != 2 {
		t.Fatal(sum)
	}
}

func TestStates_R4Structural(t *testing.T) {
	p := stateHTML(t, `<style>.btn:is(:hover,:first-child){} .btn:where(:hover,:has(b)){} .btn:is(`+strings.Repeat(":active,", 257)+`:focus):has(i){}</style><button class=btn></button>`)
	s := stateSummary(t, p)
	if !s.Complete || s.Counts["structural"] != 3 || len(s.Families[0].Dims) != 0 || len(s.Families[0].Variants[0].Witnesses) != 0 {
		t.Fatal(s.Counts, s.Cuts)
	}
}

func TestStates_R4Predicates(t *testing.T) {
	p := stateHTML(t, `<style>.btn:focus:not(:focus-within){} button:focus-visible:not(:focus-within){} .group:focus:not(:focus-within) .btn{} .btn:checked:indeterminate{} input:checked:indeterminate{}
 .btn:not(:where(.muted)){} .group:hover .btn{} :where(.group:hover) .btn{} .outer > .dark > .group:hover .btn{}
 </style><div class=outer><div><div class=group><button class=btn></button></div></div></div>`)
	s := stateSummary(t, p)
	if s.Counts["unsatisfiable"] != 5 || len(s.GlobalWitnesses) != 0 {
		t.Error(s.Counts, s.GlobalWitnesses)
	}
	v := s.Families[0].Variants[0]
	if !hasWitness(v, "self.class.muted=off") {
		t.Error(v.Witnesses)
	}
	stateIDs(t, v, "ancestor(.group).pseudo.hover", "ancestor(.outer > * > .group).pseudo.hover", "ancestor(.outer > .dark).class.dark", "self.class.muted")
}

func TestStates_R4GlobalLimits(t *testing.T) {
	var choices []string
	for i := 0; i < 65; i++ {
		choices = append(choices, fmt.Sprintf("[data-x=v%d]", i))
	}
	p := stateHTML(t, "<style>button:is("+strings.Join(choices, ",")+"){}</style>")
	s := stateSummary(t, p)
	if len(s.GlobalWitnesses) != 64 || s.Counts["witnessesCut"] != 1 || s.Complete {
		t.Error(len(s.GlobalWitnesses), s.Counts)
	}
	p.js(`document.querySelector('style').textContent='button:focus:not(:focus){}'.repeat(4001)+'a:hover{}'`)
	s = stateSummary(t, p)
	if !slices.Equal(s.Global, []string{"a:hover"}) {
		t.Error(s.Counts, s.Global)
	}
}

func TestStates_R4Unicode(t *testing.T) {
	value := strings.Repeat("界", 23000)
	p := stateHTML(t, `<style>.btn[title="`+value+`"]:hover{}</style><button class=btn title="`+value+`"></button>`)
	s := stateSummary(t, p)
	if !s.Complete || len(s.Families[0].Dims) != 1 {
		t.Fatal(s.Counts, s.Cuts)
	}
}

func TestStates_R4ShadowAndCheckbox(t *testing.T) {
	p := stateHTML(t, `<input type=checkbox checked><div id=h></div><script>
 document.querySelector("input").indeterminate=true;
 h.attachShadow({mode:"open"}).innerHTML="<style>button:hover{}</style><button>Click</button>"</script>`)
	if string(p.js(`document.querySelector("input").checked && document.querySelector("input").matches(":indeterminate:not(:checked)")`)) != "true" {
		t.Error("unexpected Chrome checkbox pseudo-class semantics")
	}
	raw := p.js(StatesJS() + `
 window.__agnt_cssstates.extract({variants:[{family:"button",fp:"a",examples:[{host:"#h",selector:"button"}]}]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	if len(page.Global) != 0 {
		t.Fatal(page.Global)
	}
	stateIDs(t, classifiedPage(t, page).Variants[0], "self.pseudo.hover")
}

func TestStates_R4ShadowImports(t *testing.T) {
	base := s0Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		if r.URL.Path == "/parent.css" {
			fmt.Fprint(w, `@import "child.css";`)
		} else {
			fmt.Fprint(w, ".btn:hover{}")
		}
	}))
	parent, child := base+"/parent.css", base+"/child.css"
	p := stateHTML(t, `<div></div><div></div><script>for(const h of document.querySelectorAll("div"))h.attachShadow({mode:"open"}).innerHTML='<link rel=stylesheet href="`+parent+`">'</script>`)
	raw := p.js(StatesJS() + "\nwindow.__agnt_cssstates.extract(" + s0JSON(s0Params{"headerKeys": []string{parent, child, parent, child}, "texts": map[string]string{parent: `@import "child.css";`, child: ".btn:hover{}"}}) + ")")
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	if len(page.Sheets.Unread) > 0 || page.Sheets.Read != 4 {
		t.Fatal(page.Sheets)
	}
}

func TestStates_R4PredicateSyntax(t *testing.T) {
	p := stateHTML(t, `<style>.btn[\64 ata-ready]{} .btn[data-x="\a"]{} .btn:not(:is(.busy)){} .btn[data-y="\200b"]{}</style><button class=btn></button>`)
	s := stateSummary(t, p)
	if s.Counts["rejectedDims"] != 0 || s.Counts["unresolved"] != 2 {
		t.Error(s.Counts)
	}
	v := s.Families[0].Variants[0]
	if !hasWitness(v, "self.class.busy=off") || !hasWitness(v, "self.attr.data-ready=present") {
		t.Error(v)
	}
}

func TestStates_NormalizedWitnessLimits(t *testing.T) {
	p := stateHTML(t, "<style>"+strings.Repeat(".btn{}", 4001)+".btn"+strings.Repeat(":is(:active,:focus)", 7)+"{}.btn:hover,.btn:hover{}button:hover,button:hover{}</style><button class=btn></button>")
	s := stateSummary(t, p)
	v := s.Families[0].Variants[0]
	if !s.Complete || len(v.Witnesses) != 4 || !hasWitness(v, "self.pseudo.focus=on") || len(s.GlobalWitnesses) != 1 || s.Counts["witnessesDedup"] != 127 {
		t.Fatal(s.Counts, len(v.Witnesses), len(s.GlobalWitnesses))
	}
}

func TestStates_FunctionalContextAndStructuralPrecedence(t *testing.T) {
	deep := strings.Repeat(":is(", 34) + ":first-child" + strings.Repeat(")", 34)
	p := stateHTML(t, "<style>.panel:is(.group:hover .wrap) .btn{} button:is(input):hover{} .btn"+deep+"{}</style>"+`<div class=group><div class="wrap panel"><div class=group><div class=wrap><button class=btn></button></div></div></div></div>`)
	s := stateSummary(t, p)
	if len(s.Global) != 0 || len(s.Structural) != 1 || s.Counts["depthCut"] != 0 {
		t.Fatal(s.Counts, s.Global)
	}
	w := s.Families[0].Variants[0].Witnesses[0]
	path := w.Contexts["ancestor(.group).pseudo.hover"].Path
	if string(p.js(`Array.from(document.querySelectorAll('.group'),g=>!!g.querySelector(`+s0JSON(path)+`))`)) != "[true,false]" {
		t.Fatal(path)
	}
}

func TestStates_ShadowTypeOwnership(t *testing.T) {
	p := stateHTML(t, `<div id=h></div><script>h.attachShadow({mode:"open"}).innerHTML="<style>:host(:hover){} input:disabled{} :host(:focus) :is(.peer + .btn){}</style><i class=peer></i><button class=btn></button>"</script>`)
	raw := p.js(StatesJS() + `
 window.__agnt_cssstates.extract({variants:[{family:"button",fp:"a",examples:[{host:"#h",selector:"button"}]},{family:"host",fp:"b",examples:["#h"]}]})`)
	page, err := ParseBrowserStatesPage(raw)
	s0Check(t, err)
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	s := st.States()
	if s.Complete || s.Counts["unmatchedShadowType"] != 1 || len(s.Families[0].Dims) != 0 || !hasWitness(s.Families[1].Variants[0], "self.pseudo.hover=on") || !strings.Contains(strings.Join(s.Unsupported, " "), "multi-hop context") {
		t.Fatal(s.Counts, s.Families, s.Unsupported)
	}
}

func TestStates_ThinStandaloneConjunction(t *testing.T) {
	p := stateHTML(t, `<style>.btn--primary:hover{}</style><button class="btn btn--primary"></button><button class=btn id=b></button>`)
	v := stateRead(t, p, nil, []string{".btn--primary", "#b"}).Variants[0]
	if len(v.Witnesses) != 1 || v.Witnesses[0].Confidence != "medium" {
		t.Fatal(v)
	}
}
