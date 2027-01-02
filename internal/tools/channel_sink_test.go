package tools

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/go-sdk/jsonrpc"
	"github.com/standardbeagle/go-sdk/mcp"
)

// capturedNotification records a single Notify call for test assertions.
type capturedNotification struct {
	method string
	params channelNotification
}

// fakeNotify returns a NotifyFunc that captures calls into the given slice.
// The slice is protected by the returned mutex.
func fakeNotify(calls *[]capturedNotification) (NotifyFunc, *sync.Mutex) {
	var mu sync.Mutex
	return func(ctx context.Context, method string, params any) error {
		mu.Lock()
		defer mu.Unlock()
		notif, ok := params.(channelNotification)
		if !ok {
			return nil
		}
		*calls = append(*calls, capturedNotification{method: method, params: notif})
		return nil
	}, &mu
}

func enabledChannelConfig() *config.ChannelConfig {
	enabled := true
	return &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "warning",
		DedupeWindow: 0, // Disable dedupe for basic tests.
	}
}

// TestChannelSink_EmitsNotification verifies that feeding a LogEntry into the sink
// produces the expected Notify call with correct method + content + meta. The
// vehicle is a custom log: it has no incident adapter, so the channel carries it.
func TestChannelSink_EmitsNotification(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	sink := NewChannelSink(enabledChannelConfig(), notify)

	entry := proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "checkout step 3 reached with an empty cart"},
	}

	sink.HandleEntry(context.Background(), entry)

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 1 {
		t.Fatalf("expected 1 notification, got %d", len(calls))
	}

	got := calls[0]
	if got.method != ChannelNotificationMethod {
		t.Errorf("method = %q, want %q", got.method, ChannelNotificationMethod)
	}
	if got.params.Content != "checkout step 3 reached with an empty cart" {
		t.Errorf("content = %q", got.params.Content)
	}
	if got.params.Meta["type"] != "custom" {
		t.Errorf("meta[type] = %q, want %q", got.params.Meta["type"], "custom")
	}
	if got.params.Meta["severity"] != "error" {
		t.Errorf("meta[severity] = %q, want %q", got.params.Meta["severity"], "error")
	}
}

// TestChannelSink_SanitizesMetaKeys verifies that meta keys are sanitized:
// hyphens become underscores, invalid characters are dropped, keys are lowercased.
func TestChannelSink_SanitizesMetaKeys(t *testing.T) {
	// Use a diagnostic entry which has a "category" field to test sanitization.
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	enabled := true
	cfg := &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "info", // low threshold to pass diagnostic info level
		DedupeWindow: 0,
	}
	sink := NewChannelSink(cfg, notify)

	entry := proxy.LogEntry{
		Type: proxy.LogTypeDiagnostic,
		Diagnostic: &proxy.ProxyDiagnostic{
			Level:    proxy.DiagnosticInfo,
			Message:  "connection established",
			Category: "proxy-health",
		},
	}

	sink.HandleEntry(context.Background(), entry)

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 1 {
		t.Fatalf("expected 1 notification, got %d", len(calls))
	}

	got := calls[0].params
	// "category" stays as "category" (all lowercase already)
	if _, ok := got.Meta["category"]; !ok {
		t.Error("expected 'category' key in meta")
	}
	// The value should preserve hyphens since sanitization is on keys, not values.
	if got.Meta["category"] != "proxy-health" {
		t.Errorf("meta[category] = %q, want %q", got.Meta["category"], "proxy-health")
	}
}

// TestSanitizeMetaKey verifies the sanitizer directly.
func TestSanitizeMetaKey(t *testing.T) {
	tests := []struct {
		input, want string
	}{
		{"proxy-id", "proxy_id"},
		{"$weird.key!", "weirdkey"},
		{"already_clean", "already_clean"},
		{"ABC-def_GHI", "abc_def_ghi"},
		{"123", "123"},
		{"$@#!", ""},
		{"Content-Type", "content_type"},
	}
	for _, tt := range tests {
		got := sanitizeMetaKey(tt.input)
		if got != tt.want {
			t.Errorf("sanitizeMetaKey(%q) = %q, want %q", tt.input, got, tt.want)
		}
	}
}

