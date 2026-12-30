package daemon

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"runtime"
	"testing"
	"time"

	goprocess "github.com/standardbeagle/go-cli-server/process"
	"github.com/standardbeagle/go-cli-server/script"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// The tests here are about a process that outlives its kill, as one stuck in a
// system call does. go-cli-server's own tests cover that its stop ends with
// this error; a test has no such process, so survivesKill gives every stop
// that answer and leaves the process running.
func survivesKill(d *Daemon) {
	d.stopManaged = func(_ context.Context, proc *goprocess.ManagedProcess) error {
		return fmt.Errorf("process %s is %w", proc.ID, goprocess.ErrStillRunning)
	}
}

func startStayAlive(t *testing.T, d *Daemon, id, projectPath string) *goprocess.ManagedProcess {
	t.Helper()
	cmd, args := stayAliveExec()
	proc, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: id, ProjectPath: projectPath, Command: cmd, Args: args,
	})
	require.NoError(t, err)
	return proc
}

// survivesProjectStop is survivesKill for a stop of the whole project: the
// process id runs on, and the others are stopped.
func survivesProjectStop(d *Daemon, id string) {
	d.stopProjectProcesses = func(ctx context.Context, projectPath string) ([]string, error) {
		pm := d.hub.ProcessManager()
		var gone []string
		err := fmt.Errorf("process %s is %w", id, goprocess.ErrStillRunning)
		for _, proc := range procsForProject(pm.List(), projectPath) {
			if proc.ID == id {
				continue
			}
			if stopErr := pm.StopProcess(ctx, proc); stopErr != nil {
				err = errors.Join(err, stopErr)
				continue
			}
			pm.RemoveByPath(proc.ID, projectPath)
			gone = append(gone, proc.ID)
		}
		return gone, err
	}
}

func registered(t *testing.T, d *Daemon, projectPath string) []*goprocess.ManagedProcess {
	t.Helper()
	return procsForProject(d.hub.ProcessManager().List(), projectPath)
}

func TestProcStop_SaysThatTheProcessSurvivedItsKill(t *testing.T) {
	d, c, dir := newBootedDaemonWithClient(t)
	survivesKill(d)
	proc := startStayAlive(t, d, "stuck", normalizePath(dir))

	_, err := c.ProcStop(proc.ID, false)
	require.ErrorContains(t, err, "process stuck is still running after it was killed")
	assert.Equal(t, []*goprocess.ManagedProcess{proc}, registered(t, d, dir), "it runs, so it must stay listed")
}

func TestShimRunOneShot_KeepsAProcessThatSurvivesItsKill(t *testing.T) {
	d := shimTestDaemon(t)
	survivesKill(d)
	project := shimTestProject(t, "scripts {}\n")
	cmd, args := stayAliveExec()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan *protocol.ShimExecResponse, 1)
	go func() {
		done <- d.shimRunOneShot(ctx, &protocol.ShimExecRequest{ProjectPath: project, Command: cmd, Args: args}, stayAliveCmd(), "", nil, nil)
	}()
	wait.Until(t, "one-shot process running", func() bool {
		procs := registered(t, d, project)
		return len(procs) == 1 && procs[0].IsRunning()
	})
	cancel()

	select {
	case resp := <-done:
		assert.Contains(t, resp.Message, "still running after it was killed")
	case <-time.After(20 * time.Second):
		t.Fatal("shimRunOneShot did not return after context cancel")
	}
	assert.Len(t, registered(t, d, project), 1, "it runs, so it must stay listed")
}

func TestCrawlScript_KeepsAProcessThatSurvivesItsKill(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("requires sh:", err)
	}
	driver, e := testCrawlDriver(t)
	r := driver.run
	survivesKill(r.d)
	r.cfg.Scripts = map[string]*config.ScriptConfig{"seed": {Command: "sh", Args: []string{"-c", "sleep 30"}}}

	err := e.liveDriverEnv.RunScript(t.Context(), "seed", 100*time.Millisecond)
	require.ErrorContains(t, err, "still running after it was killed")
	assert.Len(t, registered(t, r.d, r.project), 1, "it runs, so it must stay listed")
}

