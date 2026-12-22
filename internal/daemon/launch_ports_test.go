package daemon

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/standardbeagle/go-cli-server/process"
	"github.com/stretchr/testify/require"
)

func TestLaunchPortPolicy(t *testing.T) {
	for _, tc := range []struct {
		name, policy, marker   string
		recovery, launch, kill bool
	}{
		{name: "foreign"},
		{name: "bind failure", recovery: true},
		{name: "own", marker: "same", launch: true, kill: true},
		{name: "other script", marker: "script"},
		{name: "other daemon", marker: "daemon"},
		{name: "approved", policy: "auto-kill", launch: true, kill: true},
		{name: "unapproved", policy: "auto-kill"},
		{name: "skip", policy: "skip", launch: true},
		{name: "fail", policy: "fail"},
		{name: "prompt", policy: "prompt"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.marker == "same" && runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
				t.Skip("cannot read process environment")
			}
			d := newReviewBatchDaemon(t)
			dir := normalizePath(t.TempDir())
			id := makeProcessID(dir, "dev")
			if tc.policy != "" {
				data := fmt.Sprintf("project {\n port-conflict %q\n}\n", tc.policy)
				require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(data), 0600))
				if tc.name != "unapproved" {
					allowTestProjects(t, dir)
				}
			}
			var marker string
			switch tc.marker {
			case "same":
				marker = d.launchMarker(id)
			case "script":
				marker = d.launchMarker(makeProcessID(dir, "other"))
			case "daemon":
				marker = newReviewBatchDaemon(t).launchMarker(id)
			}
			h := startPortHolder(t, marker)
			cmd, args := stayAliveExec()
			cfg := StartScriptConfig{ProcessID: id, ProjectPath: dir, WorkingDir: dir,
				Command: cmd, Args: args, ExpectedPorts: []int{h.port}}
			if tc.recovery {
				// The watch ends at the bind error. The child is this test
				// binary, which can need longer than the 150 ms default just
				// to start under -race on a loaded runner.
				d.config.StartupMonitorTimeout = 30 * time.Second
				cfg.ExpectedPorts = nil
				cfg.Command, cfg.Args = os.Args[0], []string{portHelperArg}
				cfg.Env = []string{fmt.Sprintf("AGNT_TEST_LISTEN_PORT=%d", h.port)}
			}
			result, err := d.StartScript(t.Context(), cfg)
			if tc.launch {
				require.NoError(t, err)
				require.NotNil(t, result)
			} else {
				require.Nil(t, result)
				var refusal *StartupError
				require.ErrorAs(t, err, &refusal)
				require.Equal(t, "port_held", refusal.ErrorType)
				require.Equal(t, h.port, refusal.Port)
				require.Contains(t, refusal.Message, fmt.Sprintf("pid %d", h.pid))
				require.Contains(t, refusal.Message, "cleanup_port")
				require.NotContains(t, refusal.Message, "private-argument")
				events := startupEvents(d, id, "port_held")
				require.Len(t, events, 1)
				require.Equal(t, refusal.Message, events[0].Message)
				_, err := d.ProcessManager().GetByPath(id, dir)
				require.Error(t, err)
				if tc.recovery {
					require.Len(t, startupEvents(d, id, "eaddrinuse_detected"), 1)
				}
			}
			if tc.kill {
				h.requireExited(t)
			} else {
				h.requireListening(t)
			}
			if tc.policy == "skip" {
				require.Len(t, startupEvents(d, id, "port_cleanup_declined"), 1)
			}
		})
	}
}

func TestLaunchPortPolicyMultiPort(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("cannot read process environment")
	}
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "dev")
	own := startPortHolder(t, d.launchMarker(id))
	foreign := startPortHolder(t, "")
	command, args := stayAliveExec()
	_, err := d.StartScript(t.Context(), StartScriptConfig{
		ProcessID: id, ProjectPath: dir, WorkingDir: dir, Command: command, Args: args,
		ExpectedPorts: []int{own.port, foreign.port},
	})
	var refusal *StartupError
	require.ErrorAs(t, err, &refusal)
	require.Equal(t, foreign.port, refusal.Port)
	own.requireListening(t)
	foreign.requireListening(t)
}

func TestLaunchPortPolicyAutoRestart(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "dev")
	command, args := failExec()
	dead, err := d.ProcessManager().StartCommand(t.Context(), process.ProcessConfig{
		ID: id, ProjectPath: dir, Command: command, Args: args,
	})
	require.NoError(t, err)
	<-dead.Done()
	h := startPortHolder(t, "")
	cfg := DefaultAutoRestartConfig()
	cfg.Enabled = true
	cfg.RestartDelay = 0
	cfg.MaxRestarts = 1
	d.autoRestarter.Register(id, cfg, command, args, nil, []int{h.port}, dir, dir)
	done := make(chan struct{})
	go func() {
		d.autoRestarter.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("restart monitor did not exit")
	}
	held := startupEvents(d, id, "port_held")
	failed := startupEvents(d, id, "restart_failed")
	require.Len(t, held, 1)
	require.Len(t, failed, 1)
	require.Contains(t, failed[0].Message, held[0].Message)
	h.requireListening(t)
}

func TestLaunchPortPolicyAutostart(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" {
		t.Skip("cannot read process environment")
	}
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "dev")
	h := startPortHolder(t, d.launchMarker(id))
	command, args := stayAliveExec()
	writeConfig(t, dir, fmt.Sprintf("scripts {\n dev {\n %s\n autostart true\n ports %d\n }\n}\n", kdlExec(command, args), h.port))
	result := d.RunAutostart(t.Context(), dir)
	require.Empty(t, result.PortConflicts)
	require.Empty(t, result.Errors)
	require.Contains(t, result.Scripts, "dev")
	h.requireExited(t)
}
