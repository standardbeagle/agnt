package proxy

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Tests for all WebSocket message parse functions.
// These cover the browser→proxy leg of the message pipeline.

var testTS = time.Date(2026, 4, 5, 12, 0, 0, 0, time.UTC)
var testURL = "http://localhost:3000/dashboard"

// ── parseInteractionEvent ──────────────────────────────────────────────────

// The page stamps each event when it happened; the proxy keeps the stamp so
// replaytest can order steps by it rather than by batch arrival.
func TestParseInteractionEvent_PageStampAndSubmitter(t *testing.T) {
	data := map[string]interface{}{
		"event_type": "submit",
		"target":     map[string]interface{}{"selector": "#login"},
		"page_time":  1765361236123.375,
		"seq":        float64(42),
		"submitter":  "#login > button",
	}
	event := parseInteractionEvent(data, "m", testTS, testURL)
	assert.InDelta(t, 1765361236123.375, event.PageTime, 1e-6)
	assert.Equal(t, int64(42), event.Seq)
	assert.Equal(t, "#login > button", event.Submitter)
	assert.Equal(t, testTS, event.Timestamp, "Timestamp stays the receive time")
}

func TestParseInteractionEvent_Click(t *testing.T) {
	data := map[string]interface{}{
		"event_type": "click",
		"target": map[string]interface{}{
			"selector": ".btn-primary",
			"tag":      "button",
			"id":       "submit-btn",
			"text":     "Submit",
			"classes":  []interface{}{"btn", "btn-primary"},
			"attributes": map[string]interface{}{
				"type": "submit",
			},
		},
		"position": map[string]interface{}{
			"client_x": float64(120),
			"client_y": float64(45),
			"page_x":   float64(120),
			"page_y":   float64(345),
		},
	}

	event := parseInteractionEvent(data, "metric-1", testTS, testURL)

	assert.Equal(t, "click", event.EventType)
	assert.Equal(t, ".btn-primary", event.Target.Selector)
	assert.Equal(t, "button", event.Target.Tag)
	assert.Equal(t, "submit-btn", event.Target.ID)
	assert.Equal(t, "Submit", event.Target.Text)
	assert.Equal(t, []string{"btn", "btn-primary"}, event.Target.Classes)
	assert.Equal(t, "submit", event.Target.Attributes["type"])
	require.NotNil(t, event.Position)
	assert.Equal(t, 120, event.Position.ClientX)
	assert.Equal(t, 45, event.Position.ClientY)
	assert.Equal(t, testURL, event.URL)
	assert.Nil(t, event.Key)
}

func TestParseInteractionEvent_Keyboard(t *testing.T) {
	data := map[string]interface{}{
		"event_type": "keydown",
		"target": map[string]interface{}{
			"selector": "input#search",
			"tag":      "input",
		},
		"key": map[string]interface{}{
			"key":   "Enter",
			"code":  "Enter",
			"ctrl":  false,
			"shift": false,
		},
	}

	event := parseInteractionEvent(data, "metric-2", testTS, testURL)

	assert.Equal(t, "keydown", event.EventType)
	require.NotNil(t, event.Key)
	assert.Equal(t, "Enter", event.Key.Key)
	assert.Equal(t, "Enter", event.Key.Code)
	assert.False(t, event.Key.Ctrl)
	assert.Nil(t, event.Position)
}

func TestParseInteractionEvent_InputValue(t *testing.T) {
	data := map[string]interface{}{
		"event_type": "input",
		"target": map[string]interface{}{
			"selector": "input#email",
			"tag":      "input",
		},
		"value": "user@example.com",
	}

	event := parseInteractionEvent(data, "metric-3", testTS, testURL)

	assert.Equal(t, "input", event.EventType)
	assert.Equal(t, "user@example.com", event.Value)
}

func TestParseInteractionEvent_EmptyData(t *testing.T) {
	event := parseInteractionEvent(map[string]interface{}{}, "metric-4", testTS, testURL)

	assert.Empty(t, event.EventType)
	assert.Nil(t, event.Position)
	assert.Nil(t, event.Key)
	assert.Equal(t, testURL, event.URL)
}

// ── parseMutationEvent ──────────────────────────────────────────────────────

