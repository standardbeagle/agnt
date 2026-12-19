package publish

import (
	"strings"
	"testing"
)

// A board's markup is publisher-authored. These cases are the input classes
// the sanitizer must close, each with the spelling that most often slips past
// a literal scan.
func TestSanitizeBoardHTMLClosesHostileInputClasses(t *testing.T) {
	cases := []struct{ name, in, mustNot, must string }{
		{"script element", `<div>a<script>alert(1)</script></div>`, "script", "<div>a</div>"},
		{"uppercase script", `<SCRIPT>alert(1)</SCRIPT><p>x</p>`, "alert", "<p>x</p>"},
		{"event handler", `<p onclick="x()" onMouseOver="y()">t</p>`, "onclick", "<p>t</p>"},
		{"inline style attribute", `<p style="color:red">t</p>`, "style", "<p>t</p>"},
		{"style element", `<style>*{display:none}</style><p>t</p>`, "display", "<p>t</p>"},
		{"meta refresh", `<meta http-equiv="refresh" content="0;url=https://evil.example"><p>t</p>`, "refresh", "<p>t</p>"},
		{"base", `<base href="https://evil.example/"><a href="/x">x</a>`, "evil", `<a href="/x">x</a>`},
		{"link stylesheet", `<link rel="stylesheet" href="https://evil.example/a.css"><p>t</p>`, "evil", "<p>t</p>"},
		{"iframe", `<iframe src="/s/other"></iframe><p>t</p>`, "iframe", "<p>t</p>"},
		{"object and embed", `<object data="x"></object><embed src="x"><p>t</p>`, "object", "<p>t</p>"},
		{"javascript href", `<a href="javascript:alert(1)">x</a>`, "javascript", "<a>x</a>"},
		{"javascript href with leading space and case", `<a href="  JaVaScRiPt:alert(1)">x</a>`, "alert", "<a>x</a>"},
		{"protocol-relative href", `<a href="//evil.example/x">x</a>`, "evil", "<a>x</a>"},
		{"backslash protocol-relative href", `<a href="/\evil.example/x">x</a>`, "evil", "<a>x</a>"},
		{"data html src", `<img src="data:text/html;base64,PHNjcmlwdD4=">`, "data:", "<img/>"},
		{"svg data src", `<img src="data:image/svg+xml;base64,PHN2Zy8+">`, "svg", "<img/>"},
		{"http image", `<img src="http://evil.example/a.png">`, "evil", "<img/>"},
		{"id squatting", `<div id="__agnt_demo_indicator">x</div>`, "id=", "<div>x</div>"},
		{"form is renamed, action dropped", `<form action="https://evil.example" data-b="n1"><input type="text"></form>`, "evil", `<div data-b="n1"><input type="text"/></div>`},
		{"hidden input type", `<input type="hidden" name="x">`, "hidden", `<input name="x"/>`},
		{"noscript mXSS", `<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>`, "onerror", `<img/>&#34;&gt;`},
		{"math namespace", `<math><mi xlink:href="javascript:alert(1)">x</mi></math><p>t</p>`, "javascript", "<p>t</p>"},
		{"svg script", `<svg><script>alert(1)</script><line x1="0" y1="0" x2="1" y2="1"></line></svg>`, "script", `<svg><line x1="0" y1="0" x2="1" y2="1"></line></svg>`},
		{"svg foreignObject", `<svg><foreignObject><p onclick="x()">t</p></foreignObject></svg>`, "foreign", "<svg></svg>"},
		{"svg event attr", `<svg onload="x()" viewBox="0 0 100 100"></svg>`, "onload", `<svg viewbox="0 0 100 100"></svg>`},
		{"bad data-b", `<div data-b="x&quot; onclick=&quot;y">t</div>`, "onclick", "<div>t</div>"},
		{"comment", `<!-- <script>x</script> --><p>t</p>`, "script", "<p>t</p>"},
		{"target blank gets rel", `<a href="https://example.com" target="_blank">x</a>`, "", `<a href="https://example.com" target="_blank" rel="noopener noreferrer">x</a>`},
		{"unknown element unwrapped", `<custom-el><b>kept</b></custom-el>`, "custom", "<b>kept</b>"},
		{"page anchor id kept", `<section class="agb-page" id="page-pricing">x</section>`, "", `<section class="agb-page" id="page-pricing">x</section>`},
		{"page id with a foreign prefix", `<section id="page-">x</section><div id="__agnt_x">y</div><div id="page-A">z</div>`, "id=", `<section>x</section><div>y</div><div>z</div>`},
		{"page id breaking out", `<div id="page-a&quot; onclick=&quot;x">y</div>`, "onclick", "<div>y</div>"},
		{"component node key", `<div data-m="n7" data-k="instance">y</div><div data-m="a b">z</div>`, "a b", `<div data-m="n7" data-k="instance">y</div><div>z</div>`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := SanitizeBoardHTML(c.in)
			if err != nil {
				t.Fatalf("sanitize: %v", err)
			}
			if c.mustNot != "" && strings.Contains(strings.ToLower(got), strings.ToLower(c.mustNot)) {
				t.Fatalf("output still contains %q: %s", c.mustNot, got)
			}
			if got != c.must {
				t.Fatalf("got  %s\nwant %s", got, c.must)
			}
			again, _ := SanitizeBoardHTML(got)
			if again != got {
				t.Fatalf("not a fixed point:\n once  %s\n twice %s", got, again)
			}
		})
	}
}

