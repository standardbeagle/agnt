package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/provenance"
)

// Tests for formatProxyEventText and all sub-formatters.
// These cover the proxy→overlay leg (formatting for PTY injection).

// ── helpers ─────────────────────────────────────────────────────────────────

func makeEvent(eventType, proxyID string, data interface{}) ProxyEvent {
	b, _ := json.Marshal(data)
	return ProxyEvent{
		Type:    eventType,
		ProxyID: proxyID,
		Data:    json.RawMessage(b),
	}
}

func assertContains(t *testing.T, s, substr string) {
	t.Helper()
	if !strings.Contains(s, substr) {
		t.Errorf("expected %q to contain %q", s, substr)
	}
}

func assertNotContains(t *testing.T, s, substr string) {
	t.Helper()
	if strings.Contains(s, substr) {
		t.Errorf("expected %q NOT to contain %q", s, substr)
	}
}

// ── formatProxyEventText dispatcher ─────────────────────────────────────────

func TestFormatProxyEventText_UnknownTypeReturnsEmpty(t *testing.T) {
	event := makeEvent("unknown_type", "proxy-1", map[string]interface{}{})
	result := formatProxyEventText(event, nil)
	if result != "" {
		t.Errorf("expected empty for unknown type, got %q", result)
	}
}

func TestFormatProxyEventText_PanelMessageDispatches(t *testing.T) {
	event := makeEvent("panel_message", "proxy-1", map[string]interface{}{
		"message": "hello",
		"url":     "http://localhost:3000",
	})
	result := formatProxyEventText(event, nil)
	assertContains(t, result, "from agnt browser: hello")
}

func TestFormatProxyEventText_SketchDispatches(t *testing.T) {
	event := makeEvent("sketch", "proxy-1", map[string]interface{}{
		"description":   "Login wireframe",
		"file_path":     "/tmp/sketch.png",
		"element_count": 4,
	})
	result := formatProxyEventText(event, nil)
	assertContains(t, result, "Login wireframe")
}

func TestFormatProxyEventText_DesignStateDispatches(t *testing.T) {
	event := makeEvent("design_state", "proxy-1", map[string]interface{}{
		"selector": ".hero-btn",
		"metadata": map[string]interface{}{"tag": "button"},
	})
	result := formatProxyEventText(event, nil)
	assertContains(t, result, ".hero-btn")
	assertContains(t, result, "Design Mode")
}

func TestFormatProxyEventText_DesignRequestDispatches(t *testing.T) {
	event := makeEvent("design_request", "proxy-1", map[string]interface{}{
		"selector":           ".card",
		"alternatives_count": 2,
		"current_html":       "<div class=\"card\">Content</div>",
	})
	result := formatProxyEventText(event, nil)
	assertContains(t, result, ".card")
	assertContains(t, result, "More Premium Alternatives")
}

func TestFormatProxyEventText_DesignChatDispatches(t *testing.T) {
	event := makeEvent("design_chat", "proxy-1", map[string]interface{}{
		"message":      "Make it bolder",
		"selector":     ".title",
		"current_html": "<h1 class=\"title\">Title</h1>",
	})
	result := formatProxyEventText(event, nil)
	assertContains(t, result, "Make it bolder")
	assertContains(t, result, "Refinement")
}

func TestFormatProxyEventText_DesignEditDispatches(t *testing.T) {
	event := makeEvent("design_edit", "proxy-1", map[string]interface{}{
		"selector":        ".hero",
		"xpath":           "//*[@id=\"hero\"]",
		"oid":             "oid-3",
		"deltas":          map[string]string{"width": "320px", "height": "200px"},
		"computed_before": map[string]string{"width": "300px", "height": "180px"},
		"computed_after":  map[string]string{"width": "320px", "height": "200px", "boxSizing": "border-box"},
		"metadata":        map[string]interface{}{"tag": "section", "id": "hero"},
	})
	result := formatProxyEventText(event, nil)
	assertContains(t, result, ".hero")
	assertContains(t, result, "Geometry Edit")
	assertContains(t, result, "width: 320px")
	assertContains(t, result, "300px → 320px")
	assertContains(t, result, "**Box:** border-box")
	assertContains(t, result, "oid-3")
}

// A resize names the element by tag, classes and text, and the authored
// rule each dimension came from, so the AI edits that rule.
func TestFormatDesignEditText_NamesElementAndAuthoredRules(t *testing.T) {
	event := makeEvent("design_edit", "proxy-1", map[string]interface{}{
		"selector":        "img[alt=\"The Relay app\"]",
		"deltas":          map[string]string{"width": "240px", "height": "352px"},
		"computed_before": map[string]string{"width": "164px", "height": "236px"},
		"computed_after":  map[string]string{"width": "240px", "height": "352px"},
		"metadata":        map[string]interface{}{"tag": "img", "classes": []string{"hero-shot"}},
		"sources": map[string]interface{}{
			"width":  map[string]interface{}{"selector": ".hero-shot", "sheet": "/styles.css", "value": "164px"},
			"height": map[string]interface{}{"selector": ".hero-shot", "sheet": "/styles.css", "media": "@media (min-width: 900px)", "value": "236px", "important": true},
		},
		"tokens": map[string]string{"width": "--media-md"},
		"scope":  "@media (max-width: 767px)",
	})
	result := formatDesignEditText(event)
	assertContains(t, result, `**Tag:** <img class="hero-shot">`)
	assertContains(t, result, "**Authored width:** .hero-shot in /styles.css sets width: 164px\n")
	assertContains(t, result, "**Authored height:** .hero-shot in /styles.css (inside @media (min-width: 900px)) sets height: 236px !important\n")
	assertContains(t, result, "**Token width:** the new width equals var(--media-md); write the token\n")
	assertContains(t, result, "**Applies:** only @media (max-width: 767px);")
}

// A move is a layout change the preview shows as a translate; the message
// says to make the layout put it there.
func TestFormatDesignEditText_MoveAsksForLayout(t *testing.T) {
	event := makeEvent("design_edit", "proxy-1", map[string]interface{}{
		"selector": ".card",
		"deltas":   map[string]string{"transform": "translate(24px, 0px)"},
		"metadata": map[string]interface{}{"tag": "div"},
	})
	result := formatDesignEditText(event)
	assertContains(t, result, "**Move:** the element now sits 24px, 0px (x, y) from where it started, counting every move so far")
	assertContains(t, result, "The translate is only the preview: make the layout put it there")
}

func TestFormatDesignEditText_Revert(t *testing.T) {
	event := makeEvent("design_edit", "proxy-1", map[string]interface{}{
		"selector": ".hero-shot",
		"deltas":   map[string]string{"width": "164px", "height": "236px"},
		"revert":   true,
		"metadata": map[string]interface{}{"tag": "img"},
	})
	result := formatDesignEditText(event)
	assertContains(t, result, "[📐 Design Mode: Geometry Edit Undone]")
	assertContains(t, result, "**Undo:** the user undid their last resize of this element.")
	assertContains(t, result, "width: 164px")
}

func TestFormatDesignEditText_FallsBackToXPathAndDefaults(t *testing.T) {
	// No selector, no oid, empty deltas → falls back to xpath, "(none)", "(no delta)".
	event := makeEvent("design_edit", "proxy-2", map[string]interface{}{
		"xpath":    "/html/body/div[2]",
		"metadata": map[string]interface{}{"tag": "div"},
	})
	result := formatDesignEditText(event)
	assertContains(t, result, "/html/body/div[2]")
	assertContains(t, result, "(none)")
	assertContains(t, result, "(no delta)")
}

// ── formatPanelMessageBody ───────────────────────────────────────────────────

func TestFormatPanelMessageBody_BasicMessage(t *testing.T) {
	result := formatPanelMessageBody("my-proxy", "http://localhost:3000/", "Fix the nav", nil, nil)

	assertContains(t, result, "from agnt browser: Fix the nav")
	assertContains(t, result, "proxy: my-proxy")
	assertContains(t, result, "page: http://localhost:3000/")
}

func TestFormatPanelMessageBody_EmptyMessageWithAudit(t *testing.T) {
	// When message is empty but audit reports exist, default message is substituted
	reports := []string{"**Accessibility**: 3 issues found"}
	result := formatPanelMessageBody("p1", "http://localhost/", "", reports, nil)

	assertContains(t, result, "Review and fix the issues found")
	assertContains(t, result, "**Accessibility**: 3 issues found")
	assertContains(t, result, "all audit data:")
}

