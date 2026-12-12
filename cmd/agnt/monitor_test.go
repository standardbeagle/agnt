package main

import (
	"encoding/json"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
)

func TestParseTypes(t *testing.T) {
	tests := []struct {
		input string
		want  []string
	}{
		{"", nil},
		{"error", []string{"error"}},
		{"error,http,panel_message", []string{"error", "http", "panel_message"}},
		{" error , http ", []string{"error", "http"}},
		{",,,", nil},
	}

	for _, tt := range tests {
		got := parseTypes(tt.input)
		assert.Equal(t, tt.want, got)
	}
}

func TestFormatCompactError(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeError,
		Error: &proxy.FrontendError{
			Message: "Cannot read 'map' of undefined",
			Source:  "List.tsx",
			LineNo:  42,
			ColNo:   15,
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[error] Cannot read 'map' of undefined → List.tsx:42:15`, got)
}

func TestFormatCompactErrorNoLocation(t *testing.T) {
	entry := proxy.LogEntry{
		Type:  proxy.LogTypeError,
		Error: &proxy.FrontendError{Message: "Something broke"},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[error] Something broke`, got)
}

func TestFormatCompactHTTPError(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:     "POST",
			URL:        "/api/users",
			StatusCode: 500,
			Error:      "database connection timeout",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[http:500] POST /api/users → database connection timeout`, got)
}

func TestFormatCompactHTTPWithBody(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:       "GET",
			URL:          "/api/data",
			StatusCode:   200,
			ResponseBody: "ok",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[http:200] GET /api/data → ok`, got)
}

func TestFormatCompactHTTPMinimal(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:     "GET",
			URL:        "/api/health",
			StatusCode: 200,
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[http:200] GET /api/health`, got)
}

func TestFormatCompactPanelMessage(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypePanelMessage,
		PanelMessage: &proxy.PanelMessage{
			Message:     "Please fix the header alignment",
			Attachments: []proxy.PanelAttachment{{Type: "element"}, {Type: "screenshot_area"}},
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[panel_message] "Please fix the header alignment" +2 attachments`, got)
}

func TestFormatCompactPanelMessageNoAttachments(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypePanelMessage,
		PanelMessage: &proxy.PanelMessage{
			Message: "Hello",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[panel_message] "Hello"`, got)
}

func TestFormatCompactInteraction(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeInteraction,
		Interaction: &proxy.InteractionEvent{
			EventType: "click",
			Target: proxy.InteractionTarget{
				Tag:  "button",
				ID:   "submit",
				Text: "Save Changes",
			},
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[interaction:click] button#submit "Save Changes"`, got)
}

func TestFormatCompactMutation(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeMutation,
		Mutation: &proxy.MutationEvent{
			MutationType: "added",
			Target: proxy.MutationTarget{
				Tag:      "div",
				Selector: ".container .list",
			},
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[mutation:added] div .container .list`, got)
}

func TestFormatCompactDesignChat(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeDesignChat,
		DesignChat: &proxy.DesignChat{
			Message:  "Make it blue",
			Selector: ".header",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[design_chat] "Make it blue" on .header`, got)
}

func TestFormatCompactSketch(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeSketch,
		Sketch: &proxy.SketchEntry{
			Description:  "Login form wireframe",
			ElementCount: 7,
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[sketch] Login form wireframe (7 elements)`, got)
}

func TestFormatCompactDiagnostic(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeDiagnostic,
		Diagnostic: &proxy.ProxyDiagnostic{
			Level:   proxy.DiagnosticError,
			Message: "Connection refused",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[diagnostic:error] Connection refused`, got)
}

