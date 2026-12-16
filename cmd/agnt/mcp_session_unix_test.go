//go:build unix

package main

import (
	"context"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/hookrules"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
	"github.com/standardbeagle/agnt/internal/tools"
	"github.com/stretchr/testify/require"
)

func listening(u string) bool {
	p, err := url.Parse(u)
	if err != nil {
		return false
	}
	c, err := net.DialTimeout("tcp", p.Host, time.Second)
	if err == nil {
		c.Close()
	}
	return err == nil
}

// mockURL reads the stripe mock's address over the hub, "" while there is none.
func mockURL(c *daemonclient.Client, dir string) string {
	r, err := c.Mocks("STATUS", protocol.DirectoryFilter{Directory: dir}, nil)
	if err != nil {
		return ""
	}
	list, _ := r["services"].([]interface{})
	for _, s := range list {
		if m, ok := s.(map[string]interface{}); ok && m["name"] == "stripe" {
			u, _ := m["url"].(string)
			return u
		}
	}
	return ""
}

// The MCP process's own sequence — register its session, then the autostart
// its initialized handler runs — leaves nothing listening once it exits.
// Before, a plain `agnt mcp` registered no session, so the mocks its
// autostart started outlived it until the daemon stopped.
func TestMCPSession_ItsAutostartStopsWithIt(t *testing.T) {
	dir := sockdir.Short(t)
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte("mocks {\n services {\n stripe\n}\n}"), 0o644))
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	require.NoError(t, config.SetProjectAllowed(dir, true))
	sock := filepath.Join(sockdir.Short(t), "d.sock")
	daemon.NewForTest(t, daemon.DaemonConfig{SocketPath: sock})

	dt := tools.NewDaemonTools(daemonclient.AutoStartConfig{SocketPath: sock, StartTimeout: 2 * time.Second,
		RetryInterval: 50 * time.Millisecond, MaxRetries: 20}, "test")
	t.Cleanup(func() { _ = dt.Close() })
	probe := daemonclient.NewClient(daemonclient.WithSocketPath(sock))
	require.NoError(t, probe.Connect())
	t.Cleanup(func() { probe.Close() })

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	noEnv := func(string) string { return "" }
	h := registerMCPSession(ctx, dt, nil, dir, noEnv)
	require.NotNil(t, h, "a plain agnt mcp (no channel, not under agnt run) registers its own session")
	_, err := dt.RunAutostart(dir)
	require.NoError(t, err)

	var u string
	require.Eventually(t, func() bool { u = mockURL(probe, dir); return u != "" }, 10*time.Second, 20*time.Millisecond)
	require.True(t, listening(u))

	h.Close()
	require.Eventually(t, func() bool { return !listening(u) }, 10*time.Second, 20*time.Millisecond,
		"the mock is still listening after the MCP process's session left")
}

// Under `agnt run` the wrapper owns the session; the MCP server adds none.
func TestMCPOwnsSession(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	on := true
	channel := &config.ChannelConfig{Enabled: &on}
	require.True(t, tools.MCPOwnsSession(nil, env(nil)))
	require.False(t, tools.MCPOwnsSession(nil, env(map[string]string{hookrules.AgntRunEnv: "1"})))
	require.False(t, tools.MCPOwnsSession(nil, env(map[string]string{"AGNT_SESSION_CODE": "claude-1a2b3c4d"})))
	require.True(t, tools.MCPOwnsSession(channel, env(map[string]string{hookrules.AgntRunEnv: "1"})), "channel mode keeps its session")
}