func TestParseMutationEvent_NodeAdded(t *testing.T) {
	data := map[string]interface{}{
		"mutation_type": "added",
		"target": map[string]interface{}{
			"selector": "#container",
			"tag":      "div",
			"id":       "container",
		},
		"added": []interface{}{
			map[string]interface{}{
				"selector": "div.new-item",
				"tag":      "div",
				"id":       "",
				"html":     "<div class=\"new-item\">New</div>",
			},
		},
	}

	event := parseMutationEvent(data, "metric-5", testTS, testURL)

	assert.Equal(t, "added", event.MutationType)
	assert.Equal(t, "#container", event.Target.Selector)
	assert.Equal(t, "div", event.Target.Tag)
	require.Len(t, event.Added, 1)
	assert.Equal(t, "div.new-item", event.Added[0].Selector)
	assert.Empty(t, event.Removed)
	assert.Nil(t, event.Attribute)
}

func TestParseMutationEvent_AttributeChange(t *testing.T) {
	data := map[string]interface{}{
		"mutation_type": "attributes",
		"target": map[string]interface{}{
			"selector": ".card",
			"tag":      "div",
		},
		"attribute": map[string]interface{}{
			"name":      "class",
			"old_value": "card",
			"new_value": "card active",
		},
	}

	event := parseMutationEvent(data, "metric-6", testTS, testURL)

	assert.Equal(t, "attributes", event.MutationType)
	require.NotNil(t, event.Attribute)
	assert.Equal(t, "class", event.Attribute.Name)
	assert.Equal(t, "card", event.Attribute.OldValue)
	assert.Equal(t, "card active", event.Attribute.NewValue)
}

func TestParseMutationEvent_NodeRemoved(t *testing.T) {
	data := map[string]interface{}{
		"mutation_type": "removed",
		"target": map[string]interface{}{
			"selector": "ul.list",
			"tag":      "ul",
		},
		"removed": []interface{}{
			map[string]interface{}{
				"tag":  "li",
				"html": "<li>Deleted item</li>",
			},
		},
	}

	event := parseMutationEvent(data, "metric-7", testTS, testURL)

	assert.Equal(t, "removed", event.MutationType)
	require.Len(t, event.Removed, 1)
	assert.Equal(t, "li", event.Removed[0].Tag)
	assert.Empty(t, event.Added)
}

func TestParseMutationEvent_TriggeredBy(t *testing.T) {
	data := map[string]interface{}{
		"mutation_type": "added",
		"target":        map[string]interface{}{"selector": "#list", "tag": "ul"},
		"triggered_by": map[string]interface{}{
			"type":      "click",
			"timestamp": float64(1718000000000),
			"latency":   float64(42),
			"target":    "button.add",
		},
	}

	event := parseMutationEvent(data, "metric-8", testTS, testURL)

	require.NotNil(t, event.TriggeredBy, "triggered_by must be parsed (cause→effect correlation)")
	assert.Equal(t, "click", event.TriggeredBy.Type)
	assert.Equal(t, int64(1718000000000), event.TriggeredBy.Timestamp)
	assert.Equal(t, int64(42), event.TriggeredBy.Latency)
	assert.Equal(t, "button.add", event.TriggeredBy.Target)
}

func TestParseMutationEvent_NoTriggeredBy(t *testing.T) {
	// Absent triggered_by leaves the field nil (not an error).
	data := map[string]interface{}{
		"mutation_type": "added",
		"target":        map[string]interface{}{"selector": "#x", "tag": "div"},
	}
	event := parseMutationEvent(data, "metric-9", testTS, testURL)
	assert.Nil(t, event.TriggeredBy)
}

// ── parsePanelMessage ───────────────────────────────────────────────────────

func TestParsePanelMessage_TextOnly(t *testing.T) {
	data := map[string]interface{}{
		"payload": map[string]interface{}{
			"message":              "Fix the button alignment",
			"request_notification": true,
		},
	}

	msg := parsePanelMessage(data, "metric-8", testTS, testURL)

	assert.Equal(t, "Fix the button alignment", msg.Message)
	assert.True(t, msg.RequestNotification)
	assert.Empty(t, msg.Attachments)
	assert.Equal(t, testURL, msg.URL)
}

