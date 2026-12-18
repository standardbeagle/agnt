//go:build chromee2e

package designlib

import (
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func stateHTML(t *testing.T, body string) s0Page {
	t.Helper()
	return s0Load(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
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
	page, err := ParseStatesPage(raw)
	s0Check(t, err)
	if len(page.Variants) != len(examples) {
		t.Fatalf("variants: %s", raw)
	}
	return page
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
	if page.Counts["structural"] == 0 {
		t.Fatal("missing group-has")
	}
}
func TestStates_UniformModifierStillState(t *testing.T) {
	p := stateHTML(t, `<style>.btn.is-loading{opacity:.5}</style><button id=a class="btn is-loading"></button><button id=b class="btn is-loading"></button>`)
	v := stateRead(t, p, nil, []string{"#a", "#b", "#b"}).Variants[0]
	stateIDs(t, v, "self.class.is-loading")
	if v.Examples != 2 || v.Dims[0].Row != 5 || !v.Dims[0].ObservedHere {
		t.Fatalf("%+v", v)
	}
}
func TestStates_StandaloneModifierPrefixIndex(t *testing.T) {
	p := stateFixture(t, `.btn--primary{color:red}.btn2--sm{color:green}`)
	v := p.Variants[0]
	stateIDs(t, v, "self.class.btn--primary")
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), p)
	if d := v.Dims[0]; d.Row != 6 || !d.PrefixOnly || d.ObservedHere || st.States().Families[0].Dims[0].Confidence != "low" {
		t.Fatalf("%+v", d)
	}
}
func TestStates_AttrValueDimension(t *testing.T) {
	p := stateHTML(t, `<style>.btn[data-state]{color:gray}.btn[data-state=open]{color:red}.btn[data-state=closed]{color:blue}</style><button class=btn data-state=open></button>`)
	v := stateRead(t, p, nil, []string{".btn"}).Variants[0]
	stateIDs(t, v, "self.attr.data-state")
	if d := v.Dims[0]; d.Kind != "attr-value" || d.Rules != 2 || !slices.Equal(d.Values, []string{"absent", "closed", "open"}) {
		t.Fatalf("%+v", d)
	}
}
func TestStates_GlobalTypeRule(t *testing.T) {
	p := stateFixture(t, "a:hover{color:blue}")
	stateIDs(t, p.Variants[0])
	if p.Counts["global"] != 1 || p.Counts["unresolvable"] != 0 || !slices.Equal(p.Global, []StateSelector{{"a:hover", ":hover"}}) {
		t.Fatalf("%+v", p)
	}
}
func TestStates_UnresolvableStateOnly(t *testing.T) {
	p := stateFixture(t, "[aria-busy]{color:red}")
	stateIDs(t, p.Variants[0])
	if p.Counts["unresolvable"] != 1 || !slices.Equal(p.Unresolvable, []string{"[aria-busy]"}) {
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
		page.Counts["shadowLocal"] != 1 || !slices.Equal(page.ShadowLocal, []string{".btn:disabled"}) || page.Counts["unresolvable"] != 0 || page.Sheets.Read != 3 || v.Dims[0].PseudoElement != "after" || page.PseudoElements[0] != (StateSelector{".btn::before", "before"}) {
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
	if !slices.ContainsFunc(p.matches(".btn > .x"), func(m s0Match) bool {
		return slices.Contains(m.Rule.NestingSelectors, ".btn") || m.Rule.SelectorList.Text == ".btn > .x"
	}) {
		t.Fatal("CDP did not confirm parent")
	}
}
func TestStates_Harbor(t *testing.T) {
	html, err := os.ReadFile("testdata/harbor/index.html")
	s0Check(t, err)
	css, err := os.ReadFile("testdata/harbor/site.css")
	s0Check(t, err)
	p := stateHTML(t, "<style>"+string(css)+"</style>"+string(html))
	page := stateRead(t, p, nil, []string{".btn-primary"}, []string{".btn-ghost"}, []string{".card"}, []string{".badge"})
	stateIDs(t, page.Variants[0], "self.pseudo.focus", "self.pseudo.hover")
	for _, v := range page.Variants[1:] {
		stateIDs(t, v)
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
	// The relational :is(<state> *) and :where(<state> + *) forms keep their
	// any-of logic on the context dimension they produce.
	if page.Counts["structural"] != 2 || v.Dims[1].Rules != 1 || v.Dims[2].Logic != "any-of" || v.Dims[3].Logic != "none-of" ||
		v.Dims[0].Logic != "any-of" || v.Dims[5].Logic != "any-of" {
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
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	for _, d := range st.States().Families[0].Dims {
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
	if d := p.Variants[0].Dims[0]; d.Logic != "none-of" || d.Row != 5 || p.Counts["structural"] != 1 {
		t.Fatalf("%+v", p)
	}
}

func TestStates_ContextAttributePromotion(t *testing.T) {
	p := stateHTML(t, `<style>.group[data-x^=a] .btn{color:red}.group[data-x=b] .btn{color:blue}.btn[data-y~=word]{color:green}</style><div class=group><button class=btn></button></div>`)
	v := stateRead(t, p, nil, []string{".btn"}).Variants[0]
	stateIDs(t, v, "ancestor(.group).attr.data-x", "self.attr.data-y")
	if !slices.Equal(v.Dims[0].Values, []string{"^=a", "absent", "b"}) || !strings.Contains(v.Dims[0].Sources[0], "op=^=") || v.Dims[1].Kind != "attr-present" || !strings.Contains(v.Dims[1].Sources[0], "op=~=") {
		t.Fatalf("%+v", v)
	}
}

func TestStates_ShadowHostOwnership(t *testing.T) {
	p := stateHTML(t, `<div id=host class=btn><button class=btn id=child></button></div><button class=btn id=other></button><script>
 document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<style>.btn:active{color:red}:host(.x){color:red}:host:hover{color:red}::slotted(.btn:disabled){color:red}</style><slot></slot>'
 </script>`)
	page := stateRead(t, p, nil, []string{"#host"}, []string{"#child"}, []string{"#other"})
	stateIDs(t, page.Variants[0], "self.class.x", "self.pseudo.active", "self.pseudo.hover")
	stateIDs(t, page.Variants[1], "self.pseudo.disabled")
	stateIDs(t, page.Variants[2])
	if page.Counts["shadowScoped"] != 0 || page.Counts["shadowLocal"] != 0 || page.Counts["unresolvable"] != 0 {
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
	for i, v := range page.Variants {
		stateIDs(t, v, "media.hover", "self.class.btn--large")
		if v.Dims[0].PrefixOnly != (i == 0) || v.Dims[1].Row != 6 || v.Dims[1].ObservedHere != (i == 1) || v.Dims[1].PrefixOnly != (i == 0) {
			t.Fatalf("%+v", v)
		}
	}
	st := stateStore(t)
	st.AddWithStates(PageObs{V: 1, URL: "/"}, time.Now(), page)
	if d := st.States().Families[0].Dims[1]; d.Confidence != "high" {
		t.Fatalf("%+v", d)
	}
}

func TestStates_KnownRulesAtLimit(t *testing.T) {
	p := stateHTML(t, `<style>.other{}@media(hover:hover){.btn:hover{color:red}}</style><button class=btn></button>`)
	page := stateRead(t, p, nil, []string{".btn"})
	raw := p.js("window.__agnt_cssstates.extract(" + s0JSON(s0Params{"maxRules": 0, "knownRules": page.RuleKeys[1:], "variants": []s0Params{{"family": "button", "fp": "v", "examples": []string{".btn"}}}}) + ")")
	got, err := ParseStatesPage(raw)
	s0Check(t, err)
	stateIDs(t, got.Variants[0], "media.hover", "self.pseudo.hover")
	if got.Counts["notIndexed"] != 1 || got.Counts["rules"] != 1 {
		t.Fatalf("%+v", got)
	}
}
