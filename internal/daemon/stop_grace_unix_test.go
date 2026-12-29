//go:build unix

package daemon

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	goprocess "github.com/standardbeagle/go-cli-server/process"
	"github.com/standardbeagle/go-cli-server/script"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/progresume"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// savingServer stands in for a dev server with unsaved work: on SIGTERM it takes
// a moment, writes $SAVED and exits. The moment is longer than the deadline the
// tests below give the caller, so a stop that is cut short loses the file.
const savingServer = `trap 'sleep 0.4; echo done > "$SAVED"; exit 0' TERM; echo ready > "$READY"; while :; do sleep 0.05; done`

func startSavingServer(t *testing.T, d *Daemon, id, projectPath string) (proc *goprocess.ManagedProcess, saved string) {
	t.Helper()
	dir := t.TempDir()
	saved, ready := filepath.Join(dir, "saved"), filepath.Join(dir, "ready")
	proc, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: id, ProjectPath: projectPath, WorkingDir: dir, Command: "sh", Args: []string{"-c", savingServer},
		Env: []string{"PATH=" + os.Getenv("PATH"), "SAVED=" + saved, "READY=" + ready},
	})
	require.NoError(t, err)
	wait.Until(t, "the dev server to be ready", func() bool { _, err := os.Stat(ready); return err == nil })
	return proc, saved
}

func TestEveryStopLetsADevServerSave(t *testing.T) {
	const grace = 30 * time.Second
	stops := map[string]func(ctx context.Context, d *Daemon, proc *goprocess.ManagedProcess){
		"stop": func(ctx context.Context, d *Daemon, proc *goprocess.ManagedProcess) {
			_, _ = d.stopProcess(ctx, proc.ID, proc.ProjectPath, stopGraceful)
		},
		"restart": func(ctx context.Context, d *Daemon, proc *goprocess.ManagedProcess) {
			_, _ = d.restartProcess(ctx, proc, "")
		},
		"changed config": func(ctx context.Context, d *Daemon, proc *goprocess.ManagedProcess) {
			_ = d.stopReconcileScript(ctx, "web", proc.ProjectPath, true)
		},
		"cancelled launch": func(_ context.Context, d *Daemon, proc *goprocess.ManagedProcess) {
			d.stopCancelledLaunch(proc, "web")
		},
		"stop all": func(ctx context.Context, d *Daemon, _ *goprocess.ManagedProcess) {
			d.StopAllResources(ctx)
		},
		"stop project": func(ctx context.Context, d *Daemon, proc *goprocess.ManagedProcess) {
			d.StopProjectResources(ctx, proc.ProjectPath)
		},
		"daemon end": func(_ context.Context, d *Daemon, _ *goprocess.ManagedProcess) {
			ctx, cancel := context.WithTimeout(context.Background(), grace)
			defer cancel()
			_ = d.Stop(ctx)
		},
	}
	for name, stop := range stops {
		t.Run(name, func(t *testing.T) {
			d := newBootedDaemonWithConfig(t, DaemonConfig{ProcessConfig: goprocess.ManagerConfig{GracefulTimeout: grace}})
			project := normalizePath(t.TempDir())
			proc, saved := startSavingServer(t, d, makeProcessID(project, "web"), project)
			// A caller that is in a hurry, or has gone, does not cost the program its grace.
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()
			stop(ctx, d, proc)
			require.True(t, proc.IsDone(), "the stop returned while the program still ran")
			_, err := os.Stat(saved)
			require.NoError(t, err, "the program was killed before it had saved")
		})
	}
}

