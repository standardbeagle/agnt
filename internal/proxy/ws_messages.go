package proxy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
	"github.com/standardbeagle/agnt/internal/debug"
	storepkg "github.com/standardbeagle/agnt/internal/store"
)

// wsMessage is the parsed browser telemetry frame dispatched by the
// WebSocket read loop.
type wsMessage struct {
	Type      string                 `json:"type"`
	Data      map[string]interface{} `json:"data"`
	URL       string                 `json:"url"`
	SessionID string                 `json:"session_id"`
	FrameID   string                 `json:"frame_id"`
}

// wsConnState carries the per-connection state shared by message handlers:
// the proxy, the async writer, the connection ID, the per-session capture
// store (binary screenshots and sketch captures, read by panel_message and
// sketch handlers), and the handler-goroutine spawner. id/timestamp are the
// per-message metric identity, refreshed by the read loop before dispatch;
// the loop is single-goroutine so no locking is needed.
type wsConnState struct {
	ps           *ProxyServer
	asyncConn    *asyncWSWriter
	connID       string
	captures     map[string]string
	spawnHandler func(func())
	// done closes when the connection goes away, before its handler
	// goroutines are awaited, so a handler that waits on something (the
	// security run's in-page phase) can stop.
	done      chan struct{}
	id        string
	timestamp time.Time

	// trusted is controlCallerTrusted for the upgrade request: false for a
	// caller the dev OIDC issuer would not serve (an unauthenticated tunnel
	// visitor above all). Untrusted connections are refused secret_submit and
	// voice_start; see refusePrivileged.
	trusted bool
	// refusalReported and frameCapReported keep the matching diagnostics to
	// one per connection.
	refusalReported  bool
	frameCapReported bool
	// execRefusalReported keeps ws_exec_result_refused to one per connection.
	execRefusalReported bool
	// refusalToastAt is when this connection was last shown the agent-input
	// refusal toast (read loop only).
	refusalToastAt time.Time

	// voiceMu guards voicePending (voice_start dials in flight),
	// voiceBacklog (audio frames held for them) and voiceStops (voice_stop
	// count, so a dial that a stop overtook is closed instead of installed).
	// It is the one piece of connection state shared between the read loop
	// and a handler goroutine.
	voiceMu           sync.Mutex
	voicePending      int
	voiceBacklog      [][]byte
	voiceBacklogBytes int // total length of voiceBacklog
	voiceStops        uint64

	// unknownTypeCounts caps how many times each unrecognized message type
	// gets logged per connection, so a malformed or out-of-date client
	// cannot flood the diagnostic log (see logUnknownMessageType).
	unknownTypeCounts map[string]int
}

// maxUnknownTypeLogsPerConn bounds diagnostic noise from a single connection
// repeatedly sending the same unrecognized message type, and
// maxUnknownTypesPerConn bounds how many distinct types are tracked, so a
// client inventing a new type per frame cannot grow the map or the log.
const (
	maxUnknownTypeLogsPerConn = 5
	maxUnknownTypesPerConn    = 16
	maxUnknownTypeNameLen     = 64
)

// logUnknownMessageType records an unrecognized WS message type as a visible
// diagnostic (LogDiagnostic — the agent-facing surface; see
// proxy-server.md "Browser toasts are not the agent queue") instead of
// silently dropping it, capped per connection to avoid flooding.
//
// Diagnostics reach the agent and are not marked untrusted, so an untrusted
// connection's type string — text a tunnel visitor chose — is never put in
// one: that connection gets a single diagnostic naming no type.
func (c *wsConnState) logUnknownMessageType(msgType string) {
	if !c.trusted {
		if c.unknownTypeCounts != nil {
			return
		}
		c.unknownTypeCounts = map[string]int{}
		c.ps.logger.LogDiagnostic(ProxyDiagnostic{
			Timestamp: c.timestamp,
			Level:     DiagnosticWarning,
			Category:  "websocket",
			Event:     "unknown_message_type",
			Message:   fmt.Sprintf("untrusted connection %s sent an unrecognized WS message type (further ones on this connection are suppressed)", c.connID),
			Data:      map[string]any{"proxy_id": c.ps.ID, "conn_id": c.connID},
		})
		return
	}
	if len(msgType) > maxUnknownTypeNameLen {
		msgType = msgType[:maxUnknownTypeNameLen]
	}
	if c.unknownTypeCounts == nil {
		c.unknownTypeCounts = make(map[string]int)
	}
	n, seen := c.unknownTypeCounts[msgType]
	if n >= maxUnknownTypeLogsPerConn || (!seen && len(c.unknownTypeCounts) >= maxUnknownTypesPerConn) {
		return
	}
	c.unknownTypeCounts[msgType] = n + 1
	suffix := ""
	if n+1 == maxUnknownTypeLogsPerConn {
		suffix = " (further occurrences of this type on this connection are suppressed)"
	}
	c.ps.logger.LogDiagnostic(ProxyDiagnostic{
		Timestamp: c.timestamp,
		Level:     DiagnosticWarning,
		Category:  "websocket",
		Event:     "unknown_message_type",
		Message:   fmt.Sprintf("received unrecognized WS message type %q%s", msgType, suffix),
	})
}

// voiceBacklogMaxFrames bounds the audio held while a Deepgram dial is in
// flight. The browser sends 4096-sample frames at 16 kHz (about a quarter of
// a second each), so this covers the whole handshake timeout.
const voiceBacklogMaxFrames = 64

// voiceBacklogMaxBytes bounds the same backlog in bytes. A real frame is 8 KiB
// (4096 linear16 samples), so 64 of them fit with room to spare; without it a
// frame could be up to the 16 MiB WebSocket limit and 64 of them pin 1 GiB.
const voiceBacklogMaxBytes = 1 << 20

// refusePrivileged reports whether this connection must be refused a frame
// that writes a secret or spends an operator API key, and records the refusal
// as a diagnostic (once per connection) so it reaches the agent rather than
// only the debug log. The caller still owes the browser its own reply.
func (c *wsConnState) refusePrivileged(msgType string) bool {
	if c.trusted {
		return false
	}
	debug.Log("proxy", "refused %s on proxy %s: connection %s is not a local, tailnet-identified or Access-verified caller", msgType, c.ps.ID, c.connID)
	if !c.refusalReported {
		c.refusalReported = true
		c.ps.logger.LogDiagnostic(ProxyDiagnostic{
			Timestamp: time.Now(),
			Level:     DiagnosticWarning,
			Category:  "proxy",
			Event:     "ws_privileged_frame_refused",
			Message:   fmt.Sprintf("proxy %s refused a %s frame: the control WebSocket caller is not local, tailnet-identified or Cloudflare Access-verified (for example it arrived through an unauthenticated tunnel)", c.ps.ID, msgType),
			Data:      map[string]any{"proxy_id": c.ps.ID, "frame_type": msgType},
		})
	}
	return true
}

// record writes a browser-sourced entry to the traffic log, stamped with this
// connection's trust. Every handler that logs what a connection sent goes
// through here (TestUntrustedConnectionEntriesAreAllMarked holds them to it),
// so an untrusted sender's text is never recorded as if the page or the
// developer had said it.
func (c *wsConnState) record(entry LogEntry) {
	c.ps.logger.LogFromConnection(entry, !c.trusted)
}

// agentInputRefusalToastEvery spaces out the refusal toast, so a page that
// streams refused frames (design_state on every selection) shows one notice,
// not a stack of them.
const agentInputRefusalToastEvery = 5 * time.Second