func TestParsePanelMessage_WithElementAttachment(t *testing.T) {
	data := map[string]interface{}{
		"payload": map[string]interface{}{
			"message": "Look at this element",
			"attachments": []interface{}{
				map[string]interface{}{
					"type":     "element",
					"id":       "ctx_abc123",
					"selector": ".premium-card",
					"tag":      "div",
					"text":     "Card content",
					"classes":  []interface{}{"premium-card", "active"},
					"summary":  "Premium card component",
				},
			},
		},
	}

	msg := parsePanelMessage(data, "metric-9", testTS, testURL)

	assert.Equal(t, "Look at this element", msg.Message)
	require.Len(t, msg.Attachments, 1)
	att := msg.Attachments[0]
	assert.Equal(t, "element", att.Type)
	assert.Equal(t, "ctx_abc123", att.ID)
	assert.Equal(t, ".premium-card", att.Selector)
	assert.Equal(t, "div", att.Tag)
	assert.Equal(t, "Card content", att.Text)
	assert.Equal(t, []string{"premium-card", "active"}, att.Classes)
	assert.Equal(t, "Premium card component", att.Summary)
}

func TestParsePanelMessage_WithScreenshotAttachment(t *testing.T) {
	data := map[string]interface{}{
		"payload": map[string]interface{}{
			"message": "Screenshot attached",
			"attachments": []interface{}{
				map[string]interface{}{
					"type":    "screenshot",
					"id":      "ctx_ss1",
					"summary": "Full page capture",
					"area": map[string]interface{}{
						"x":      float64(0),
						"y":      float64(0),
						"width":  float64(1440),
						"height": float64(900),
					},
				},
			},
		},
	}

	msg := parsePanelMessage(data, "metric-10", testTS, testURL)

	require.Len(t, msg.Attachments, 1)
	att := msg.Attachments[0]
	assert.Equal(t, "screenshot", att.Type)
	assert.Equal(t, "ctx_ss1", att.ID)
	require.NotNil(t, att.Area)
	assert.Equal(t, 1440, att.Area.Width)
	assert.Equal(t, 900, att.Area.Height)
}

func TestParsePanelMessage_UsesReferencesAsAttachmentsFallback(t *testing.T) {
	// JS sends "references" not "attachments" — the parser should accept both
	data := map[string]interface{}{
		"payload": map[string]interface{}{
			"message": "Check this",
			"references": []interface{}{
				map[string]interface{}{
					"type":     "element",
					"id":       "ctx_ref1",
					"selector": "h1",
					"tag":      "h1",
				},
			},
		},
	}

	msg := parsePanelMessage(data, "metric-11", testTS, testURL)

	require.Len(t, msg.Attachments, 1)
	assert.Equal(t, "ctx_ref1", msg.Attachments[0].ID)
}

// ── parseSketchEntry ────────────────────────────────────────────────────────

func TestParseSketchEntry_Full(t *testing.T) {
	data := map[string]interface{}{
		"description":   "Mobile card layout",
		"element_count": float64(5),
		"image":         "data:image/png;base64,abc123",
		"sketch": map[string]interface{}{
			"version":  "1",
			"elements": []interface{}{},
		},
	}

	entry := parseSketchEntry(data, "metric-12", testTS, testURL)

	assert.Equal(t, "Mobile card layout", entry.Description)
	assert.Equal(t, 5, entry.ElementCount)
	assert.Equal(t, "data:image/png;base64,abc123", entry.ImageData)
	assert.NotNil(t, entry.Sketch)
	assert.Equal(t, testURL, entry.URL)
}

// ── parseElementCapture ─────────────────────────────────────────────────────

func TestParseElementCapture_Full(t *testing.T) {
	data := map[string]interface{}{
		"id": "ctx_el1",
		"data": map[string]interface{}{
			"summary":  "Submit button",
			"selector": "button#submit",
			"tag":      "button",
			"id":       "submit",
			"text":     "Submit",
			"classes":  []interface{}{"btn", "primary"},
			"rect": map[string]interface{}{
				"x":      float64(100),
				"y":      float64(50),
				"width":  float64(80),
				"height": float64(40),
			},
		},
	}

	capture := parseElementCapture(data, testTS, testURL)

	assert.Equal(t, "ctx_el1", capture.ID)
	assert.Equal(t, "Submit button", capture.Summary)
	assert.Equal(t, "button#submit", capture.Selector)
	assert.Equal(t, "button", capture.Tag)
	assert.Equal(t, "submit", capture.ElementID)
	assert.Equal(t, "Submit", capture.Text)
	assert.Equal(t, []string{"btn", "primary"}, capture.Classes)
	assert.Equal(t, 80.0, capture.Rect.Width)
	assert.Equal(t, 40.0, capture.Rect.Height)
}

