//go:build windows

package daemon

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/stretchr/testify/require"
)

// A lifecycle hook that times out must take its children with it, not only
// the shell (the default CommandContext cancel kills just the direct child).
func TestHookTimeout_KillsChildProcessesWindows(t *testing.T) {
	// No t.Parallel(): starts real processes.
	pidFile := filepath.Join(t.TempDir(), "child.pid")
	script := `$p = Start-Process -FilePath ping.exe -ArgumentList '-n','120','127.0.0.1' -WindowStyle Hidden -PassThru; ` +
		`[IO.File]::WriteAllText(` + psSingleQuote(pidFile) + `, [string]$p.Id); Start-Sleep -Seconds 120`

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script)
	configureHookProcessGroup(c, 0)
	require.NoError(t, c.Start())

	var childPID int
	wait.Until(t, "hook child PID", func() bool {
		if data, err := os.ReadFile(pidFile); err == nil && len(strings.TrimSpace(string(data))) > 0 {
			childPID, err = strconv.Atoi(strings.TrimSpace(string(data)))
			require.NoError(t, err)
			return true
		}
		return false
	}, wait.Within(30*time.Second))
	require.NotZero(t, childPID, "hook never reported its child PID")
	child, ok := platform.IdentifyProcess(childPID)
	require.True(t, ok, "cannot identify hook child %d", childPID)
	t.Cleanup(func() { _ = platform.KillProcess(child, 0) })

	cancel() // what the hook timeout does
	_ = c.Wait()

	wait.Until(t, "hook child exit", func() bool {
		birth, alive := platform.ProcessBirthID(child.PID)
		return !alive || birth != child.Birth
	}, wait.Within(2*time.Second))
}
