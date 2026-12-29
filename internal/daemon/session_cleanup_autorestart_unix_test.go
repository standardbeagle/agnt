//go:build unix

package daemon

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
	goprocess "github.com/standardbeagle/go-cli-server/process"
)

// The last session's end stopped a project's processes together and only then
// withdrew their auto-restarts. One that exited at once was relaunched while a
// slower one was still stopping, and outlived the session.
func TestSessionEnd_CancelsAutoRestartBeforeStopping(t *testing.T) {
	// No t.Parallel(): starts real processes.
	d := newReviewBatchDaemon(t)
	dir := normalizePath(shortTempDir(t))
	_, err := connectClient(t, d.config.SocketPath).SessionRegister("s1", "", dir, "test", nil)
	require.NoError(t, err)

	cfg := DefaultAutoRestartConfig()
	cfg.Enabled = true
	cfg.RestartDelay = time.Hour
	start := func(name, command string, args ...string) *goprocess.ManagedProcess {
		started, startErr := d.StartScript(context.Background(), StartScriptConfig{
			ProcessID: makeProcessID(dir, name), ProjectPath: dir, WorkingDir: dir, Command: command, Args: args,
			AutoRestart: true, AutoRestartConfig: &cfg,
		})
		require.NoError(t, startErr)
		return started.Process
	}
	quick := start("quick", "sleep", "20")
	// slow ends only when the test writes to the fifo.
	fifo := filepath.Join(dir, "release")
	require.NoError(t, syscall.Mkfifo(fifo, 0o600))
	slow := start("slow", "sh", "-c", `trap 'read x <"$0"; exit 0' TERM; echo ready; while :; do sleep 1 & wait; done`, fifo)
	wait.Until(t, "slow to trap SIGTERM", func() bool {
		out, _ := slow.Stdout()
		return strings.Contains(string(out), "ready")
	})

	session, ok := d.sessionRegistry.Get("s1")
	require.True(t, ok)
	cleaned := make(chan struct{})
	go func() { defer close(cleaned); d.doCleanupExact("s1", session, nil) }()

	wait.For(t, "quick to exit", quick.Done())
	assert.False(t, slow.IsDone(), "slow must still be stopping, or the order is not forced")
	assert.False(t, d.autoRestarter.IsRegistered(quick.ID), "quick exited with its auto-restart still registered")

	// Read-write: opening for write alone blocks when slow is already gone.
	release, err := os.OpenFile(fifo, os.O_RDWR, 0)
	require.NoError(t, err)
	defer release.Close()
	_, err = release.WriteString("go\n")
	require.NoError(t, err)
	wait.For(t, "the session cleanup", cleaned)
}
