package daemon

import (
	"runtime"
	"testing"

	"github.com/standardbeagle/agnt/internal/protocol"
)

// TestRun_ReusedProcessHonoursForegroundMode: RUN of an id that is already
// running reused it and replied at once, before reaching the foreground wait,
// so a caller sequencing work behind a build ("start it in the background,
// then wait on it in foreground mode") went on before the build finished. A
// reused process is awaited like a fresh one.
func TestRun_ReusedProcessHonoursForegroundMode(t *testing.T) {
	// No t.Parallel(): starts real processes.
	_, client, tmpDir := newHubProcTestDaemon(t)
	// The line is shell syntax, so it is spelled per shell: cmd.exe does not
	// split commands on `;` and has no `sleep` builtin, so the sh form ran as
	// one malformed command there and exited 1 at once. `ping -n 2` waits
	// about a second without needing a console (unlike `timeout`).
	line := "sleep 0.5; echo built; exit 3"
	if runtime.GOOS == "windows" {
		line = "ping -n 2 127.0.0.1 >nul & echo built & exit 3"
	}
	command, args := shellExec(line)

	if _, err := client.Run(protocol.RunConfig{ID: "build", Path: tmpDir, Raw: true, Command: command, Args: args}); err != nil {
		t.Fatalf("background RUN: %v", err)
	}
	result, err := client.Run(protocol.RunConfig{
		ID: "build", Path: tmpDir, Raw: true, Command: command, Args: args, Mode: "foreground-raw",
	})
	if err != nil {
		t.Fatalf("foreground RUN of the running id: %v", err)
	}
	if reused, _ := result["reused"].(bool); !reused {
		t.Fatalf("second RUN started a new process instead of reusing the live one: %v", result)
	}
	if code := resultInt(t, result, "exit_code"); code != 3 {
		t.Errorf("exit_code = %d, want 3", code)
	}
	if state := result["state"]; state == "running" || state == "starting" {
		t.Errorf("state = %v: the foreground RUN returned before the reused process exited", state)
	}
}
