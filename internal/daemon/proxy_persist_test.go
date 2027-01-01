//go:build unix

package daemon

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/pathutil"
	"github.com/standardbeagle/agnt/internal/protocol"
)

// persistWorld is one project, its app, and the state file every daemon in the
// test shares, as the daemons of one host do across a restart.
type persistWorld struct {
	project   string
	statePath string
	app       *httptest.Server
}

func newPersistWorld(t *testing.T) persistWorld {
	t.Helper()
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "app-A")
	}))
	t.Cleanup(app.Close)
	return persistWorld{
		project:   pathutil.NormalizeProjectPath(t.TempDir()),
		statePath: filepath.Join(shortTempDir(t), "state.json"),
		app:       app,
	}
}

// daemon starts a daemon on its own socket over the shared state file and, as
// Start does, restores what the file holds.
func (w persistWorld) daemon(t *testing.T, grace time.Duration) (*Daemon, *daemonclient.Client) {
	t.Helper()
	sock := shortSockPath(t)
	d := NewForTest(t, DaemonConfig{
		SocketPath:             sock,
		MaxClients:             10,
		WriteTimeout:           5 * time.Second,
		EnableStatePersistence: true,
		StatePath:              w.statePath,
		RestoreClaimGrace:      grace,
	})
	d.restoreDone = make(chan struct{})
	d.restoreProxies()
	c := daemonclient.NewClient(daemonclient.WithSocketPath(sock))
	require.NoError(t, c.Connect())
	t.Cleanup(func() { _ = c.Close() })
	return d, c
}

func (w persistWorld) start(t *testing.T, c *daemonclient.Client, id string) string {
	t.Helper()
	res, err := c.ProxyStartWithConfig(id, w.app.URL, -1, 100, daemonclient.ProxyStartConfig{Path: w.project})
	require.NoError(t, err)
	addr, _ := res["listen_addr"].(string)
	require.NotEmpty(t, addr)
	return addr
}

func reaches(addr string) bool {
	resp, err := (&http.Client{Timeout: 2 * time.Second}).Get("http://" + addr + "/")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode == 200 && strings.HasPrefix(string(b), "app-A")
}

func stopDaemon(t *testing.T, d *Daemon) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	require.NoError(t, d.Stop(ctx))
}

// A graceful stop (`agnt daemon restart`, `agnt upgrade`, the installer) used
// to leave the proxy out of the next daemon: the next one restores it on the
// address its client holds.
func TestProxySurvivesAGracefulRestart(t *testing.T) {
	w := newPersistWorld(t)
	d1, c1 := w.daemon(t, time.Minute)
	addr := w.start(t, c1, "web")
	require.True(t, reaches(addr))
	stopDaemon(t, d1)
	require.False(t, reaches(addr), "the proxy stops with its daemon")

	d2, c2 := w.daemon(t, time.Minute)
	p, err := d2.proxym.Get("web")
	require.NoError(t, err, "the next daemon restores the proxy")
	require.Equal(t, addr, p.ListenAddr, "on the address its client holds")
	require.True(t, reaches(addr))

	st, err := c2.ProxyStatus("web")
	require.NoError(t, err)
	require.Equal(t, "running", st["status"])
	require.Equal(t, true, st["running"], "PROXY STATUS says running in the field the MCP tool reads (#14)")
}

// A crash gets no chance to write anything: the start itself must already be
// on disk.
func TestProxyIsOnDiskWhenItsStartReturns(t *testing.T) {
	w := newPersistWorld(t)
	_, c := w.daemon(t, time.Minute)
	w.start(t, c, "web")

	raw, err := os.ReadFile(w.statePath)
	require.NoError(t, err)
	var st PersistentState
	require.NoError(t, json.Unmarshal(raw, &st))
	require.Len(t, st.Proxies, 1)
	require.Equal(t, "web", st.Proxies[0].ID)
}

// A stop on purpose forgets the proxy: the next daemon does not bring it back.
func TestStoppedProxyIsNotRestored(t *testing.T) {
	w := newPersistWorld(t)
	d1, c1 := w.daemon(t, time.Minute)
	w.start(t, c1, "web")
	require.NoError(t, c1.ProxyStop("web"))
	stopDaemon(t, d1)

	d2, _ := w.daemon(t, time.Minute)
	_, err := d2.proxym.Get("web")
	require.Error(t, err)
}

