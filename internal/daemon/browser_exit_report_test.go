//go:build !windows

package daemon

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/stretchr/testify/require"
)

// inboxSources returns the source and severity of every incident in a
// session's inbox whose summary mentions needle.
func inboxSources(d *Daemon, sessionCode, needle string) map[incident.Source]incident.Severity {
	out := map[incident.Source]incident.Severity{}
	entries, _ := d.incidentBus.QuerySession(sessionCode, incident.QueryFilter{})
	for _, e := range entries {
		if e.Sample != nil && strings.Contains(e.Sample.Summary, needle) {
			out[e.Sample.Source] = e.Severity
		}
	}
	return out
}

// fakeChrome writes a script that stands in for Chrome: it answers the version
// probe and otherwise runs body.
func fakeChrome(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "chrome")
	script := "#!/bin/sh\n[ \"$1\" = --version ] && { echo 'Chromium 140.0.7339.80'; exit 0; }\n" + body + "\n"
	require.NoError(t, os.WriteFile(path, []byte(script), 0o755))
	return path
}

// TestBrowserExit_CrashReachesOnlyTheOwnersInbox: a BROWSER-started Chrome that
// exits 3 and an automation session whose Chrome goes away must each
//   - land one critical incident in the inbox of the session that started
//     them, and in no other session's;
//   - leave a browser_exit entry in the project's startup log;
//   - stay on record, so STATUS reports "crashed" with the exit status
//     instead of "not found".
//
// A requested stop must produce none of that. Starts real processes, so no
// t.Parallel().
func TestBrowserExit_CrashReachesOnlyTheOwnersInbox(t *testing.T) {
	sockPath := shortSockPath(t)
	d := newBootedDaemonWithConfig(t, DaemonConfig{SocketPath: sockPath})
	chromedp.UseFakeLauncherForTest(t, d.sessionm)

	projA, projB := t.TempDir(), t.TempDir()
	ca := registerSessionClient(t, sockPath, "sess-a", projA)
	registerSessionClient(t, sockPath, "sess-b", projB)
	wait.Until(t, "both sessions to have an inbox", func() bool {
		return d.incidentBus.HasSession("sess-a") && d.incidentBus.HasSession("sess-b")
	})

	_, err := ca.BrowserStart(protocol.BrowserStartConfig{ID: "calm", URL: "about:blank", BinaryPath: fakeChrome(t, "exec sleep 600")})
	require.NoError(t, err)
	require.NoError(t, ca.BrowserStop("calm"))

	_, err = ca.BrowserStart(protocol.BrowserStartConfig{ID: "crashy", URL: "about:blank",
		BinaryPath: fakeChrome(t, "echo 'Received signal 11 SEGV_MAPERR' >&2; exit 3")})
	require.NoError(t, err)

	res, err := ca.AutomationStart(protocol.AutomationStartConfig{ID: "auto", URL: "http://localhost:1/"})
	require.NoError(t, err)
	autoID, _ := res["id"].(string)
	session, err := d.sessionm.Get(autoID)
	require.NoError(t, err)
	chromedp.CrashForTest(t, session)

	wait.Until(t, "both crashes to reach the owning session's inbox as critical incidents", func() bool {
		return inboxSources(d, "sess-a", "crashy")[incident.SourceBrowserCrash] == incident.SeverityCritical &&
			inboxSources(d, "sess-a", autoID)[incident.SourceAutomationCrash] == incident.SeverityCritical
	}, wait.Within(60*time.Second))

	require.Empty(t, inboxSources(d, "sess-b", ""), "another session's inbox must not see the crashes")
	require.Empty(t, inboxSources(d, "sess-a", "calm"), "a requested stop is not an incident")

	status, err := ca.BrowserStatus("crashy")
	require.NoError(t, err)
	require.Equal(t, "crashed", status["state"])
	require.Contains(t, status["error"], "crashed: exit status 3")
	require.EqualValues(t, 3, status["exit_code"])
	require.Contains(t, status["stderr_tail"], "SEGV_MAPERR")

	astatus, err := ca.AutomationStatus(autoID)
	require.NoError(t, err)
	require.Equal(t, "crashed", astatus["state"])

	logged := func(project string) []string {
		var out []string
		for _, e := range d.startupErrorStore.Query(StartupLogFilter{ProjectPath: project}) {
			if e.EventType == "browser_exit" {
				out = append(out, e.Message)
			}
		}
		return out
	}
	require.Len(t, logged(projA), 2, "each crash leaves one entry in the project's startup log")
	require.Empty(t, logged(projB))
}
