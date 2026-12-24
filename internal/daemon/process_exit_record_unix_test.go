//go:build unix

package daemon

import (
	"context"
	"os"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	goprocess "github.com/standardbeagle/go-cli-server/process"
)

// The exit watcher checked that its process was still the current one, ran the
// on-crash hook, and then wrote the death record. A process started under the
// same id while the hook ran was reported dead.
func TestExitRecord_NotWrittenOverAProcessStartedDuringTheHook(t *testing.T) {
	// No t.Parallel(): starts real processes.
	t.Run("replacement watched", func(t *testing.T) { exitRecordAfterReplacement(t, true) })
	// A launch watches its process only once its startup is over.
	t.Run("replacement starting", func(t *testing.T) { exitRecordAfterReplacement(t, false) })
}

func exitRecordAfterReplacement(t *testing.T, watched bool) {
	d := NewForTest(t, DaemonConfig{})
	dir := normalizePath(shortTempDir(t))
	id := makeProcessID(dir, "svc")
	entered, release := filepath.Join(dir, "entered"), filepath.Join(dir, "release")
	require.NoError(t, syscall.Mkfifo(release, 0o600))
	d.scriptConfigs.Store(id, &config.ScriptConfig{Hooks: &config.ScriptLifecycleHooks{
		OnCrash: "touch '" + entered + "'; read x < '" + release + "'",
	}})
	start := func(watch bool, command string, args ...string) *goprocess.ManagedProcess {
		p, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
			ID: id, ProjectPath: dir, WorkingDir: dir, Command: command, Args: args,
		})
		require.NoError(t, err)
		if watch {
			d.watchProcessExit(p)
		}
		return p
	}
	old := start(true, "false")
	wait.Until(t, "the on-crash hook to run", func() bool { _, err := os.Stat(entered); return err == nil })

	d.hub.ProcessManager().RemoveByPath(id, dir)
	start(watched, "sleep", "20")
	d.trackScriptProxy(id, "proxy-of-svc")

	// Read-write: opening for write alone blocks if the hook is already gone.
	f, err := os.OpenFile(release, os.O_RDWR, 0)
	require.NoError(t, err)
	defer f.Close()
	_, err = f.WriteString("go\n")
	require.NoError(t, err)
	// The old watcher publishes the crash alert after the record.
	wait.Until(t, "the old process's exit to be handled", func() bool {
		return len(d.alertStore.Query(AlertStoreFilter{ProcessID: old.ID})) > 0
	})
	info, dead := d.processExitInfo.Get(id, dir)
	require.False(t, dead, "the running process is reported dead: %+v", info)
	// A guard, not part of the fault: the proxies of a live process are kept
	// today even if its script is reported stopped.
	// Proxy events are handled in order: once this later one is, an earlier one
	// for svc would have been too.
	d.trackScriptProxy("marker", "proxy-of-marker")
	d.emitScriptExited("marker")
	wait.Until(t, "the proxy events to be handled", func() bool { return len(scriptProxyIDs(d, "marker")) == 0 })
	require.NotEmpty(t, scriptProxyIDs(d, id), "the running process lost its proxies")
}