func TestParseElementCapture_MissingData(t *testing.T) {
	data := map[string]interface{}{
		"id": "ctx_el2",
		// no "data" sub-field
	}

	capture := parseElementCapture(data, testTS, testURL)

	assert.Equal(t, "ctx_el2", capture.ID)
	assert.Empty(t, capture.Selector)
	assert.Empty(t, capture.Classes)
	assert.Equal(t, testURL, capture.URL)
}

// ── parseSketchCapture ──────────────────────────────────────────────────────

func TestParseSketchCapture_Full(t *testing.T) {
	data := map[string]interface{}{
		"id": "ctx_sk1",
		"data": map[string]interface{}{
			"elementCount": float64(8),
			"image":        "data:image/png;base64,sketchdata",
			"sketch": map[string]interface{}{
				"elements": []interface{}{},
			},
		},
	}

	capture := parseSketchCapture(data, testTS, testURL)

	assert.Equal(t, "ctx_sk1", capture.ID)
	assert.Equal(t, 8, capture.ElementCount)
	assert.Equal(t, "Sketch with 8 elements", capture.Summary)
	assert.Equal(t, "data:image/png;base64,sketchdata", capture.ImageData)
	assert.NotNil(t, capture.Sketch)
}

// ── parseScreenshotCapture ──────────────────────────────────────────────────

func TestParseScreenshotCapture_Full(t *testing.T) {
	data := map[string]interface{}{
		"id": "ctx_ss1",
		"data": map[string]interface{}{
			"label":   "Full screen (800x600)",
			"summary": "Full screen screenshot 800x600",
			"area": map[string]interface{}{
				"x":      float64(0),
				"y":      float64(0),
				"width":  float64(800),
				"height": float64(600),
			},
		},
	}

	capture := parseScreenshotCapture(data, testTS, testURL)

	assert.Equal(t, "ctx_ss1", capture.ID)
	assert.Equal(t, "Full screen screenshot 800x600", capture.Summary)
	assert.Equal(t, 800, capture.Area.Width)
	assert.Equal(t, 600, capture.Area.Height)
	assert.Equal(t, testURL, capture.URL)
	// No imageBuffer arrived over this fallback JSON path.
	assert.Empty(t, capture.ImageData)
	assert.Empty(t, capture.FilePath)
}

func TestParseScreenshotCapture_FallsBackToLabelWhenNoSummary(t *testing.T) {
	data := map[string]interface{}{
		"id": "ctx_ss2",
		"data": map[string]interface{}{
			"label": "Full screen (800x600)",
		},
	}

	capture := parseScreenshotCapture(data, testTS, testURL)

	assert.Equal(t, "Full screen (800x600)", capture.Summary)
}

// ── parseGenericCapture ─────────────────────────────────────────────────────

func TestParseGenericCapture_Audit(t *testing.T) {
	data := map[string]interface{}{
		"id": "ctx_audit1",
		"data": map[string]interface{}{
			"label":     "Accessibility audit",
			"summary":   "12 issues found",
			"auditType": "accessibility",
			"result":    map[string]interface{}{"issues": float64(12)},
		},
	}

	capture := parseGenericCapture("audit", data, testTS, testURL)

	assert.Equal(t, "ctx_audit1", capture.ID)
	assert.Equal(t, "audit", capture.CaptureType)
	assert.Equal(t, "Accessibility audit", capture.Label)
	assert.Equal(t, "12 issues found", capture.Summary)
	require.NotNil(t, capture.Data)
	assert.Equal(t, "accessibility", capture.Data["auditType"])
}