// TestChannelSink_DedupeWindow verifies that two identical entries within
// the dedupe window produce only one notification, while two different
// entries produce two notifications.
func TestChannelSink_DedupeWindow(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	enabled := true
	cfg := &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "warning",
		DedupeWindow: 2000, // 2-second window.
	}
	sink := NewChannelSink(cfg, notify)

	now := time.Now()
	sink.SetNowFunc(func() time.Time { return now })

	entry := proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "TypeError: x is not a function"},
	}

	// First entry: should emit.
	sink.HandleEntry(context.Background(), entry)

	// Second identical entry within window: should be deduped.
	sink.HandleEntry(context.Background(), entry)

	// Third entry with different content: should emit.
	entry2 := proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "TypeError: y is not a function"},
	}
	sink.HandleEntry(context.Background(), entry2)

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 {
		t.Fatalf("expected 2 notifications (deduped 1), got %d", len(calls))
	}
	if calls[0].params.Content != "TypeError: x is not a function" {
		t.Errorf("first content = %q, want %q", calls[0].params.Content, "TypeError: x is not a function")
	}
	if calls[1].params.Content != "TypeError: y is not a function" {
		t.Errorf("second content = %q, want %q", calls[1].params.Content, "TypeError: y is not a function")
	}
}

// TestChannelSink_DedupeExpired tests that entries outside the window are not deduped.
func TestChannelSink_DedupeExpired(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	enabled := true
	cfg := &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "warning",
		DedupeWindow: 100, // 100ms window.
	}
	sink := NewChannelSink(cfg, notify)

	now := time.Now()
	sink.SetNowFunc(func() time.Time { return now })

	entry := proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "TypeError: x is not a function"},
	}

	// First entry.
	sink.HandleEntry(context.Background(), entry)

	// Advance time past the window.
	sink.SetNowFunc(func() time.Time { return now.Add(200 * time.Millisecond) })

	// Same entry after window expired: should emit again.
	sink.HandleEntry(context.Background(), entry)

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 {
		t.Fatalf("expected 2 notifications (window expired), got %d", len(calls))
	}
}

// TestChannelSink_SeverityFilter verifies that events below the configured
// severity threshold are dropped.
func TestChannelSink_SeverityFilter(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	enabled := true
	cfg := &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "error", // Only errors, drop warnings and below.
		DedupeWindow: 0,
	}
	sink := NewChannelSink(cfg, notify)

	// Info-level diagnostic: should be dropped.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type: proxy.LogTypeDiagnostic,
		Diagnostic: &proxy.ProxyDiagnostic{
			Level:   proxy.DiagnosticInfo,
			Message: "server started",
		},
	})

	// Info-level custom log: should be dropped.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "info", Message: "render pass"},
	})

	// Error-level custom log: should pass.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "cart invariant broken"},
	})

	// Transport failure with no HTTP status: severity "error", should pass.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/x", Error: "dial tcp: connection refused"},
	})

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 {
		t.Fatalf("expected 2 notifications (error severity only), got %d", len(calls))
	}
	if calls[0].params.Content != "cart invariant broken" {
		t.Errorf("first content = %q", calls[0].params.Content)
	}
	if calls[1].params.Content != "GET /api/x: dial tcp: connection refused" {
		t.Errorf("second content = %q", calls[1].params.Content)
	}
}

// TestChannelSink_EventTypeFilter verifies that the events allowlist works.
func TestChannelSink_EventTypeFilter(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	enabled := true
	cfg := &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "info",
		DedupeWindow: 0,
		Events:       []string{"custom", "diagnostic"},
	}
	sink := NewChannelSink(cfg, notify)

	// Custom type: should pass.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "custom log"},
	})

	// Diagnostic type: should pass.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type:       proxy.LogTypeDiagnostic,
		Diagnostic: &proxy.ProxyDiagnostic{Level: proxy.DiagnosticInfo, Message: "diag"},
	})

	// Panel message type: should be filtered out.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type:         proxy.LogTypePanelMessage,
		PanelMessage: &proxy.PanelMessage{Message: "hello"},
	})

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 {
		t.Fatalf("expected 2 notifications (event type filter), got %d", len(calls))
	}
}