// refuseAgentInput gates a frame whose handler hands browser content to the
// agent: into its terminal through the overlay, and into the traffic log that
// channel mode forwards as user actions. For an untrusted connection the
// frame is dropped whole, before anything is logged, saved or forwarded.
//
// These frame types carry no request id and get no reply of their own, so the
// refusal is shown as a toast on the sender's own connection (toast.js renders
// it) — a refused sender sees why, rather than a panel that silently does
// nothing — on top of the diagnostic refusePrivileged records.
func (c *wsConnState) refuseAgentInput(msgType string) bool {
	if !c.refusePrivileged(msgType) {
		return false
	}
	if now := time.Now(); now.Sub(c.refusalToastAt) >= agentInputRefusalToastEvery {
		c.refusalToastAt = now
		// Broadcast lane on this one connection: best-effort, never blocks
		// the read loop on an untrusted peer.
		if frame, err := json.Marshal(map[string]interface{}{
			"type": "toast",
			"payload": map[string]interface{}{
				"type":     "error",
				"title":    "Not sent to your AI",
				"message":  "This connection cannot send to your AI: " + privilegedRefusalMessage + ".",
				"duration": 8000,
			},
		}); err == nil {
			if wErr := c.asyncConn.WriteMessage(websocket.TextMessage, frame); wErr != nil {
				debug.Log("proxy", "failed to send agent-input refusal toast: %v", wErr)
			}
		}
	}
	return true
}

// privilegedRefusalMessage is the constant reply to a refused frame.
const privilegedRefusalMessage = "not available on this connection: it requires a local, tailnet or Cloudflare Access-verified caller"

// wsMessageHandlers dispatches browser telemetry frames by type. Each
// handler runs on the read-loop goroutine unless it explicitly defers to
// spawnHandler (session/store/chaos requests).
var wsMessageHandlers = map[string]func(c *wsConnState, msg *wsMessage){
	"frame_active":       (*wsConnState).handleFrameActive,
	"error":              (*wsConnState).handleError,
	"performance":        (*wsConnState).handlePerformance,
	"custom_log":         (*wsConnState).handleCustomLog,
	"replay_capture":     (*wsConnState).handleReplayCapture,
	"api_initiator":      (*wsConnState).handleAPIInitiator,
	"screenshot":         (*wsConnState).handleScreenshot,
	"execution":          (*wsConnState).handleExecution,
	"interactions":       (*wsConnState).handleInteractions,
	"mutations":          (*wsConnState).handleMutations,
	"secret_submit":      (*wsConnState).handleSecretSubmit,
	"panel_message":      (*wsConnState).handlePanelMessage,
	"walkthrough_event":  (*wsConnState).handleWalkthroughEvent,
	"sketch":             (*wsConnState).handleSketch,
	"element_capture":    (*wsConnState).handleElementCapture,
	"sketch_capture":     (*wsConnState).handleSketchCapture,
	"screenshot_capture": (*wsConnState).handleScreenshotCaptureMsg,
	"audit_capture":      (*wsConnState).handleAuditCapture,
	"style-edit_capture": (*wsConnState).handleStyleEditCapture,
	// A rule edit for a multi-selection (style-editor.js E7b) is attached as
	// its own type; without this entry ws_handler.go dropped its capture.
	"style-new-rule_capture":  (*wsConnState).handleStyleRuleEditCapture,
	"style-rule-edit_capture": (*wsConnState).handleStyleRuleEditCapture,
	"design_state":            (*wsConnState).handleDesignState,
	"design_request":          (*wsConnState).handleDesignRequest,
	"design_chat":             (*wsConnState).handleDesignChat,
	"design_edit":             (*wsConnState).handleDesignEdit,
	"responsive_request":      (*wsConnState).handleResponsiveRequest,
	"responsive_state":        (*wsConnState).handleResponsiveState,
	"session_request":         (*wsConnState).handleSessionRequestMsg,
	"store_request":           (*wsConnState).handleStoreRequestMsg,
	"board_request":           (*wsConnState).handleBoardRequestMsg,
	"figma_request":           (*wsConnState).handleFigmaRequestMsg,
	"provenance_request":      (*wsConnState).handleProvenanceRequestMsg,
	"chaos_request":           (*wsConnState).handleChaosRequestMsg,
	"security_request":        (*wsConnState).handleSecurityRequestMsg,
	"outbox_request":          (*wsConnState).handleOutboxRequestMsg,
	"mocks_request":           (*wsConnState).handleMocksRequestMsg,
	"voice_start":             (*wsConnState).handleVoiceStart,
	"voice_stop":              (*wsConnState).handleVoiceStop,
	"design_walk_reading":     (*wsConnState).handleDesignWalkReading,
	"design_walk_skipped":     (*wsConnState).handleDesignWalkSkipped,
	"design_library_request":  (*wsConnState).handleDesignLibraryRequestMsg,
	"inventory_capture":       (*wsConnState).handleInventoryCapture,
	"inventory_skipped":       (*wsConnState).handleInventorySkipped,
	"inventory_revealed":      (*wsConnState).handleInventoryRevealed,
	"inventory_request":       (*wsConnState).handleInventoryRequestMsg,
}

// pngSignature is the 8-byte magic every PNG file starts with.
var pngSignature = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}

// parseScreenshotFrame splits a screenshot binary frame,
// [1 byte: idLen][idLen bytes: id][PNG bytes], and reports whether rawMessage
// is one. The PNG signature is what tells a capture from voice audio (raw
// 16-bit PCM), so audio is never written to disk as a .png.
func parseScreenshotFrame(rawMessage []byte) (captureID string, png []byte, ok bool) {
	if len(rawMessage) < 1 {
		return "", nil, false
	}
	idLen := int(rawMessage[0])
	if idLen == 0 || len(rawMessage) < 1+idLen+len(pngSignature) {
		return "", nil, false
	}
	png = rawMessage[1+idLen:]
	if !bytes.HasPrefix(png, pngSignature) {
		return "", nil, false
	}
	return string(rawMessage[1 : 1+idLen]), png, true
}

// handleBinaryFrame processes a binary WebSocket message: a screenshot PNG
// frame ([1 byte: idLen][id][PNG]) when it carries the PNG signature,
// otherwise voice audio for the live or dialling voice session. A frame that
// is neither is dropped.
func (c *wsConnState) handleBinaryFrame(rawMessage []byte) {
	// A binary frame is voice audio (voice_start is refused to an untrusted
	// connection, so it has no session) or a screenshot to write under the
	// project's .agnt/audit. Neither is for an untrusted connection.
	if c.refusePrivileged("binary capture") {
		return
	}
	// A capture is routed by its content, not by the voice state: a
	// screenshot taken while dictating is still a screenshot.
	if captureID, imgBytes, ok := parseScreenshotFrame(rawMessage); ok {
		c.saveCaptureFrame(captureID, imgBytes)
		return
	}
	c.voiceMu.Lock()
	if c.voicePending > 0 {
		// Audio for a session whose Deepgram dial is still in flight. Past
		// the cap the frame is dropped: a whole frame, so the stream stays
		// aligned, and the gap is only in audio the dial was too slow for.
		if len(c.voiceBacklog) < voiceBacklogMaxFrames &&
			c.voiceBacklogBytes+len(rawMessage) <= voiceBacklogMaxBytes {
			c.voiceBacklog = append(c.voiceBacklog, rawMessage)
			c.voiceBacklogBytes += len(rawMessage)
		}
		c.voiceMu.Unlock()
		return
	}
	c.voiceMu.Unlock()

	if session, ok := c.ps.voiceSessions.Load(c.connID); ok {
		if err := session.(*VoiceSession).SendAudio(rawMessage); err != nil {
			debug.Log("proxy", "voice audio frame dropped: %v", err)
		}
		return
	}
	// Audio with no session to take it (sent after voice_stop, or after a
	// failed dial) or a malformed frame: nothing to save it as.
	debug.Log("proxy", "binary frame dropped: not a screenshot and no voice session (%d bytes)", len(rawMessage))
}