func TestFormatCompactCustom(t *testing.T) {
	entry := proxy.LogEntry{
		Type:   proxy.LogTypeCustom,
		Custom: &proxy.CustomLog{Level: "warn", Message: "Slow query detected"},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[custom:warn] Slow query detected`, got)
}

func TestFormatCompactNilFields(t *testing.T) {
	types := []proxy.LogEntryType{
		proxy.LogTypeError, proxy.LogTypeHTTP, proxy.LogTypePanelMessage,
		proxy.LogTypeInteraction, proxy.LogTypeMutation, proxy.LogTypeDesignChat,
		proxy.LogTypeSketch, proxy.LogTypeDiagnostic, proxy.LogTypeCustom,
		proxy.LogTypeProcessOutput, proxy.LogTypeHook,
	}
	for _, typ := range types {
		entry := proxy.LogEntry{Type: typ}
		got := formatCompact(entry)
		assert.Equal(t, "", got, "empty entry of type %s should produce no output", typ)
	}
}

func TestFormatCompactUnknownType(t *testing.T) {
	entry := proxy.LogEntry{Type: proxy.LogTypePerformance}
	got := formatCompact(entry)
	assert.Equal(t, "", got)
}

func TestFormatJSONError(t *testing.T) {
	ts := time.Date(2026, 4, 10, 12, 0, 0, 0, time.UTC)
	entry := proxy.LogEntry{
		Type: proxy.LogTypeError,
		Error: &proxy.FrontendError{
			Message:   "Cannot read 'map' of undefined",
			Source:    "List.tsx",
			LineNo:    42,
			ColNo:     15,
			Timestamp: ts,
		},
	}
	got := formatJSON(entry)
	assert.NotEmpty(t, got)

	var result monitorJSONEntry
	assert.NoError(t, json.Unmarshal([]byte(got), &result))
	assert.Equal(t, "error", result.Type)
	assert.Equal(t, "Cannot read 'map' of undefined", result.Message)
	assert.Equal(t, "List.tsx:42:15", result.Location)
	assert.Equal(t, "error", result.Severity)
	assert.Equal(t, ts.Format(time.RFC3339), result.Timestamp)
}

func TestFormatJSONHTTP500(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:     "POST",
			URL:        "/api/users",
			StatusCode: 500,
			Error:      "database connection timeout",
			Timestamp:  time.Now(),
		},
	}
	got := formatJSON(entry)
	assert.NotEmpty(t, got)

	var result monitorJSONEntry
	assert.NoError(t, json.Unmarshal([]byte(got), &result))
	assert.Equal(t, "http", result.Type)
	assert.Equal(t, "error", result.Severity)
	assert.Contains(t, result.Message, "500")
	assert.Contains(t, result.Message, "database connection timeout")
}

func TestFormatJSONHTTP200(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:     "GET",
			URL:        "/api/data",
			StatusCode: 200,
			Timestamp:  time.Now(),
		},
	}
	got := formatJSON(entry)
	assert.NotEmpty(t, got)

	var result monitorJSONEntry
	assert.NoError(t, json.Unmarshal([]byte(got), &result))
	assert.Equal(t, "http", result.Type)
	assert.Empty(t, result.Severity)
}

func TestFormatJSONPanelMessage(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypePanelMessage,
		PanelMessage: &proxy.PanelMessage{
			Message:   "Fix the header",
			Timestamp: time.Now(),
		},
	}
	got := formatJSON(entry)
	assert.NotEmpty(t, got)

	var result monitorJSONEntry
	assert.NoError(t, json.Unmarshal([]byte(got), &result))
	assert.Equal(t, "panel_message", result.Type)
	assert.Equal(t, "Fix the header", result.Message)
}

func TestFormatJSONNilFields(t *testing.T) {
	for _, typ := range []proxy.LogEntryType{
		proxy.LogTypeError, proxy.LogTypeHTTP, proxy.LogTypePanelMessage,
	} {
		entry := proxy.LogEntry{Type: typ}
		got := formatJSON(entry)
		assert.Equal(t, "", got, "nil %s should produce empty json", typ)
	}
}

func TestTruncate(t *testing.T) {
	assert.Equal(t, "short", truncate("short", 10))
	assert.Equal(t, "this is a very lo...", truncate("this is a very long string indeed", 20))
}

func TestLocation(t *testing.T) {
	assert.Equal(t, "app.tsx:10:5", location("app.tsx", 10, 5))
	assert.Equal(t, "app.tsx:10", location("app.tsx", 10, 0))
	assert.Equal(t, "", location("", 10, 5))
}

func TestPlural(t *testing.T) {
	assert.Equal(t, "", plural(1))
	assert.Equal(t, "s", plural(0))
	assert.Equal(t, "s", plural(2))
}

func TestFormatCompactLongMessage(t *testing.T) {
	longBody := strings.Repeat("x", 200)
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHTTP,
		HTTP: &proxy.HTTPLogEntry{
			Method:       "GET",
			URL:          "/api/data",
			StatusCode:   200,
			ResponseBody: longBody,
		},
	}
	got := formatCompact(entry)
	assert.True(t, len(got) < 150, "compact output should be short, got %d chars: %s", len(got), got)
	assert.Contains(t, got, "...")
}

func TestFormatCompactProcessOutput(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeProcessOutput,
		ProcessOutput: &proxy.ProcessOutputEvent{
			ProcessID: "dev-server",
			Stream:    "combined",
			Line:      "Listening on http://localhost:3000",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, `[process:dev-server] Listening on http://localhost:3000`, got)
}

func TestFormatCompactProcessOutputNil(t *testing.T) {
	entry := proxy.LogEntry{Type: proxy.LogTypeProcessOutput}
	got := formatCompact(entry)
	assert.Equal(t, "", got)
}

func TestFormatJSONProcessOutput(t *testing.T) {
	ts := time.Date(2026, 4, 11, 0, 0, 0, 0, time.UTC)
	entry := proxy.LogEntry{
		Type: proxy.LogTypeProcessOutput,
		ProcessOutput: &proxy.ProcessOutputEvent{
			ProcessID: "dev",
			Stream:    "combined",
			Line:      "Server started",
			Timestamp: ts,
		},
	}
	got := formatJSON(entry)
	assert.NotEmpty(t, got)

	var result monitorJSONEntry
	assert.NoError(t, json.Unmarshal([]byte(got), &result))
	assert.Equal(t, "process", result.Type)
	assert.Equal(t, "Server started", result.Message)
	assert.Equal(t, "dev", result.Location)
	assert.Equal(t, ts.Format(time.RFC3339), result.Timestamp)
}

// --- LogTypeHook formatting (phase 3) ----------------------------------------

func TestFormatCompactHookWithSessionID(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHook,
		Hook: &proxy.HookLogEntry{
			Event:     "pre-tool-use",
			SessionID: "claude-1",
			Agent:     "claude",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, "[hook:pre-tool-use] claude-1", got)
}

func TestFormatCompactHookFallsBackToAgent(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHook,
		Hook: &proxy.HookLogEntry{
			Event: "notification",
			Agent: "gemini",
		},
	}
	got := formatCompact(entry)
	assert.Equal(t, "[hook:notification] gemini", got)
}