// TestChannelSink_HTTPError verifies HTTP entry extraction for the one HTTP
// shape the channel still carries: a request that failed with no status at all
// (the incident HTTP adapter only ingests 4xx/5xx responses).
func TestChannelSink_HTTPError(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	sink := NewChannelSink(enabledChannelConfig(), notify)

	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method: "POST",
			URL:    "/api/users",
			Error:  "upstream closed the connection",
		},
	})

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 1 {
		t.Fatalf("expected 1 notification, got %d", len(calls))
	}
	got := calls[0].params
	if got.Meta["severity"] != "error" {
		t.Errorf("severity = %q, want %q", got.Meta["severity"], "error")
	}
	if got.Meta["type"] != "http" {
		t.Errorf("type = %q, want %q", got.Meta["type"], "http")
	}
	want := "POST /api/users: upstream closed the connection"
	if got.Content != want {
		t.Errorf("content = %q, want %q", got.Content, want)
	}
}

// TestChannelSink_SkipsNonErrors verifies that non-error HTTP entries are skipped.
func TestChannelSink_SkipsNonErrors(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	sink := NewChannelSink(enabledChannelConfig(), notify)

	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:     "GET",
			URL:        "/api/health",
			StatusCode: 200,
		},
	})

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 0 {
		t.Fatalf("expected 0 notifications for non-error HTTP, got %d", len(calls))
	}
}

// TestChannelSink_EmptyMessageSkipped verifies entries with empty messages are skipped.
func TestChannelSink_EmptyMessageSkipped(t *testing.T) {
	var calls []capturedNotification
	notify, _ := fakeNotify(&calls)

	sink := NewChannelSink(enabledChannelConfig(), notify)

	// Error with empty message.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type:  proxy.LogTypeError,
		Error: &proxy.FrontendError{Message: ""},
	})

	// Nil error.
	sink.HandleEntry(context.Background(), proxy.LogEntry{
		Type:  proxy.LogTypeError,
		Error: nil,
	})

	if len(calls) != 0 {
		t.Fatalf("expected 0 notifications for empty entries, got %d", len(calls))
	}
}

// TestChannelSink_DedupeDisabled verifies that dedupe=0 disables deduplication.
func TestChannelSink_DedupeDisabled(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)

	enabled := true
	cfg := &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "warning",
		DedupeWindow: 0, // Disabled.
	}
	sink := NewChannelSink(cfg, notify)

	entry := proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "same error"},
	}

	sink.HandleEntry(context.Background(), entry)
	sink.HandleEntry(context.Background(), entry)
	sink.HandleEntry(context.Background(), entry)

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 3 {
		t.Fatalf("expected 3 notifications (dedupe disabled), got %d", len(calls))
	}
}

// TestSeverityRank tests the severity ranking helper.
func TestSeverityRank(t *testing.T) {
	tests := []struct {
		level string
		rank  int
	}{
		{"trace", 0},
		{"debug", 1},
		{"info", 2},
		{"warning", 3},
		{"error", 4},
		{"warn", 3}, // custom-log level; alias of "warning"
		{"unknown", 0},
	}
	for _, tt := range tests {
		got := severityRank(tt.level)
		if got != tt.rank {
			t.Errorf("severityRank(%q) = %d, want %d", tt.level, got, tt.rank)
		}
	}
}

