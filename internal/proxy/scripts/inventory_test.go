package scripts

import (
	"regexp"
	"strings"
	"testing"
)

// TestInventoryScriptContract is the always-on source guard for inventory.js:
// its caps, that it is idle until told, and that it reads no field value and
// writes nothing to the page. Behaviour is proven in the JS tier
// (jstest/inventory.test.js) and in Chrome
// (internal/uiinventory/inventory_e2e_test.go).
func TestInventoryScriptContract(t *testing.T) {
	src := moduleScript["inventory"]
	for _, want := range []string{
		"var SLICE_MS = 12;", "var MAX_ELEMENTS = 5000;", "var MAX_VARIANTS = 400;",
		"var MAX_SAMPLES = 5;", "var MAX_CAPTURES_PER_VIEW = 10;", "'inventory_state'",
	} {
		if !strings.Contains(src, want) {
			t.Errorf("inventory.js no longer contains %q; update docs/design/2026-12-14-ui-inventory-pro.md with it", want)
		}
	}
	var code strings.Builder
	for _, line := range strings.Split(src, "\n") {
		code.WriteString(lineComment.ReplaceAllString(line, "$1") + "\n")
	}
	for why, re := range map[string]string{
		"fetches":                `\bfetch\(|XMLHttpRequest|sendBeacon`,
		"patches history":        `history\.(pushState|replaceState)\s*=`,
		"dispatches page events": `\.dispatchEvent\(|\.(click|focus|blur)\(\)`,
		"parses page markup":     `innerHTML|outerHTML|insertAdjacentHTML`,
	} {
		if m := regexp.MustCompile(re).FindString(code.String()); m != "" {
			t.Errorf("inventory.js %s (%s); a measurement must not change the app", why, m)
		}
	}
	// A token's own value is the only .value; an element's is never read. A
	// button input's label comes from its value attribute, tested in the JS tier.
	if got := regexp.MustCompile(`\w+\.value\b`).FindAllString(code.String(), -1); len(got) != 1 || got[0] != "t.value" {
		t.Errorf("inventory.js reads %v; a field's value must never be read", got)
	}
}