func TestFormatCompactHookNoProvenance(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHook,
		Hook: &proxy.HookLogEntry{Event: "stop"},
	}
	got := formatCompact(entry)
	assert.Equal(t, "[hook:stop]", got)
}

func TestFormatCompactHookNil(t *testing.T) {
	entry := proxy.LogEntry{Type: proxy.LogTypeHook}
	assert.Equal(t, "", formatCompact(entry))
}

func TestFormatJSONHook(t *testing.T) {
	ts := time.Date(2026, 4, 14, 9, 30, 0, 0, time.UTC)
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHook,
		Hook: &proxy.HookLogEntry{
			Event:       "post-tool-use",
			SessionID:   "claude-1",
			Agent:       "claude",
			ProjectPath: "/tmp/proj",
			ReceivedAt:  ts,
			Payload:     []byte(`{"tool":"Read","ok":true}`),
		},
	}
	got := formatJSON(entry)
	assert.NotEmpty(t, got)

	var result monitorJSONEntry
	assert.NoError(t, json.Unmarshal([]byte(got), &result))
	assert.Equal(t, "hook", result.Type)
	assert.Equal(t, "post-tool-use", result.Message)
	// SessionID is the highest-priority provenance hint.
	assert.Equal(t, "claude-1", result.Location)
	assert.Equal(t, ts.Format(time.RFC3339), result.Timestamp)
}

func TestFormatJSONHookProjectPathFallback(t *testing.T) {
	entry := proxy.LogEntry{
		Type: proxy.LogTypeHook,
		Hook: &proxy.HookLogEntry{
			Event:       "session-start",
			ProjectPath: "/tmp/proj",
			ReceivedAt:  time.Now(),
		},
	}
	got := formatJSON(entry)
	assert.NotEmpty(t, got)

	var result monitorJSONEntry
	assert.NoError(t, json.Unmarshal([]byte(got), &result))
	assert.Equal(t, "/tmp/proj", result.Location, "ProjectPath should be the fallback when SessionID and Agent are empty")
}

func TestFormatJSONHookNil(t *testing.T) {
	entry := proxy.LogEntry{Type: proxy.LogTypeHook}
	assert.Equal(t, "", formatJSON(entry))
}