// The board editor's own output survives intact: frames, stencils, the
// placeholder cross, data-b keys that the CSS targets.
func TestSanitizeBoardHTMLKeepsWhatTheEditorRenders(t *testing.T) {
	in := `<div data-b="root" data-k="frame" class="agb wf"><nav data-b="n2" data-k="stencil" class="s-navbar">` +
		`<span class="s-logo">Brand</span><a class="s-link" href="#">Home</a></nav>` +
		`<div data-b="n3" data-k="image" class="s-image"><svg class="s-x" preserveAspectRatio="none" viewBox="0 0 100 100">` +
		`<line x1="0" y1="0" x2="100" y2="100" vector-effect="non-scaling-stroke"></line></svg><span class="s-caption">Hero</span></div>` +
		`<table><tbody><tr><th>Name</th><td>Alpha</td></tr></tbody></table></div>`
	got, err := SanitizeBoardHTML(in)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`data-b="root"`, `data-k="frame"`, `class="agb wf"`, `<nav data-b="n2"`, `href="#"`,
		`<svg class="s-x" preserveaspectratio="none" viewbox="0 0 100 100">`, `x2="100"`, `vector-effect="non-scaling-stroke"`, `<th>Name</th>`} {
		if !strings.Contains(got, want) {
			t.Fatalf("editor markup lost %q:\n%s", want, got)
		}
	}
}

func TestBoardCSSRule(t *testing.T) {
	ok := []string{
		`.agb [data-b="n1"]{display:grid;grid-template-areas:"a b" "c d";}`,
		`@media (min-width: 768px){.agb [data-b="n1"]{gap:8px;}}`,
		`.agb .x{background:url(data:image/png;base64,iVBOR)}`,
		`.agb .x{background:url( "data:image/png;base64,iVBOR" )}`,
		`.agb .s-toggle::after{content:"";}`,
	}
	for _, css := range ok {
		if err := checkBoardCSS(css); err != nil {
			t.Fatalf("legitimate board CSS refused: %q: %v", css, err)
		}
	}
	bad := map[string]string{
		`p{}</style><script>alert(1)</script>`:                              "'<'",
		`p{color:\72 ed}`:                                                   "backslash",
		`@import url(data:image/png;base64,x);`:                             "@import",
		`@IMPORT "x.css";`:                                                  "@import",
		`p{background:url(https://evil.example/a.png)}`:                     "url()",
		`p{background:url('//evil.example/a.png')}`:                         "url()",
		`p{background:URL( javascript:alert(1) )}`:                          "url()",
		`p{background:url(data:text/html,<b>)}`:                             "'<'",
		`p{background:image-set("https://evil.example/a.png" 1x)}`:          "image-set",
		`p{cursor:-webkit-image-set('https://evil.example/c.png' 1x),auto}`: "image-set",
		`p{background:CROSS-FADE("https://evil.example/a.png", red)}`:       "cross-fade",
		`p{background:src ("https://evil.example/a.png")}`:                  "src",
	}
	for css, verdict := range bad {
		err := checkBoardCSS(css)
		if err == nil || !strings.Contains(err.Error(), verdict) {
			t.Fatalf("css %q: got %v, want the %s refusal", css, err, verdict)
		}
	}
}

func boardWalkthrough(html, css string) *PublishedWalkthrough {
	return &PublishedWalkthrough{Version: SchemaV1, ID: "checkout", Title: "Checkout", Board: &Board{HTML: html, CSS: css}}
}

