package proxy

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Helper functions for extracting fields from JSON data

func getStringField(data map[string]interface{}, key string) string {
	if v, ok := data[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

func getIntField(data map[string]interface{}, key string) int {
	if v, ok := data[key]; ok {
		switch n := v.(type) {
		case float64:
			return int(n)
		case int:
			return n
		case json.Number:
			if i, err := n.Int64(); err == nil {
				return int(i)
			}
		}
	}
	return 0
}

func getInt64Field(data map[string]interface{}, key string) int64 {
	if v, ok := data[key]; ok {
		switch n := v.(type) {
		case float64:
			return int64(n)
		case int64:
			return n
		case int:
			return int64(n)
		case json.Number:
			if i, err := n.Int64(); err == nil {
				return i
			}
		}
	}
	return 0
}

func getFloatField(data map[string]interface{}, key string) float64 {
	if v, ok := data[key]; ok {
		switch n := v.(type) {
		case float64:
			return n
		case int:
			return float64(n)
		case int64:
			return float64(n)
		case json.Number:
			if f, err := n.Float64(); err == nil {
				return f
			}
		}
	}
	return 0
}

// getArrayField extracts an array from a map field.
func getArrayField(data map[string]interface{}, key string) []interface{} {
	if v, ok := data[key]; ok {
		if arr, ok := v.([]interface{}); ok {
			return arr
		}
	}
	return nil
}

// getBoolField extracts a boolean from a map field.
func getBoolField(data map[string]interface{}, key string) bool {
	if v, ok := data[key]; ok {
		if b, ok := v.(bool); ok {
			return b
		}
	}
	return false
}

// getMapField extracts a map from a map field.
func getMapField(data map[string]interface{}, key string) map[string]interface{} {
	if v, ok := data[key]; ok {
		if m, ok := v.(map[string]interface{}); ok {
			return m
		}
	}
	return nil
}

// isLocalhost checks if a host refers to localhost.
// This includes "localhost", "127.0.0.1", and "::1" (IPv6 loopback).
func isLocalhost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// parseInteractionEvent parses an interaction event from JSON data.
func parseInteractionEvent(data map[string]interface{}, id string, timestamp time.Time, url string) InteractionEvent {
	event := InteractionEvent{
		ID:        id,
		Timestamp: timestamp,
		EventType: cappedString(data, "event_type", maxEventFieldBytes),
		URL:       url,
	}

	// Parse target info
	if targetData, ok := data["target"].(map[string]interface{}); ok {
		event.Target = InteractionTarget{
			Selector:       cappedString(targetData, "selector", maxEventTextBytes),
			ReplaySelector: cappedString(targetData, "replay_selector", maxEventTextBytes),
			Tag:            cappedString(targetData, "tag", maxEventFieldBytes),
			ID:             cappedString(targetData, "id", maxEventFieldBytes),
			Text:           cappedString(targetData, "text", maxEventTextBytes),
		}

		// Parse classes
		if classes, ok := targetData["classes"].([]interface{}); ok {
			for _, c := range classes {
				if len(event.Target.Classes) == maxEventListItems {
					break
				}
				if s, ok := c.(string); ok {
					event.Target.Classes = append(event.Target.Classes, truncateUTF8(s, maxEventFieldBytes))
				}
			}
		}

		// Parse attributes
		if attrs, ok := targetData["attributes"].(map[string]interface{}); ok {
			event.Target.Attributes = make(map[string]string)
			for k, v := range attrs {
				if len(event.Target.Attributes) == maxEventListItems {
					break
				}
				if s, ok := v.(string); ok {
					event.Target.Attributes[truncateUTF8(k, maxEventFieldBytes)] = truncateUTF8(s, maxEventFieldBytes)
				}
			}
		}
	}

	// Parse position
	if posData, ok := data["position"].(map[string]interface{}); ok {
		event.Position = &InteractionPosition{
			ClientX: getIntField(posData, "client_x"),
			ClientY: getIntField(posData, "client_y"),
			PageX:   getIntField(posData, "page_x"),
			PageY:   getIntField(posData, "page_y"),
		}
	}

	// Parse keyboard info
	if keyData, ok := data["key"].(map[string]interface{}); ok {
		event.Key = &KeyboardInfo{
			Key:   cappedString(keyData, "key", maxEventFieldBytes),
			Code:  cappedString(keyData, "code", maxEventFieldBytes),
			Ctrl:  getBoolField(keyData, "ctrl"),
			Alt:   getBoolField(keyData, "alt"),
			Shift: getBoolField(keyData, "shift"),
			Meta:  getBoolField(keyData, "meta"),
		}
	}

	// Parse value (for input events)
	event.Value = cappedString(data, "value", maxEventTextBytes)
	event.Password = getBoolField(data, "password") || strings.EqualFold(event.Target.Attributes["type"], "password")
	event.Submitter = cappedString(data, "submitter", maxEventTextBytes)

	// When the event happened, on the page's clock (see InteractionEvent).
	if pt := getFloatField(data, "page_time"); pt > 0 {
		event.PageTime = pt
	}
	if seq := getFloatField(data, "seq"); seq > 0 {
		event.Seq = int64(seq)
	}
	// When the interaction began, if before the event.
	if st := getFloatField(data, "start_time"); st > 0 && (event.PageTime == 0 || st <= event.PageTime) {
		event.StartTime = st
		if ss := getFloatField(data, "start_seq"); ss > 0 {
			event.StartSeq = int64(ss)
		}
	}
	// Which document the event happened in, and the page's path then.
	event.Doc = cappedString(data, "doc", 64)
	event.Href = cappedString(data, "href", maxEventTextBytes)

	// Parse extra data
	if extraData, ok := data["data"].(map[string]interface{}); ok {
		event.Data = capData(extraData)
	}

	return event
}

// parseMutationEvent parses a mutation event from JSON data.
func parseMutationEvent(data map[string]interface{}, id string, timestamp time.Time, url string) MutationEvent {
	event := MutationEvent{
		ID:           id,
		Timestamp:    timestamp,
		MutationType: cappedString(data, "mutation_type", maxEventFieldBytes),
		URL:          url,
	}

	// Parse target info
	if targetData, ok := data["target"].(map[string]interface{}); ok {
		event.Target = MutationTarget{
			Selector: cappedString(targetData, "selector", maxEventTextBytes),
			Tag:      cappedString(targetData, "tag", maxEventFieldBytes),
			ID:       cappedString(targetData, "id", maxEventFieldBytes),
		}
	}

	// Parse added nodes
	if added, ok := data["added"].([]interface{}); ok {
		event.Added = parseMutationNodes(added)
	}

	// Parse removed nodes
	if removed, ok := data["removed"].([]interface{}); ok {
		event.Removed = parseMutationNodes(removed)
	}

	// Parse attribute change
	if attrData, ok := data["attribute"].(map[string]interface{}); ok {
		event.Attribute = &AttributeChange{
			Name:     cappedString(attrData, "name", maxEventFieldBytes),
			OldValue: cappedString(attrData, "old_value", maxEventTextBytes),
			NewValue: cappedString(attrData, "new_value", maxEventTextBytes),
		}
	}

	// Parse the correlated triggering interaction, if the browser found one.
	if tb, ok := data["triggered_by"].(map[string]interface{}); ok {
		event.TriggeredBy = &MutationTrigger{
			Type:      cappedString(tb, "type", maxEventFieldBytes),
			Timestamp: getInt64Field(tb, "timestamp"),
			Latency:   getInt64Field(tb, "latency"),
			Target:    cappedString(tb, "target", maxEventTextBytes),
		}
	}

	return event
}

// parseMutationNodes keeps at most maxEventListItems added or removed nodes,
// each field cut, so one mutation's retained size is bounded.
func parseMutationNodes(nodes []interface{}) []MutationNode {
	var out []MutationNode
	for _, nodeData := range nodes {
		if len(out) == maxEventListItems {
			break
		}
		if nm, ok := nodeData.(map[string]interface{}); ok {
			out = append(out, MutationNode{
				Selector: cappedString(nm, "selector", maxEventFieldBytes),
				Tag:      cappedString(nm, "tag", maxEventFieldBytes),
				ID:       cappedString(nm, "id", maxEventFieldBytes),
				HTML:     cappedString(nm, "html", maxEventNodeHTML),
			})
		}
	}
	return out
}

// parsePanelMessage parses a panel message from JSON data.
func parsePanelMessage(data map[string]interface{}, id string, timestamp time.Time, url string) PanelMessage {
	msg := PanelMessage{
		ID:        id,
		Timestamp: timestamp,
		URL:       url,
	}

	// Parse payload
	if payload, ok := data["payload"].(map[string]interface{}); ok {
		msg.Message = getStringField(payload, "message")
		if prompt, ok := payload["prompt"].(string); ok && strings.HasPrefix(msg.Message, prompt) {
			msg.Prompt = &prompt
		}
		msg.RequestNotification = getBoolField(payload, "request_notification")

		// Parse attachments - check both "attachments" and "references" (JS uses "references")
		attachments, ok := payload["attachments"].([]interface{})
		if !ok {
			attachments, ok = payload["references"].([]interface{})
		}
		if ok {
			for _, attData := range attachments {
				if am, ok := attData.(map[string]interface{}); ok {
					att := PanelAttachment{
						Type:     getStringField(am, "type"),
						Selector: getStringField(am, "selector"),
						Tag:      getStringField(am, "tag"),
						ID:       getStringField(am, "id"),
						Text:     getStringField(am, "text"),
						Summary:  getStringField(am, "summary"),
						FilePath: getStringField(am, "filePath"),
					}

					// Parse classes
					if classes, ok := am["classes"].([]interface{}); ok {
						for _, c := range classes {
							if s, ok := c.(string); ok {
								att.Classes = append(att.Classes, s)
							}
						}
					}

					// Parse area (for screenshot_area type)
					if area, ok := am["area"].(map[string]interface{}); ok {
						att.Area = &ScreenshotArea{
							X:      getIntField(area, "x"),
							Y:      getIntField(area, "y"),
							Width:  getIntField(area, "width"),
							Height: getIntField(area, "height"),
							Data:   getStringField(area, "data"),
						}
					}

					// Preserve the original data field for additional metadata
					if data, ok := am["data"].(map[string]interface{}); ok {
						att.Data = data
					}

					msg.Attachments = append(msg.Attachments, att)
				}
			}
		}
	}

	return msg
}

// parseSketchEntry parses a sketch entry from JSON data.
func parseSketchEntry(data map[string]interface{}, id string, timestamp time.Time, url string) SketchEntry {
	entry := SketchEntry{
		ID:           id,
		Timestamp:    timestamp,
		URL:          url,
		Description:  getStringField(data, "description"),
		ElementCount: getIntField(data, "element_count"),
		ImageData:    getStringField(data, "image"),
	}

	// Parse sketch data (store as-is for JSON flexibility)
	if sketchData, ok := data["sketch"].(map[string]interface{}); ok {
		entry.Sketch = sketchData
	}

	return entry
}

// parseElementCapture parses an element capture from panel JSON data.
func parseElementCapture(data map[string]interface{}, timestamp time.Time, url string) ElementCapture {
	capture := ElementCapture{
		ID:        getStringField(data, "id"),
		Timestamp: timestamp,
		URL:       url,
	}

	// Parse nested data field
	if nested, ok := data["data"].(map[string]interface{}); ok {
		capture.Summary = getStringField(nested, "summary")
		capture.Selector = getStringField(nested, "selector")
		capture.Tag = getStringField(nested, "tag")
		capture.ElementID = getStringField(nested, "id")
		capture.Text = getStringField(nested, "text")

		// Parse classes array
		if classes, ok := nested["classes"].([]interface{}); ok {
			for _, c := range classes {
				if s, ok := c.(string); ok {
					capture.Classes = append(capture.Classes, s)
				}
			}
		}

		// Parse rect
		if rect, ok := nested["rect"].(map[string]interface{}); ok {
			capture.Rect.X = getFloatField(rect, "x")
			capture.Rect.Y = getFloatField(rect, "y")
			capture.Rect.Width = getFloatField(rect, "width")
			capture.Rect.Height = getFloatField(rect, "height")
		}
	}

	return capture
}

// parseScreenshotCapture parses a screenshot capture from panel JSON data.
// This is the fallback path taken when the browser's `addAttachment('screenshot', …)`
// call has no imageBuffer to stream over the binary channel (see
// indicator-data.js `actions.addAttachment`) — Area/Summary/Label still carry,
// ImageData/FilePath stay empty because there is no image.
func parseScreenshotCapture(data map[string]interface{}, timestamp time.Time, url string) ScreenshotCapture {
	capture := ScreenshotCapture{
		ID:        getStringField(data, "id"),
		Timestamp: timestamp,
		URL:       url,
	}

	if nested, ok := data["data"].(map[string]interface{}); ok {
		capture.Summary = getStringField(nested, "summary")
		if capture.Summary == "" {
			capture.Summary = getStringField(nested, "label")
		}
		if area, ok := nested["area"].(map[string]interface{}); ok {
			capture.Area.X = getIntField(area, "x")
			capture.Area.Y = getIntField(area, "y")
			capture.Area.Width = getIntField(area, "width")
			capture.Area.Height = getIntField(area, "height")
		}
	}

	return capture
}

// parseGenericCapture parses an indicator-panel attachment whose payload
// shape is specific to captureType (audit result, style-edit diff) — see
// GenericCapture. Label/Summary are lifted out for quick display; the rest
// of the nested `data` rides through unmodified.
func parseGenericCapture(captureType string, data map[string]interface{}, timestamp time.Time, url string) GenericCapture {
	capture := GenericCapture{
		ID:          getStringField(data, "id"),
		Timestamp:   timestamp,
		URL:         url,
		CaptureType: captureType,
	}

	if nested, ok := data["data"].(map[string]interface{}); ok {
		capture.Label = getStringField(nested, "label")
		capture.Summary = getStringField(nested, "summary")
		capture.Data = nested
	}

	return capture
}

// parseSketchCapture parses a sketch capture from panel JSON data.
func parseSketchCapture(data map[string]interface{}, timestamp time.Time, url string) SketchCapture {
	capture := SketchCapture{
		ID:        getStringField(data, "id"),
		Timestamp: timestamp,
		URL:       url,
	}

	// Parse nested data field
	if nested, ok := data["data"].(map[string]interface{}); ok {
		capture.ElementCount = getIntField(nested, "elementCount")
		capture.Summary = fmt.Sprintf("Sketch with %d elements", capture.ElementCount)
		capture.ImageData = getStringField(nested, "image")

		// Parse sketch data (store as-is for JSON flexibility)
		if sketchData, ok := nested["sketch"].(map[string]interface{}); ok {
			capture.Sketch = sketchData
		}
	}

	return capture
}

func parseDesignState(data map[string]interface{}, id string, timestamp time.Time, url string) DesignState {
	state := DesignState{
		ID:           id,
		Timestamp:    timestamp,
		URL:          url,
		Selector:     getStringField(data, "selector"),
		XPath:        getStringField(data, "xpath"),
		OriginalHTML: getStringField(data, "originalHTML"),
		ContextHTML:  getStringField(data, "contextHTML"),
	}

	// Parse metadata
	if metaData, ok := data["metadata"].(map[string]interface{}); ok {
		state.Metadata = parseDesignElementMetadata(metaData)
	}

	state.Scheme = parseDesignScheme(data)
	state.Slot = parseDesignSlot(data)
	state.Exemplars = getStringSliceField(data, "exemplars")
	state.InstantVariants = getStringSliceField(data, "instantVariants")

	return state
}

// parseDesignScheme extracts the optional live design-token scheme from a design
// payload. Returns nil when the "scheme" key is absent or empty so legacy
// clients (which never send it) round-trip unchanged.
func parseDesignScheme(data map[string]interface{}) *DesignScheme {
	raw, ok := data["scheme"].(map[string]interface{})
	if !ok {
		return nil
	}
	scheme := &DesignScheme{
		Palette:      getStringSliceField(raw, "palette"),
		FontFamilies: getStringSliceField(raw, "fontFamilies"),
		FontSizes:    getStringSliceField(raw, "fontSizes"),
		FontWeights:  getStringSliceField(raw, "fontWeights"),
		Spacing:      getStringSliceField(raw, "spacing"),
		Radius:       getStringSliceField(raw, "radius"),
		Shadows:      getStringSliceField(raw, "shadows"),
		CSSVars:      getStringMapField(raw, "cssVars"),
	}
	if acc, ok := raw["accent"].(map[string]interface{}); ok {
		if v := getStringField(acc, "value"); v != "" {
			scheme.Accent = &DesignAccent{Value: v, CSSVar: getStringField(acc, "cssVar"), Source: getStringField(acc, "source")}
		}
	}
	if len(scheme.Palette) == 0 && len(scheme.FontFamilies) == 0 &&
		len(scheme.FontSizes) == 0 && len(scheme.FontWeights) == 0 &&
		len(scheme.Spacing) == 0 && len(scheme.Radius) == 0 &&
		len(scheme.Shadows) == 0 && len(scheme.CSSVars) == 0 && scheme.Accent == nil {
		return nil
	}
	return scheme
}

// parseDesignSlot extracts the optional parent-container geometry. Returns nil
// when the "slot" key is absent so legacy clients round-trip unchanged.
func parseDesignSlot(data map[string]interface{}) *DesignSlot {
	raw, ok := data["slot"].(map[string]interface{})
	if !ok {
		return nil
	}
	var w, h int
	if rect, ok := raw["parentRect"].(map[string]interface{}); ok {
		w = getIntField(rect, "width")
		h = getIntField(rect, "height")
	}
	return &DesignSlot{
		ParentWidth:   w,
		ParentHeight:  h,
		Display:       getStringField(raw, "display"),
		GridColumns:   getStringField(raw, "gridColumns"),
		FlexDirection: getStringField(raw, "flexDirection"),
		FlexWrap:      getStringField(raw, "flexWrap"),
		Gap:           getStringField(raw, "gap"),
	}
}

// parseDesignConstraints extracts the optional generation contract. Returns nil
// when the "constraints" key is absent.
func parseDesignConstraints(data map[string]interface{}) *DesignConstraints {
	raw, ok := data["constraints"].(map[string]interface{})
	if !ok {
		return nil
	}
	return &DesignConstraints{
		Preserve: getStringSliceField(raw, "preserve"),
		Vary:     getStringSliceField(raw, "vary"),
		Steer:    getStringField(raw, "steer"),

		FitIssues:      getStringSliceField(raw, "fitIssues"),
		ContentChanges: getStringSliceField(raw, "contentChanges"),
	}
}

// designChatIntents are the intents design mode sends; anything else is a
// plain refinement.
var designChatIntents = map[string]bool{"ship": true, "fit": true, "match": true}

func parseDesignRequest(data map[string]interface{}, id string, timestamp time.Time, url string) DesignRequest {
	request := DesignRequest{
		ID:                id,
		Timestamp:         timestamp,
		URL:               url,
		Selector:          getStringField(data, "selector"),
		XPath:             getStringField(data, "xpath"),
		CurrentHTML:       getStringField(data, "currentHTML"),
		OriginalHTML:      getStringField(data, "originalHTML"),
		ContextHTML:       getStringField(data, "contextHTML"),
		AlternativesCount: getIntField(data, "alternativesCount"),
		InstantCount:      getIntField(data, "instantCount"),
		AgentCount:        getIntField(data, "agentCount"),
	}

	// Parse metadata
	if metaData, ok := data["metadata"].(map[string]interface{}); ok {
		request.Metadata = parseDesignElementMetadata(metaData)
	}

	// Parse chat history
	if history, ok := data["chatHistory"].([]interface{}); ok {
		for _, item := range history {
			if msgData, ok := item.(map[string]interface{}); ok {
				request.ChatHistory = append(request.ChatHistory, DesignChatMessage{
					Timestamp: getInt64Field(msgData, "timestamp"),
					Message:   getStringField(msgData, "message"),
					Role:      getStringField(msgData, "role"),
				})
			}
		}
	}

	request.Scheme = parseDesignScheme(data)
	request.Slot = parseDesignSlot(data)
	request.Exemplars = getStringSliceField(data, "exemplars")
	request.Constraints = parseDesignConstraints(data)

	return request
}

// getStringSliceField extracts a JSON array of strings. Non-string elements are
// skipped. Returns nil when the key is absent or not an array.
func getStringSliceField(data map[string]interface{}, key string) []string {
	raw, ok := data[key].([]interface{})
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, v := range raw {
		if s, ok := v.(string); ok && s != "" {
			out = append(out, s)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// getStringMapField extracts a JSON object of string→string values. Non-string
// values are skipped. Returns nil when the key is absent or not an object.
func getStringMapField(data map[string]interface{}, key string) map[string]string {
	raw, ok := data[key].(map[string]interface{})
	if !ok {
		return nil
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		if s, ok := v.(string); ok {
			out[k] = s
		}
	}
	return out
}

func parseDesignEdit(data map[string]interface{}, id string, timestamp time.Time, url string) DesignEdit {
	edit := DesignEdit{
		ID:             id,
		Timestamp:      timestamp,
		URL:            url,
		Selector:       getStringField(data, "selector"),
		XPath:          getStringField(data, "xpath"),
		OID:            getStringField(data, "oid"),
		Deltas:         getStringMapField(data, "deltas"),
		ComputedBefore: getStringMapField(data, "computedBefore"),
		ComputedAfter:  getStringMapField(data, "computedAfter"),
	}

	if metaData, ok := data["metadata"].(map[string]interface{}); ok {
		edit.Metadata = parseDesignElementMetadata(metaData)
	}
	if toks := getStringMapField(data, "tokens"); len(toks) > 0 {
		edit.Tokens = toks
	}
	edit.Scope = getStringField(data, "scope")
	edit.Revert, _ = data["revert"].(bool)
	if srcs, ok := data["sources"].(map[string]interface{}); ok {
		for prop, raw := range srcs {
			m, ok := raw.(map[string]interface{})
			if !ok || getStringField(m, "selector") == "" {
				continue
			}
			if edit.Sources == nil {
				edit.Sources = map[string]DesignSource{}
			}
			imp, _ := m["important"].(bool)
			edit.Sources[prop] = DesignSource{
				Selector:  getStringField(m, "selector"),
				Sheet:     getStringField(m, "sheet"),
				Media:     getStringField(m, "media"),
				Value:     getStringField(m, "value"),
				Important: imp,
			}
		}
	}

	return edit
}

func parseDesignChat(data map[string]interface{}, id string, timestamp time.Time, url string) DesignChat {
	chat := DesignChat{
		ID:           id,
		Timestamp:    timestamp,
		URL:          url,
		Message:      getStringField(data, "message"),
		Selector:     getStringField(data, "selector"),
		XPath:        getStringField(data, "xpath"),
		CurrentHTML:  getStringField(data, "currentHTML"),
		OriginalHTML: getStringField(data, "originalHTML"),
		ContextHTML:  getStringField(data, "contextHTML"),
	}
	if intent := getStringField(data, "intent"); designChatIntents[intent] {
		chat.Intent = intent
	}

	// Parse metadata
	if metaData, ok := data["metadata"].(map[string]interface{}); ok {
		chat.Metadata = parseDesignElementMetadata(metaData)
	}

	// Parse chat history
	if history, ok := data["chatHistory"].([]interface{}); ok {
		for _, item := range history {
			if msgData, ok := item.(map[string]interface{}); ok {
				chat.ChatHistory = append(chat.ChatHistory, DesignChatMessage{
					Timestamp: getInt64Field(msgData, "timestamp"),
					Message:   getStringField(msgData, "message"),
					Role:      getStringField(msgData, "role"),
				})
			}
		}
	}

	chat.Slot = parseDesignSlot(data)
	chat.Constraints = parseDesignConstraints(data)

	return chat
}

func parseResponsiveRequest(data map[string]interface{}, id string, timestamp time.Time, url string) ResponsiveRequest {
	request := ResponsiveRequest{
		ID:        id,
		Timestamp: timestamp,
		URL:       url,
		Width:     getIntField(data, "width"),

		Headline:      getStringField(data, "headline"),
		PageWidth:     getIntField(data, "pageWidth"),
		ViewportWidth: getIntField(data, "viewportWidth"),
		Overflow:      getIntField(data, "overflow"),
		ResidualPx:    getIntField(data, "residualPx"),
		Ref:           getStringField(data, "ref"),
	}
	if b, ok := data["reconciled"].(bool); ok {
		request.Reconciled = b
	}
	if _, ok := data["previewOverflow"].(float64); ok {
		v := getIntField(data, "previewOverflow")
		request.PreviewOverflow = &v
	}
	if tried, ok := data["tried"].([]interface{}); ok {
		for _, item := range tried {
			if t, ok := item.(map[string]interface{}); ok {
				request.Tried = append(request.Tried, t)
			}
		}
	}

	// Parse root causes (n/selector/name/kind/label/title/fix/affected/
	// forcesPx/savesPx/relax).
	if causes, ok := data["causes"].([]interface{}); ok {
		for _, item := range causes {
			if causeData, ok := item.(map[string]interface{}); ok {
				request.Causes = append(request.Causes, causeData)
			}
		}
	}

	// Parse shift findings (id/type/severity/selector/message/width/isNew).
	if shifts, ok := data["shifts"].([]interface{}); ok {
		for _, item := range shifts {
			if shiftData, ok := item.(map[string]interface{}); ok {
				request.Shifts = append(request.Shifts, shiftData)
			}
		}
	}

	// Parse flat selector list ({id, selector}).
	if selectors, ok := data["selectors"].([]interface{}); ok {
		for _, item := range selectors {
			if selData, ok := item.(map[string]interface{}); ok {
				request.Selectors = append(request.Selectors, selData)
			}
		}
	}

	return request
}

func parseResponsiveState(data map[string]interface{}, id string, timestamp time.Time, url string) ResponsiveState {
	return ResponsiveState{
		ID:         id,
		Timestamp:  timestamp,
		URL:        url,
		Width:      getIntField(data, "width"),
		ShiftCount: getIntField(data, "shiftCount"),
		PageWidth:  getIntField(data, "pageWidth"),
		Overflow:   getIntField(data, "overflow"),
		CauseCount: getIntField(data, "causeCount"),
	}
}

func parseDesignElementMetadata(data map[string]interface{}) DesignElementMetadata {
	metadata := DesignElementMetadata{
		Tag:  getStringField(data, "tag"),
		ID:   getStringField(data, "id"),
		Text: getStringField(data, "text"),
	}

	// Parse classes array
	if classes, ok := data["classes"].([]interface{}); ok {
		for _, class := range classes {
			if classStr, ok := class.(string); ok {
				metadata.Classes = append(metadata.Classes, classStr)
			}
		}
	}

	// Parse attributes
	if attrs, ok := data["attributes"].(map[string]interface{}); ok {
		metadata.Attributes = make(map[string]string)
		for key, val := range attrs {
			if valStr, ok := val.(string); ok {
				metadata.Attributes[key] = valStr
			}
		}
	}

	// Parse rect
	if rect, ok := data["rect"].(map[string]interface{}); ok {
		metadata.Rect.Width = getIntField(rect, "width")
		metadata.Rect.Height = getIntField(rect, "height")
	}

	return metadata
}
