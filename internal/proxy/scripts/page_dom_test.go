package scripts

import (
	"regexp"
	"strings"
	"testing"
)

// pageReaders are the auditors and analyzers: modules that read the HOST PAGE
// to judge it. Each must read it through window.__devtool_page (page-dom.js),
// whose functions state their root: the host app's document resolved through
// __devtool_context, light DOM, agnt's own injection (#__devtool-root and its
// shadow tree, #__devtool-* / data-agnt-* nodes, agnt's sheets, --agnt-* /
// --devtool-* properties) excluded.
//
// Not listed, deliberately: page-dom itself; agnt-UI modules that work on
// agnt's own root (indicator*, ui-kit, toast, sketch, overlay, ...);
// variant-engine (the public-plane overlay renderer: it writes its own
// markers and reads nothing to grade); impeccable-detect (vendored, checked
// separately below: its `document` is rebound to the page view).
var pageReaders = []string{
	"accessibility", "audit-utils", "audit-report", "audit-dom", "audit-css",
	"audit-security", "audit-performance", "audit-api", "audit-loading",
	"audit-animations", "audit-design", "audit-quality",
	"diagnostics", "layout", "inspection", "page-structure",
	"responsive", "responsive-risk", "text-fragility",
	"design", "palette", "design-lib", "design-lib-walk",
}

var directPageAccess = []*regexp.Regexp{
	regexp.MustCompile(`(^|[^.\w$])document\.querySelector`),
	regexp.MustCompile(`(^|[^.\w$])document\.(body|documentElement|styleSheets)\b`),
	regexp.MustCompile(`(^|[^.\w$])document\.elementsFromPoint\b`),
	regexp.MustCompile(`(^|[^.\w$])document\.elementFromPoint\b`),
	regexp.MustCompile(`(^|[^.\w$])document\.(images|links|forms|scripts|all)\b`),
	regexp.MustCompile(`(^|[^.\w$])getComputedStyle\(`),
	regexp.MustCompile(`(^|[^.\w$])window\.getComputedStyle\(`),
}

// stripLineComment drops a // comment (not a URL's //) so prose that names
// document.body does not trip the guard.
var lineComment = regexp.MustCompile(`(^|[^:'"\\])//.*$`)

// TestAuditorsReadThePageThroughPageDom is the always-on source guard for the
// page-access layer: no auditor or analyzer reaches the page with
// document.querySelector*, document.body / documentElement / styleSheets,
// document.elementFromPoint / elementsFromPoint or a bare getComputedStyle.
// Behaviour (agnt's root, tokens and sheets ignored by every audit while a
// real host-page issue beside them still fires) is proven in the JS tier:
// jstest/page-dom.test.js.
func TestAuditorsReadThePageThroughPageDom(t *testing.T) {
	for _, name := range pageReaders {
		src, ok := moduleScript[name]
		if !ok {
			t.Errorf("page reader %q is not an embedded module", name)
			continue
		}
		for i, line := range strings.Split(src, "\n") {
			trim := strings.TrimSpace(line)
			if strings.HasPrefix(trim, "//") || strings.HasPrefix(trim, "*") || strings.HasPrefix(trim, "/*") {
				continue
			}
			code := lineComment.ReplaceAllString(line, "$1")
			for _, re := range directPageAccess {
				if re.MatchString(code) {
					t.Errorf("%s.js:%d reads the page directly (%s); use window.__devtool_page: %s", name, i+1, re, trim)
				}
			}
		}
	}
}

// TestPageDomRootContract pins the module surface and that every function's
// root is documented, plus its load position before every consumer.
func TestPageDomRootContract(t *testing.T) {
	for _, needle := range []string{
		"window.__devtool_page = build(hostWindow)",
		"ROOT CONTRACT",
		"window.__devtool_context",
		"Light DOM only",
		"--agnt-* / --devtool-*",
		"win: win", "doc: doc", "root: doc",
		"html: function()", "body: function()",
		"query: function(sel, from)", "queryAll: function(sel, from)", "walk: function(fn, opts)",
		"isAgntNode: isAgntNode", "styleSheets: function()", "cssRules: function()", "customProperties: function()",
		"computed: function(el, pseudo)", "elementsFromPoint: function(x, y)", "rect: function(el)",
		"selectorFor: function(el)", "forWindow: function(w)", "agntRoot: function()", "view: function()",
	} {
		if !strings.Contains(pageDomJS, needle) {
			t.Errorf("page-dom.js missing %q", needle)
		}
	}
	idx := map[string]int{}
	for i, m := range moduleOrder {
		idx[m.name] = i
	}
	for _, name := range pageReaders {
		if !strings.Contains(moduleScript[name], "window.__devtool_page") {
			continue // modules with no page read at all
		}
		if idx[name] <= idx["page-dom"] {
			t.Errorf("%s loads before page-dom", name)
		}
	}
}

// TestAuditDesign_ReadsThePageThroughPageDom: the vendored Impeccable detector
// keeps its generated text, so instead of rewriting 140 call sites its IIFE
// rebinds `document` to __devtool_page.view() and strips agnt from the two
// raw reads (the regex corpus clone, the custom-property map). Re-vendoring
// that drops the patch fails here. Behaviour is proven in the JS tier
// (jstest/page-dom.test.js, jstest/impeccable-occlusion.test.js).
func TestAuditDesign_ReadsThePageThroughPageDom(t *testing.T) {
	for _, needle := range []string{
		"const document = __agntPage ? __agntPage.view() : window.document;",
		"stripAgntFromClone(docClone); // agnt patch",
		"if (AGNT_PROP_RE.test(prop)) continue; // agnt patch",
	} {
		if !strings.Contains(impeccableDetectJS, needle) {
			t.Errorf("impeccable-detect.js lost agnt patch %q", needle)
		}
	}
	if strings.Contains(impeccableDetectJS, "window.document.querySelector") {
		t.Error("impeccable-detect.js bypasses the page view with window.document.querySelector")
	}
}
