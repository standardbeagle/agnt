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
	return slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool { return slices.Equal(w.All, all) })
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
	if d := v.Dims[0]; d.Row != 6 || !d.PrefixOnly || d.ObservedHere || d.Confidence != "low" {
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
	if !slices.Equal(v.Dims[0].Values, []string{"^=a", "absent", "b"}) || !strings.Contains(strings.Join(v.Dims[0].Sources, " "), "op=^=") || v.Dims[1].Kind != "attr-present" || !strings.Contains(v.Dims[1].Sources[0], "op=~=") {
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
	got, err := ParseStatesPage(raw)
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
		!hasWitness(v, "self.pseudo.hover=off", "self.pseudo.focus=off", "self.class.is-open=off", "self.attr.data-state=open") {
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

func TestStates_NotRelationalNoPositiveAncestor(t *testing.T) {
	v := stateFixture(t, `.btn:not(.group:hover *){}`).Variants[0]
	if !hasWitness(v, "ancestor(.group).pseudo.hover=off") {
		t.Fatalf("%+v", v)
	}
}

func TestStates_TailwindV4ShapesWitnesses(t *testing.T) {
	p := s0Load(t, http.FileServer(http.Dir("testdata/s0/tailwind")), s0HoverFine...)
	page := stateRead(t, p, nil, []string{"#grpchild"}, []string{"#peerlabel"}, []string{"#dark"})
	if !hasWitness(page.Variants[0], "ancestor(.group).pseudo.hover=on", "media.hover=hover") ||
		!hasWitness(page.Variants[1], "sibling(.peer, general).pseudo.checked=on") ||
		!hasWitness(page.Variants[2], "self.attr.data-state=open") {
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
	page := stateRead(t, p, map[string]string{href: `/* @import "missing.css"; */ .btn:hover{content:'@import url(fake.css);'}`}, []string{".btn"})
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
	if v.Examples != 1 || v.UnresolvedExamples != 3 || page.Counts["unresolvedExamples"] != 3 || page.Counts["classCountsCut"] != 2 || page.Counts["witnessesCut"] != 2 {
		t.Fatalf("%+v", page)
	}
}

func TestStates_AtRuleDiagnostics(t *testing.T) {
	page := stateFixture(t, `@starting-style{.btn:active{color:red}}
 @media not (hover:hover) {.btn:hover{color:red}}
 @scope (body) { @layer ui { @supports (display:grid) { .btn:focus{color:blue} } } }`)
	v := page.Variants[0]
	stateIDs(t, v, "self.pseudo.focus", "self.pseudo.hover")
	if len(page.MediaUnparsed) != 1 || page.Counts["media.unparsed"] != 1 || len(page.AtRulesSkipped) != 1 || page.Counts["atRulesSkipped"] != 1 {
		t.Fatalf("%+v", page)
	}
	for _, at := range []string{"@scope", "@layer ui", "@supports"} {
		if !strings.Contains(v.Dims[0].Sources[0], at) || !slices.ContainsFunc(v.Witnesses, func(w StateWitness) bool {
			return slices.Contains(w.All, "self.pseudo.focus=on") && strings.Contains(strings.Join(w.At, " "), at)
		}) {
			t.Fatalf("missing %s: %+v", at, v)
		}
	}
}
