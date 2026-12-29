//go:build chromee2e

package chromedp

import (
	"context"
	"fmt"
	"os"
	"os/exec"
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
			profile := t.TempDir()
			s, err := m.Start(context.Background(), name, SessionConfig{ID: name, UserDataDir: profile, URL: "about:blank", Headless: true, NoSandbox: chromecheck.NoSandbox()})
			require.NoError(t, err)
			t.Cleanup(profileRelease(t, profile)) // runs before TempDir's removal
			tc.end(t, s)
			require.Same(t, s, wait.For(t, "the exit report", reported))
			t.Logf("record: %+v", *s.Exit())
			require.Equal(t, tc.crashed, s.Exit().Crashed)
			require.Equal(t, tc.status, s.Exit().Status)
		})
	}
}

// profileRelease notes the processes using a Chrome profile and returns a wait
// for all of them to be gone: Chrome's children outlive a killed main process
// by some milliseconds and still write to the profile. Call it while Chrome
// runs, because a process that is exiting no longer shows its arguments.
func profileRelease(t *testing.T, userDataDir string) func() {
	t.Helper()
	users := map[string]bool{}
	inUse := func() bool {
		out, err := exec.Command("ps", "-axww", "-o", "pid=,args=").Output()
		require.NoError(t, err)
		running := map[string]bool{}
		for _, line := range strings.Split(string(out), "\n") {
			pid, args, _ := strings.Cut(strings.TrimSpace(line), " ")
			if users[pid] || strings.Contains(args, userDataDir) {
				running[pid] = true
			}
		}
		users = running
		return len(users) > 0
	}
	require.True(t, inUse(), "no process names the profile %s", userDataDir)
	return func() {
		wait.Until(t, "Chrome's processes to release the profile", func() bool { return !inUse() },
			wait.Show(func() string { return fmt.Sprintf("still running: %v", users) }))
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