func TestParseGenericCapture_StyleEdit(t *testing.T) {
	data := map[string]interface{}{
		"id": "ctx_style1",
		"data": map[string]interface{}{
			"label":    "header: 2 changes",
			"summary":  "header: 2 style changes",
			"selector": ".header",
			"changes":  []interface{}{"color", "padding"},
		},
	}

	capture := parseGenericCapture("style-edit", data, testTS, testURL)

	assert.Equal(t, "style-edit", capture.CaptureType)
	assert.Equal(t, ".header", capture.Data["selector"])
}

func TestParseGenericCapture_MissingData(t *testing.T) {
	data := map[string]interface{}{"id": "ctx_missing"}

	capture := parseGenericCapture("audit", data, testTS, testURL)

	assert.Equal(t, "ctx_missing", capture.ID)
	assert.Empty(t, capture.Label)
	assert.Nil(t, capture.Data)
}

// ── parseDesignState ────────────────────────────────────────────────────────

func TestParseDesignState_Full(t *testing.T) {
	data := map[string]interface{}{
		"selector":     ".premium-card",
		"xpath":        "//*[@class='premium-card']",
		"originalHTML": "<div class=\"premium-card\">Original</div>",
		"contextHTML":  "<main><div class=\"premium-card\">Original</div></main>",
		"metadata": map[string]interface{}{
			"tag":     "div",
			"id":      "card-1",
			"text":    "Card content",
			"classes": []interface{}{"premium-card", "featured"},
		},
	}

	state := parseDesignState(data, "metric-13", testTS, testURL)

	assert.Equal(t, ".premium-card", state.Selector)
	assert.Equal(t, "//*[@class='premium-card']", state.XPath)
	assert.Equal(t, "<div class=\"premium-card\">Original</div>", state.OriginalHTML)
	assert.Equal(t, "div", state.Metadata.Tag)
	assert.Equal(t, "card-1", state.Metadata.ID)
	assert.Equal(t, "Card content", state.Metadata.Text)
	assert.Equal(t, []string{"premium-card", "featured"}, state.Metadata.Classes)
	assert.Equal(t, testURL, state.URL)
	assert.Nil(t, state.Scheme, "no scheme key → nil (legacy client round-trip)")
}

func TestParseDesignState_WithScheme(t *testing.T) {
	data := map[string]interface{}{
		"selector": ".card",
		"scheme": map[string]interface{}{
			"palette":      []interface{}{"#0a0a0a", "rgb(255,90,0)", 42, ""},
			"fontFamilies": []interface{}{"Inter, sans-serif"},
			"fontSizes":    []interface{}{"14px", "20px"},
			"spacing":      []interface{}{"8px", "16px"},
			"radius":       []interface{}{"6px"},
			"cssVars": map[string]interface{}{
				"--accent": "#ff5a00",
				"--bad":    7, // non-string dropped
			},
		},
	}

	state := parseDesignState(data, "m-1", testTS, testURL)

	if assert.NotNil(t, state.Scheme) {
		assert.Equal(t, []string{"#0a0a0a", "rgb(255,90,0)"}, state.Scheme.Palette, "non-string/empty dropped")
		assert.Equal(t, []string{"Inter, sans-serif"}, state.Scheme.FontFamilies)
		assert.Equal(t, []string{"14px", "20px"}, state.Scheme.FontSizes)
		assert.Equal(t, map[string]string{"--accent": "#ff5a00"}, state.Scheme.CSSVars)
		assert.Empty(t, state.Scheme.Shadows)
	}
}

func TestParseDesignScheme_EmptyObjectIsNil(t *testing.T) {
	assert.Nil(t, parseDesignScheme(map[string]interface{}{}))
	assert.Nil(t, parseDesignScheme(map[string]interface{}{"scheme": map[string]interface{}{}}))
	assert.Nil(t, parseDesignScheme(map[string]interface{}{"scheme": "notanobject"}))
}

// ── parseDesignRequest ──────────────────────────────────────────────────────

