package tools

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/hookrules"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// attachTestDaemon starts a daemon with one session registered for the test's
// working directory, and returns DaemonTools pointed at it plus the socket.
func attachTestDaemon(t *testing.T) (*DaemonTools, string) {
	t.Helper()
	// Auto-attach resolves the session from the process cwd; point it at an
	// empty project so no real .agnt.kdl is in play.
	// Best-effort removal rather than t.TempDir(): on Windows the daemon can
	// still hold a handle under the project when cleanup runs, and a failed
	// RemoveAll would fail a test that is not about temp files.
	project, err := os.MkdirTemp("", "agnt-attach")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(project) })
	t.Chdir(project)

	sock := shortDemoSock(t)
	daemon.NewForTest(t, daemon.DaemonConfig{
		SocketPath:   sock,
		MaxClients:   10,
		WriteTimeout: 5 * time.Second,
	})

	owner := daemonclient.NewClient(daemonclient.WithSocketPath(sock))
	require.NoError(t, owner.Connect())
	t.Cleanup(func() { _ = owner.Close() })
	_, err = owner.SessionRegister("attach-test", "-", project, "test", nil)
	require.NoError(t, err)

	// version "" skips the client/daemon version check (no auto-upgrade path).
	dt := NewDaemonTools(daemonclient.AutoStartConfig{SocketPath: sock}, "")
	t.Cleanup(func() { _ = dt.Close() })
	return dt, sock
}

// connectionIsBound reports whether the daemon resolves a project for this
// connection with no explicit scope — i.e. whether it carries a session
// binding. This is the lookup publish and PROC RUN rely on.
func connectionIsBound(c *daemonclient.Client) bool {
	_, err := c.ProcList(protocol.DirectoryFilter{})
	return err == nil
}

// After the client is reset the next connection is a new one on the daemon's
// side. The wrapper used to keep attachAttempted=true and its old session
// code, so it believed it was attached while the daemon had no binding.
func TestDaemonTools_ReattachesAfterClientReset(t *testing.T) {
	dt, _ := attachTestDaemon(t)

	require.NoError(t, dt.ensureConnected())
	require.Equal(t, "attach-test", dt.SessionCode())
	require.True(t, connectionIsBound(dt.client.Client()))

	dt.resetClient()
	assert.Empty(t, dt.SessionCode(), "a dropped connection must not leave the wrapper claiming an attachment")

	require.NoError(t, dt.ensureConnected())
	assert.Equal(t, "attach-test", dt.SessionCode())
	assert.True(t, connectionIsBound(dt.client.Client()),
		"the new connection must be bound to the session on the daemon's side")
}

// reattach is the ResilientClient OnReconnect hook: it receives the freshly
// established connection, which starts with no session binding.
func TestDaemonTools_ReattachBindsReconnectedConnection(t *testing.T) {
	dt, sock := attachTestDaemon(t)
	require.NoError(t, dt.ensureConnected())

	fresh := daemonclient.NewClient(daemonclient.WithSocketPath(sock))
	require.NoError(t, fresh.Connect())
	t.Cleanup(func() { _ = fresh.Close() })
	require.False(t, connectionIsBound(fresh), "precondition: a new connection is unbound")

	require.NoError(t, dt.reattach(fresh))
	assert.True(t, connectionIsBound(fresh))
	assert.Equal(t, "attach-test", dt.SessionCode())
}

// The channel session is created by this process, so a restarted daemon has no
// record of it: reconnecting must re-register it, or the heartbeat loop beats
// for a session that does not exist and digests stop being scoped to it.
func TestDaemonTools_ReattachReregistersChannelSession(t *testing.T) {
	dt, sock := attachTestDaemon(t)
	project, err := os.Getwd()
	require.NoError(t, err)

	// State RegisterChannelSession leaves behind, against a daemon that never
	// heard of the code (what a restarted daemon looks like).
	dt.sessionMu.Lock()
	dt.channelSessionCode = "mcp-restarted"
	dt.channelProjectPath = project
	dt.sessionMu.Unlock()

	fresh := daemonclient.NewClient(daemonclient.WithSocketPath(sock))
	require.NoError(t, fresh.Connect())
	t.Cleanup(func() { _ = fresh.Close() })
	require.Error(t, fresh.SessionHeartbeat("mcp-restarted"), "precondition: the daemon does not know the channel session")

	require.NoError(t, dt.reattach(fresh))
	assert.NoError(t, fresh.SessionHeartbeat("mcp-restarted"),
		"reconnect must recreate the channel-owned session so heartbeats land")
	assert.Equal(t, "mcp-restarted", dt.ChannelSessionCode())
}

// With no session left to attach to (daemon restarted, session ended), the
// stale code is dropped and the next tool call gets to try again.
func TestDaemonTools_ReattachDropsStaleSession(t *testing.T) {
	dt, sock := attachTestDaemon(t)
	require.NoError(t, dt.ensureConnected())

	// Move to a directory no session covers: from the wrapper's side this is
	// what a restarted daemon or an ended session looks like, without racing
	// the daemon's asynchronous session retirement.
	elsewhere, err := os.MkdirTemp("", "agnt-attach-none")
	require.NoError(t, err)
	t.Cleanup(func() { _ = os.RemoveAll(elsewhere) })
	t.Chdir(elsewhere)

	other := daemonclient.NewClient(daemonclient.WithSocketPath(sock))
	require.NoError(t, other.Connect())
	t.Cleanup(func() { _ = other.Close() })
	require.NoError(t, dt.reattach(other), "a failed re-attach must not fail the reconnect")
	assert.Empty(t, dt.SessionCode())
	dt.sessionMu.Lock()
	attempted := dt.attachAttempted
	dt.sessionMu.Unlock()
	assert.False(t, attempted, "the next tool call must retry the attach")
}