// maxConnCaptures bounds the capture ids one connection remembers. An entry
// leaves the map only when a panel_message names it, so a page that captures
// and never sends (or a hostile one) grew it for the life of the connection.
// A forgotten id still resolves through ownedCapturePath, which accepts the
// path capture_ack echoed back.
const maxConnCaptures = 256

// rememberCapture records a capture id's file path for the panel_message that
// will name it, evicting an arbitrary older entry at the cap. Read loop only.
func (c *wsConnState) rememberCapture(id, filePath string) {
	if _, replacing := c.captures[id]; !replacing && len(c.captures) >= maxConnCaptures {
		for old := range c.captures {
			delete(c.captures, old)
			break
		}
	}
	c.captures[id] = filePath
}

// saveCaptureFrame writes a screenshot frame's PNG bytes and acks it.
func (c *wsConnState) saveCaptureFrame(captureID string, imgBytes []byte) {
	filePath, err := c.ps.savePNGBytes("area-"+captureID, imgBytes)
	if err != nil {
		debug.Error("proxy", "Failed to save binary screenshot id=%s: %v", captureID, err)
		return
	}
	c.rememberCapture(captureID, filePath)
	debug.Log("proxy", "Saved binary screenshot: id=%s path=%s", captureID, filePath)
	if wErr := c.asyncConn.WriteJSON(map[string]interface{}{
		"type":      "capture_ack",
		"id":        captureID,
		"file_path": filePath,
	}); wErr != nil {
		debug.Error("proxy", "failed to send capture_ack: %v", wErr)
	}
}

// handleFrameActive records the content frame the page last reported as the
// active interaction target. MCP exec / audits default to it (always-wrap
// model).
func (c *wsConnState) handleFrameActive(msg *wsMessage) {
	// The active frame is where the agent's next exec runs and what its
	// audits read. An untrusted connection does not get to choose it.
	if c.refusePrivileged("frame_active") {
		return
	}
	c.ps.SetActiveFrame(msg.FrameID)
}

// Caps on the browser-supplied text of an error frame. The sender chooses
// these strings (an untrusted visitor included), and each error is kept in the
// traffic log and its page session, so they are cut at parse.
const (
	maxFrontendErrorFieldBytes = 4 * 1024  // message, source, error, URL
	maxFrontendErrorStackBytes = 16 * 1024 // stack
)

// Caps on the free-form parts of performance, custom_log and batched event
// frames. The frame limit (wsMaxMessageBytes) is far above what the log ring can
// hold 1000 of, so each retained field is cut at parse.
const (
	maxFrameDataBytes = 16 * 1024 // re-encoded size of a kept Data/Custom map
	maxPerfResources  = 200       // resource timings kept per performance frame
	maxEventsPerFrame = 500       // interactions/mutations handled per frame

	maxEnvelopeIDBytes = 256      // session_id, frame_id
	maxEventFieldBytes = 1024     // event type, tag, id, key, class and attribute names, node fields
	maxEventTextBytes  = 4 * 1024 // selector, text, value, attribute values, page title, resource name
	maxEventNodeHTML   = 2 * 1024 // html of one added/removed node
	maxEventListItems  = 16       // classes, attributes, added and removed nodes kept per event
)

// decodeWSMessage parses one JSON frame and cuts its envelope strings, which
// every handler copies into the entries it records.
func decodeWSMessage(raw []byte) (wsMessage, error) {
	var msg wsMessage
	if err := json.Unmarshal(raw, &msg); err != nil {
		return msg, err
	}
	msg.URL = truncateUTF8(msg.URL, maxFrontendErrorFieldBytes)
	msg.SessionID = truncateUTF8(msg.SessionID, maxEnvelopeIDBytes)
	msg.FrameID = truncateUTF8(msg.FrameID, maxEnvelopeIDBytes)
	return msg, nil
}

// cappedString is getStringField cut to max bytes.
func cappedString(data map[string]interface{}, key string, max int) string {
	return truncateUTF8(getStringField(data, key), max)
}

// capData returns data unchanged when its JSON encoding fits maxFrameDataBytes,
// otherwise a small marker map saying how large it was.
func capData(data map[string]interface{}) map[string]interface{} {
	if len(data) == 0 {
		return data
	}
	b, err := json.Marshal(data)
	if err == nil && len(b) <= maxFrameDataBytes {
		return data
	}
	return map[string]interface{}{"truncated": true, "original_bytes": len(b)}
}

// truncateUTF8 cuts s to at most max bytes without splitting a UTF-8
// sequence, marking a cut with a trailing ellipsis (within max).
func truncateUTF8(s string, max int) string {
	if len(s) <= max {
		return s
	}
	const mark = "…"
	cut := max - len(mark)
	if cut < 0 {
		cut = 0
	}
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + mark
}

func (c *wsConnState) handleError(msg *wsMessage) {
	errEntry := FrontendError{
		ID:        c.id,
		Timestamp: c.timestamp,
		Message:   truncateUTF8(getStringField(msg.Data, "message"), maxFrontendErrorFieldBytes),
		Source:    truncateUTF8(getStringField(msg.Data, "source"), maxFrontendErrorFieldBytes),
		LineNo:    getIntField(msg.Data, "lineno"),
		ColNo:     getIntField(msg.Data, "colno"),
		Error:     truncateUTF8(getStringField(msg.Data, "error"), maxFrontendErrorFieldBytes),
		Stack:     truncateUTF8(getStringField(msg.Data, "stack"), maxFrontendErrorStackBytes),
		URL:       truncateUTF8(msg.URL, maxFrontendErrorFieldBytes),
	}
	errEntry.Untrusted = !c.trusted
	errEntry.SecurityProbe = c.probeFrame(msg)
	c.record(LogEntry{Type: LogTypeError, FrameID: msg.FrameID, Error: &errEntry})
	if errEntry.SecurityProbe {
		// The audit's own re-exercise: logged, and nothing more.
		return
	}
	c.ps.pageTracker.TrackError(errEntry, msg.SessionID, msg.FrameID)

	// Auto-forward browser errors to overlay for PTY injection. The
	// error is already in the traffic log (LogError above), so overlay
	// forwarding is supplementary. It is queued: a synchronous send held this
	// connection's read loop for up to the notifier's 5s timeout.
	//
	// Only for a trusted connection. An error frame's text is whatever the
	// sender says it is, and this forward types it into the agent's terminal.
	// An untrusted visitor's errors stay telemetry (logged above); no toast or
	// diagnostic for that, since the visitor did nothing wrong and a public
	// page would raise one per visitor.
	if c.trusted && c.ps.overlayNotifier.IsEnabled() {
		c.ps.overlayNotifier.EnqueueBrowserError(c.ps.ID, errEntry)
	}
}

func (c *wsConnState) handlePerformance(msg *wsMessage) {
	metric := PerformanceMetric{
		ID:                   c.id,
		Timestamp:            c.timestamp,
		URL:                  msg.URL,
		NavigationStart:      getInt64Field(msg.Data, "navigation_start"),
		LoadEventEnd:         getInt64Field(msg.Data, "load_event_end"),
		DOMContentLoaded:     getInt64Field(msg.Data, "dom_content_loaded"),
		FirstPaint:           getInt64Field(msg.Data, "first_paint"),
		FirstContentfulPaint: getInt64Field(msg.Data, "first_contentful_paint"),
		PageTitle:            cappedString(msg.Data, "page_title", maxEventTextBytes),
		PageWidth:            int(getInt64Field(msg.Data, "page_width")),
		PageHeight:           int(getInt64Field(msg.Data, "page_height")),
		ViewportWidth:        int(getInt64Field(msg.Data, "viewport_width")),
		ViewportHeight:       int(getInt64Field(msg.Data, "viewport_height")),
		Custom:               capData(msg.Data),
	}

	// Extract resources if present
	if resourcesData, ok := msg.Data["resources"].([]interface{}); ok {
		if len(resourcesData) > maxPerfResources {
			resourcesData = resourcesData[:maxPerfResources]
		}
		for _, r := range resourcesData {
			if rm, ok := r.(map[string]interface{}); ok {
				metric.Resources = append(metric.Resources, ResourceTiming{
					Name:     cappedString(rm, "name", maxEventTextBytes),
					Duration: getInt64Field(rm, "duration"),
					Size:     getInt64Field(rm, "size"),
				})
			}
		}
	}

	c.record(LogEntry{Type: LogTypePerformance, FrameID: msg.FrameID, Performance: &metric})
	c.ps.pageTracker.TrackPerformance(metric, msg.SessionID, msg.FrameID)
}

