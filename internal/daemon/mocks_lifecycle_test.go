package daemon

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A project whose directory is deleted (a worktree removed) has no session
// left to end, or one that never will: its mocks and outbox must not keep
// their ports.
func TestMocks_DeletedProjectStopsThem(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(filepath.Join(t.TempDir(), "worktree"))
	require.NoError(t, os.Mkdir(dir, 0o755))
	require.True(t, d.applyMocks(dir, outboxConfig(t, mocksKDL)))
	d.applyOutbox(dir, outboxConfig(t, "outbox {\n}"))
	stripe := d.mocksFor(dir).Server("stripe").URL()
	require.NotNil(t, d.outboxFor(dir))

	require.NoError(t, os.RemoveAll(dir))
	require.Eventually(t, func() bool { return d.mocksFor(dir) == nil && d.outboxFor(dir) == nil }, 10*time.Second, 20*time.Millisecond,
		"the mocks and outbox of a deleted project are stopped")
	assert.False(t, dialable(stripe), "and the port is closed")
	var said string
	for _, e := range d.startupErrorStore.Query(StartupLogFilter{}) {
		said += e.EventType + ": " + e.Message + "\n"
	}
	assert.Contains(t, said, "mocks_stopped")
}

// `agnt allow` while a session or MCP server is open: the next mocks call
// starts what the approved block declares, instead of saying the project has
// none until a new session.
func TestMocks_ApprovedWhileOpenIsPickedUp(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := normalizePath(t.TempDir())
	d := newReviewBatchDaemon(t)
	c := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, c.Connect())
	defer c.Close()
	scope := protocol.DirectoryFilter{Directory: dir}
	// No session: `agnt mcp` without channel mode has none.

	require.NoError(t, os.WriteFile(filepath.Join(dir, config.AgntConfigFileName), []byte(mocksKDL+"\noutbox {\n}\n"), 0o644))
	r, err := c.Mocks("STATUS", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, false, r["active"], "not approved yet")
	assert.Contains(t, r["hint"], "agnt allow", "and the hint says what to do")
	assert.Contains(t, r["hint"], "no new session", "without sending the user to a new session")

	require.NoError(t, config.SetProjectAllowed(dir, true))
	r, err = c.Mocks("STATUS", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, true, r["active"], "the approved block is picked up by the open session")
	assert.Len(t, r["services"], 2)
	assert.NotNil(t, d.outboxFor(dir), "the outbox block too")
}
