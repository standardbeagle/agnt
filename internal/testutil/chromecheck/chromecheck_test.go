//go:build !windows

package chromecheck

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

const childEnv = "CHROMECHECK_CHILD_CHROME"

// TestRequireChild is the test binary of TestRequireFailsAtTheFirstStart.
func TestRequireChild(t *testing.T) {
	chrome := os.Getenv(childEnv)
	if chrome == "" {
		t.Skip("runs only as the child of TestRequireFailsAtTheFirstStart")
	}
	Require(chromedp.ExecPath(chrome))
	t.Log("REACHED THE TESTS")
}

func childCommand(chrome string, env ...string) *exec.Cmd {
	cmd := exec.Command(os.Args[0], "-test.run=^TestRequireChild$", "-test.v")
	cmd.Env = append(append(os.Environ(), "SKIP_BROWSER_TESTS=", startedEnv+"=", childEnv+"="+chrome), env...)
	return cmd
}

func runChild(t *testing.T, chrome string, env ...string) (string, error) {
	t.Helper()
	out, err := childCommand(chrome, env...).CombinedOutput()
	return string(out), err
}

func fakeChrome(t *testing.T, dir, script string) string {
	t.Helper()
	chrome := filepath.Join(dir, "chrome")
	require.NoError(t, os.WriteFile(chrome, []byte("#!/bin/sh\n"+script+"\n"), 0o755))
	return chrome
}

func TestRequireFailsAtTheFirstStart(t *testing.T) {
	dir := t.TempDir()
	starts := filepath.Join(dir, "starts")
	// the pause lets chromedp read the message before it closes the pipe of a Chrome that ended
	chrome := fakeChrome(t, dir, "echo x >>'"+starts+"'\necho 'No usable sandbox!' >&2\nsleep 0.5\nkill -TERM $$")

	out, err := runChild(t, chrome)
	require.Error(t, err)
	require.Contains(t, out, "FAIL: Chrome does not start here")
	require.Contains(t, out, "signal: terminated")
	require.Contains(t, out, "No usable sandbox!")
	require.Contains(t, out, NoSandboxEnv+"=1")
	require.NotContains(t, out, "REACHED THE TESTS")
	got, err := os.ReadFile(starts)
	require.NoError(t, err)
	require.Equal(t, "x\n", string(got), "Chrome was started more than once")

	out, err = runChild(t, chrome, "SKIP_BROWSER_TESTS=1")
	require.NoError(t, err)
	require.Contains(t, out, "REACHED THE TESTS")

	out, err = runChild(t, chrome, startedEnv+"=1")
	require.NoError(t, err)
	require.Contains(t, out, "REACHED THE TESTS", "a test binary started by a test checked Chrome again")
}

func TestAChromeThatShowsNoPageIsAFailedStart(t *testing.T) {
	silent, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer silent.Close()
	chrome := fakeChrome(t, t.TempDir(), "echo 'DevTools listening on ws://"+silent.Addr().String()+"/devtools/browser/x' >&2\nexec sleep 60")
	require.ErrorContains(t, start(2*time.Second, chromedp.ExecPath(chrome)), "no page within 2s")
}

func TestTheSandboxIsLeftToChromedpWithoutTheOptIn(t *testing.T) {
	t.Setenv(NoSandboxEnv, "")
	require.Empty(t, SandboxOptions())
	t.Setenv(NoSandboxEnv, "1")
	require.Len(t, SandboxOptions(), 1)
}

func TestRequireLeavesNoChromeToTheTestsOwnSkip(t *testing.T) {
	out, err := runChild(t, "no-such-chrome-on-path")
	require.NoError(t, err, out)
	require.Contains(t, out, "REACHED THE TESTS")
}