// TestHTTPBodyPreview covers the gzip/binary-guard added so the compact stream
// never dumps still-encoded response bytes as garbage (feedback #4).
func TestHTTPBodyPreview(t *testing.T) {
	tests := []struct {
		name    string
		body    string
		headers map[string]string
		want    string
	}{
		{"empty", "", nil, ""},
		{"plain text", "hello world", nil, "hello world"},
		{"gzip encoding header", "\x1f\x8b\x08\x00rawbytes", map[string]string{"Content-Encoding": "gzip"}, "<gzip-encoded, 12 bytes>"},
		{"br encoding header, mixed case", "x", map[string]string{"Content-Encoding": "BR"}, "<br-encoded, 1 bytes>"},
		{"identity passes through", "plain", map[string]string{"Content-Encoding": "identity"}, "plain"},
		{"binary bytes no header", "\x00\x01\x02\x03\xff", nil, "<binary, 5 bytes>"},
		{"gzip magic no header", "\x1f\x8b\x08\x00\x00\x00", nil, "<binary, 6 bytes>"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := &proxy.HTTPLogEntry{ResponseBody: tt.body, ResponseHeaders: tt.headers}
			assert.Equal(t, tt.want, httpBodyPreview(h, 80))
		})
	}
}

// TestIsPrintableText pins the text/binary discriminator.
func TestIsPrintableText(t *testing.T) {
	assert.True(t, isPrintableText("ascii"))
	assert.True(t, isPrintableText("multi\nline\ttext\r\n"))
	assert.True(t, isPrintableText("unicode: héllo 世界"))
	assert.False(t, isPrintableText("\x00null"))
	assert.False(t, isPrintableText("\x1f\x8bgzip"))
	assert.False(t, isPrintableText("\xff\xfe invalid utf8"))
}

// TestMutationCoalescer verifies burst collapse, target/window/cap flush
// boundaries, and the tail flush (feedback #3).
func TestMutationCoalescer(t *testing.T) {
	base := time.Unix(1700000000, 0)
	mut := func(sel string, added, removed int, at time.Time) *proxy.MutationEvent {
		return &proxy.MutationEvent{
			MutationType: "childList",
			Target:       proxy.MutationTarget{Selector: sel},
			Added:        make([]proxy.MutationNode, added),
			Removed:      make([]proxy.MutationNode, removed),
			Timestamp:    at,
		}
	}

	t.Run("idle page flushes without another event", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			var lines []string
			c := &mutationCoalescer{emit: func(s string) { lines = append(lines, s) }}
			c.mu.Lock()
			c.add(mut("#list", 1, 0, base))
			c.mu.Unlock()
			time.Sleep(mutationCoalesceWindow)
			synctest.Wait()
			assert.Equal(t, []string{"[mutation] 1 change (1 node) on #list"}, lines)
		})
	})

	t.Run("same target accumulates, flushes on tail", func(t *testing.T) {
		c := &mutationCoalescer{}
		assert.Empty(t, c.add(mut("#list", 2, 0, base)))
		assert.Empty(t, c.add(mut("#list", 1, 1, base.Add(10*time.Millisecond))))
		assert.Equal(t, "[mutation] 2 changes (4 nodes) on #list", c.flush())
		assert.Empty(t, c.flush(), "second flush is empty")
	})

	t.Run("target change flushes prior bucket", func(t *testing.T) {
		c := &mutationCoalescer{}
		c.add(mut("#a", 1, 0, base))
		flush := c.add(mut("#b", 1, 0, base.Add(5*time.Millisecond)))
		assert.Equal(t, "[mutation] 1 change (1 node) on #a", flush)
		assert.Equal(t, "[mutation] 1 change (1 node) on #b", c.flush())
	})

	t.Run("window elapse flushes even for same target", func(t *testing.T) {
		c := &mutationCoalescer{}
		c.add(mut("#a", 1, 0, base))
		flush := c.add(mut("#a", 1, 0, base.Add(mutationCoalesceWindow+time.Millisecond)))
		assert.Equal(t, "[mutation] 1 change (1 node) on #a", flush)
	})

	t.Run("cap forces flush", func(t *testing.T) {
		c := &mutationCoalescer{}
		var flushes int
		for i := 0; i < mutationCoalesceCap; i++ {
			if c.add(mut("#a", 1, 0, base)) != "" {
				flushes++
			}
		}
		// The (cap+1)-th add trips the cap and emits the buffered summary.
		flush := c.add(mut("#a", 1, 0, base))
		assert.Equal(t, 0, flushes, "no flush before cap")
		assert.Contains(t, flush, "50 changes")
	})
}