func TestFormatPanelMessageBody_ScreenshotWithArea(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type:     "screenshot",
			ID:       "ctx_ss1",
			Summary:  "Header region",
			FilePath: "/tmp/header.png",
			Area:     &screenshotArea{X: 0, Y: 0, Width: 1440, Height: 120},
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Check the header", nil, attachments)

	assertContains(t, result, "screenshot: 1440x120 at (0,0)")
	assertContains(t, result, "— Header region")
	assertContains(t, result, "file: /tmp/header.png")
}

func TestFormatPanelMessageBody_ScreenshotFullPage(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type:    "screenshot",
			ID:      "ctx_ss2",
			Summary: "Full page",
			Area:    nil, // no area = full page
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "See page", nil, attachments)

	assertContains(t, result, "screenshot: full page")
	assertNotContains(t, result, "file:")
}

func TestFormatPanelMessageBody_ScreenshotOmitsInternalID(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type: "screenshot",
			ID:   "ctx_fallback",
			Area: &screenshotArea{Width: 100, Height: 100},
			// no FilePath
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "msg", nil, attachments)

	assertNotContains(t, result, "ctx_fallback")
	assertNotContains(t, result, "file:")
}

func TestFormatPanelMessageBody_ElementAttachment(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type:     "element",
			Selector: ".premium-card",
			Tag:      "div",
			Text:     "Card content",
			RawData: map[string]interface{}{
				"classes":   []interface{}{"premium-card", "active"},
				"framework": "react",
				"component": "PremiumCard",
			},
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Look at element", nil, attachments)

	assertContains(t, result, "element: .premium-card")
	assertContains(t, result, "tag: div")
	assertContains(t, result, "component: PremiumCard (react)")
	assertContains(t, result, "text: Card content")
}

func TestFormatPanelMessageBody_SketchAttachment(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type:     "sketch",
			Summary:  "Mobile nav wireframe",
			FilePath: "/tmp/sketch-nav.png",
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Here is sketch", nil, attachments)

	assertContains(t, result, "sketch: Mobile nav wireframe")
	assertContains(t, result, "file: /tmp/sketch-nav.png")
}

func TestFormatPanelMessageBody_StyleEditAttachment(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type:     "style-edit",
			Selector: ".button",
			StyleChanges: []styleChange{
				{Property: "color", Original: "#333", Current: "#fff", Scope: "inline"},
				{Property: "background", Original: "#fff", Current: "#007bff", Scope: "inline"},
			},
			ReactComponent: "Button",
			ReactSource:    "src/Button.tsx:42",
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Style changed", nil, attachments)

	assertContains(t, result, "style-edit: .button")
	assertContains(t, result, "color: #333 → #fff (base style)")
	assertContains(t, result, "background: #fff → #007bff (base style)")
	assertContains(t, result, "component: Button (src/Button.tsx:42)")
}

