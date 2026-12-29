//go:build windows

package shims

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The test binary stands in for agnt inside a generated shim. standInEnv
// turns that on; standInRemoveEnv names a file it deletes before it exits.
const (
	standInEnv       = "AGNT_TEST_SHIM_STANDIN"
	standInRemoveEnv = "AGNT_TEST_SHIM_REMOVE"
	standInExitCode  = 7
)

func TestMain(m *testing.M) {
	if os.Getenv(standInEnv) != "" {
		os.Exit(runStandIn())
	}
	os.Exit(m.Run())
}

func runStandIn() int {
	if path := os.Getenv(standInRemoveEnv); path != "" {
		if err := os.Remove(path); err != nil {
			os.Stderr.WriteString("stand-in: " + err.Error() + "\n")
			return 99
		}
	}
	os.Stdout.WriteString("args=" + strings.Join(os.Args[1:], "|") + "\n")
	if os.Args[len(os.Args)-1] == "ok" {
		return 0
	}
	return standInExitCode
}

// TestShimScriptExitCode runs a generated shim through cmd.exe. The session
// that installed a shim can end, and delete it, while its command still runs;
// cmd.exe must not go back to the file, and the caller must see the
// command's exit code either way.
func TestShimScriptExitCode(t *testing.T) {
	self, err := os.Executable()
	require.NoError(t, err)

	callers := []struct {
		name string
		// line is what cmd.exe /c runs; SHIM is the quoted shim path. After
		// "SCRIPT:" it is the text of a batch file that cmd.exe /c runs.
		line string
		want int
	}{
		{"direct", `SHIM run "a b" fail`, standInExitCode},
		{"or operator", `SHIM run "a b" fail || exit 8`, 8},
		{"called", `call SHIM run "a b" fail`, standInExitCode},
		{"rest of the line", `(SHIM run "a b" fail) & exit 9`, 9},
		{"script that calls", "SCRIPT:call SHIM run \"a b\" fail\r\nif %errorlevel%==7 exit 9", 9},
		// Without call, cmd.exe does not return to the outer script.
		{"script that chains", "SCRIPT:SHIM run \"a b\" fail\r\nexit 9", standInExitCode},
	}
	for _, removed := range []bool{false, true} {
		for _, c := range callers {
			name := c.name + "/kept"
			if removed {
				name = c.name + "/removed while running"
			}
			t.Run(name, func(t *testing.T) {
				out, code := runShim(t, self, c.line, removed)
				assert.Equal(t, c.want, code, out)
				assert.Equal(t, "args=shim|exec|npm|run|a b|fail", strings.TrimSpace(out),
					"cmd.exe must print nothing of its own")
			})
		}
		t.Run(map[bool]string{false: "success/kept", true: "success/removed while running"}[removed], func(t *testing.T) {
			out, code := runShim(t, self, `SHIM ok && exit 5`, removed)
			assert.Equal(t, 5, code, out)
			assert.Equal(t, "args=shim|exec|npm|ok", strings.TrimSpace(out))
		})
	}
}

// runShim installs the npm shim with agntPath as its agnt and runs line in
// cmd.exe, returning the combined output and the exit code.
func runShim(t *testing.T, agntPath, line string, remove bool) (string, int) {
	t.Helper()
	files := scriptFiles(t.TempDir(), "npm", agntPath)
	require.Len(t, files, 1)
	shim := files[0]
	require.Equal(t, "npm.cmd", filepath.Base(shim.path))
	require.NoError(t, writeShimFile(shim.path, shim.content, shim.mode))

	line = strings.ReplaceAll(line, "SHIM", `"`+shim.path+`"`)
	if script, ok := strings.CutPrefix(line, "SCRIPT:"); ok {
		outer := filepath.Join(t.TempDir(), "outer.cmd")
		require.NoError(t, os.WriteFile(outer, []byte("@echo off\r\n"+script+"\r\n"), 0o644))
		line = `"` + outer + `"`
	}
	cmd := exec.Command("cmd.exe")
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CmdLine: `cmd.exe /d /s /c "` + line + `"`,
	}
	cmd.Env = append(os.Environ(), standInEnv+"=1")
	if remove {
		cmd.Env = append(cmd.Env, standInRemoveEnv+"="+shim.path)
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		var exit *exec.ExitError
		require.ErrorAs(t, err, &exit)
	}
	return string(out), cmd.ProcessState.ExitCode()
}
