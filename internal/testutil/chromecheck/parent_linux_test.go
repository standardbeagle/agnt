package chromecheck

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestChromeDiesWithAKilledTestBinary(t *testing.T) {
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "pid")
	chrome := fakeChrome(t, dir, "echo $$ >'"+pidFile+".tmp' && mv '"+pidFile+".tmp' '"+pidFile+"'\nexec sleep 60")

	cmd := childCommand(chrome, "TMPDIR="+dir) // a killed child leaves its profile
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Process.Kill() })
	require.Eventually(t, func() bool { _, err := os.Stat(pidFile); return err == nil }, 30*time.Second, 10*time.Millisecond)
	raw, err := os.ReadFile(pidFile)
	require.NoError(t, err)
	pid, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	require.NoError(t, err)
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })

	require.NoError(t, cmd.Process.Kill())
	var exit *exec.ExitError
	require.ErrorAs(t, cmd.Wait(), &exit)
	require.Eventually(t, func() bool { return !running(pid) }, 30*time.Second, 10*time.Millisecond, "Chrome outlived the test binary")
}

// running is false for a zombie too: who reaps an orphan is up to the host.
func running(pid int) bool {
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	return err == nil && !strings.Contains(string(stat), ") Z ")
}