func (c *wsConnState) handleCustomLog(msg *wsMessage) {
	c.record(LogEntry{Type: LogTypeCustom, FrameID: msg.FrameID, Custom: &CustomLog{
		ID:            c.id,
		Timestamp:     c.timestamp,
		Level:         truncateUTF8(getStringField(msg.Data, "level"), maxFrontendErrorFieldBytes),
		Message:       truncateUTF8(getStringField(msg.Data, "message"), maxFrontendErrorStackBytes),
		Data:          capData(msg.Data),
		URL:           truncateUTF8(msg.URL, maxFrontendErrorFieldBytes),
		SecurityProbe: c.probeFrame(msg),
	}})
}

// probeFrame reports whether a browser error/custom_log frame came from the
// security audit's in-page frame: its "probe" field is the OPEN window's
// nonce, and the connection is one controlCallerTrusted accepted. An
// untrusted connection's frame is never honoured, whatever value it carries,
// and outside the window no value matches.
func (c *wsConnState) probeFrame(msg *wsMessage) bool {
	if !c.trusted {
		return false
	}
	return c.ps.pageWindowLabel(getStringField(msg.Data, "probe"))
}

// handleReplayCapture logs a cross-origin response the page read while a
// replaytest recording had capture on. Only a trusted connection's frame is
// kept: a recording becomes a fixture the developer's CI replays, so a public
// tunnel visitor must not be able to plant one, and its 32KB bodies would only
// crowd the log. The page sends these unprompted (no reply id), so the drop is
// recorded in the debug log rather than toasted per frame.
func (c *wsConnState) handleReplayCapture(msg *wsMessage) {
	if !c.trusted {
		debug.Log("proxy", "replay_capture from untrusted connection %s dropped", c.id)
		return
	}
	body := getStringField(msg.Data, "body")
	truncated := getBoolField(msg.Data, "truncated")
	if len(body) > MaxReplayCaptureBody {
		cut := MaxReplayCaptureBody
		for cut > 0 && !utf8.RuneStart(body[cut]) {
			cut-- // never split a UTF-8 sequence
		}
		body = body[:cut]
		truncated = true
	}
	c.record(LogEntry{Type: LogTypeReplayCapture, FrameID: msg.FrameID, ReplayCapture: &ReplayCaptureEntry{
		ID:             c.id,
		Timestamp:      c.timestamp,
		Method:         truncateUTF8(getStringField(msg.Data, "method"), 16),
		URL:            truncateUTF8(getStringField(msg.Data, "url"), maxFrontendErrorFieldBytes),
		Status:         getIntField(msg.Data, "status"),
		ContentType:    truncateUTF8(getStringField(msg.Data, "content_type"), 256),
		Body:           body,
		Truncated:      truncated,
		RequestBodySig: truncateUTF8(getStringField(msg.Data, "request_body_sig"), 64),
		PageURL:        truncateUTF8(msg.URL, maxFrontendErrorFieldBytes),
	}})
}

func (c *wsConnState) handleScreenshot(msg *wsMessage) {
	// Writes a file under the project's .agnt/audit: not for an untrusted
	// connection.
	if c.refusePrivileged("screenshot") {
		return
	}
	// Save screenshot to temp file
	dataURL := getStringField(msg.Data, "data")
	name := getStringField(msg.Data, "name")
	if name == "" {
		name = fmt.Sprintf("screenshot-%d", c.timestamp.Unix())
	}

	selector := getStringField(msg.Data, "selector")
	if selector == "" {
		selector = "body"
	}

	filePath, err := c.ps.saveScreenshot(name, dataURL)
	if err != nil {
		// Log failed screenshot so it appears in proxylog
		c.ps.logger.LogScreenshot(Screenshot{
			ID:        c.id,
			Timestamp: c.timestamp,
			Name:      name,
			URL:       msg.URL,
			Width:     getIntField(msg.Data, "width"),
			Height:    getIntField(msg.Data, "height"),
			Format:    getStringField(msg.Data, "format"),
			Selector:  selector,
			Error:     err.Error(),
		})
		return
	}

	c.ps.logger.LogScreenshot(Screenshot{
		ID:        c.id,
		Timestamp: c.timestamp,
		Name:      name,
		FilePath:  filePath,
		URL:       msg.URL,
		Width:     getIntField(msg.Data, "width"),
		Height:    getIntField(msg.Data, "height"),
		Format:    getStringField(msg.Data, "format"),
		Selector:  selector,
	})
}

func (c *wsConnState) handleExecution(msg *wsMessage) {
	// An exec result is handed to the agent as the page's answer to its own
	// code. Execs are only ever sent to trusted connections, so an untrusted
	// one has nothing to answer: refused before anything is logged or saved.
	if c.refusePrivileged("execution") {
		return
	}

	// Log JavaScript execution result
	execID := getStringField(msg.Data, "exec_id")
	duration := time.Duration(getInt64Field(msg.Data, "duration")) * time.Millisecond
	result := getStringField(msg.Data, "result")

	execResult := ExecutionResult{
		ID:        c.id,
		Timestamp: c.timestamp,
		Code:      execID, // Will be filled in by the tool
		Result:    result,
		Error:     getStringField(msg.Data, "error"),
		Duration:  duration,
		URL:       msg.URL,
		Data:      msg.Data,
	}

	// The reply is bound to the connection, not to the id: a pending exec may
	// be answered only by a connection it was sent to. Knowing (or guessing)
	// an exec id proves nothing — ids are sent in the clear to every target
	// and follow a pattern. An answer from any other connection is dropped
	// before it is logged or saved, and the exec stays pending for its target.
	if v, pending := c.ps.pendingExecs.Load(execID); pending && !v.(*pendingExec).sentTo(c.connID) {
		debug.Log("proxy", "dropped execution result for %s on proxy %s: connection %s was not sent that exec", execID, c.ps.ID, c.connID)
		if !c.execRefusalReported {
			c.execRefusalReported = true
			c.ps.logger.LogDiagnostic(ProxyDiagnostic{
				Timestamp: time.Now(),
				Level:     DiagnosticWarning,
				Category:  "proxy",
				Event:     "ws_exec_result_refused",
				Message:   fmt.Sprintf("proxy %s dropped an execution result from a connection the exec was not sent to", c.ps.ID),
				Data:      map[string]any{"proxy_id": c.ps.ID, "exec_id": execID},
			})
		}
		return
	}

	// Save large results to file
	if filePath, err := c.ps.saveLargeResult(execID, result); err == nil && filePath != "" {
		execResult.FilePath = filePath
		// Replace result with summary for logging
		execResult.Result = fmt.Sprintf("[Large result saved to %s (%d bytes)]", filePath, len(result))
	}

	c.ps.logger.LogExecution(execResult)

	// Send result to the waiter, if this exec is still pending. An answer the
	// agent actually receives is also announced to the trusted pages, so the
	// panel can show what the agent's check found (broadcastExecDone).
	if _, accepted := c.ps.deliverExecResult(execID, c.connID, &execResult); accepted {
		c.ps.broadcastExecDone(execID, execResult.FilePath == "", result, execResult.Error, duration)
	}
}