func TestParseDesignRequest_WithChatHistory(t *testing.T) {
	data := map[string]interface{}{
		"selector":          ".button",
		"currentHTML":       "<button class=\"btn old\">Click</button>",
		"originalHTML":      "<button class=\"btn\">Click</button>",
		"alternativesCount": float64(2),
		"instantCount":      float64(4),
		"agentCount":        float64(1),
		"metadata": map[string]interface{}{
			"tag": "button",
		},
		"chatHistory": []interface{}{
			map[string]interface{}{
				"timestamp": float64(1743849600000),
				"message":   "Make it bigger",
				"role":      "user",
			},
			map[string]interface{}{
				"timestamp": float64(1743849601000),
				"message":   "Done",
				"role":      "assistant",
			},
		},
	}

	req := parseDesignRequest(data, "metric-14", testTS, testURL)

	assert.Equal(t, ".button", req.Selector)
	assert.Equal(t, "<button class=\"btn old\">Click</button>", req.CurrentHTML)
	assert.Equal(t, 2, req.AlternativesCount)
	assert.Equal(t, 4, req.InstantCount)
	assert.Equal(t, 1, req.AgentCount)
	require.Len(t, req.ChatHistory, 2)
	assert.Equal(t, "Make it bigger", req.ChatHistory[0].Message)
	assert.Equal(t, "user", req.ChatHistory[0].Role)
	assert.Equal(t, "Done", req.ChatHistory[1].Message)
	assert.Equal(t, "assistant", req.ChatHistory[1].Role)
}

// ── parseDesignChat ─────────────────────────────────────────────────────────

func TestParseDesignChat_Full(t *testing.T) {
	data := map[string]interface{}{
		"message":      "Make the border radius larger",
		"selector":     ".card",
		"currentHTML":  "<div class=\"card\">Content</div>",
		"originalHTML": "<div class=\"card\">Content</div>",
		"contextHTML":  "<main><div class=\"card\">Content</div></main>",
		"metadata": map[string]interface{}{
			"tag": "div",
		},
		"chatHistory": []interface{}{
			map[string]interface{}{
				"timestamp": float64(1743849600000),
				"message":   "Fix styling",
				"role":      "user",
			},
		},
	}

	chat := parseDesignChat(data, "metric-15", testTS, testURL)

	assert.Equal(t, "Make the border radius larger", chat.Message)
	assert.Equal(t, ".card", chat.Selector)
	assert.Equal(t, "<div class=\"card\">Content</div>", chat.CurrentHTML)
	require.Len(t, chat.ChatHistory, 1)
	assert.Equal(t, "Fix styling", chat.ChatHistory[0].Message)
}

// ── parseDesignEdit ─────────────────────────────────────────────────────────

func TestParseDesignEdit_Full(t *testing.T) {
	data := map[string]interface{}{
		"selector": ".hero",
		"xpath":    "//*[@id=\"hero\"]",
		"oid":      "oid-7",
		"deltas": map[string]interface{}{
			"width":  "320px",
			"height": "200px",
		},
		"computedBefore": map[string]interface{}{
			"width":  "300px",
			"height": "180px",
		},
		"computedAfter": map[string]interface{}{
			"width":  "320px",
			"height": "200px",
		},
		"metadata": map[string]interface{}{
			"tag": "section",
			"id":  "hero",
		},
	}

	edit := parseDesignEdit(data, "metric-16", testTS, testURL)

	assert.Equal(t, "metric-16", edit.ID)
	assert.Equal(t, testTS, edit.Timestamp)
	assert.Equal(t, testURL, edit.URL)
	assert.Equal(t, ".hero", edit.Selector)
	assert.Equal(t, "//*[@id=\"hero\"]", edit.XPath)
	assert.Equal(t, "oid-7", edit.OID)
	assert.Equal(t, "320px", edit.Deltas["width"])
	assert.Equal(t, "200px", edit.Deltas["height"])
	assert.Equal(t, "300px", edit.ComputedBefore["width"])
	assert.Equal(t, "200px", edit.ComputedAfter["height"])
	assert.Equal(t, "section", edit.Metadata.Tag)
	assert.Equal(t, "hero", edit.Metadata.ID)
}

func TestParseDesignEdit_MissingMaps(t *testing.T) {
	edit := parseDesignEdit(map[string]interface{}{"selector": ".x"}, "metric-17", testTS, testURL)
	assert.Equal(t, ".x", edit.Selector)
	assert.Nil(t, edit.Deltas)
	assert.Nil(t, edit.ComputedBefore)
	assert.Nil(t, edit.ComputedAfter)
}

