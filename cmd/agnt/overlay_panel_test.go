package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/standardbeagle/agnt/internal/agentmsg"
	"github.com/standardbeagle/agnt/internal/overlay"
)

func TestPanelPartsAreQueuedWhole(t *testing.T) {
	var attachments []map[string]any
	for i := range 3 {
		sel := fmt.Sprintf("#part%d", i)
		attachments = append(attachments, map[string]any{"type": "style-edit", "selector": sel, "data": map[string]any{
			"selector": sel, "changes": []map[string]string{{"property": "content", "original": "none", "current": strings.Repeat("x", agentmsg.PanelMessageLimit/2)}},
		}})
	}
	event := proxyEvent(t, "panel_message", map[string]any{"message": "look", "attachments": attachments})
	parts, err := agentmsg.FormatParts(event, nil)
	if err != nil || len(parts) < 2 {
		t.Fatalf("premise broken: %d parts, %v", len(parts), err)
	}
	a := newTestAIOverlay(len(parts))
	if err := a.processProxyEvent(event); err != nil {
		t.Fatal(err)
	}
	queued := drainAI(a)
	if len(queued) != len(parts) {
		t.Fatalf("queued %d of %d parts", len(queued), len(parts))
	}
	for i, m := range queued {
		if m.text != parts[i] || !m.protected {
			t.Fatalf("wrong queued part %d", i)
		}
	}
}

func TestPanelBatchDoesNotRejoinParts(t *testing.T) {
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

func TestOversizedPanelRefusal(t *testing.T) {
	event := proxyEvent(t, "panel_message", map[string]any{"message": strings.Repeat("x", agentmsg.PanelMessageLimit+1)})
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
	if !strings.Contains(got, "from agnt browser:") || !strings.Contains(got, "proxy: app:dev") {
		t.Fatalf("the message did not survive: %q", got)
	}
}