// handleInteractions handles batched interaction events from the frontend.
func (c *wsConnState) handleInteractions(msg *wsMessage) {
	events := getArrayField(msg.Data, "events")
	if len(events) > maxEventsPerFrame {
		events = events[:maxEventsPerFrame]
	}
	for _, eventData := range events {
		if em, ok := eventData.(map[string]interface{}); ok {
			interaction := parseInteractionEvent(em, c.id, c.timestamp, msg.URL)
			interaction.Untrusted = !c.trusted
			if !c.keepPasswordValues() {
				interaction.redactPasswordValues()
			}
			c.record(LogEntry{Type: LogTypeInteraction, FrameID: msg.FrameID, Interaction: &interaction})
			c.ps.pageTracker.TrackInteraction(interaction, msg.SessionID, msg.FrameID)
		}
	}
}

// handleMutations handles batched mutation events from the frontend.
func (c *wsConnState) handleMutations(msg *wsMessage) {
	events := getArrayField(msg.Data, "events")
	if len(events) > maxEventsPerFrame {
		events = events[:maxEventsPerFrame]
	}
	for _, eventData := range events {
		if em, ok := eventData.(map[string]interface{}); ok {
			mutation := parseMutationEvent(em, c.id, c.timestamp, msg.URL)
			mutation.Untrusted = !c.trusted
			c.record(LogEntry{Type: LogTypeMutation, FrameID: msg.FrameID, Mutation: &mutation})
			c.ps.pageTracker.TrackMutation(mutation, msg.SessionID, msg.FrameID)
		}
	}
}

// handleSecretSubmit processes a secret-entry submission from the browser's
// masked input field.
//
// ZERO-LEAK INVARIANT (branch-before-emit): the submitted value is
// extracted here, handed to the daemon-wired secret sink, and
// dropped. It is deleted from msg.Data immediately so no later
// code path can see it, and it is NEVER placed into any event
// struct, traffic-log entry, overlay notification, or channel
// event — those carry only {name, fingerprint:last-4}. Do not
// rely on downstream sanitizers; nothing downstream ever holds
// the value.
func (c *wsConnState) handleSecretSubmit(msg *wsMessage) {
	name := getStringField(msg.Data, "name")
	value := getStringField(msg.Data, "value")
	delete(msg.Data, "value")

	// Refused before the sink, the fingerprint, or any event is built: an
	// untrusted caller must not be able to overwrite a project secret, nor
	// have its submission announced to the agent as a stored secret.
	if c.refusePrivileged("secret_submit") {
		value = ""
		if wErr := c.asyncConn.WriteJSON(map[string]interface{}{
			"type": "secret_ack", "name": name, "ok": false, "error": privilegedRefusalMessage,
		}); wErr != nil {
			debug.Log("proxy", "failed to send secret_ack refusal for %q: %v", name, wErr)
		}
		return
	}
	fingerprint := storepkg.Fingerprint(value)

	sinkErr := c.ps.DeliverSecret(name, value)
	value = ""

	// Ack the browser so the panel can confirm or retry.
	ack := map[string]interface{}{"type": "secret_ack", "name": name, "ok": sinkErr == nil}
	if sinkErr != nil {
		ack["error"] = sinkErr.Error()
	}
	if wErr := c.asyncConn.WriteJSON(ack); wErr != nil {
		debug.Log("proxy", "failed to send secret_ack for %q: %v", name, wErr)
	}

	// Emit the fingerprint-only panel message so the agent learns the
	// secret ARRIVED (by name + last-4), never what it is.
	status := "stored"
	if sinkErr != nil {
		status = "FAILED: " + sinkErr.Error()
	}
	pm := PanelMessage{
		ID:        c.id,
		Timestamp: c.timestamp,
		URL:       msg.URL,
		Message:   fmt.Sprintf("[secret-entry] %s (****%s) %s — reference it by name; the value is store-held and never enters the event stream", name, fingerprint, status),
	}
	c.ps.logger.LogPanelMessage(pm)
	if c.ps.overlayNotifier.IsEnabled() {
		if err := c.ps.overlayNotifier.NotifyPanelMessage(c.ps.ID, &pm); err != nil {
			debug.Log("proxy", "failed to notify overlay of secret-entry receipt: %v", err)
		}
	}
}

// handlePanelMessage handles a message from the floating indicator panel,
// resolving attachment file paths from the session capture store.
func (c *wsConnState) handlePanelMessage(msg *wsMessage) {
	clientID := panelClientID(msg.Data)
	if c.refuseAgentInput("panel_message") {
		c.sendPanelAck(clientID, panelFailed, privilegedRefusalMessage)
		return
	}
	panelMsg := parsePanelMessage(msg.Data, c.id, c.timestamp, msg.URL)
	panelMsg.ClientID = clientID

	// Process attachments: resolve file paths from registry or save inline data
	for i := range panelMsg.Attachments {
		att := &panelMsg.Attachments[i]
		areaDataLen := 0
		if att.Area != nil {
			areaDataLen = len(att.Area.Data)
		}
		debug.Log("proxy", "Panel attachment %d: type=%s, id=%s, hasArea=%v, areaDataLen=%d",
			i, att.Type, att.ID, att.Area != nil, areaDataLen)

		// Ensure Data map exists for storing file path
		if att.Data == nil {
			att.Data = make(map[string]interface{})
		}

		// Resolve file paths from the session capture store (populated by binary handler
		// for screenshots, by sketch_capture JSON handler for sketches).
		if att.Type == "screenshot" && att.ID != "" {
			if filePath, ok := c.captures[att.ID]; ok {
				delete(c.captures, att.ID)
				att.Data["file_path"] = filePath
				att.Data["file_name"] = filepath.Base(filePath)
				debug.Log("proxy", "Resolved screenshot: id=%s path=%s", att.ID, filePath)
			} else if owned, ok := c.ps.ownedCapturePath(att.FilePath); ok {
				// Fallback: browser echoed the filePath from capture_ack. It is
				// browser input, so it is accepted only when it names a capture
				// this proxy wrote (see ownedCapturePath).
				att.FilePath = owned
				att.Data["file_path"] = owned
				att.Data["file_name"] = filepath.Base(owned)
				debug.Log("proxy", "Resolved screenshot from JS filePath: id=%s path=%s", att.ID, owned)
			} else if att.FilePath != "" {
				c.dropForeignAttachmentPath(att)
			} else {
				debug.Error("proxy", "No capture for screenshot id=%s (binary frame missing or failed)", att.ID)
			}
		}

		if att.Type == "sketch" && att.ID != "" {
			if filePath, ok := c.captures[att.ID]; ok {
				delete(c.captures, att.ID)
				att.Data["file_path"] = filePath
				att.Data["file_name"] = filepath.Base(filePath)
				debug.Log("proxy", "Resolved sketch: id=%s path=%s", att.ID, filePath)
			}
		}

		if att.Type == "style-edit" {
			// Resolve before/after screenshot file paths from captures
			if screenshots, ok := att.Data["screenshots"].(map[string]interface{}); ok {
				resolved := make(map[string]interface{})
				for key, val := range screenshots {
					ctxID, _ := val.(string)
					if ctxID == "" {
						continue
					}
					if filePath, ok := c.captures[ctxID]; ok {
						delete(c.captures, ctxID)
						resolved[key] = filePath
						debug.Log("proxy", "Resolved style-edit %s screenshot: id=%s path=%s", key, ctxID, filePath)
					}
				}
				att.Data["screenshots"] = resolved
			}
		}
	}

	// Any path still on an attachment is browser input that no branch above
	// resolved (a non-screenshot attachment, or a screenshot whose capture was
	// found by id). The whole message is forwarded to the agent, so it gets
	// the same test.
	for i := range panelMsg.Attachments {
		att := &panelMsg.Attachments[i]
		if att.FilePath == "" {
			continue
		}
		if owned, ok := c.ps.ownedCapturePath(att.FilePath); ok {
			att.FilePath = owned
		} else {
			c.dropForeignAttachmentPath(att)
		}
	}

	c.deliverPanelMessage(panelMsg)

	// Update audit folder summary after saving new files. Best-effort
	// housekeeping: a stale SUMMARY.md index does not lose any data.
	if err := UpdateAuditSummary(c.ps.Path); err != nil {
		debug.Log("proxy", "failed to update audit summary: %v", err)
	}
}