// The recovery drops the failed process and starts it again. Beside one that
// still runs, that would be a second copy.
func TestEADDRINUSERecovery_StartsNoSecondCopy(t *testing.T) {
	d := NewForTest(t, DaemonConfig{
		SocketPath: shortSockPath(t), MaxClients: 4, WriteTimeout: 2 * time.Second,
		StartupMonitorTimeout: 20 * time.Second, // ends as soon as the line is seen
	})
	survivesKill(d)
	dir := normalizePath(shortTempDir(t))
	id := makeProcessID(dir, "binder")
	cmd, args := "/bin/sh", []string{"-c", fmt.Sprintf("echo 'Error: listen EADDRINUSE 127.0.0.1:1' >&2; sleep %d", stayAliveSeconds)}
	if runtime.GOOS == "windows" {
		cmd, args = "cmd.exe", []string{"/c", fmt.Sprintf("echo Error: listen EADDRINUSE 127.0.0.1:1 1>&2 & ping -n %d 127.0.0.1 >nul", stayAliveSeconds+1)}
	}

	proc, startupErr := d.startScriptWithRetry(context.Background(), id, dir, dir, cmd, args, nil, nil, false)
	require.Nil(t, proc)
	require.NotNil(t, startupErr)
	assert.Contains(t, startupErr.Message, "not started again")
	assert.False(t, startupErr.Retried)
	assert.EqualValues(t, 1, d.hub.ProcessManager().TotalStarted())
	assert.Len(t, registered(t, d, dir), 1, "it runs, so it must stay listed")
}

func TestStopAll_NamesWhatStillRuns(t *testing.T) {
	d, c, dir := newBootedDaemonWithClient(t)
	dir = normalizePath(dir)
	_, err := c.SessionRegister("sess-a", "", dir, "test", nil)
	require.NoError(t, err)
	startStayAlive(t, d, "web", dir)
	startStayAlive(t, d, "stuck", dir)
	survivesProjectStop(d, "stuck")

	resp, err := c.StopAll()
	require.NoError(t, err)
	assert.Equal(t, false, resp["success"])
	assert.EqualValues(t, 1, resp["processes_stopped"])
	assert.EqualValues(t, 1, resp["processes_failed"])
	assert.Contains(t, resp["message"], "still running: stuck")
}

// A session's end removed the records of a script it could not stop, and the
// script ran on without them.
func TestSessionEnd_KeepsTheRecordsOfWhatStillRuns(t *testing.T) {
	for _, last := range []bool{false, true} {
		t.Run(fmt.Sprintf("last session %v", last), func(t *testing.T) {
			d, c, dir := newBootedDaemonWithClient(t)
			dir = normalizePath(dir)
			sessions := []string{"leaving", "staying"}
			if last {
				sessions = sessions[:1]
			}
			for _, code := range sessions {
				_, err := c.SessionRegister(code, "", dir, "test", nil)
				require.NoError(t, err)
			}
			entry, err := d.scriptRegistry.Register("web", dir, &script.Config{Run: stayAliveCmd()})
			require.NoError(t, err)
			entry.AddSession("leaving")
			entry.SetOwner("leaving")
			d.scriptConfigs.Store(entry.ProcessID, &config.ScriptConfig{Run: stayAliveCmd()})
			survivesKill(d)
			survivesProjectStop(d, entry.ProcessID)
			startStayAlive(t, d, entry.ProcessID, dir)

			d.CleanupSessionResources("leaving")

			kept, ok := d.scriptRegistry.Get("web", dir)
			require.True(t, ok, "it runs, so it must stay listed")
			assert.Equal(t, script.StateStopped, kept.State(), "or the next start would count it as running")
			_, ok = d.scriptConfigs.Load(entry.ProcessID)
			assert.True(t, ok, "its config")
			assert.NotEmpty(t, startupEvents(d, entry.ProcessID, "stop_failed"), "the next session must be told")
		})
	}
}
