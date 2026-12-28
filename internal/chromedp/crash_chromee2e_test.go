//go:build chromee2e

package chromedp

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// TestRealChrome_EndingOnItsOwnIsReported ends a real Chrome in the two ways
// nobody asked agnt for, and requires the report to tell them apart.
func TestRealChrome_EndingOnItsOwnIsReported(t *testing.T) {
	skipIfBrowserDisabled(t)
	for name, tc := range map[string]struct {
		end     func(t *testing.T, s *AutomationSession)
		crashed bool
		status  string
	}{
		"killed": {func(t *testing.T, s *AutomationSession) {
			require.NoError(t, s.proc.Load().Process.Kill())
		}, true, "signal: killed"},
		"closed": {func(t *testing.T, s *AutomationSession) {
			closeFromOutside(t, s.config.UserDataDir)
		}, false, "exit status 0"},
	} {
		t.Run(name, func(t *testing.T) {
			m := NewSessionManager()
			reported := onExit(m)
			s, err := m.Start(context.Background(), name, SessionConfig{ID: name, UserDataDir: t.TempDir(), URL: "about:blank", Headless: true, NoSandbox: chromecheck.NoSandbox()})
			require.NoError(t, err)
			tc.end(t, s)
			require.Same(t, s, wait.For(t, "the exit report", reported))
			t.Logf("record: %+v", *s.Exit())
			require.Equal(t, tc.crashed, s.Exit().Crashed)
			require.Equal(t, tc.status, s.Exit().Status)
		})
	}
}

// closeFromOutside asks Chrome to quit over a connection of its own, as a user
// closing the last window does. chromedp refuses to send Browser.close.
func closeFromOutside(t *testing.T, userDataDir string) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(userDataDir, "DevToolsActivePort"))
	require.NoError(t, err)
	port, path, ok := strings.Cut(strings.TrimSpace(string(raw)), "\n")
	require.True(t, ok, "DevToolsActivePort: %q", raw)
	conn, resp, err := websocket.DefaultDialer.Dial("ws://127.0.0.1:"+port+path, nil)
	require.NoError(t, err)
	defer resp.Body.Close()
	defer conn.Close()
	require.NoError(t, conn.WriteJSON(map[string]any{"id": 1, "method": "Browser.close"}))
}