// deliverPanelMessage records a message from the panel, hands it to the AI and
// tells the sender what became of it.
func (c *wsConnState) deliverPanelMessage(panelMsg PanelMessage) {
	clientID := panelMsg.ClientID
	c.ps.logger.LogPanelMessage(panelMsg)

	// Forward to the agent's terminal session if one is bound. Without one
	// the message is only in the proxy log, where a channel-mode or watching
	// agent reads it; the ack tells the sender which of the two happened.
	switch err := c.ps.overlayNotifier.NotifyPanelMessage(c.ps.ID, &panelMsg); {
	case errors.Is(err, errPanelBlockSize):
		c.sendPanelAck(clientID, panelFailed, errPanelBlockSize.Error())
	case errors.Is(err, ErrOverlayUnbound):
		debug.Log("proxy", "panel_message logged only: no overlay bound to proxy %s", c.ps.ID)
		c.sendPanelAck(clientID, panelLogged, "")
	case err != nil:
		debug.Error("proxy", "panel_message not delivered to overlay on proxy %s: %v", c.ps.ID, err)
		c.sendPanelAck(clientID, panelFailed, "your AI session did not accept it")
	default:
		c.sendPanelAck(clientID, panelDelivered, "")
	}
}

// Delivery outcomes of a panel_message, reported to the sending browser in a
// "panel_ack" frame (indicator-thread.js shows them on the message).
const (
	panelDelivered = "delivered" // the overlay (agnt run session) accepted it
	panelLogged    = "logged"    // no overlay bound; only the proxy log has it
	panelFailed    = "failed"    // refused, or the overlay rejected it
)

// panelClientID is the browser's id for a panel_message, echoed in its ack.
func panelClientID(data map[string]interface{}) string {
	payload, _ := data["payload"].(map[string]interface{})
	return getStringField(payload, "client_id")
}

// sendPanelAck tells the sending connection what became of its panel_message.
// A message without a client id (an older panel) gets no ack.
func (c *wsConnState) sendPanelAck(clientID, status, reason string) {
	if clientID == "" {
		return
	}
	ack := map[string]interface{}{"type": "panel_ack", "client_id": clientID, "status": status}
	if reason != "" {
		ack["error"] = reason
	}
	if err := c.asyncConn.WriteJSON(ack); err != nil {
		debug.Log("proxy", "failed to send panel_ack for %q: %v", clientID, err)
	}
}

// dropForeignAttachmentPath clears a browser-supplied attachment path that
// does not name one of this proxy's own captures, and says so. The path would
// otherwise be handed to the agent as "the attached screenshot", letting any
// control-socket client point the agent at an arbitrary local file.
func (c *wsConnState) dropForeignAttachmentPath(att *PanelAttachment) {
	debug.Error("proxy", "dropped attachment path from panel message on proxy %s (id=%s): %q is not a capture this proxy wrote", c.ps.ID, att.ID, att.FilePath)
	c.ps.logger.LogDiagnostic(ProxyDiagnostic{
		Timestamp: time.Now(),
		Level:     DiagnosticWarning,
		Category:  "proxy",
		Event:     "attachment_path_refused",
		Message:   fmt.Sprintf("proxy %s dropped a browser-supplied attachment path: it does not name a capture this proxy wrote", c.ps.ID),
		Data:      map[string]any{"proxy_id": c.ps.ID, "attachment_id": att.ID, "attachment_type": att.Type},
	})
	att.FilePath = ""
}

// handleWalkthroughEvent handles a walkthrough (live-demo) lifecycle event
// from the chrome-frame panel. Lets the agent narrate live / react.
func (c *wsConnState) handleWalkthroughEvent(msg *wsMessage) {
	wt := WalkthroughEntry{
		ID:        c.id,
		Timestamp: c.timestamp,
		URL:       msg.URL,
		Event:     getStringField(msg.Data, "event"),
		ScriptID:  getStringField(msg.Data, "scriptId"),
		Title:     getStringField(msg.Data, "title"),
		StepIndex: getIntField(msg.Data, "stepIndex"),
		Total:     getIntField(msg.Data, "total"),
		StepTitle: getStringField(msg.Data, "stepTitle"),
		Advance:   getStringField(msg.Data, "advance"),
		How:       getStringField(msg.Data, "how"),
		Mode:      getStringField(msg.Data, "mode"),
		Message:   getStringField(msg.Data, "message"),
	}
	c.record(LogEntry{Type: LogTypeWalkthrough, Walkthrough: &wt})
}

// handleSketch handles a sketch/wireframe from sketch mode.
func (c *wsConnState) handleSketch(msg *wsMessage) {
	if c.refuseAgentInput("sketch") {
		return
	}
	sketchEntry := parseSketchEntry(msg.Data, c.id, c.timestamp, msg.URL)

	// Save sketch image to audit directory
	if sketchEntry.ImageData != "" {
		filePath, err := c.ps.saveScreenshot("sketch-"+c.id, sketchEntry.ImageData)
		if err == nil {
			sketchEntry.FilePath = filePath
		}
	}

	c.ps.logger.LogSketch(sketchEntry)

	// Forward to overlay if configured
	if c.ps.overlayNotifier.IsEnabled() {
		if err := c.ps.overlayNotifier.NotifySketch(c.ps.ID, &sketchEntry); err != nil {
			debug.Log("proxy", "failed to forward sketch to overlay: %v", err)
		}
	}

	// Update audit folder summary. Best-effort housekeeping: a stale
	// SUMMARY.md index does not lose any data.
	if err := UpdateAuditSummary(c.ps.Path); err != nil {
		debug.Log("proxy", "failed to update audit summary: %v", err)
	}
}

// handleElementCapture handles an element capture from the panel with a
// reference ID.
func (c *wsConnState) handleElementCapture(msg *wsMessage) {
	capture := parseElementCapture(msg.Data, c.timestamp, msg.URL)
	c.record(LogEntry{Type: LogTypeElementCapture, ElementCapture: &capture})
}

// handleSketchCapture handles a sketch capture from the panel with a
// reference ID.
func (c *wsConnState) handleSketchCapture(msg *wsMessage) {
	// Writes a file under the project's .agnt/audit: not for an untrusted
	// connection.
	if c.refusePrivileged("sketch_capture") {
		return
	}
	capture := parseSketchCapture(msg.Data, c.timestamp, msg.URL)

	// Save sketch image to file if present
	if capture.ImageData != "" {
		filePath, err := c.ps.saveScreenshot("sketch-"+capture.ID, capture.ImageData)
		if err == nil {
			capture.FilePath = filePath
			c.rememberCapture(capture.ID, filePath)
		}
		capture.ImageData = ""
	}

	c.ps.logger.LogSketchCapture(capture)
}