// A restored proxy whose clients all left while the daemon was down is
// stopped once the grace runs out; one whose project has a session again is
// kept.
func TestRestoredProxyIsReapedOnlyWhenUnclaimed(t *testing.T) {
	t.Parallel()
	t.Run("unclaimed", func(t *testing.T) {
		w := newPersistWorld(t)
		d1, c1 := w.daemon(t, time.Minute)
		addr := w.start(t, c1, "web")
		stopDaemon(t, d1)

		d2, _ := w.daemon(t, 100*time.Millisecond)
		require.Eventually(t, func() bool {
			_, err := d2.proxym.Get("web")
			return err != nil
		}, 10*time.Second, 20*time.Millisecond, "an unclaimed restored proxy is reaped")
		require.False(t, reaches(addr))
		_, kept := d2.stateMgr.GetProxy("web")
		require.False(t, kept, "and forgotten, so a third daemon does not restore it")
	})

	t.Run("claimed", func(t *testing.T) {
		w := newPersistWorld(t)
		d1, c1 := w.daemon(t, time.Minute)
		addr := w.start(t, c1, "web")
		stopDaemon(t, d1)

		d2, c2 := w.daemon(t, 300*time.Millisecond)
		code, err := c2.SessionGenerateCode("mcp")
		require.NoError(t, err)
		_, err = c2.SessionRegisterWithPGID(code, "-", w.project, "mcp", nil, 0)
		require.NoError(t, err)

		time.Sleep(time.Second) // past the grace
		_, err = d2.proxym.Get("web")
		require.NoError(t, err, "a session of the project claims the proxy")
		require.True(t, reaches(addr))
	})
}

// A proxy is the project's: when one client stops it, the project's other
// sessions are told, and the stopping one is not.
func TestProxyStopTellsTheProjectsOtherSessions(t *testing.T) {
	w := newPersistWorld(t)
	d, c1 := w.daemon(t, time.Minute)
	c2 := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, c2.Connect())
	t.Cleanup(func() { _ = c2.Close() })

	codes := map[*daemonclient.Client]string{}
	for _, c := range []*daemonclient.Client{c1, c2} {
		code, err := c.SessionGenerateCode("mcp")
		require.NoError(t, err)
		_, err = c.SessionRegisterWithPGID(code, "-", w.project, "mcp", nil, 0)
		require.NoError(t, err)
		codes[c] = code
	}

	w.start(t, c1, "web")
	require.NoError(t, c1.ProxyStop("web"))

	told := func(code string) bool {
		entries, _ := d.incidentBus.QuerySession(code, incident.QueryFilter{})
		for _, e := range entries {
			if e.Sample != nil && e.Sample.Category == "proxy_stopped" && strings.Contains(e.Sample.Summary, "web") {
				return true
			}
		}
		return false
	}
	require.Eventually(t, func() bool { return told(codes[c2]) }, 10*time.Second, 20*time.Millisecond,
		"the other session of the project is told")
	require.False(t, told(codes[c1]), "the session that stopped it is not")
}

func TestStatePathForSocket(t *testing.T) {
	require.Equal(t, DefaultStatePath(), StatePathForSocket(""))
	require.Equal(t, DefaultStatePath(), StatePathForSocket(protocol.PlatformSocketPath()))
	require.Equal(t, "/tmp/w/d.sock.state.json", StatePathForSocket("/tmp/w/d.sock"))
}

// AGNT_SOCKET makes its socket protocol.DefaultSocketPath. That daemon is still
// isolated: with the host daemon's files it read the host daemon's proxy ports
// on start and killed the host daemon holding them.
func TestAgntSocketDaemonKeepsItsOwnFiles(t *testing.T) {
	const sock = "/tmp/w/d.sock"
	t.Setenv("AGNT_SOCKET", sock)
	require.Equal(t, sock, protocol.DefaultSocketPath(), "premise")
	require.Equal(t, "/tmp/w/d.sock.state.json", StatePathForSocket(sock))
	require.Equal(t, "/tmp/w/d.sock.pids.json", PIDTrackerPath(sock))
	require.Equal(t, DefaultStatePath(), StatePathForSocket(protocol.PlatformSocketPath()))
	require.Empty(t, PIDTrackerPath(protocol.PlatformSocketPath()))

	const pipe = `\\.\pipe\agnt-w`
	require.Equal(t, filepath.Dir(DefaultStatePath()), filepath.Dir(StatePathForSocket(pipe)))
	require.Equal(t, filepath.Dir(DefaultStatePath()), filepath.Dir(PIDTrackerPath(pipe)))
	require.NotEqual(t, StatePathForSocket(pipe), PIDTrackerPath(pipe))
}
