//go:build !windows

package chromecheck

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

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

func runChild(t *testing.T, chrome string, env ...string) (string, error) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestRequireChild$", "-test.v")
	cmd.Env = append(append(os.Environ(), "SKIP_BROWSER_TESTS=", childEnv+"="+chrome), env...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func TestRequireFailsAtTheFirstStart(t *testing.T) {
	dir := t.TempDir()
	starts := filepath.Join(dir, "starts")
	chrome := filepath.Join(dir, "chrome")
	require.NoError(t, os.WriteFile(chrome, []byte("#!/bin/sh\necho x >>'"+starts+"'\necho 'No usable sandbox!' >&2\nkill -TERM $$\n"), 0o755))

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
}

func TestRequireLeavesNoChromeToTheTestsOwnSkip(t *testing.T) {
	out, err := runChild(t, "no-such-chrome-on-path")
	require.NoError(t, err, out)
	require.Contains(t, out, "REACHED THE TESTS")
}
