//go:build unix

package daemon

import (
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/stretchr/testify/require"
)

// A live config edit stops the old process itself. That exit is not an error
// to report, but a crash of the relaunched script still is.
func TestReconcileStopIsNotReportedAsACrash(t *testing.T) {
	// No t.Parallel: starts real processes.
	d := NewForTest(t, DaemonConfig{})
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "svc")
	lifecycleAlerts := func() (n int) {
		for _, a := range d.alertStore.Query(AlertStoreFilter{ProcessID: id}) {
			if a.Category == CategoryProcessLifecycle {
				n++
			}
		}
		return n
	}

	require.NoError(t, d.StartScriptExplicit(t.Context(), "svc", &config.ScriptConfig{Run: "sleep 60"}, dir, nil))
	require.NoError(t, d.stopReconcileScript(t.Context(), "svc", dir, false))
	require.Eventually(t, func() bool {
		info, ok := d.processExitInfo.Get(id, dir)
		return ok && info.Reason == "stopped" && info.ExitCode != 0
	}, 10*time.Second, 10*time.Millisecond, "the killed process must be recorded as stopped")

	// The relaunch outlives the startup watch, then dies by itself.
	require.NoError(t, d.StartScriptExplicit(t.Context(), "svc", &config.ScriptConfig{Run: "sleep 0.4; exit 3"}, dir, nil))
	require.Eventually(t, func() bool { return lifecycleAlerts() > 0 },
		10*time.Second, 10*time.Millisecond, "a crash after the relaunch must still be reported")
	require.Equal(t, 1, lifecycleAlerts(), "only the crash is an error, not agnt's own stop")
}