// ── getStringField / getIntField helpers ────────────────────────────────────

func TestGetStringField_Present(t *testing.T) {
	m := map[string]interface{}{"key": "value"}
	assert.Equal(t, "value", getStringField(m, "key"))
}

func TestGetStringField_Missing(t *testing.T) {
	assert.Equal(t, "", getStringField(map[string]interface{}{}, "key"))
}

func TestGetIntField_Present(t *testing.T) {
	m := map[string]interface{}{"n": float64(42)}
	assert.Equal(t, 42, getIntField(m, "n"))
}

func TestGetIntField_Missing(t *testing.T) {
	assert.Equal(t, 0, getIntField(map[string]interface{}{}, "n"))
}

func TestGetBoolField_Present(t *testing.T) {
	m := map[string]interface{}{"flag": true}
	assert.True(t, getBoolField(m, "flag"))
}

func TestGetBoolField_Missing(t *testing.T) {
	assert.False(t, getBoolField(map[string]interface{}{}, "flag"))
}

// ── parseResponsiveRequest ─────────────────────────────────────────────────

// The hand-off keeps the measured headline and the root causes the
// workbench collapsed the findings to, alongside the full finding list.
func TestParseResponsiveRequest_CarriesCausesAndHeadline(t *testing.T) {
	data := map[string]interface{}{
		"width":         float64(375),
		"headline":      "page 957px in a 375px viewport · +582px sideways scroll · 2 causes",
		"pageWidth":     float64(957),
		"viewportWidth": float64(375),
		"overflow":      float64(582),
		"causes": []interface{}{
			map[string]interface{}{"n": float64(1), "selector": "table", "label": "min-width 640px", "forcesPx": float64(289)},
			map[string]interface{}{"n": float64(2), "selector": ".layout", "label": "fixed 220px column (aside)"},
			"not-a-map",
		},
		"shifts": []interface{}{map[string]interface{}{"id": "a1", "selector": "td"}},
	}
	r := parseResponsiveRequest(data, "id-1", testTS, testURL)
	assert.Equal(t, 375, r.Width)
	assert.Equal(t, 957, r.PageWidth)
	assert.Equal(t, 375, r.ViewportWidth)
	assert.Equal(t, 582, r.Overflow)
	assert.Contains(t, r.Headline, "+582px sideways scroll")
	require.Len(t, r.Causes, 2)
	assert.Equal(t, "table", r.Causes[0]["selector"])
	assert.Len(t, r.Shifts, 1)
}

// The reconciled savings, the report ref and the browser-previewed fixes ride
// along; an absent previewOverflow stays nil (nothing was tried), never 0.
func TestParseResponsiveRequest_CarriesReconciliationAndTriedFixes(t *testing.T) {
	data := map[string]interface{}{
		"ref": "resp-abc", "width": float64(375), "overflow": float64(582),
		"reconciled": true, "residualPx": float64(50), "previewOverflow": float64(268),
		"tried": []interface{}{map[string]interface{}{"n": float64(1), "selector": "table", "relax": "min-width: 0 !important;"}, 7},
	}
	r := parseResponsiveRequest(data, "id-1", testTS, testURL)
	assert.Equal(t, "resp-abc", r.Ref)
	assert.True(t, r.Reconciled)
	assert.Equal(t, 50, r.ResidualPx)
	require.NotNil(t, r.PreviewOverflow)
	assert.Equal(t, 268, *r.PreviewOverflow)
	require.Len(t, r.Tried, 1)
	assert.Equal(t, "table", r.Tried[0]["selector"])

	plain := parseResponsiveRequest(map[string]interface{}{"width": float64(375)}, "id-2", testTS, testURL)
	assert.Nil(t, plain.PreviewOverflow)
	assert.False(t, plain.Reconciled)
	assert.Empty(t, plain.Tried)
}

func TestParseResponsiveState_CarriesMeasurement(t *testing.T) {
	s := parseResponsiveState(map[string]interface{}{
		"width": float64(414), "shiftCount": float64(96), "pageWidth": float64(957),
		"overflow": float64(543), "causeCount": float64(2),
	}, "id-2", testTS, testURL)
	assert.Equal(t, ResponsiveState{ID: "id-2", Timestamp: testTS, URL: testURL, Width: 414, ShiftCount: 96,
		PageWidth: 957, Overflow: 543, CauseCount: 2}, s)
}