// TestChannelSink_Integration_InMemory verifies the end-to-end path:
// feed a LogEntry into the ChannelSink and assert that a correctly
// shaped notifications/claude/channel notification arrives on an
// in-memory MCP client connection.
func TestChannelSink_Integration_InMemory(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	ct, st := mcp.NewInMemoryTransports()

	// Server with channel capability enabled.
	enabled := true
	agntCfg := &config.ChannelConfig{
		Enabled:      &enabled,
		Severity:     "warning",
		DedupeWindow: 0,
	}

	opts := ChannelServerOptions(&mcp.ServerOptions{HasTools: true}, agntCfg)
	server := mcp.NewServer(&mcp.Implementation{Name: "test", Version: "0.0.0"}, opts)
	ss, err := server.Connect(ctx, st, nil)
	if err != nil {
		t.Fatalf("server connect: %v", err)
	}
	defer ss.Close()

	// NotifyFunc that sends to all MCP sessions (same pattern as production wiring).
	notify := func(ctx context.Context, method string, params any) error {
		for session := range server.Sessions() {
			_ = session.Notify(ctx, method, params)
		}
		return nil
	}

	sink := NewChannelSink(agntCfg, notify)

	// Connect raw client to read notifications.
	cConn, err := ct.Connect(ctx)
	if err != nil {
		t.Fatalf("client connect: %v", err)
	}

	// Perform initialize handshake so session is ready.
	id, _ := jsonrpc.MakeID(float64(1))
	initReq := &jsonrpc.Request{
		ID:     id,
		Method: "initialize",
		Params: json.RawMessage(`{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"t","version":"1.0.0"}}`),
	}
	if err := cConn.Write(ctx, initReq); err != nil {
		t.Fatalf("write init: %v", err)
	}
	if _, err := cConn.Read(ctx); err != nil {
		t.Fatalf("read init response: %v", err)
	}
	if err := cConn.Write(ctx, &jsonrpc.Request{Method: "notifications/initialized"}); err != nil {
		t.Fatalf("write initialized: %v", err)
	}

	// Feed a LogEntry through the channel sink.
	sink.HandleEntry(ctx, proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "error", Message: "integration test error"},
	})

	// Read the notification from the client.
	msg, err := cConn.Read(ctx)
	if err != nil {
		t.Fatalf("read notification: %v", err)
	}

	got, ok := msg.(*jsonrpc.Request)
	if !ok {
		t.Fatalf("expected *jsonrpc.Request, got %T", msg)
	}

	if got.Method != ChannelNotificationMethod {
		t.Errorf("method = %q, want %q", got.Method, ChannelNotificationMethod)
	}

	var result struct {
		Content string            `json:"content"`
		Meta    map[string]string `json:"meta"`
	}
	if err := json.Unmarshal(got.Params, &result); err != nil {
		t.Fatalf("unmarshal params: %v", err)
	}
	if result.Content != "integration test error" {
		t.Errorf("content = %q, want %q", result.Content, "integration test error")
	}
	if result.Meta["type"] != "custom" {
		t.Errorf("meta[type] = %q, want %q", result.Meta["type"], "custom")
	}
	if result.Meta["severity"] != "error" {
		t.Errorf("meta[severity] = %q, want %q", result.Meta["severity"], "error")
	}
}

// A __devtool.log warn carries Level "warn", not "warning". It ranked 0 (as
// trace) and was dropped at every threshold above trace, including the default.
func TestChannelSink_CustomWarnPassesWarningAndInfoThresholds(t *testing.T) {
	for _, threshold := range []string{"debug", "info", "warning"} {
		t.Run(threshold, func(t *testing.T) {
			var calls []capturedNotification
			notify, mu := fakeNotify(&calls)
			cfg := enabledChannelConfig()
			cfg.Severity = threshold
			sink := NewChannelSink(cfg, notify)
			sink.HandleEntry(context.Background(), proxy.LogEntry{
				Type:   proxy.LogTypeCustom,
				Custom: &proxy.CustomLog{Level: "warn", Message: "cart total is negative"},
			})
			mu.Lock()
			defer mu.Unlock()
			if len(calls) != 1 {
				t.Fatalf("threshold %q: custom warn delivered %d times, want 1", threshold, len(calls))
			}
		})
	}
	// And still below an error threshold.
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)
	cfg := enabledChannelConfig()
	cfg.Severity = "error"
	NewChannelSink(cfg, notify).HandleEntry(context.Background(), proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "warn", Message: "cart total is negative"},
	})
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 0 {
		t.Fatalf("custom warn must not pass an error threshold, got %d", len(calls))
	}
}

// feedbackArrival is the entry the daemon's FeedbackHub broadcasts when a
// public share gets feedback (internal/daemon/feedback_events.go).
func feedbackArrival(total int) proxy.LogEntry {
	return proxy.LogEntry{Type: proxy.LogTypeCustom, Custom: &proxy.CustomLog{
		ID: "feedback_arrival", Level: "info",
		Message: "run `publish feedback` with this share id to read the new rows",
		Data:    map[string]interface{}{"share_id": "wt_launch", "revision_id": "rev_2", "total": total, "dropped": 0},
	}}
}

