package scripts

import (
	"strings"
	"testing"
)

// TestMutationRedactsPasswordValueAttribute guards the password redaction in
// mutation.js. Attribute tracking is on by default and records old and new
// values; a page that mirrors the typed value into a password field's value
// attribute (React controlled inputs) put the password in the mutation log
// that reaches the agent.
//
// Source guard only: the behaviour is proven in
// jstest/mutation-password.test.js (make test-js).
func TestMutationRedactsPasswordValueAttribute(t *testing.T) {
	src := moduleScript["mutation"]
	if src == "" {
		t.Fatal("mutation module source not embedded")
	}
	for _, want := range []struct{ snippet, why string }{
		{"if (mutation.attributeName === 'value' && utils.isPasswordInput(target)) {", "a password field's value attribute change must be redacted"},
		{"old_value: aOldValue,", "the recorded old value must be the redacted one"},
	} {
		if !strings.Contains(src, want.snippet) {
			t.Errorf("mutation.js: %s (missing %q)", want.why, want.snippet)
		}
	}
}

// TestMarkupSnapshotsRedactPasswordValues pins every place the injected
// scripts serialise page markup, or an element's attribute map, that leaves
// the page: each goes through the utils.js helpers that redact a password
// input's value attribute.
//
// Source guard only: the behaviour is proven in
// jstest/password-markup.test.js (make test-js).
func TestMarkupSnapshotsRedactPasswordValues(t *testing.T) {
	for module, wants := range map[string][]string{
		"utils":         {"function isPasswordInput(el) {", "function passwordSafeOuterHTML(el) {", "function passwordSafeInnerHTML(el) {", "function redactPasswordValueAttrs(clone, original) {", "function exportAttrValue(el, attr) {"},
		"mutation":      {"utils.passwordSafeOuterHTML(node).substring(0, 500)", "utils.passwordSafeOuterHTML(rnode).substring(0, 200)"},
		"accessibility": {"var html = utils.passwordSafeOuterHTML(el);", "utils.passwordSafeOuterHTML(node.element)", "elementRef: true"},
		"audit-dom":     {"var html = utils.passwordSafeOuterHTML(el);"},
		"capture":       {"var html = utils.passwordSafeOuterHTML(document.documentElement);"},
		"design": {
			"state.originalHTML = getUtils().passwordSafeInnerHTML(element);",
			"designState.state.alternatives = [designState.state.originalHTML];",
			"getUtils().redactPasswordValueAttrs(marked, element);",
			"var html = getUtils().passwordSafeOuterHTML(el);",
			"escAttr(getUtils().exportAttrValue(el, a))",
			"getUtils().redactPasswordValueAttrs(c, el);",
			"var inner = getUtils().passwordSafeInnerHTML(element);",
			"html = getUtils().passwordSafeOuterHTML(el).slice(0, 4000);",
		},
		"style-editor": {"kit.getUtils().redactPasswordValueAttrs(clone, parent);", "kit.getUtils().passwordSafeOuterHTML(element)", "var excerpt = kit.getUtils().passwordSafeOuterHTML(el)"},
		"diagnostics":  {"obj.attrs[attr.name] = utils.exportAttrValue(el, attr);"},
		"inspection":   {"attrs[attr.name] = utils.exportAttrValue(el, attr);"},
		"transform":    {"getUtils().exportAttrValue(element, list[i]);"},
	} {
		src := moduleScript[module]
		if module == "style-editor" {
			src = styleEditorJS // served on its own, not in the bundle
		}
		if src == "" {
			t.Fatalf("%s source not embedded", module)
		}
		for _, want := range wants {
			if !strings.Contains(src, want) {
				t.Errorf("%s.js: missing %q", module, want)
			}
		}
	}
}
