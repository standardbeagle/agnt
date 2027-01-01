package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/overlay"
)

// The daemon's error message is refused while the agent works, so the daemon
// rewrites it later; a message someone sent is queued either way.
func TestHandleInject_WhenIdle(t *testing.T) {
	for _, tc := range []struct {
		name, path string
		state      overlay.ActivityState
		want       int
	}{
		{"busy, only when idle", "/inject?when=idle", overlay.ActivityActive, http.StatusConflict},
		{"idle, only when idle", "/inject?when=idle", overlay.ActivityIdle, http.StatusOK},
		{"busy, an explicit send", "/inject", overlay.ActivityActive, http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := make(chan string, 1)
			scanner := overlay.NewAlertScanner(overlay.AlertScannerConfig{
				BatchWindow:   time.Millisecond,
				ActivityState: func() overlay.ActivityState { return tc.state },
				OnAlert:       func(b *overlay.AlertBatch) { got <- b.Matches[0].RenderedText },
			})
			o, _ := makeTestOverlay(&recordingWriter{})
			o.SetAlertScanner(scanner)
			rec := httptest.NewRecorder()
			o.handleInject(rec, httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader("hello")))
			if rec.Code != tc.want {
				t.Fatalf("status %d, want %d", rec.Code, tc.want)
			}
			scanner.Stop() // flushes whatever was queued
			wait := 2 * time.Second
			if tc.want != http.StatusOK {
				wait = 200 * time.Millisecond // nothing may come: there is no event for it
			}
			select {
			case text := <-got:
				if tc.want != http.StatusOK || text != "hello" {
					t.Fatalf("queued %q", text)
				}
			case <-time.After(wait):
				if tc.want == http.StatusOK {
					t.Fatal("an accepted message was never delivered")
				}
			}
		})
	}
}