// A share's feedback arrival reaches the agent under the default channel
// config (severity "warning", a 2s dedupe window), carries the share id its
// hint tells the agent to use, and a second arrival inside the window is not
// collapsed into the first.
func TestChannelSink_FeedbackArrivalReachesTheAgent(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)
	cfg := enabledChannelConfig()
	cfg.DedupeWindow = 2000
	sink := NewChannelSink(cfg, notify)
	sink.HandleEntry(context.Background(), feedbackArrival(1))
	sink.HandleEntry(context.Background(), feedbackArrival(2))

	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 2 {
		t.Fatalf("feedback arrivals delivered %d times under the default config, want 2", len(calls))
	}
	m := calls[1].params.Meta
	if m["share_id"] != "wt_launch" || m["total"] != "2" || m["kind"] != "feedback_arrival" {
		t.Fatalf("the arrival lacks the share id and count the agent needs: %v", m)
	}
}

// The exemption is the daemon's arrival only: an ordinary info custom log
// (a page's __devtool.log) is still held back by the default threshold.
func TestChannelSink_InfoCustomLogStillFiltered(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)
	entry := feedbackArrival(1)
	entry.Custom.ID = "metric-7"
	NewChannelSink(enabledChannelConfig(), notify).HandleEntry(context.Background(), entry)
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 0 {
		t.Fatalf("an info custom log from a page passed the warning threshold")
	}
	if isFeedbackArrival(proxy.LogEntry{Type: proxy.LogTypeCustom}) {
		t.Fatal("an entry with no custom payload counted as a feedback arrival")
	}
}

// A resize-handle release (design_edit) reaches a channel-mode agent as a
// user action, worded as the change to make, under the default threshold.
func TestChannelSink_DesignEditReachesTheAgent(t *testing.T) {
	var calls []capturedNotification
	notify, mu := fakeNotify(&calls)
	entry := proxy.LogEntry{Type: proxy.LogTypeDesignEdit, DesignEdit: &proxy.DesignEdit{
		Selector:       "#target",
		OID:            "o-7",
		URL:            "http://localhost:3000/",
		Deltas:         map[string]string{"width": "400px", "height": "120px"},
		ComputedBefore: map[string]string{"width": "320px", "height": "100px"},
		ComputedAfter:  map[string]string{"width": "400px", "height": "120px"},
	}}
	NewChannelSink(enabledChannelConfig(), notify).HandleEntry(context.Background(), entry)
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != 1 {
		t.Fatalf("design_edit delivered %d times, want 1", len(calls))
	}
	got := calls[0].params
	want := "Resized #target with the Inspect handles; make it so in the source: height: 120px; width: 400px. Size before 320px × 100px, after 400px × 120px."
	if !strings.HasPrefix(got.Content, want) {
		t.Errorf("content = %q, want prefix %q", got.Content, want)
	}
	if !strings.Contains(got.Content, `data-devtool-oid="o-7"`) {
		t.Errorf("content lacks the OID fallback locator: %q", got.Content)
	}
	if got.Meta["type"] != "design_edit" || got.Meta["page"] != "http://localhost:3000/" {
		t.Errorf("meta = %v", got.Meta)
	}
}

// A render storm reaches the agent once, as the incident digest: the channel
// must not push the page's log as well. Any other warning the page logs has no
// incident and still goes out from here.
func TestChannelSink_RenderStormIsLeftToTheIncidentPipeline(t *testing.T) {
	var sent []string
	notify := func(_ context.Context, _ string, params any) error {
		sent = append(sent, params.(channelNotification).Content)
		return nil
	}
	sink := NewChannelSink(&config.ChannelConfig{Severity: "debug"}, notify)
	log := func(message, kind string) proxy.LogEntry {
		return proxy.LogEntry{Type: proxy.LogTypeCustom, Custom: &proxy.CustomLog{
			Level: "warn", Message: message, Data: map[string]any{"data": map[string]any{"kind": kind}},
		}}
	}
	sink.HandleEntry(context.Background(), log("React render storm: <BerthPlan>", "react_render_storm"))
	sink.HandleEntry(context.Background(), log("the app's own warning", "stock_low"))
	if len(sent) != 1 || sent[0] != "the app's own warning" {
		t.Errorf("sent = %q, want only the app's own warning", sent)
	}
}
