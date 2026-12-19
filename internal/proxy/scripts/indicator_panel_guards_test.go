package scripts

import (
	"strings"
	"testing"
)

// Always-on Go source guards for indicator.js panel behaviour PROVEN in the
// vitest + jsdom tier (internal/proxy/scripts/jstest, `make test-js`). Each
// names the JS test that proves it.

func indicatorSrc(t *testing.T) string {
	t.Helper()
	src := moduleScript["indicator"]
	if src == "" {
		t.Fatal("indicator module source not embedded")
	}
	return src
}

// funcBody returns the source of the named function: from its header to the
// next top-level (two-space indented) function header.
func funcBody(t *testing.T, src, header string) string {
	t.Helper()
	start := strings.Index(src, header)
	if start < 0 {
		t.Fatalf("indicator.js: %q not found", header)
	}
	rest := src[start+len(header):]
	if end := strings.Index(rest, "\n  function "); end >= 0 {
		rest = rest[:end]
	}
	return header + rest
}

// TestIndicatorSend_KeepsMessageWhenNotSent — behaviour:
// jstest/indicator-panel-send.test.js. core.send returns false while the
// socket is not open; handleSend used to ignore that and clear the textarea and
// attachments and close the panel, silently losing the message.
func TestIndicatorSend_KeepsMessageWhenNotSent(t *testing.T) {
	body := funcBody(t, indicatorSrc(t), "function sendMessage(text, canSend)")
	sendAt := strings.Index(body, "var sent = core.send('panel_message'")
	checkAt := strings.Index(body, "if (!sent) {")
	clearAt := strings.Index(body, "clearAttachments();")
	if sendAt < 0 || checkAt < sendAt || clearAt < checkAt {
		t.Fatal("sendMessage must capture core.send's result and return on failure before clearing the message")
	}
}

// TestIndicatorTogglePanel_HideTimerIsCancellable — behaviour:
// jstest/indicator-panel-toggle.test.js. Closing used to schedule an anonymous
// 200ms display:none that nothing cancelled, so a close→reopen inside the fade
// (startDesignMode / startResponsiveMode with the module missing) left the
// panel hidden while isExpanded was true, and destroy() inside the fade threw.
func TestIndicatorTogglePanel_HideTimerIsCancellable(t *testing.T) {
	src := indicatorSrc(t)
	body := funcBody(t, src, "function togglePanel(show)")
	mustContain(t, "indicator.js togglePanel", body,
		"state.panelHideTimeout = setTimeout(function() {",
		"if (!state.panel || state.isExpanded) return;",
		"if (!state.panel || !state.isExpanded) return;",
	)
	if n := strings.Count(body, "clearTimeout(state.panelHideTimeout);"); n != 2 {
		t.Errorf("togglePanel clears panelHideTimeout at %d sites, want 2 (show and re-close)", n)
	}
	mustContain(t, "indicator.js destroy", funcBody(t, src, "function destroy()"),
		"clearTimeout(state.panelHideTimeout);")
}

// TestIndicatorCompose_RetiresMountRootNodes — behaviour:
// jstest/indicator-compose-rerender.test.js. The audit menu popover and the
// textarea measurement element are mounted in the mount root, outside the tab
// content that a compose re-render clears, so each panel open used to add
// another of each; popovertarget then resolved to the oldest, detached menu.
func TestIndicatorCompose_RetiresMountRootNodes(t *testing.T) {
	src := indicatorSrc(t)
	dropdown := funcBody(t, src, "function createActionsDropdown()")
	retire := strings.Index(dropdown, "var staleMenu = getInMount(menu.id);")
	mount := strings.Index(dropdown, "mountRoot().appendChild(menu);")
	if retire < 0 || mount < retire {
		t.Error("createActionsDropdown must retire the previous audit menu before mounting a new one")
	}
	measure := funcBody(t, src, "function getMeasureEl()")
	mustContain(t, "indicator.js getMeasureEl", measure,
		"getInMount('__devtool-message-measure')",
		"measureEl.id = '__devtool-message-measure';",
	)
}

// TestIndicatorPreview_HighlightsInContentFrame — behaviour:
// jstest/indicator-preview-content-frame.test.js. Under always-wrap the
// indicator runs in the chrome shell; the element preview used to look the
// selector up in the shell's document, which never holds the page element.
func TestIndicatorPreview_HighlightsInContentFrame(t *testing.T) {
	body := funcBody(t, indicatorSrc(t), "function showAttachmentPreview(")
	mustContain(t, "indicator.js showAttachmentPreview", body,
		"var pageWin = targetWindow();",
		"pageDoc.querySelector(attachment.data.selector)",
	)
	mustNotContain(t, "indicator.js showAttachmentPreview", body,
		" document.querySelector(attachment.data.selector)")
}