// The end of a project's last session stops its scripts together. One after the
// other they shared a deadline, and those late in the row were killed unasked.
func TestSessionEndLetsEveryProgramSave(t *testing.T) {
	d := newBootedDaemonWithConfig(t, DaemonConfig{ProcessConfig: goprocess.ManagerConfig{GracefulTimeout: 30 * time.Second}})
	project := normalizePath(t.TempDir())
	require.NoError(t, d.sessionRegistry.Register(&Session{
		Code: "s1", ProjectPath: project, StartedAt: time.Now(), LastSeen: time.Now(), Status: SessionStatusActive,
	}))
	_, bare := startSavingServer(t, d, makeProcessID(project, "bare"), project)
	saved := []string{bare}
	names := []string{"api", "web"}
	for _, name := range names {
		entry, err := d.scriptRegistry.Register(name, project, &script.Config{Run: name})
		require.NoError(t, err)
		entry.SetOwner("s1")
		entry.AddSession("s1")
		_, file := startSavingServer(t, d, entry.ProcessID, project)
		saved = append(saved, file)
	}

	// Each stop waits for the other to begin: in a row, the first would never end.
	var begun sync.WaitGroup
	begun.Add(len(names))
	d.stopManaged = func(ctx context.Context, proc *goprocess.ManagedProcess) error {
		begun.Done()
		begun.Wait()
		return d.stopPolitely(ctx, proc)
	}
	done := make(chan struct{})
	go func() { defer close(done); d.CleanupSessionResources("s1") }()
	wait.For(t, "the session's end", done, wait.Within(30*time.Second))
	for _, file := range saved {
		assert.FileExists(t, file, "killed before it had saved")
	}
}

// A crawl's reset may have used up the time the daemon was given for its end.
func TestDaemonEndWithNoTimeLeftStillAsks(t *testing.T) {
	d := newBootedDaemonWithConfig(t, DaemonConfig{ProcessConfig: goprocess.ManagerConfig{GracefulTimeout: 30 * time.Second}})
	project := normalizePath(t.TempDir())
	_, saved := startSavingServer(t, d, makeProcessID(project, "web"), project)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_ = d.Stop(ctx)
	assert.FileExists(t, saved)
}

func TestForcedStopDoesNotWait(t *testing.T) {
	d := newBootedDaemonWithConfig(t, DaemonConfig{ProcessConfig: goprocess.ManagerConfig{GracefulTimeout: 30 * time.Second}})
	project := normalizePath(t.TempDir())
	proc, saved := startSavingServer(t, d, makeProcessID(project, "web"), project)
	_, err := d.stopProcess(context.Background(), proc.ID, project, stopForce)
	require.NoError(t, err)
	assert.NoFileExists(t, saved, "force means the kill alone")
}

// The deadlines around a stop used to be fixed at 5 and 10 seconds, so a longer
// graceful-timeout ended in a kill before it was over.
func TestStopContextOutlivesTheConfiguredGrace(t *testing.T) {
	for _, grace := range []time.Duration{0, 5 * time.Second, 45 * time.Second} {
		d := &Daemon{config: DaemonConfig{ProcessConfig: goprocess.ManagerConfig{GracefulTimeout: grace}}}
		gone, cancelCaller := context.WithCancel(context.Background())
		cancelCaller()
		ctx, cancel := d.stopContext(gone)
		require.NoError(t, ctx.Err())
		deadline, ok := ctx.Deadline()
		require.True(t, ok, "a stop is bounded")
		assert.Greater(t, time.Until(deadline), max(grace, config.DefaultGracefulTimeout)+5*time.Second)
		cancel()
	}
}

func TestHookOutOfTimeMaySave(t *testing.T) {
	dir := t.TempDir()
	saved := filepath.Join(dir, "saved")
	cfg := hookTestScriptConfig(map[string]string{"SAVED": saved, "READY": filepath.Join(dir, "ready")})
	err := runLifecycleHookWithTimeout(500*time.Millisecond, 30*time.Second, savingServer, "web", "stop", cfg, dir, 0)
	require.ErrorContains(t, err, "timeout")
	assert.FileExists(t, saved, "the hook was killed before it had saved")
}

func TestManagedProgramsDoNotGetTheResumeToken(t *testing.T) {
	t.Setenv(progresume.TokenEnv, "daemon-token")
	d := newBootedDaemonWithConfig(t, DaemonConfig{})
	env := d.launchEnviron(t.TempDir(), "p:web", []string{progresume.TokenEnv + "=client-token", "KEPT=yes"})
	assert.Contains(t, env, "KEPT=yes")
	for _, kv := range env {
		// Not assert.NotContains: a failure must not print an environment.
		if len(kv) > len(progresume.TokenEnv) && kv[:len(progresume.TokenEnv)+1] == progresume.TokenEnv+"=" {
			t.Fatal("a managed program's environment holds the terminal's resume token")
		}
	}
}