func TestParseDesignScheme_CarriesAccentRole(t *testing.T) {
	s := parseDesignScheme(map[string]interface{}{"scheme": map[string]interface{}{
		"palette": []interface{}{"#0b0d12"},
		"accent":  map[string]interface{}{"value": "#4f8cff", "cssVar": "--acc", "source": "css-var"},
	}})
	if assert.NotNil(t, s) && assert.NotNil(t, s.Accent) {
		assert.Equal(t, "#4f8cff", s.Accent.Value)
		assert.Equal(t, "--acc", s.Accent.CSSVar)
		assert.Equal(t, "css-var", s.Accent.Source)
	}
	noAcc := parseDesignScheme(map[string]interface{}{"scheme": map[string]interface{}{"palette": []interface{}{"#fff"}, "accent": map[string]interface{}{}}})
	assert.Nil(t, noAcc.Accent, "an accent with no value is dropped")
}

// A design_chat carries what it asks for (ship / fit / match) and the checks
// design mode measured; an unknown intent is a plain refinement.
func TestParseDesignChat_IntentAndChecks(t *testing.T) {
	chat := parseDesignChat(map[string]interface{}{
		"message":  "Ship option 3",
		"intent":   "ship",
		"selector": ".card",
		"constraints": map[string]interface{}{
			"preserve":       []interface{}{"palette"},
			"fitIssues":      []interface{}{"“▲ 12.4% this week” wraps onto 4 lines at 324px"},
			"contentChanges": []interface{}{"Comparison changed: vs last week → this week"},
		},
	}, "m-1", testTS, testURL)
	assert.Equal(t, "ship", chat.Intent)
	require.NotNil(t, chat.Constraints)
	assert.Equal(t, []string{"“▲ 12.4% this week” wraps onto 4 lines at 324px"}, chat.Constraints.FitIssues)
	assert.Equal(t, []string{"Comparison changed: vs last week → this week"}, chat.Constraints.ContentChanges)

	odd := parseDesignChat(map[string]interface{}{"message": "x", "intent": "rm -rf"}, "m-2", testTS, testURL)
	assert.Empty(t, odd.Intent, "an intent design mode never sends is dropped")
}

// The authored rule per resized dimension survives the proxy; a source with
// no selector (nothing readable) is dropped rather than sent empty.
func TestParseDesignEdit_Sources(t *testing.T) {
	data := map[string]interface{}{
		"selector": ".hero-shot",
		"sources": map[string]interface{}{
			"width":  map[string]interface{}{"selector": ".hero-shot", "sheet": "/styles.css", "value": "164px", "important": true},
			"height": map[string]interface{}{"selector": "", "value": ""},
		},
	}
	data["tokens"] = map[string]interface{}{"width": "--media-md"}
	data["scope"] = ":hover"
	data["revert"] = true
	edit := parseDesignEdit(data, "metric-18", testTS, testURL)
	if !edit.Revert {
		t.Error("revert flag lost")
	}
	if edit.Tokens["width"] != "--media-md" || edit.Scope != ":hover" {
		t.Errorf("tokens/scope = %v / %q", edit.Tokens, edit.Scope)
	}
	if len(edit.Sources) != 1 {
		t.Fatalf("sources = %+v, want only width", edit.Sources)
	}
	got := edit.Sources["width"]
	if got != (DesignSource{Selector: ".hero-shot", Sheet: "/styles.css", Value: "164px", Important: true}) {
		t.Errorf("width source = %+v", got)
	}
}

func TestParsePanelMessagePrompt(t *testing.T) {
	for _, prompt := range []string{"part 1 of 2", "", "different"} {
		data := map[string]interface{}{"payload": map[string]interface{}{"message": "part 1 of 2\ncontext", "prompt": prompt}}
		msg := parsePanelMessage(data, "id", testTS, testURL)
		assert.Equal(t, "part 1 of 2\ncontext", msg.Message)
		if prompt == "different" {
			assert.Nil(t, msg.Prompt)
		} else {
			assert.Equal(t, &prompt, msg.Prompt)
		}
	}
}
