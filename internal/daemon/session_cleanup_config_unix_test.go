//go:build unix

package daemon

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// The session's end cleared the project's automation quota, then stopped its
// processes, and only then cancelled its autostart. An autostart that applied
// the config in between left the quota in force with no session.
func TestSessionEnd_RetiresConfigAppliedWhileStopping(t *testing.T) {
	// No t.Parallel(): starts real processes.
	d := newReviewBatchDaemon(t)
	dir := normalizePath(shortTempDir(t))
	session := &Session{Code: "s1", ProjectPath: dir, Command: "test", Status: SessionStatusActive}
	require.NoError(t, d.sessionRegistry.Register(session))

	// slow reports the stop signal, and ends when the test writes to the fifo.
	stopping, fifo := filepath.Join(dir, "stopping"), filepath.Join(dir, "release")
	require.NoError(t, syscall.Mkfifo(fifo, 0o600))
	started, err := d.StartScript(context.Background(), StartScriptConfig{
		ProcessID: makeProcessID(dir, "slow"), ProjectPath: dir, WorkingDir: dir, Command: "sh",
		Args: []string{"-c", `trap 'touch "$0"; read x <"$1"; exit 0' TERM; echo ready; while :; do sleep 1 & wait; done`, stopping, fifo},
	})
	require.NoError(t, err)
	wait.Until(t, "slow to trap SIGTERM", func() bool {
		out, _ := started.Process.Stdout()
		return strings.Contains(string(out), "ready")
	})

	cleaned := make(chan struct{})
	go func() { defer close(cleaned); d.doCleanupExact("s1", session, nil) }()
	wait.Until(t, "the cleanup to be stopping processes", func() bool {
		_, statErr := os.Stat(stopping)
		return statErr == nil
	})
	d.applyProjectRuntimeConfig(dir, outboxConfig(t, "automation {\n    max-sessions 77\n}"))

	// Read-write: opening for write alone blocks when slow is already gone.
	release, err := os.OpenFile(fifo, os.O_RDWR, 0)
	require.NoError(t, err)
	defer release.Close()
	_, err = release.WriteString("go\n")
	require.NoError(t, err)
	wait.For(t, "the session cleanup", cleaned)
	assert.NotEqual(t, 77, d.sessionm.ProjectMaxSessions(dir), "the quota outlived the project's last session")
}
