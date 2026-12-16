//go:build unix

package daemon

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/require"
)

// An `agnt mcp` with no channel block registers a session of its own (overlay
// "-", command "mcp") so the mocks its autostart starts are retired with it.
// These tests drive that session over the hub the way the MCP process does.

func mcpMocksProject(t *testing.T) (*Daemon, string) {
	t.Helper()
	dir := shortTempDir(t)
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(mocksKDL), 0o644))
	allowTestProjects(t, dir)
	d := NewForTest(t, DaemonConfig{
		SocketPath:         filepath.Join(shortTempDir(t), "d.sock"),
		CleanupGracePeriod: 100 * time.Millisecond,
	})
	return d, normalizePath(dir)
}

func mcpClient(t *testing.T, d *Daemon) *daemonclient.Client {
	t.Helper()
	c := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, c.Connect())
	t.Cleanup(func() { c.Close() })
	return c
}

// registerMCP registers an MCP-style session owned by ownerPID.
func registerMCP(t *testing.T, c *daemonclient.Client, code, dir string, ownerPID int) {
	t.Helper()
	_, err := c.Conn().Request(protocol.VerbSession, protocol.SubVerbRegister, code).
		WithJSON(protocol.SessionRegisterConfig{OverlayPath: "-", ProjectPath: dir, Command: "mcp", OwnerPID: ownerPID}).JSON()
	require.NoError(t, err)
}

// stripeURL waits for the session's autostart to start the mocks.
func stripeURL(t *testing.T, d *Daemon, dir string) string {
	t.Helper()
	var u string
	require.Eventually(t, func() bool {
		if m := d.mocksFor(dir); m != nil && m.Server("stripe") != nil {
			u = m.Server("stripe").URL()
		}
		return u != ""
	}, 10*time.Second, 20*time.Millisecond, "the session's autostart never started the mocks")
	require.True(t, dialable(u))
	return u
}

func requireStopsListening(t *testing.T, u string) {
	t.Helper()
	require.Eventually(t, func() bool { return !dialable(u) }, 10*time.Second, 20*time.Millisecond,
		"the mock is still listening after the MCP session left")
}

func TestMCPSession_UnregisterStopsItsMocks(t *testing.T) {
	d, dir := mcpMocksProject(t)
	c := mcpClient(t, d)
	registerMCP(t, c, "mcp-unreg", dir, os.Getpid())
	u := stripeURL(t, d, dir)

	require.NoError(t, c.SessionUnregister("mcp-unreg"))
	requireStopsListening(t, u)
}

// A killed MCP process never unregisters: its connection drops and its owner
// pid is gone, which is what the deferred cleanup acts on.
func TestMCPSession_KilledProcessStopsItsMocks(t *testing.T) {
	d, dir := mcpMocksProject(t)
	c := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, c.Connect())
	registerMCP(t, c, "mcp-killed", dir, exitedOwnerPID(t))
	u := stripeURL(t, d, dir)

	c.Close() // the connection drops with the process
	requireStopsListening(t, u)
}

// Two MCP servers in one project: the mocks stay until the last one leaves.
func TestMCPSession_SecondSessionKeepsMocks(t *testing.T) {
	d, dir := mcpMocksProject(t)
	a, b := mcpClient(t, d), mcpClient(t, d)
	registerMCP(t, a, "mcp-a", dir, os.Getpid())
	u := stripeURL(t, d, dir)
	registerMCP(t, b, "mcp-b", dir, os.Getpid())

	require.NoError(t, a.SessionUnregister("mcp-a"))
	// Give a wrong teardown time to happen before judging that it did not.
	time.Sleep(300 * time.Millisecond)
	require.True(t, dialable(u), "the first session's exit stopped mocks the second still uses")

	require.NoError(t, b.SessionUnregister("mcp-b"))
	requireStopsListening(t, u)
}
