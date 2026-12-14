package daemon

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/stretchr/testify/require"
)

func allowTestProjects(t *testing.T, dirs ...string) {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	for _, dir := range dirs {
		require.NoError(t, config.SetProjectAllowed(dir, true))
	}
}

func writeConfig(t *testing.T, dir, content string) {
	t.Helper()
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(content), 0o644))
	allowTestProjects(t, dir)
}

func TestAutostartRequiresApproval(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX shell fixture")
	}
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	// A long project path, like a macOS runner's /var/folders/… temp dir, makes
	// the warning longer than an incident Summary (200 bytes), so the inbox
	// holds a truncated summary and the full text in the session's blob store.
	dir := filepath.Join(t.TempDir(), strings.Repeat("a-deep-project-path/", 6))
	require.NoError(t, os.MkdirAll(dir, 0o755))
	path := filepath.Join(dir, ".agnt.kdl")
	const body = `scripts {
 svc {
  run "touch launched; sleep 15"
  autostart true
  hooks {
   on-start "touch hooked"
  }
 }
}`
	require.NoError(t, os.WriteFile(path, []byte(body), 0600))
	d := NewForTest(t, DaemonConfig{})
	registerSession(t, d, "owner", dir)
	d.addIncidentSession("owner")
	ctx := withAutostartOwner(t.Context(), "owner")
	result := d.RunAutostartNonInteractive(ctx, dir)
	require.Empty(t, result.Scripts)
	require.Empty(t, d.scriptRegistry.List(dir))
	checkWarning := func(reason string) {
		t.Helper()
		for _, e := range d.startupErrorStore.Query(StartupLogFilter{}) {
			if e.Level == "warning" && e.EventType == "config_untrusted" && strings.Contains(e.Message, reason) {
				require.Contains(t, e.Message, "agnt allow '"+dir+"'")
				if len(e.Message) <= 200 {
					t.Fatalf("premise broken: warning is %d bytes, want it past the 200-byte Summary cap", len(e.Message))
				}
				// The owner's inbox gets this warning: the Summary is the
				// message's head (it starts with the reason, so "new" and
				// "changed" never match each other's entry).
				require.Eventually(t, func() bool {
					entries, _ := d.incidentBus.QuerySession("owner", incident.QueryFilter{})
					for _, entry := range entries {
						if entry.Sample != nil && entry.Sample.Category == "config_untrusted" &&
							entry.Sample.Summary != "" && strings.HasPrefix(e.Message, entry.Sample.Summary) {
							return true
						}
					}
					return false
				}, time.Second, 10*time.Millisecond)
				return
			}
		}
		t.Fatal("missing startup warning for", reason)
	}
	checkWarning("new")
	_, _, _, err := d.scriptFromProjectConfig(ctx, dir, "svc", nil)
	require.ErrorIs(t, err, config.ErrConfigNew)
	require.NoError(t, config.SetProjectAllowed(dir, true))
	require.NoError(t, os.WriteFile(path, []byte(body+"\n"), 0600))
	_, err = d.ReconcileProjectConfig(ctx, dir)
	require.ErrorIs(t, err, config.ErrConfigChanged)
	checkWarning("changed")
	d.runLifecycleHook("touch hooked", "svc", "stop", &config.ScriptConfig{}, dir, 0)
	require.NoFileExists(t, filepath.Join(dir, "launched"))
	require.NoFileExists(t, filepath.Join(dir, "hooked"))
	require.NoError(t, config.SetProjectAllowed(dir, true))
	require.Contains(t, d.RunAutostartAsync(ctx, dir, nil).Scripts, "svc")
	require.Eventually(t, func() bool {
		_, scriptErr := os.Stat(filepath.Join(dir, "launched"))
		_, hookErr := os.Stat(filepath.Join(dir, "hooked"))
		return scriptErr == nil && hookErr == nil
	}, 3*time.Second, 10*time.Millisecond)
}

// Proxies restored from state or created on URL detection come from .agnt.kdl
// too; a declared proxy can bind wider or start a named tunnel.
func TestConfiguredProxiesRequireApproval(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	d := NewForTest(t, DaemonConfig{EnableStatePersistence: true, StatePath: filepath.Join(t.TempDir(), "state.json")})
	body := "proxies {\n web {\n url \"http://127.0.0.1:5174\"\n }\n api {\n script \"dev\"\n }\n}\n"
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(body), 0600))
	start := func() {
		d.stateMgr.AddProxy(PersistentProxyConfig{ID: makeProcessID(dir, "web"), Path: dir, TargetURL: "http://127.0.0.1:5173", ConfigName: "web"})
		d.restoreProxies()
		d.handleURLDetected(ProxyEvent{Type: URLDetected, ScriptID: makeProcessID(dir, "dev"), URL: "http://localhost:3011", Path: dir})
	}
	start()
	require.Equal(t, int64(0), d.proxym.ActiveCount())
	untrusted := 0
	for _, e := range d.startupErrorStore.Query(StartupLogFilter{}) {
		if e.EventType == "config_untrusted" {
			untrusted++
		}
	}
	require.Equal(t, 1, untrusted, "one deduped warning for both refusals")
	require.NoError(t, config.SetProjectAllowed(dir, true))
	start()
	require.Equal(t, int64(2), d.proxym.ActiveCount())
}