// A handler that passed ensureConnected just before the daemon stop/restart
// tool reset the client used to read dt.client without clientMu and could get
// nil, panicking on the call. The reset now leaves the closed client in place,
// so the request fails with an error instead.
func TestDaemonTools_HandlerAfterResetFailsWithoutPanic(t *testing.T) {
	dt, _ := attachTestDaemon(t)
	require.NoError(t, dt.ensureConnected())

	dt.resetClient()

	c := dt.currentClient()
	require.NotNil(t, c, "a reset must not leave a racing handler a nil client")
	_, err := c.ProcList(protocol.DirectoryFilter{Global: true})
	assert.Error(t, err, "a request on a reset client fails rather than reaching the daemon")

	// The next tool call still rebuilds a live client.
	require.NoError(t, dt.ensureConnected())
	assert.True(t, dt.currentClient().IsConnected())
}

// resetClient is what the daemon stop/restart tools do to the client.
func (dt *DaemonTools) resetClient() {
	dt.clientMu.Lock()
	defer dt.clientMu.Unlock()
	dt.resetClientLocked()
}

// resetClient racing handler calls: every call returns (result or error
// result), none panics, and the wrapper ends usable. This asserts behaviour;
// it cannot prove the data race is gone without -race, which needs cgo and is
// not available on every development host.
func TestDaemonTools_ResetConcurrentWithHandlers(t *testing.T) {
	dt, _ := attachTestDaemon(t)
	require.NoError(t, dt.ensureConnected())
	global := true

	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 20; i++ {
			dt.resetClient()
		}
	}()
	for i := 0; i < 20; i++ {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("handler panicked while the client was reset: %v", r)
				}
			}()
			if err := dt.ensureConnected(); err != nil {
				return // a reset landed mid-connect; the caller would retry
			}
			_, _, err := dt.handleProcList(ProcInput{Global: &global})
			assert.NoError(t, err, "tool errors travel in the result, never as a Go error")
		}()
	}
	<-done

	require.NoError(t, dt.ensureConnected())
	_, _, err := dt.handleProcList(ProcInput{Global: &global})
	require.NoError(t, err)
}

// A foreground run goes over a dedicated connection so its long wait never
// blocks the shared one. That connection was never attached, so the daemon
// derived no launch owner from it and the process's errors and crash never
// reached the session's incident inbox. The dedicated connection carries the
// same session binding as the shared one.
func TestDaemonTools_DedicatedClientCarriesTheSession(t *testing.T) {
	dt, _ := attachTestDaemon(t)
	require.NoError(t, dt.ensureConnected())
	require.Equal(t, "attach-test", dt.SessionCode())

	c, err := dt.dialDedicatedClient()
	require.NoError(t, err)
	t.Cleanup(func() { _ = c.Close() })
	assert.True(t, connectionIsBound(c), "the dedicated run connection must be bound to the caller's session")
	assert.Equal(t, "attach-test", dt.SessionCode(), "dialing must not change the wrapper's own binding")
}

// An unattached wrapper (global use) gets an unattached dedicated connection.
func TestDaemonTools_DedicatedClientUnboundWhenWrapperIs(t *testing.T) {
	dt, _ := attachTestDaemon(t)
	dt.SetNoAutoAttach(true)
	require.NoError(t, dt.ensureConnected())
	require.Empty(t, dt.SessionCode())

	c, err := dt.dialDedicatedClient()
	require.NoError(t, err)
	t.Cleanup(func() { _ = c.Close() })
	assert.False(t, connectionIsBound(c))
}

// Outside `agnt run` the MCP server works under its own session, never one it
// finds in the directory: attached to an `agnt run` session there, the scripts
// and mocks its agent started stopped when that session ended while the agent
// still used them (#15). A reconnect keeps the binding its own.
func TestDaemonTools_OwnSessionIsNeverAnotherOne(t *testing.T) {
	t.Setenv(hookrules.AgntRunEnv, "")
	t.Setenv("AGNT_SESSION_CODE", "")
	dt, _ := attachTestDaemon(t)

	h := dt.RegisterMCPSession(context.Background(), mustGetwd(t))
	require.NotNil(t, h)
	t.Cleanup(h.Close)
	own := dt.ChannelSessionCode()
	require.NotEmpty(t, own)
	assert.Equal(t, own, dt.SessionCode(), "bound to its own session, not attach-test")

	dt.resetClient()
	require.NoError(t, dt.ensureConnected())
	assert.Equal(t, own, dt.SessionCode(), "a new connection is its own session again, not an attach")
}

func mustGetwd(t *testing.T) string {
	t.Helper()
	wd, err := os.Getwd()
	require.NoError(t, err)
	return wd
}
