package daemon

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// A temp cleaner deletes a running daemon's socket and PID file. The daemon must
// be reachable again, and say what happened.
func TestDaemonRestoresADeletedSocket(t *testing.T) {
	t.Parallel()
	path := filepath.Join(sockdir.Short(t), "d.sock")
	d := NewForTest(t, DaemonConfig{SocketPath: path})
	require.True(t, daemonclient.IsRunning(path), "premise")

	require.NoError(t, os.Remove(path))
	require.NoError(t, os.Remove(path+".pid"))
	require.False(t, daemonclient.IsRunning(path), "premise: a deleted socket does not answer")

	// The hub looks for its socket every 5 seconds.
	wait.Until(t, "the daemon to report its socket restored", func() bool {
		return len(startupEvents(d, "", "socket_restored")) > 0
	}, wait.Within(20*time.Second))
	assert.True(t, daemonclient.IsRunning(path), "the daemon is still unreachable")
	// Not daemonclient.DaemonPID: it answers 0 for a daemon inside this process.
	pid, err := os.ReadFile(path + ".pid")
	require.NoError(t, err)
	assert.Equal(t, strconv.Itoa(os.Getpid()), strings.TrimSpace(string(pid)))
	assert.Contains(t, startupEvents(d, "", "socket_restored")[0].Message, path)
}