// handleScreenshotCaptureMsg handles the JSON fallback of a screenshot
// attachment: `addAttachment('screenshot', …)` in indicator-data.js takes
// this path when it has no imageBuffer to stream over the binary channel
// (see handleBinaryFrame), so there is no image to save — only the area and
// summary are logged.
func (c *wsConnState) handleScreenshotCaptureMsg(msg *wsMessage) {
	capture := parseScreenshotCapture(msg.Data, c.timestamp, msg.URL)
	c.record(LogEntry{Type: LogTypeScreenshotCapture, ScreenshotCapture: &capture})
}

// handleAuditCapture handles an audit-result attachment added from the
// indicator panel's "Run audit" action (indicator.js `runAuditAction`).
func (c *wsConnState) handleAuditCapture(msg *wsMessage) {
	capture := parseGenericCapture("audit", msg.Data, c.timestamp, msg.URL)
	c.record(LogEntry{Type: LogTypeAuditCapture, AuditCapture: &capture})
}

// handleStyleEditCapture handles a style-edit attachment added by the style
// editor (style-editor.js `attachStyleEdits` / the React-props handoff).
func (c *wsConnState) handleStyleEditCapture(msg *wsMessage) {
	capture := parseGenericCapture("style-edit", msg.Data, c.timestamp, msg.URL)
	c.record(LogEntry{Type: LogTypeStyleEditCapture, StyleEditCapture: &capture})
}

// handleStyleRuleEditCapture handles a style-rule-edit attachment: one shared
// rule's edits for a multi-selection (style-editor.js, E7b). It is logged
// with the style-edit captures, tagged by its capture type.
func (c *wsConnState) handleStyleRuleEditCapture(msg *wsMessage) {
	capture := parseGenericCapture(strings.TrimSuffix(msg.Type, "_capture"), msg.Data, c.timestamp, msg.URL)
	c.record(LogEntry{Type: LogTypeStyleEditCapture, StyleEditCapture: &capture})
}

// handleDesignState handles design state when an element is selected for
// iteration.
func (c *wsConnState) handleDesignState(msg *wsMessage) {
	clientID := getStringField(msg.Data, "client_id")
	if c.refuseAgentInput("design_state") {
		c.sendPanelAck(clientID, panelFailed, privilegedRefusalMessage)
		return
	}
	designState := parseDesignState(msg.Data, c.id, c.timestamp, msg.URL)
	c.ps.logger.LogDesignState(designState)
	c.forwardDesign(clientID, "design state", func() error {
		return c.ps.overlayNotifier.NotifyDesignState(c.ps.ID, &designState)
	})
}

// forwardDesign hands a design-mode message to the bound agent session and
// tells the sending page what became of it with the same panel_ack frame a
// panel message gets (keyed by the page's client_id): delivered, logged only
// (no session bound), or failed. Design mode shows that outcome on its
// status line and ship receipt instead of assuming the agent got it.
func (c *wsConnState) forwardDesign(clientID, what string, notify func() error) {
	if !c.ps.overlayNotifier.IsEnabled() {
		c.sendPanelAck(clientID, panelLogged, "")
		return
	}
	if err := notify(); err != nil {
		debug.Log("proxy", "failed to forward %s to overlay: %v", what, err)
		c.sendPanelAck(clientID, panelFailed, "your AI session did not accept it")
		return
	}
	c.sendPanelAck(clientID, panelDelivered, "")
}

// handleDesignRequest handles a request for new design alternatives.
func (c *wsConnState) handleDesignRequest(msg *wsMessage) {
	clientID := getStringField(msg.Data, "client_id")
	if c.refuseAgentInput("design_request") {
		c.sendPanelAck(clientID, panelFailed, privilegedRefusalMessage)
		return
	}
	designRequest := parseDesignRequest(msg.Data, c.id, c.timestamp, msg.URL)
	// Persist the live-segment screenshot (if any) so the agent message can
	// reference an on-disk PNG instead of a giant inline data URL.
	if shot := getStringField(msg.Data, "screenshot"); strings.HasPrefix(shot, "data:") {
		if p, err := c.ps.saveScreenshot("design-"+designRequest.Selector, shot); err == nil {
			designRequest.ScreenshotPath = p
		}
	}
	c.ps.logger.LogDesignRequest(designRequest)
	c.forwardDesign(clientID, "design request", func() error {
		return c.ps.overlayNotifier.NotifyDesignRequest(c.ps.ID, &designRequest)
	})
}

// handleDesignChat handles a chat message about a selected element.
func (c *wsConnState) handleDesignChat(msg *wsMessage) {
	clientID := getStringField(msg.Data, "client_id")
	if c.refuseAgentInput("design_chat") {
		c.sendPanelAck(clientID, panelFailed, privilegedRefusalMessage)
		return
	}
	designChat := parseDesignChat(msg.Data, c.id, c.timestamp, msg.URL)
	if shot := getStringField(msg.Data, "screenshot"); strings.HasPrefix(shot, "data:") {
		if p, err := c.ps.saveScreenshot("design-"+designChat.Selector, shot); err == nil {
			designChat.ScreenshotPath = p
		}
	}
	c.ps.logger.LogDesignChat(designChat)
	c.forwardDesign(clientID, "design chat", func() error {
		return c.ps.overlayNotifier.NotifyDesignChat(c.ps.ID, &designChat)
	})
}

// handleDesignEdit handles a committed direct-manipulation geometry edit (a
// resize-handle release). Like every design message it is acked: the page
// says "sent to your AI", "saved, no AI session is attached" or "not sent"
// from the proxy's answer instead of the edit vanishing into the log.
func (c *wsConnState) handleDesignEdit(msg *wsMessage) {
	clientID := getStringField(msg.Data, "client_id")
	if c.refuseAgentInput("design_edit") {
		c.sendPanelAck(clientID, panelFailed, privilegedRefusalMessage)
		return
	}
	designEdit := parseDesignEdit(msg.Data, c.id, c.timestamp, msg.URL)
	c.ps.logger.LogDesignEdit(designEdit)
	c.forwardDesign(clientID, "design edit", func() error {
		return c.ps.overlayNotifier.NotifyDesignEdit(c.ps.ID, &designEdit)
	})
}

// handleResponsiveRequest handles a handoff from responsive mode requesting
// agent fixes.
func (c *wsConnState) handleResponsiveRequest(msg *wsMessage) {
	if c.refuseAgentInput("responsive_request") {
		return
	}
	responsiveRequest := parseResponsiveRequest(msg.Data, c.id, c.timestamp, msg.URL)
	c.ps.logger.LogResponsiveRequest(responsiveRequest)

	// Forward to overlay if configured
	if c.ps.overlayNotifier.IsEnabled() {
		if err := c.ps.overlayNotifier.NotifyResponsiveRequest(c.ps.ID, &responsiveRequest); err != nil {
			debug.Log("proxy", "failed to forward responsive request to overlay: %v", err)
		}
	}
}

// handleResponsiveState handles responsive mode panel state (current width +
// shift count).
func (c *wsConnState) handleResponsiveState(msg *wsMessage) {
	if c.refuseAgentInput("responsive_state") {
		return
	}
	responsiveState := parseResponsiveState(msg.Data, c.id, c.timestamp, msg.URL)
	c.ps.logger.LogResponsiveState(responsiveState)

	// Forward to overlay if configured
	if c.ps.overlayNotifier.IsEnabled() {
		if err := c.ps.overlayNotifier.NotifyResponsiveState(c.ps.ID, &responsiveState); err != nil {
			debug.Log("proxy", "failed to forward responsive state to overlay: %v", err)
		}
	}
}