func TestBoardWalkthroughValidation(t *testing.T) {
	good := boardWalkthrough(`<div data-b="root">x</div>`, `.agb{color:red}`)
	if err := good.Validate(); err != nil {
		t.Fatalf("a board needs no steps: %v", err)
	}
	noBoard := &PublishedWalkthrough{Version: SchemaV1, ID: "w", Title: "w"}
	if err := noBoard.Validate(); err == nil || !strings.Contains(err.Error(), "at least one step") {
		t.Fatalf("a walkthrough without a board still needs steps: %v", err)
	}

	withUp := boardWalkthrough(`<p>x</p>`, "")
	withUp.Upstream = &UpstreamConfig{URL: "https://example.com"}
	if err := withUp.Validate(); err == nil || !strings.Contains(err.Error(), "cannot name an upstream") {
		t.Fatalf("board with upstream: %v", err)
	}
	withVS := boardWalkthrough(`<p>x</p>`, "")
	withVS.VariantSet = &VariantSet{Version: SchemaV1, ID: "vs"}
	if err := withVS.Validate(); err == nil || !strings.Contains(err.Error(), "variant set") {
		t.Fatalf("board with variant set: %v", err)
	}

	dirty := boardWalkthrough(`<p onclick="x()">x</p>`, "")
	if err := dirty.Validate(); err == nil || !strings.Contains(err.Error(), "not in sanitized form") {
		t.Fatalf("unsanitized markup must be refused by the validator, got %v", err)
	}
	badCSS := boardWalkthrough(`<p>x</p>`, `p{}</style>`)
	if err := badCSS.Validate(); err == nil || !strings.Contains(err.Error(), "'<'") {
		t.Fatalf("css breakout: %v", err)
	}
	big := boardWalkthrough("<p>"+strings.Repeat("a", MaxBoardHTMLBytes)+"</p>", "")
	if err := big.Validate(); err == nil || !strings.Contains(err.Error(), "exceeds max") {
		t.Fatalf("oversized board: %v", err)
	}
}

// Both publish entry points decode through DecodePublishedWalkthrough, which
// sanitizes a board before validating it: an exported board publishes, and
// what is stored is the sanitized form.
func TestDecodePublishedWalkthroughSanitizesTheBoard(t *testing.T) {
	raw := `{"version":"v1","id":"checkout","title":"Checkout","steps":[],` +
		`"board":{"html":"<div data-b=\"root\" onclick=\"x()\">Pay<script>alert(1)</script></div>","css":".agb{color:red}"}}`
	pw, err := DecodePublishedWalkthrough([]byte(raw))
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if pw.Board.HTML != `<div data-b="root">Pay</div>` {
		t.Fatalf("stored board markup = %s", pw.Board.HTML)
	}
}

func TestExtractBoardExport(t *testing.T) {
	page := "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Check &amp; out</title>\n" +
		"<!-- agnt board (wireframe). -->\n<style>\nbody{margin:0}\n.agb{color:red}\n</style>\n</head>\n<body>\n" +
		"<div data-b=\"root\" class=\"agb wf\"><p>Pay</p></div>\n</body>\n</html>\n"
	title, css, body, err := ExtractBoardExport(page)
	if err != nil {
		t.Fatal(err)
	}
	if title != "Check & out" || css != ".agb{color:red}" || body != `<div data-b="root" class="agb wf"><p>Pay</p></div>` {
		t.Fatalf("title=%q css=%q body=%q", title, css, body)
	}
}

// A multi-page board with components and prototype links, as board.js
// exports it, is already in sanitized form: it publishes unchanged.
func TestSanitizeBoardHTMLKeepsPagesComponentsAndLinks(t *testing.T) {
	in := `<div class="agb-pages"><section class="agb-page" id="page-home"><div data-b="r" data-k="frame" class="agb wf">` +
		`<a class="agb-link" href="#page-pricing"><button data-b="n1" data-k="stencil" class="s-button">See pricing</button></a>` +
		`<div class="s-instance" data-b="i1" data-k="instance"><div class="boxed" data-m="m1" data-k="frame"><h2 data-m="m2" data-k="stencil">Pro</h2></div></div>` +
		`</div></section><section class="agb-page" id="page-pricing"><div data-b="p1" data-k="frame" class="agb wf">Pricing</div></section></div>`
	got, err := SanitizeBoardHTML(in)
	if err != nil {
		t.Fatal(err)
	}
	if got != in {
		t.Fatalf("the export changed:\n got  %s\n want %s", got, in)
	}
	if err := checkBoardCSS(`.agb-page{display:none}.agb-page:first-child,.agb-page:target{display:block}.agb-pages:has(.agb-page:target) .agb-page:first-child:not(:target){display:none}a.agb-link{display:contents;color:inherit;text-decoration:none}`); err != nil {
		t.Fatalf("the pages stylesheet is refused: %v", err)
	}
}