// A style edit names the element, the authored rule the edit replaces, and
// the token the new value equals: the AI edits that rule, with var(--ink),
// instead of guessing from a tag path and a computed rgb().
func TestFormatPanelMessageBody_StyleEditSourceAndToken(t *testing.T) {
	data := map[string]interface{}{
		"element": map[string]interface{}{"tag": "h1", "id": "", "classes": []interface{}{"hero-title"}, "text": "Across town"},
		"changes": []interface{}{
			map[string]interface{}{
				"property": "color", "scope": "inline", "original": "rgb(138, 143, 152)", "current": "#1b2a4a",
				"token":  "--ink",
				"source": map[string]interface{}{"selector": ".hero-title", "sheet": "/styles.css", "media": "", "value": "#8a8f98", "important": false},
			},
			map[string]interface{}{
				"property": "font-size", "scope": "inline", "original": "50px", "current": "44px",
				"source": map[string]interface{}{"selector": ".hero-title", "sheet": "/styles.css", "media": "@media (min-width: 900px)", "value": "clamp(2rem, 5vw, 3.5rem)", "important": true},
			},
			map[string]interface{}{
				"property": "padding", "scope": "inline", "original": "8px", "current": "16px",
				"source": map[string]interface{}{"selector": "", "unreadable": float64(2)},
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "html > body > main > section > h1"}
	extractStyleEditData(&info, data)
	result := formatPanelMessageBody("p1", "http://localhost/", "Make it permanent", nil, []attachmentInfo{info})

	assertContains(t, result, "style-edit: html > body > main > section > h1")
	assertContains(t, result, `  element: <h1 class="hero-title"> "Across town"`)
	assertContains(t, result, "  color: #8a8f98 → #1b2a4a (base style)\n    now: rgb(138, 143, 152)\n    token: the new value equals var(--ink), a token named for this kind of property; write the token\n    rule: .hero-title in /styles.css sets color: #8a8f98\n")
	assertContains(t, result, "  font-size: 50px → 44px (base style)\n    rule: .hero-title in /styles.css (inside @media (min-width: 900px)) sets font-size: clamp(2rem, 5vw, 3.5rem) !important")
	assertContains(t, result, "    rule: unverified (unreadable stylesheets: 2)")
	if strings.Contains(result, "applies: only") {
		t.Errorf("base (base style) edits must not carry a scope line: %q", result)
	}
}

// A value authored through a shorthand, a state edit with no state rule
// yet, and a property no rule sets each say so.
func TestFormatPanelMessageBody_StyleEditSourceKinds(t *testing.T) {
	data := map[string]interface{}{
		"changes": []interface{}{
			map[string]interface{}{"property": "background-color", "scope": "inline", "original": "rgb(184, 190, 200)", "current": "#f26b1d",
				"source": map[string]interface{}{"selector": ".cta", "sheet": "/styles.css", "value": "var(--grey)", "via": "background"}},
			map[string]interface{}{"property": "background-color", "scope": ":hover", "original": "rgb(242, 107, 29)", "current": "#d9560f",
				"source": map[string]interface{}{"selector": ".cta", "sheet": "/styles.css", "value": "#f26b1d", "base": true}},
			map[string]interface{}{"property": "letter-spacing", "scope": "inline", "original": "normal", "current": "0.5px",
				"source": map[string]interface{}{"selector": "", "none": true}},
			map[string]interface{}{"property": "padding-top", "scope": "inline", "original": "18px", "current": "24px",
				"source": map[string]interface{}{"selector": ".steps article", "sheet": "/styles.css", "value": "18px", "shared": float64(2)}},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "a.cta"}
	extractStyleEditData(&info, data)
	result := formatPanelMessageBody("p1", "http://localhost/", "", nil, []attachmentInfo{info})
	assertContains(t, result, "    rule: .cta in /styles.css sets background: var(--grey) (background-color is set through the background shorthand)\n")
	assertContains(t, result, "    rule: .cta in /styles.css sets background-color: #f26b1d; there is no :hover rule for it yet\n")
	assertContains(t, result, "    rule: no base rule sets it; add one for this element\n")
	assertContains(t, result, "    shared: that rule also styles 2 other elements. Give only this element a separate class or rule.")
}

// A state or breakpoint edit says where it applies, so the AI writes a
// :hover rule or an @media block instead of changing the base style.
func TestFormatPanelMessageBody_StyleEditScopes(t *testing.T) {
	info := attachmentInfo{Type: "style-edit", Selector: "a.cta", StyleChanges: []styleChange{
		{Property: "background-color", Scope: ":hover", Original: "rgb(242, 107, 29)", Current: "#d9560f"},
		{Property: "font-size", Scope: "@media (max-width: 767px)", Original: "50px", Current: "36px"},
		{Property: "--ink", Scope: ":root", Original: "#1b2a4a", Current: "#102040"},
	}}
	result := formatPanelMessageBody("p1", "http://localhost/", "", nil, []attachmentInfo{info})
	assertContains(t, result, "  background-color: rgb(242, 107, 29) → #d9560f (:hover)\n    applies: only :hover; write it in a :hover rule")
	assertContains(t, result, "  font-size: 50px → 36px (@media (max-width: 767px))\n    applies: only @media (max-width: 767px);")
	if strings.Contains(result, "--ink: #1b2a4a → #102040 (:root)\n    applies") {
		t.Errorf("a variable's scope is where it is defined, not a state: %q", result)
	}
}

func TestFormatPanelMessageBody_ErrorAttachment(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type:    "error",
			Summary: "TypeError: cannot read property",
			RawData: map[string]interface{}{
				"detail": "at src/App.tsx:42",
			},
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Got an error", nil, attachments)

	assertContains(t, result, "error: TypeError: cannot read property")
	assertContains(t, result, "at src/App.tsx:42")
}

func TestFormatPanelMessageBody_NetworkAttachment(t *testing.T) {
	attachments := []attachmentInfo{
		{
			Type:    "network",
			Summary: "POST /api/data → 500",
			RawData: map[string]interface{}{
				"detail": "database connection timeout",
			},
		},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "API failed", nil, attachments)

	assertContains(t, result, "network: POST /api/data → 500")
	assertContains(t, result, "database connection timeout")
}

func TestFormatPanelMessageBody_MultipleAttachments(t *testing.T) {
	attachments := []attachmentInfo{
		{Type: "screenshot", ID: "ctx_ss1", Area: &screenshotArea{Width: 800, Height: 600}},
		{Type: "element", Selector: "h1", Tag: "h1", Text: "Hello"},
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Multiple", nil, attachments)

	assertContains(t, result, "screenshot:")
	assertContains(t, result, "element: h1")
}

// ── formatElementMeta ────────────────────────────────────────────────────────

func TestFormatElementMeta_AllFields(t *testing.T) {
	var b strings.Builder
	att := attachmentInfo{
		Tag:  "button",
		Text: "Submit",
		RawData: map[string]interface{}{
			"framework":   "react",
			"component":   "SubmitButton",
			"id":          "submit-btn",
			"data_testid": "submit-button",
			"classes":     []interface{}{"btn", "btn-primary", "lg"},
			"type":        "submit",
			"display":     "inline-flex",
			"listeners":   []interface{}{"click", "focus"},
		},
	}
	formatElementMeta(&b, att)
	result := b.String()

	assertContains(t, result, "component: SubmitButton (react)")
	assertContains(t, result, "tag: button")
	assertContains(t, result, "id: submit-btn")
	assertContains(t, result, "test-id: submit-button")
	assertContains(t, result, "classes: btn btn-primary lg")
	assertContains(t, result, "text: Submit")
	assertContains(t, result, "type: submit")
	assertContains(t, result, "display: inline-flex")
	assertContains(t, result, "listeners: click, focus")
}

func TestFormatElementMeta_ClassesTruncatedAt5(t *testing.T) {
	var b strings.Builder
	att := attachmentInfo{
		Tag: "div",
		RawData: map[string]interface{}{
			"classes": []interface{}{"a", "b", "c", "d", "e", "f", "g"},
		},
	}
	formatElementMeta(&b, att)
	result := b.String()

	// Should have at most 5 classes
	classLine := ""
	for _, line := range strings.Split(result, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "classes:") {
			classLine = line
			break
		}
	}
	parts := strings.Fields(strings.TrimPrefix(strings.TrimSpace(classLine), "classes:"))
	if len(parts) > 5 {
		t.Errorf("expected at most 5 classes, got %d: %v", len(parts), parts)
	}
}

// ── formatSketchText ─────────────────────────────────────────────────────────

func TestFormatSketchText_WithDescription(t *testing.T) {
	event := makeEvent("sketch", "p1", map[string]interface{}{
		"description":   "Login flow wireframe",
		"file_path":     "/tmp/sketch.png",
		"element_count": 7,
	})
	result := formatSketchText(event)

	assertContains(t, result, "Login flow wireframe")
	assertContains(t, result, "/tmp/sketch.png")
	assertContains(t, result, "7 elements")
}

func TestFormatSketchText_NoDescription(t *testing.T) {
	event := makeEvent("sketch", "p1", map[string]interface{}{
		"file_path":     "/tmp/sketch-2.png",
		"element_count": 3,
	})
	result := formatSketchText(event)

	assertContains(t, result, "Sketch saved:")
	assertContains(t, result, "/tmp/sketch-2.png")
	assertContains(t, result, "3 elements")
}

// A sketch asks for a throwaway HTML prototype first; the real build waits for
// the user to confirm it.
func TestFormatSketchText_PrototypeBeforeBuild(t *testing.T) {
	for name, data := range map[string]map[string]interface{}{
		"with description": {"description": "Login", "file_path": "/tmp/sketch.png", "element_count": 2},
		"no description":   {"file_path": "/tmp/sketch.png", "element_count": 2},
	} {
		t.Run(name, func(t *testing.T) {
			result := formatSketchText(makeEvent("sketch", "p1", data))

			assertContains(t, result, "Prototype first")
			assertContains(t, result, "/tmp/sketch.html")
			proto := strings.Index(result, "self-contained HTML prototype")
			build := strings.Index(result, "build the final version")
			if proto < 0 || build < 0 || proto > build {
				t.Errorf("prototype (at %d) must precede the final build (at %d)", proto, build)
			}
		})
	}
}

func TestFormatSketchText_InvalidJSON(t *testing.T) {
	event := ProxyEvent{Type: "sketch", ProxyID: "p1", Data: json.RawMessage(`{invalid}`)}
	result := formatSketchText(event)
	if result != "" {
		t.Errorf("expected empty for invalid JSON, got %q", result)
	}
}

// ── formatDesignStateMessage ─────────────────────────────────────────────────

func TestFormatDesignStateMessage_Full(t *testing.T) {
	result := formatDesignStateMessage(designStatePrompt{
		Selector: ".hero-btn", Tag: "button", ID: "hero", Classes: []string{"btn", "primary"},
		Text: "Click me", OriginalHTML: "<span class=\"label\">Click me</span>", ProxyID: "proxy-abc",
		Slot:            &designSlot{ParentWidth: 640, ParentHeight: 80, Display: "flex", FlexDirection: "row", Gap: "12px"},
		Exemplars:       []string{`<button class="btn ghost">Cancel</button>`},
		InstantVariants: []string{"Compact — 8px padding", "Elevated — the page's own shadow"},
	})

	assertContains(t, result, "Design Mode")
	assertContains(t, result, "Selector: .hero-btn")
	assertContains(t, result, `<button id="hero" class="btn primary">`)
	assertContains(t, result, `"Click me"`)
	// The agent gets the markup, slot and house style up front: no inspect round trip.
	assertContains(t, result, `<span class="label">Click me</span>`)
	assertContains(t, result, "parent 640x80px, display flex, flex row, gap 12px")
	assertContains(t, result, `<button class="btn ghost">Cancel</button>`)
	// The instant options already on screen are named so the agent diverges from them.
	assertContains(t, result, "- Compact — 8px padding")
	assertContains(t, result, "- Elevated — the page's own shadow")
	assertContains(t, result, `proxy-abc`)
	assertContains(t, result, `__devtool_design.addAlternatives(`)
	assertContains(t, result, "style:'<optional CSS for the element itself>'")
	assertContains(t, result, "swapped into the live page")
	assertContains(t, result, "REJECTS an alternative with an")
	assertContains(t, result, "DESIGN.md")
	assertContains(t, result, "google-labs-code")
}

// The second wave is latency-critical: one addAlternatives call, written by the
// agent itself (a subagent dispatch costs seconds), before any context gathering
// or DESIGN.md work.
func TestFormatDesignStateMessage_AlternativesComeBeforeAllOtherWork(t *testing.T) {
	result := formatDesignStateMessage(designStatePrompt{Selector: ".el", Tag: "div", ProxyID: "p1"})

	first := strings.Index(result, "__devtool_design.addAlternatives(")
	for _, later := range []string{"DESIGN.md", "__devtool.screenshot", "__devtool.inspect"} {
		i := strings.Index(result, later)
		if i < 0 || first < 0 || first > i {
			t.Errorf("addAlternatives (at %d) must precede %q (at %d)", first, later, i)
		}
	}
	assertContains(t, result, "no subagents")
	assertNotContains(t, result, "CONCURRENTLY")
	assertNotContains(t, result, "Already on screen")
	assertNotContains(t, result, "Current inner markup")
}

func TestFormatDesignStateMessage_NilSchemeOmitsSchemeBlock(t *testing.T) {
	result := formatDesignStateMessage(designStatePrompt{Selector: ".el", Tag: "div", ProxyID: "p1"})
	assertNotContains(t, result, "extracted live")
}

func TestFormatDesignStateMessage_SchemeBlockRendered(t *testing.T) {
	scheme := &designScheme{
		Palette:      []string{"#0a0a0a", "rgb(255,90,0)"},
		FontFamilies: []string{"Inter, sans-serif"},
		FontSizes:    []string{"14px", "20px"},
		Spacing:      []string{"8px", "16px"},
		Radius:       []string{"6px"},
		CSSVars:      map[string]string{"--accent": "#ff5a00"},
	}
	result := formatDesignStateMessage(designStatePrompt{Selector: ".card", Tag: "div", ProxyID: "p1", Scheme: scheme})

	assertContains(t, result, "App design scheme")
	assertContains(t, result, "#0a0a0a")
	assertContains(t, result, "rgb(255,90,0)")
	assertContains(t, result, "Inter, sans-serif")
	assertContains(t, result, "--accent: #ff5a00")
	assertContains(t, result, "label:'variation'")
}

// The design_state wire shape (snake_case, as marshaled by proxy.DesignState)
// must reach the prompt intact, including the fields added for speed.
func TestFormatDesignStateText_CarriesMarkupSlotAndInstantVariants(t *testing.T) {
	event := makeEvent("design_state", "proxy-7", map[string]interface{}{
		"selector":         ".card",
		"original_html":    "<h3>Title</h3>",
		"metadata":         map[string]interface{}{"tag": "div", "classes": []string{"card"}},
		"slot":             map[string]interface{}{"parent_width": 300, "parent_height": 200, "display": "grid", "grid_columns": "1fr 1fr"},
		"exemplars":        []string{`<div class="card">Other</div>`},
		"instant_variants": []string{"Spacious — 24px padding"},
	})
	result := formatDesignStateText(event)

	assertContains(t, result, "<h3>Title</h3>")
	assertContains(t, result, "parent 300x200px, display grid, grid columns 1fr 1fr")
	assertContains(t, result, `<div class="card">Other</div>`)
	assertContains(t, result, "- Spacious — 24px padding")
	assertContains(t, result, "proxy-7")
}

func TestFormatSchemeBlock_EmptySchemeReturnsBlank(t *testing.T) {
	if got := formatSchemeBlock(&designScheme{}); got != "" {
		t.Errorf("expected blank block for empty scheme, got %q", got)
	}
	if got := formatSchemeBlock(nil); got != "" {
		t.Errorf("expected blank block for nil scheme, got %q", got)
	}
}

func TestFormatDesignStateMessage_LongTextTruncated(t *testing.T) {
	longText := strings.Repeat("x", 100)
	result := formatDesignStateMessage(designStatePrompt{Selector: ".el", Tag: "div", Text: longText, ProxyID: "p1"})

	// Text should be truncated at 50 chars + "..."
	assertContains(t, result, "...")
	if strings.Contains(result, longText) {
		t.Error("long text should be truncated")
	}
}

func TestFormatDesignStateMessage_NoTextContent(t *testing.T) {
	result := formatDesignStateMessage(designStatePrompt{Selector: ".icon", Tag: "span", ProxyID: "p1"})

	// No "Content:" line when text is empty
	assertNotContains(t, result, "Content:")
}

// ── formatDesignRequestMessage ───────────────────────────────────────────────

func TestFormatDesignRequestMessage_WithHistory(t *testing.T) {
	history := []struct {
		Message string `json:"message"`
		Role    string `json:"role"`
	}{
		{Message: "Make it bigger", Role: "user"},
		{Message: "Done", Role: "assistant"},
		{Message: "Now add shadow", Role: "user"},
	}
	result := formatDesignRequestMessage(".card", "2", history, "<div>old</div>", "proxy-xyz", nil)

	assertContains(t, result, "More Premium Alternatives")
	assertContains(t, result, "**Element:** .card")
	assertContains(t, result, "**Existing alternatives:** 2")
	// Only user messages shown
	assertContains(t, result, "Make it bigger")
	assertContains(t, result, "Now add shadow")
	// Assistant messages not shown
	assertNotContains(t, result, "Done")
	assertContains(t, result, "proxy-xyz")
}

func TestFormatDesignRequestMessage_CurrentHTMLTruncated(t *testing.T) {
	longHTML := "<div>" + strings.Repeat("x", 600) + "</div>"
	result := formatDesignRequestMessage(".el", "0", nil, longHTML, "p1", nil)

	// HTML should be truncated at 500 chars
	assertContains(t, result, "...")
	if strings.Contains(result, longHTML) {
		t.Error("long HTML should be truncated")
	}
}

func TestFormatDesignRequestMessage_SchemeAndConcurrency(t *testing.T) {
	scheme := &designScheme{Palette: []string{"#123456"}, FontFamilies: []string{"Inter"}}
	result := formatDesignRequestMessage(".el", "3", nil, "<div/>", "p9", scheme)

	assertContains(t, result, "App design scheme")
	assertContains(t, result, "#123456")
	assertContains(t, result, "no subagents")
	assertContains(t, result, "__devtool_design.addAlternatives(")
	assertContains(t, result, "label:'variation'")
}

// ── formatDesignChatText ─────────────────────────────────────────────────────

func TestFormatDesignChatText_Full(t *testing.T) {
	event := makeEvent("design_chat", "proxy-dc", map[string]interface{}{
		"message":      "Make the border radius larger",
		"selector":     ".card",
		"current_html": "<div class=\"card\" style=\"border-radius:4px\">Content</div>",
	})
	result := formatDesignChatText(event)

	assertContains(t, result, "Design Refinement")
	assertContains(t, result, "Make the border radius larger")
	assertContains(t, result, "**Element:** .card")
	assertContains(t, result, "proxy-dc")
	assertContains(t, result, `__devtool_design.addAlternative`)
}

func TestFormatDesignChatText_CurrentHTMLTruncated(t *testing.T) {
	event := makeEvent("design_chat", "p1", map[string]interface{}{
		"message":      "fix it",
		"selector":     ".el",
		"current_html": strings.Repeat("x", 500),
	})
	result := formatDesignChatText(event)

	assertContains(t, result, "...")
}

func TestFormatDesignChatText_InvalidJSON(t *testing.T) {
	event := ProxyEvent{Type: "design_chat", ProxyID: "p1", Data: json.RawMessage(`{bad}`)}
	result := formatDesignChatText(event)
	if result != "" {
		t.Errorf("expected empty for invalid JSON, got %q", result)
	}
}

// ── panel_message end-to-end through formatProxyEventText ───────────────────

func TestFormatProxyEventText_PanelMessageWithAllAttachmentTypes(t *testing.T) {
	event := makeEvent("panel_message", "angel-d057:web:localhost-6112", map[string]interface{}{
		"message": "Review this layout",
		"url":     "http://localhost:30168/",
		"attachments": []interface{}{
			map[string]interface{}{
				"type":    "screenshot",
				"id":      "ctx_ss",
				"summary": "Header",
				"area":    map[string]interface{}{"x": 0, "y": 0, "width": 1440, "height": 80},
				"data":    map[string]interface{}{"file_path": "/tmp/header.png"},
			},
			map[string]interface{}{
				"type":     "element",
				"id":       "ctx_el",
				"selector": ".header",
				"tag":      "header",
				"text":     "Site Header",
				"classes":  []interface{}{"header", "sticky"},
			},
		},
	})
	result := formatProxyEventText(event, nil)

	assertContains(t, result, "from agnt browser: Review this layout")
	assertContains(t, result, "proxy: angel-d057:web:localhost-6112")
	assertContains(t, result, "page: http://localhost:30168/")
	assertContains(t, result, "screenshot: 1440x80 at (0,0)")
	assertContains(t, result, "— Header")
	assertContains(t, result, "element: .header")
	assertContains(t, result, "tag: header")
	assertContains(t, result, "text: Site Header")
}

// Browser and HTTP errors reach the AI as the daemon's incident digest. The
// overlay formatting them too is what delivered every error twice.
func TestFormatProxyEventText_ErrorsAreTheDigestsJob(t *testing.T) {
	for typ, data := range map[string]map[string]interface{}{
		"browser_error": {"message": "TypeError: boom"},
		"http_error":    {"method": "POST", "url": "/api/x", "status_code": 500},
	} {
		if got := formatProxyEventText(makeEvent(typ, "dev", data), nil); got != "" {
			t.Errorf("%s was formatted for the AI by the overlay: %q", typ, got)
		}
	}
}

// TestSanitizeInjectedText verifies the injection-boundary guard: injected
// browser/summarizer bodies must reach the agent's stdin as clean UTF-8 text,
// never as raw bytes that corrupt the input parser or drive the terminal.
func TestSanitizeInjectedText(t *testing.T) {
	tests := []struct {
		name   string
		in     string
		expect string
	}{
		{"clean passthrough", "from agnt browser: fix the header\nproxy: app:dev", "from agnt browser: fix the header\nproxy: app:dev"},
		{"empty", "", ""},
		{"keeps newline and tab", "a\n\tb", "a\n\tb"},
		{"strips ESC", "hi\x1b[31mthere", "hi[31mthere"},
		{"strips NUL and Ctrl-C", "a\x00b\x03c", "abc"},
		{"strips carriage return", "line\rother", "lineother"},
		{"invalid utf8 becomes replacement char, not raw bytes", "ok\xff\xfebye", "ok�bye"},
		{"emoji and unicode preserved", "⚠️ Grade C — fix .subtitle", "⚠️ Grade C — fix .subtitle"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := sanitizeInjectedText(tt.in)
			if got != tt.expect {
				t.Errorf("sanitizeInjectedText(%q) = %q, want %q", tt.in, got, tt.expect)
			}
			// Invariant: output is always valid UTF-8 and control-free (bar \n\t).
			for _, r := range got {
				if isStrippableControl(r) {
					t.Errorf("output %q retained control rune %U", got, r)
				}
			}
		})
	}
}

// capturePtmx records everything written to the agent's PTY stdin.
type capturePtmx struct{ buf []byte }

func (c *capturePtmx) Write(b []byte) (int, error) {
	c.buf = append(c.buf, b...)
	return len(b), nil
}

// TestTypeText_SanitizesAtBoundary proves the guard lives at the write boundary,
// not in any one formatter: content handed to typeText — from ANY injection
// path — reaches the PTY as clean, valid UTF-8 with no dangerous control bytes.
func TestTypeText_SanitizesAtBoundary(t *testing.T) {
	ptmx := &capturePtmx{}
	o := newOverlay("", ptmx)

	// A body carrying invalid UTF-8 and embedded control bytes, as a garbled
	// summarizer subprocess or raw dev-server output would produce.
	o.typeText(TypeMessage{
		Text:    "from agnt browser: \x1b]0;evil\x07go\x00\xff\xfehere\nproxy: app:dev",
		Enter:   false, // avoid the Enter goroutine; we only assert on the body write
		Instant: true,
	})

	got := string(ptmx.buf)
	if !utf8.ValidString(got) {
		t.Fatalf("typeText wrote invalid UTF-8 to the agent: %q", got)
	}
	for _, r := range got {
		if isStrippableControl(r) {
			t.Errorf("typeText leaked control rune %U into agent stdin: %q", r, got)
		}
	}
	// Legible structure must survive.
	assertContains(t, got, "from agnt browser:")
	assertContains(t, got, "proxy: app:dev")
}

// The agent reads the measured headline and the root causes first; the
// per-element finding list follows, capped so a 96-finding flood cannot
// bury the request.
func TestFormatProxyEventText_ResponsiveRequestLeadsWithCauses(t *testing.T) {
	shifts := make([]map[string]interface{}, 0, 40)
	for i := 0; i < 40; i++ {
		shifts = append(shifts, map[string]interface{}{"severity": "critical", "type": "overflow", "selector": "td", "message": "forces horizontal scroll +500px"})
	}
	event := makeEvent("responsive_request", "proxy-1", map[string]interface{}{
		"url":      "http://localhost:3000/",
		"width":    375,
		"headline": "page 957px in a 375px viewport · +582px sideways scroll · 2 causes",
		"causes": []map[string]interface{}{
			{"n": 1, "selector": "table", "label": "min-width 640px", "forcesPx": 289, "fix": "min-width: 0"},
			{"n": 2, "selector": ".layout", "label": "fixed 220px column (aside)"},
		},
		"shifts": shifts,
	})
	result := formatProxyEventText(event, nil)
	assertContains(t, result, "**Measured:** page 957px in a 375px viewport")
	assertContains(t, result, "1. `table` — min-width 640px (forces +289px); fix: min-width: 0")
	assertContains(t, result, "2. `.layout` — fixed 220px column (aside)")
	assertContains(t, result, "… 15 more")
	if strings.Index(result, "Root causes") > strings.Index(result, "Layout shifts found") {
		t.Errorf("root causes must precede the finding list:\n%s", result)
	}
}

// Reconciled savings add up to the headline in the text the agent reads, and
// a fix the user previewed in the browser is reported with its measured
// result, labelled as a temporary stylesheet.
func TestFormatProxyEventText_ResponsiveRequestReconcilesAndReportsPreview(t *testing.T) {
	event := makeEvent("responsive_request", "proxy-1", map[string]interface{}{
		"url": "http://localhost:3000/", "width": 375, "overflow": 582,
		"reconciled": true, "residual_px": 50,
		"causes": []map[string]interface{}{
			{"n": 1, "selector": "table", "label": "min-width 640px", "forcesPx": 289, "savesPx": 314},
			{"n": 2, "selector": ".layout", "label": "fixed 220px column (aside)", "forcesPx": 180, "savesPx": 213},
			{"n": 3, "selector": ".cards", "label": "3 columns that never stack", "forcesPx": 5, "savesPx": 5},
		},
		"tried":            []map[string]interface{}{{"n": 1, "selector": "table", "relax": "min-width: 0 !important;"}},
		"preview_overflow": 268,
	})
	got := formatProxyEventText(event, nil)
	assertContains(t, got, "1. `table` — min-width 640px (fixing it saves 314px)")
	assertContains(t, got, "Fix order: 314 + 213 + 5 + 50 unexplained = 582px sideways scroll.")
	assertContains(t, got, "**Previewed in the browser:** #1 `table { min-width: 0 !important; }` left +268px sideways scroll")

	fits := makeEvent("responsive_request", "proxy-1", map[string]interface{}{
		"width": 375, "tried": []map[string]interface{}{{"n": 1, "selector": "table", "relax": "min-width: 0"}}, "preview_overflow": 0,
	})
	assertContains(t, formatProxyEventText(fits, nil), "made the page fit")
}

func TestFormatSchemeBlock_LeadsWithAccent(t *testing.T) {
	s := &designScheme{Palette: []string{"#0b0d12"}}
	s.Accent = &struct {
		Value  string `json:"value"`
		CSSVar string `json:"css_var"`
	}{Value: "#4f8cff", CSSVar: "--acc"}
	got := formatSchemeBlock(s)
	if !strings.Contains(got, "- Accent: #4f8cff (--acc)") {
		t.Fatalf("accent line missing: %q", got)
	}
	if strings.Index(got, "Accent") > strings.Index(got, "Palette") {
		t.Fatalf("accent should lead the scheme block: %q", got)
	}
}

// A ship request is a source edit with a verification step, never the
// "send more alternatives" refinement prompt.
func TestFormatDesignChatText_ShipIsASourceEdit(t *testing.T) {
	event := makeEvent("design_chat", "proxy-1", map[string]interface{}{
		"message":      "Ship option 5 (“Compact strip”)",
		"intent":       "ship",
		"selector":     ".cards > .card:nth-child(1)",
		"current_html": `<div class="card"><div class="num">$48,250</div></div>`,
		"constraints":  map[string]interface{}{"content_changes": []string{"Comparison period dropped: “vs last week”"}},
	})
	got := formatDesignChatText(event)
	assertContains(t, got, "ship this option to the source")
	assertContains(t, got, `<div class="num">$48,250</div>`)
	assertContains(t, got, "Comparison period dropped")
	assertContains(t, got, "Matches preview")
	if strings.Contains(got, "addAlternatives([") {
		t.Errorf("ship prompt must not ask for more alternatives:\n%s", got)
	}
}

// A refinement carries the fit issues design mode measured on the option.
func TestFormatDesignChatText_CarriesMeasuredChecks(t *testing.T) {
	event := makeEvent("design_chat", "proxy-1", map[string]interface{}{
		"message":     "Fix the fit",
		"intent":      "fit",
		"selector":    ".card",
		"constraints": map[string]interface{}{"fit_issues": []string{"“▲ 12.4% this week” wraps onto 4 lines at 324px"}},
	})
	got := formatDesignChatText(event)
	assertContains(t, got, "Fit issues measured in the page")
	assertContains(t, got, "wraps onto 4 lines at 324px")
	assertContains(t, got, "Design Refinement Request")
}

// Design mode's four built-in instant variants are agnt's, not an agent's:
// the request counts them apart so "Existing alternatives: 5" never claims the
// agent already produced five options.
func TestExistingAlternatives_SeparatesInstantFromAgent(t *testing.T) {
	got := existingAlternatives(5, 4, 0)
	if got != "0 from an agent, 4 instant (agnt built-in), plus the original" {
		t.Errorf("got %q", got)
	}
	if got := existingAlternatives(7, 4, 2); got != "2 from an agent, 4 instant (agnt built-in), plus the original" {
		t.Errorf("got %q", got)
	}
	// Near miss: a page that sends no split keeps the plain total.
	if got := existingAlternatives(3, 0, 0); got != "3" {
		t.Errorf("got %q", got)
	}
}

// Inspect's handles queue resizes and moves with the style edits; the one
// attachment says which changes came from a drag, how to place a move, where
// a nested rule sits, and when the element left the page before Attach.
func TestFormatPanelMessageBody_StyleEditResizeMoveNestingGone(t *testing.T) {
	data := map[string]interface{}{
		"elementGone": true,
		"element":     map[string]interface{}{"tag": "img", "classes": []interface{}{"plan-photo"}},
		"changes": []interface{}{
			map[string]interface{}{"property": "padding", "scope": "inline", "original": "4px", "current": "20px"},
			map[string]interface{}{"property": "width", "scope": "inline", "original": "236px", "current": "256px", "resize": "resize",
				"source": map[string]interface{}{"selector": "&.wide", "nestedIn": ".plan", "sheet": "/styles.css", "value": "236px"}},
			map[string]interface{}{"property": "transform", "scope": "inline", "original": "none", "current": "translate(40px, 0px)", "resize": "move"},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "img.plan-photo"}
	extractStyleEditData(&info, data)
	result := formatPanelMessageBody("p1", "http://localhost/", "", nil, []attachmentInfo{info})
	assertContains(t, result, "  note: the element left the page after these edits")
	assertContains(t, result, "  padding: 4px → 20px (base style)\n")
	assertContains(t, result, "  width: 236px → 256px (base style), resized with the handles\n")
	assertContains(t, result, "    rule: &.wide (nested inside .plan) in /styles.css sets width: 236px\n")
	assertContains(t, result, "  transform: none → translate(40px, 0px) (base style), moved with the drag handle\n")
	assertContains(t, result, "    move: the offset is how far the user dragged the element")
}

func TestFormatPanelMessageBody_StyleEditFontNote(t *testing.T) {
	data := map[string]interface{}{
		"element": map[string]interface{}{"tag": "h1", "classes": []interface{}{"hero-title"}, "text": "Hello"},
		"changes": []interface{}{
			map[string]interface{}{
				"property": "font-family",
				"scope":    "inline",
				"original": "Georgia, serif",
				"current":  "Fraunces, Georgia, serif",
				"token":    "--font-display",
				"fontNote": "Fraunces is declared in /fonts.css and was loaded for this preview",
				"source":   map[string]interface{}{"selector": ".hero-title", "sheet": "/styles.css", "value": "Georgia, serif"},
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "h1.hero-title"}
	extractStyleEditData(&info, data)
	if len(info.StyleChanges) != 1 || info.StyleChanges[0].FontNote != "Fraunces is declared in /fonts.css and was loaded for this preview" {
		t.Fatalf("expected FontNote to be extracted, got %+v", info.StyleChanges)
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Update font", nil, []attachmentInfo{info})
	assertContains(t, result, "  font-family: Georgia, serif → Fraunces, Georgia, serif (base style)\n")
	assertContains(t, result,
		"    token: the new value equals var(--font-display), a token named for this kind of property; write the token\n"+
			"    font: Fraunces is declared in /fonts.css and was loaded for this preview\n"+
			"    rule: .hero-title in /styles.css sets font-family: Georgia, serif\n")
}

func TestFormatPanelMessageBody_StyleEditLayersOff(t *testing.T) {
	data := map[string]interface{}{
		"element": map[string]interface{}{"tag": "div", "classes": []interface{}{"card"}, "text": "Card"},
		"changes": []interface{}{
			map[string]interface{}{
				"property": "box-shadow",
				"scope":    "inline",
				"original": "0 2px 4px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2)",
				"current":  "0 2px 4px rgba(0,0,0,.1)",
				"token":    "--shadow-sm",
				"layersOff": []interface{}{
					map[string]interface{}{"id": "sh-2", "css": "0 8px 24px rgba(0,0,0,.2)", "index": float64(1)},
				},
				"source": map[string]interface{}{"selector": ".card", "sheet": "/styles.css", "value": "0 2px 4px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2)"},
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "div.card"}
	extractStyleEditData(&info, data)
	if len(info.StyleChanges) != 1 || len(info.StyleChanges[0].LayersOff) != 1 {
		t.Fatalf("expected 1 LayersOff entry, got %+v", info.StyleChanges)
	}
	ol := info.StyleChanges[0].LayersOff[0]
	if ol.ID != "sh-2" || ol.CSS != "0 8px 24px rgba(0,0,0,.2)" || ol.Index != 1 {
		t.Fatalf("unexpected LayersOff entry: %+v", ol)
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Drop outer shadow", nil, []attachmentInfo{info})
	assertContains(t, result, "  box-shadow: 0 2px 4px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2) → 0 2px 4px rgba(0,0,0,.1) (base style)\n")
	assertContains(t, result,
		"    token: the new value equals var(--shadow-sm), a token named for this kind of property; write the token\n"+
			"    layers: off: 0 8px 24px rgba(0,0,0,.2) (the user turned it off; remove it from the rule)\n"+
			"    rule: .card in /styles.css sets box-shadow: 0 2px 4px rgba(0,0,0,.1), 0 8px 24px rgba(0,0,0,.2)\n")
}

func TestFormatPanelMessageBody_StyleEditTracksNote(t *testing.T) {
	data := map[string]interface{}{
		"element": map[string]interface{}{"tag": "div", "classes": []interface{}{"grid"}, "text": "Grid"},
		"changes": []interface{}{
			map[string]interface{}{
				"property":   "grid-template-columns",
				"scope":      "inline",
				"original":   "repeat(12, 1fr)",
				"current":    "1fr 1fr 2fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr",
				"token":      "--grid-12",
				"tracksNote": "repeat(12, 1fr) written out as 12 tracks to change track 3 to 2fr",
				"source":     map[string]interface{}{"selector": ".grid", "sheet": "/styles.css", "value": "repeat(12, 1fr)"},
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "div.grid"}
	extractStyleEditData(&info, data)
	if len(info.StyleChanges) != 1 || info.StyleChanges[0].TracksNote != "repeat(12, 1fr) written out as 12 tracks to change track 3 to 2fr" {
		t.Fatalf("expected TracksNote to be extracted, got %+v", info.StyleChanges)
	}
	result := formatPanelMessageBody("p1", "http://localhost/", "Widen column 3", nil, []attachmentInfo{info})
	assertContains(t, result, "  grid-template-columns: repeat(12, 1fr) → 1fr 1fr 2fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr 1fr (base style)\n")
	assertContains(t, result,
		"    token: the new value equals var(--grid-12), a token named for this kind of property; write the token\n"+
			"    tracks: repeat(12, 1fr) written out as 12 tracks to change track 3 to 2fr\n"+
			"    rule: .grid in /styles.css sets grid-template-columns: repeat(12, 1fr)\n")
}

// TestFormatStyleEdit_GroupedGolden compares the Go formatter against the
// shared golden fixture (also read line for line by the indicator jsdom test).
func TestFormatStyleEdit_GroupedGolden(t *testing.T) {
	testStyleEditGolden(t, "grouped")
	testStyleEditGolden(t, "grouped-tokens")
}

func TestFormatStyleEdit_SourceMapGolden(t *testing.T) {
	testStyleEditGolden(t, "source-map")
}

func TestFormatStyleEdit_Transform3DGolden(t *testing.T) {
	testStyleEditGolden(t, "transform3d")
}

func TestFormatStyleEdit_GridAreasGolden(t *testing.T) {
	testStyleEditGolden(t, "grid-areas")
	testStyleEditGolden(t, "grid-place")
}

func TestFormatStyleEdit_ClipGolden(t *testing.T) {
	testStyleEditGolden(t, "clip")
}

func TestFormatStyleEdit_ResponsiveGolden(t *testing.T) {
	testStyleEditGolden(t, "responsive")
}

func TestFormatStyleEdit_MoveGolden(t *testing.T) {
	testStyleEditGolden(t, "move")
	testStyleEditGolden(t, "move-unpreviewed")
}

func TestFormatStyleEdit_TextGolden(t *testing.T) {
	testStyleEditGolden(t, "text-edit")
}

func TestFormatStyleEditRuleLineForEveryChange(t *testing.T) {
	for _, src := range []*styleSource{nil, {}, {None: true}, {Unreadable: 1}, {Selector: "the element's style attribute", Value: "8px"}} {
		ch := styleChange{Property: "padding", Original: "8px", Current: "12px", Source: src}
		got := formatStyleEditAttachment(attachmentInfo{StyleChanges: []styleChange{ch}})
		if strings.Count(got, "\n    rule: ") != 1 {
			t.Errorf("expected one rule line for source %+v, got %q", src, got)
		}
	}
}

func testStyleEditGolden(t *testing.T, name string) {
	t.Helper()
	jsonPath := filepath.Join("testdata", "style-edit", name+".json")
	txtPath := filepath.Join("testdata", "style-edit", name+".txt")

	rawJSON, err := os.ReadFile(jsonPath)
	if err != nil {
		t.Fatalf("read %s: %v", jsonPath, err)
	}
	wantBytes, err := os.ReadFile(txtPath)
	if err != nil {
		t.Fatalf("read %s: %v", txtPath, err)
	}

	var data map[string]interface{}
	if err := json.Unmarshal(rawJSON, &data); err != nil {
		t.Fatalf("unmarshal %s: %v", jsonPath, err)
	}
	info := attachmentInfo{
		RawData:  data,
		Type:     getStr(data, "type"),
		Selector: getStr(data, "selector"),
	}
	extractStyleEditData(&info, data)

	if name == "grouped" {
		if len(info.StyleElements) != 3 {
			t.Fatalf("expected 3 StyleElements, got %d", len(info.StyleElements))
		}
		if info.StyleSelection.Selected != 3 {
			t.Fatalf("expected StyleSelection.Selected == 3, got %d", info.StyleSelection.Selected)
		}
		if len(info.StyleChanges) != 2 || info.StyleChanges[1].FixedNote != "was auto; now a fixed 240px" {
			t.Fatalf("expected FixedNote on second change, got %+v", info.StyleChanges)
		}
	}
	got := formatStyleEditAttachment(info)
	want := string(wantBytes)
	if got != want {
		t.Errorf("%s golden mismatch:\n--- got ---\n%s\n--- want ---\n%s", name, got, want)
	}
}

func TestFormatPanelMessageBody_GroupedSelectionSubsetAndAutoFixed(t *testing.T) {
	data := map[string]interface{}{
		"selector":  "#c1 (+1 more)",
		"selection": map[string]interface{}{"selected": float64(5)},
		"elements": []interface{}{
			map[string]interface{}{"selector": "#c1", "tag": "div", "id": "c1", "classes": []interface{}{"card"}, "text": "A"},
			map[string]interface{}{"selector": "#c2", "tag": "div", "id": "c2", "classes": []interface{}{"card"}, "text": "B"},
		},
		"changes": []interface{}{
			map[string]interface{}{
				"property":  "width",
				"scope":     "inline",
				"original":  "auto",
				"current":   "240px",
				"resize":    "resize",
				"fixedNote": "was auto; now a fixed 240px",
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "#c1 (+1 more)"}
	extractStyleEditData(&info, data)
	result := formatPanelMessageBody("p1", "http://localhost/", "Resize cards", nil, []attachmentInfo{info})
	assertContains(t, result, "  elements (2 of 5 selected):\n")
	assertContains(t, result, "    #c1 <div id=\"c1\" class=\"card\"> \"A\"\n")
	assertContains(t, result, "    #c2 <div id=\"c2\" class=\"card\"> \"B\"\n")
	assertContains(t, result, "  width: auto → 240px (base style), resized with the handles\n    was auto; now a fixed 240px\n")
}

func TestFormatPanelMessageBody_StyleEditSeenAtAndNarrowOnly(t *testing.T) {
	data := map[string]interface{}{
		"narrowOnly": true,
		"element":    map[string]interface{}{"tag": "nav", "id": "mobile-nav", "classes": []interface{}{"drawer"}, "text": "Menu"},
		"changes": []interface{}{
			map[string]interface{}{
				"property": "padding",
				"scope":    "@media (max-width: 767px)",
				"original": "8px",
				"current":  "16px",
				"seenAt":   float64(766),
				"source":   map[string]interface{}{"selector": ".drawer", "sheet": "/styles.css", "value": "8px"},
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "#mobile-nav"}
	extractStyleEditData(&info, data)

	if !info.NarrowOnly {
		t.Fatalf("expected NarrowOnly to be extracted as true")
	}
	if len(info.StyleChanges) != 1 || info.StyleChanges[0].SeenAt != 766 {
		t.Fatalf("expected SeenAt == 766, got %+v", info.StyleChanges)
	}

	result := formatPanelMessageBody("p1", "http://localhost/", "Update mobile nav", nil, []attachmentInfo{info})
	assertContains(t, result, "style-edit: #mobile-nav\n  note: only on the page below 768px\n  element: <nav id=\"mobile-nav\" class=\"drawer\"> \"Menu\"\n")
	assertContains(t, result,
		"  padding: 8px → 16px (@media (max-width: 767px))\n"+
			"    applies: only @media (max-width: 767px); write it in a @media (max-width: 767px) rule for this element, leaving the base rule alone\n"+
			"    seen at: 766px in responsive mode\n"+
			"    rule: .drawer in /styles.css sets padding: 8px\n")
}

func TestFormatStyleEdit_SeenAtWithoutNarrowOnly(t *testing.T) {
	data := map[string]interface{}{
		"element": map[string]interface{}{"tag": "div", "id": "card", "classes": []interface{}{"card"}, "text": "Card"},
		"changes": []interface{}{
			map[string]interface{}{
				"property": "color",
				"scope":    "@media (max-width: 767px)",
				"original": "rgb(0, 0, 0)",
				"current":  "rgb(255, 0, 0)",
				"seenAt":   float64(766),
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "#card"}
	extractStyleEditData(&info, data)

	if info.NarrowOnly {
		t.Fatalf("expected NarrowOnly to be false")
	}
	got := formatStyleEditAttachment(info)
	if strings.Contains(got, "only on the page") {
		t.Fatalf("did not expect narrow-only note when NarrowOnly is false:\n%s", got)
	}
	assertContains(t, got, "    seen at: 766px in responsive mode\n")
}

// TestFormatStyleRuleEdit_Golden compares the Go formatter against the
// shared golden fixture (also read line for line by the indicator jsdom test).
func TestFormatStyleRuleEdit_Golden(t *testing.T) {
	jsonPath := filepath.Join("testdata", "style-edit", "rule-edit.json")
	txtPath := filepath.Join("testdata", "style-edit", "rule-edit.txt")

	rawJSON, err := os.ReadFile(jsonPath)
	if err != nil {
		t.Fatalf("read %s: %v", jsonPath, err)
	}
	wantBytes, err := os.ReadFile(txtPath)
	if err != nil {
		t.Fatalf("read %s: %v", txtPath, err)
	}

	var data map[string]interface{}
	if err := json.Unmarshal(rawJSON, &data); err != nil {
		t.Fatalf("unmarshal %s: %v", jsonPath, err)
	}
	info := attachmentInfo{
		RawData:  data,
		Type:     getStr(data, "type"),
		Selector: getStr(data, "selector"),
	}
	extractStyleRuleEditData(&info, data)

	if info.StyleRuleEdit == nil {
		t.Fatalf("expected StyleRuleEdit to be populated")
	}
	if info.StyleRuleEdit.Selector != ".card" {
		t.Fatalf("expected Selector == .card, got %q", info.StyleRuleEdit.Selector)
	}
	if info.StyleRuleEdit.Matches != 12 {
		t.Fatalf("expected Matches == 12, got %d", info.StyleRuleEdit.Matches)
	}
	if len(info.StyleRuleEdit.Members) != 3 {
		t.Fatalf("expected 3 Members, got %d", len(info.StyleRuleEdit.Members))
	}
	if len(info.StyleRuleEdit.Changes) != 1 || info.StyleRuleEdit.Changes[0].Property != "padding" {
		t.Fatalf("expected 1 padding Change, got %+v", info.StyleRuleEdit.Changes)
	}
	if info.StyleRuleEdit.Source == nil || info.StyleRuleEdit.Source.Sheet != "/styles.css" {
		t.Fatalf("expected Source sheet /styles.css, got %+v", info.StyleRuleEdit.Source)
	}

	got := formatStyleRuleEditAttachment(info)
	want := string(wantBytes)
	if got != want {
		t.Errorf("rule-edit golden mismatch:\n--- got ---\n%s\n--- want ---\n%s", got, want)
	}

	// Also verify end-to-end panel_message dispatch handles style-rule-edit.
	event := makeEvent("panel_message", "p1", map[string]interface{}{
		"message": "Update card rule",
		"url":     "http://localhost/",
		"attachments": []interface{}{
			map[string]interface{}{
				"type":     "style-rule-edit",
				"selector": ".card",
				"data":     data,
			},
		},
	})
	full := formatProxyEventText(event, nil)
	assertContains(t, full, want)
}

func TestFormatStyleEdit_OverridesRuleEditNote(t *testing.T) {
	data := map[string]interface{}{
		"element": map[string]interface{}{"tag": "div", "id": "c1", "classes": []interface{}{"card"}, "text": "One"},
		"changes": []interface{}{
			map[string]interface{}{
				"property":              "padding",
				"scope":                 "inline",
				"original":              "4px",
				"current":               "32px",
				"overridesRuleEdit":     "re-1",
				"overridesRuleSelector": ".card",
			},
		},
	}
	info := attachmentInfo{Type: "style-edit", Selector: "#c1"}
	extractStyleEditData(&info, data)
	got := formatStyleEditAttachment(info)
	assertContains(t, got, "    note: this element also overrides the rule edit for .card below\n")
}

func TestFormatStyleRuleEditScopedGolden(t *testing.T) {
	for _, name := range []string{"keyframes", "keyframes-unmapped", "new-rule", "rule-edit-scoped", "rule-edit-scoped-container", "rule-edit-scoped-state", "style-edit-container", "style-edit-pseudo", "combined-scope"} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join("testdata", "style-edit", name)
			raw, err := os.ReadFile(path + ".json")
			if err != nil {
				t.Fatal(err)
			}
			want, err := os.ReadFile(path + ".txt")
			if err != nil {
				t.Fatal(err)
			}
			var data map[string]interface{}
			if err := json.Unmarshal(raw, &data); err != nil {
				t.Fatal(err)
			}
			info := attachmentInfo{RawData: data, Selector: getStr(data, "selector")}
			var got string
			if getStr(data, "type") == "style-edit" {
				extractStyleEditData(&info, data)
				got = formatStyleEditAttachment(info)
			} else {
				extractStyleRuleEditData(&info, data)
				got = formatStyleRuleEditAttachment(info)
			}
			if got != string(want) {
				t.Errorf("got %q, want %q", got, want)
			}
		})
	}
}

func TestFormatPanelParts(t *testing.T) {
	text := strings.Repeat("界", 12000)
	var attachments []map[string]any
	for _, sel := range []string{"#one", "#two", "#three"} {
		attachments = append(attachments, map[string]any{"type": "style-edit", "selector": sel, "data": map[string]any{
			"selector": sel, "changes": []map[string]string{{"property": "content", "original": "none", "current": text + "\nstyle-edit: embedded"}},
		}})
	}
	event := makeEvent("panel_message", "dev", map[string]any{"message": "Apply\nformatted context", "prompt": "Apply", "attachments": attachments})
	parts, err := formatProxyEventParts(event, nil)
	if err != nil || len(parts) != 3 {
		t.Fatalf("parts=%d err=%v", len(parts), err)
	}
	for i, part := range parts {
		if len(part) > panelMessageLimit || !strings.HasPrefix(part, fmt.Sprintf("part %d of 3\n", i+1)) ||
			strings.Count(part, text) != 1 || !strings.Contains(part, "style-edit: "+attachments[i]["selector"].(string)) ||
			strings.Contains(part, "formatted context") {
			t.Fatalf("bad part %d (%d bytes)", i, len(part))
		}
	}
	a := newTestAIOverlay(4)
	if err := a.processProxyEvent(event); err != nil {
		t.Fatal(err)
	}
	queued := drainAI(a)
	if len(queued) != len(parts) {
		t.Fatal("lost a message part")
	}
	for i, m := range queued {
		if m.text != parts[i] || !m.protected {
			t.Fatalf("wrong queued part %d", i)
		}
	}
	exact := strings.Repeat("x", panelMessageLimit)
	if parts, err := splitPanelBlocks([]string{exact}); err != nil || len(parts) != 1 || parts[0] != exact {
		t.Fatal("exact fit")
	}
	for _, last := range []string{exact, exact + "x"} {
		if parts, err := splitPanelBlocks([]string{"small", last}); err == nil || !strings.Contains(err.Error(), "64 KB") || parts != nil {
			t.Fatal("oversized block must refuse the whole send")
		}
	}
}

func TestFormatPanelBatchDoesNotRejoinParts(t *testing.T) {
	b := &overlay.AlertBatch{}
	for _, text := range []string{"part 1 of 2", "part 2 of 2"} {
		b.Matches = append(b.Matches, &overlay.AlertMatch{Protected: true, Pattern: &overlay.AlertPattern{ID: "user:panel_message"}, RenderedText: text})
	}
	b.Matches = append(b.Matches, &overlay.AlertMatch{RenderedText: "later"})
	for _, paused := range []bool{false, true} {
		var got []string
		deliverAlertText(b, paused, func(text string, count int) { got = append(got, text) })
		want := "part 1 of 2|part 2 of 2"
		if !paused {
			want += "|later\n"
		}
		if strings.Join(got, "|") != want {
			t.Fatalf("paused=%v got %q", paused, got)
		}
	}
}

func TestFormatOversizedPanelRefusal(t *testing.T) {
	event := makeEvent("panel_message", "dev", map[string]any{"message": strings.Repeat("x", panelMessageLimit+1)})
	body, err := json.Marshal(event)
	if err != nil {
		t.Fatal(err)
	}
	a := newTestAIOverlay(1)
	o := &Overlay{}
	for _, handler := range []http.HandlerFunc{o.handleEvent, a.handleEvent} {
		response := httptest.NewRecorder()
		handler(response, httptest.NewRequest("POST", "/event", strings.NewReader(string(body))))
		if response.Code != 413 || response.Header().Get("Agnt-Panel-Error") != "block-size" || !strings.Contains(response.Body.String(), "64 KB") {
			t.Fatalf("unexpected refusal %v", response)
		}
	}
	if len(drainAI(a)) > 0 {
		t.Fatal("queued oversized message")
	}
}

func TestFormatMarkupGolden(t *testing.T) {
	for _, name := range []string{"mapped", "inferred", "candidates", "not-found", "content", "tokens",
		"partial", "partial-total", "partial-miss", "partial-shared", "theme-notes", "theme-assumed", "content-enclosing", "tokens-variations", "tokens-error", "wordpress-plugin", "new-rule"} {
		t.Run(name, func(t *testing.T) {
			base := filepath.Join("testdata", "style-edit", "markup-"+name)
			raw, err := os.ReadFile(base + ".json")
			if err != nil {
				t.Fatal(err)
			}
			want, err := os.ReadFile(base + ".txt")
			if err != nil {
				t.Fatal(err)
			}
			var data map[string]interface{}
			if err := json.Unmarshal(raw, &data); err != nil {
				t.Fatal(err)
			}
			var record struct{ Markup provenance.Markup }
			if err := json.Unmarshal(raw, &record); err != nil {
				t.Fatal(err)
			}
			if err := record.Markup.Validate(); err != nil {
				t.Fatal(err)
			}
			att := attachmentInfo{Type: "element", Selector: ".card", Tag: "article", RawData: data}
			kinds := []string{"element", "style-edit", "style-rule-edit"}
			if name == "new-rule" {
				kinds = []string{"style-new-rule"}
				extractStyleRuleEditData(&att, data)
			}
			for _, kind := range kinds {
				att.Type = kind
				block := panelBodyBlocks("", "", "", nil, []attachmentInfo{att})[1]
				var got string
				for _, line := range strings.Split(block, "\n") {
					if strings.HasPrefix(line, "  markup: ") || strings.HasPrefix(line, "  tokens: ") {
						got += line + "\n"
					}
				}
				expected := string(want)
				if kind != "element" {
					expected = strings.Split(expected, "\n")[0] + "\n"
				}
				if got != expected {
					t.Errorf("%s got %q, want %q", kind, got, expected)
				}
			}
		})
	}
}

func TestFormatMarkupHintOnce(t *testing.T) {
	markup := map[string]interface{}{"hint": map[string]interface{}{"setting": "config.annotate = true", "file": "config/development.rb"}}
	att := attachmentInfo{Type: "element", RawData: map[string]interface{}{"markup": markup}}
	message := formatPanelMessageBody("", "", "", nil, []attachmentInfo{att, att})
	if strings.Count(message, "config.annotate = true") != 1 || markup["hint"] == nil {
		t.Fatalf("expected one page hint without mutating the attachments: %s", message)
	}
}