// handleSessionRequestMsg handles session API requests from the browser.
// Writes go through the serialising asyncConn — this runs in its own
// goroutine concurrent with the read loop and the broadcast drain.
//
// Refused to an untrusted caller: a session request can type into, or
// schedule text for, an agent's terminal.
func (c *wsConnState) handleSessionRequestMsg(msg *wsMessage) {
	if c.refusePrivileged("session_request") {
		writeControlResponse(c.asyncConn, "session_response", getStringField(msg.Data, "request_id"), nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() { c.ps.handleSessionRequest(c.asyncConn, msg.Data) })
}

// handleStoreRequestMsg handles store API requests from the browser
// (serialised via asyncConn).
//
// Refused to an untrusted caller: a store request reads and writes the
// project's persistent store.
func (c *wsConnState) handleStoreRequestMsg(msg *wsMessage) {
	if c.refusePrivileged("store_request") {
		writeControlResponse(c.asyncConn, "store_response", getStringField(msg.Data, "request_id"), nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() { c.ps.handleStoreRequest(c.asyncConn, msg.Data) })
}

// handleBoardRequestMsg serves board list/get/save/delete (board_store.go).
//
// Refused to an untrusted caller: saving writes files into the project's
// .agnt/designs, which the AI reads and builds from.
func (c *wsConnState) handleBoardRequestMsg(msg *wsMessage) {
	if c.refusePrivileged("board_request") {
		writeControlResponse(c.asyncConn, "board_response", getStringField(msg.Data, "request_id"), nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() { c.ps.handleBoardRequest(c.asyncConn, msg.Data) })
}

// handleChaosRequestMsg handles chaos control requests from the indicator
// panel (serialised via asyncConn). Acts directly on this proxy's chaos
// engine — no daemon round trip.
func (c *wsConnState) handleChaosRequestMsg(msg *wsMessage) {
	// Failure injection into the operator's proxy: not for an untrusted
	// connection. chaos_response is the reply the panel already renders.
	if c.refusePrivileged("chaos_request") {
		writeControlResponse(c.asyncConn, "chaos_response", getStringField(msg.Data, "request_id"), nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() { c.ps.handleChaosRequest(c.asyncConn, msg.Data) })
}

// handleSecurityRequestMsg serves the panel's security baseline (ws_security.go).
//
// Refused to an untrusted caller: it sends active probe requests to the dev
// server, and with the state-change opt-in those requests create or change
// data. Only a local, tailnet or Cloudflare Access-verified operator may start
// it — never a visitor on an unauthenticated tunnel.
func (c *wsConnState) handleSecurityRequestMsg(msg *wsMessage) {
	if c.refusePrivileged("security_request") {
		writeControlResponse(c.asyncConn, "security_response", getStringField(msg.Data, "request_id"), nil, privilegedRefusalMessage)
		return
	}
	c.spawnHandler(func() { c.ps.handleSecurityRequest(c.asyncConn, msg.Data, c.connID, c.done) })
}

// handleVoiceStart starts a voice transcription session.
func (c *wsConnState) handleVoiceStart(msg *wsMessage) {
	// A voice session is opened on the operator's DEEPGRAM_API_KEY, so it is
	// refused to a caller that is not theirs to spend it.
	if c.refusePrivileged("voice_start") {
		if wErr := c.asyncConn.WriteJSON(map[string]interface{}{
			"type":  "voice_error",
			"error": privilegedRefusalMessage,
		}); wErr != nil {
			debug.Error("proxy", "voice_start: failed to send refusal to client: %v", wErr)
		}
		return
	}

	config := DefaultDeepgramConfig()

	// Apply any config from message
	if lang := getStringField(msg.Data, "language"); lang != "" {
		config.Language = lang
	}
	if model := getStringField(msg.Data, "model"); model != "" {
		config.Model = model
	}

	// id/timestamp are per-message state the read loop overwrites; copy them
	// for the handler goroutine.
	id, timestamp, pageURL := c.id, c.timestamp, msg.URL

	// The browser starts streaming audio as soon as it has sent voice_start,
	// so mark the dial pending before returning to the read loop: binary
	// frames that arrive meanwhile are audio and are held for the session
	// (handleBinaryFrame), not mistaken for screenshot frames.
	c.voiceMu.Lock()
	c.voicePending++
	stopsAtStart := c.voiceStops
	c.voiceMu.Unlock()

	// The Deepgram dial runs off the read loop: it is a network handshake, and
	// on the read loop a slow or black-holed Deepgram stalled every other
	// frame on this connection. The connection's teardown waits for handler
	// goroutines before it reaps voice sessions, so a session stored here is
	// always closed.
	c.spawnHandler(func() {
		session, err := newVoiceSession(c.connID, c.asyncConn, config)

		// Settle the pending dial under voiceMu, so the held audio reaches the
		// new session before any frame the read loop takes next.
		c.voiceMu.Lock()
		c.voicePending--
		backlog := c.voiceBacklog
		if c.voicePending == 0 {
			c.voiceBacklog = nil
			c.voiceBacklogBytes = 0
		}
		// A voice_stop that arrived while this dial was in flight stopped it:
		// the session is closed, never installed.
		stopped := err == nil && c.voiceStops != stopsAtStart
		if stopped {
			session.Close()
		}
		if err == nil && !stopped {
			// A second voice_start replaces the session: close the one it
			// replaces, or its Deepgram socket, reader and keepalive live on
			// with nothing left that could reach them.
			if prev, loaded := c.ps.voiceSessions.Swap(c.connID, session); loaded {
				prev.(*VoiceSession).Close()
			}
			// When Deepgram drops the connection the session closes itself;
			// retire it then, by identity, so a later session under this
			// connection is never removed by an older one's close.
			connID := c.connID
			session.setOnClose(func() {
				c.ps.voiceSessions.CompareAndDelete(connID, session)
			})
			if c.voicePending == 0 {
				for _, frame := range backlog {
					if sErr := session.SendAudio(frame); sErr != nil {
						break
					}
				}
			}
		}
		c.voiceMu.Unlock()

		if stopped {
			return
		}
		if err != nil {
			if wErr := c.asyncConn.WriteJSON(map[string]interface{}{
				"type":  "voice_error",
				"error": err.Error(),
			}); wErr != nil {
				debug.Error("proxy", "voice_start: failed to send error to client: %v", wErr)
			}
			return
		}

		// Log voice start
		c.ps.logger.LogCustom(CustomLog{
			ID:        id,
			Timestamp: timestamp,
			Level:     "info",
			Message:   "[Voice] Transcription session started",
			Data:      map[string]interface{}{"model": config.Model, "language": config.Language},
			URL:       pageURL,
		})
	})
}

// newVoiceSession is the voice session constructor; a variable so tests can
// exercise voice_start without a Deepgram account.
var newVoiceSession = NewVoiceSession

// handleVoiceStop stops the voice transcription session.
func (c *wsConnState) handleVoiceStop(msg *wsMessage) {
	// A stop also stops any dial still in flight (handleVoiceStart checks
	// voiceStops when it settles), and the audio held for it is discarded.
	c.voiceMu.Lock()
	c.voiceStops++
	dialing := c.voicePending > 0
	c.voiceBacklog = nil
	c.voiceBacklogBytes = 0
	c.voiceMu.Unlock()

	session, ok := c.ps.voiceSessions.LoadAndDelete(c.connID)
	if !ok && !dialing {
		return
	}
	if ok {
		session.(*VoiceSession).Close()
	}

	if wErr := c.asyncConn.WriteJSON(map[string]interface{}{
		"type":    "voice_stopped",
		"message": "Transcription session ended",
	}); wErr != nil {
		debug.Error("proxy", "voice_stop: failed to send response to client: %v", wErr)
	}

	// Log voice stop
	c.ps.logger.LogCustom(CustomLog{
		ID:        c.id,
		Timestamp: c.timestamp,
		Level:     "info",
		Message:   "[Voice] Transcription session stopped",
		URL:       msg.URL,
	})
}
