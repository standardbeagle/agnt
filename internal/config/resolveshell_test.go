package config

import (
	"runtime"
	"testing"

	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/stretchr/testify/assert"
)

// TestResolveShell_ExplicitShellWins covers the highest-priority branch
// — an explicit Shell config must always win, even on WSL with a
// /mnt/c/... cwd. Runs on every platform.
func TestResolveShell_ExplicitShellWins(t *testing.T) {
	s := &ScriptConfig{
		Run:   "echo hi",
		Cwd:   "/mnt/c/Users/foo", // would normally trigger cmd.exe on WSL
		Shell: "bash",
	}
	shell, args := s.ResolveShell()
	assert.Equal(t, "bash", shell)
	assert.Equal(t, []string{"-c", "echo hi"}, args)
}

// TestResolveShell_PlatformDefault_NonWSLUnix confirms the legacy Unix
// default (sh -c) still applies for plain Linux paths on non-WSL hosts.
// Skipped on Windows (which has its own default) and on WSL (covered by
// the WSL-specific test below).
func TestResolveShell_PlatformDefault_NonWSLUnix(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("non-Windows platform default test")
	}
	if platform.IsWSL() {
		t.Skip("WSL has its own ResolveShell test")
	}
	s := &ScriptConfig{
		Run: "echo hi",
		Cwd: "/home/user/proj",
	}
	shell, args := s.ResolveShell()
	assert.Equal(t, "sh", shell)
	assert.Equal(t, []string{"-c", "echo hi"}, args)
}

// TestResolveShell_NonWSL_WindowsLookingPath_StillSh asserts that a
// path that *looks* WSL-shaped on a non-WSL host does not accidentally
// trigger cmd.exe. The ShouldUseWindowsShell guard is IsWSL()-gated;
// regressions to that gate would silently break every Linux user with
// a project under (say) `/mnt/data/...`. Skipped on Windows.
func TestResolveShell_NonWSL_WindowsLookingPath_StillSh(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("non-Windows platform default test")
	}
	if platform.IsWSL() {
		t.Skip("guard checks non-WSL only")
	}
	s := &ScriptConfig{
		Run: "echo hi",
		Cwd: "/mnt/c/Users/foo", // Windows-shaped, but we're not on WSL
	}
	shell, args := s.ResolveShell()
	assert.Equal(t, "sh", shell, "non-WSL host must not switch to cmd.exe based on path shape")
	assert.Equal(t, []string{"-c", "echo hi"}, args)
}

// TestResolveShell_WSL_DrvFsCwdPicksCmd is the headline test for this
// task: a script with a /mnt/c/... cwd on WSL must dispatch via
// cmd.exe /c, not sh -c. Skipped on non-WSL hosts where the branch is
// unreachable.
func TestResolveShell_WSL_DrvFsCwdPicksCmd(t *testing.T) {
	if !platform.IsWSL() {
		t.Skip("WSL-only — exercises the Windows-path branch")
	}
	s := &ScriptConfig{
		Run: "build.cmd",
		Cwd: "/mnt/c/Users/foo/proj",
	}
	shell, args := s.ResolveShell()
	assert.Equal(t, "cmd.exe", shell, "WSL + /mnt/<drive>/ cwd must dispatch via cmd.exe")
	assert.Equal(t, []string{"/c", "build.cmd"}, args)
}

// TestResolveShell_WSL_BackslashRunPicksCmd covers the "Cwd is Linux
// but Run is a Windows-style absolute path" case (e.g. user runs an
// installer that lives at `C:\tools\installer.cmd` from a Linux cwd).
// Skipped on non-WSL.
func TestResolveShell_WSL_BackslashRunPicksCmd(t *testing.T) {
	if !platform.IsWSL() {
		t.Skip("WSL-only")
	}
	s := &ScriptConfig{
		Run: "C:\\tools\\installer.cmd",
		Cwd: "/home/user", // Linux cwd
	}
	shell, args := s.ResolveShell()
	assert.Equal(t, "cmd.exe", shell, "WSL + backslash in run must dispatch via cmd.exe")
	assert.Equal(t, []string{"/c", "C:\\tools\\installer.cmd"}, args)
}

func TestResolveShell_WSL_BackslashArgumentStaysOnSh(t *testing.T) {
	if !platform.IsWSL() {
		t.Skip("WSL-only")
	}
	s := &ScriptConfig{Run: `printf '%s\n' hello`, Cwd: "/home/user"}
	shell, args := s.ResolveShell()
	assert.Equal(t, "sh", shell)
	assert.Equal(t, []string{"-c", s.Run}, args)
}

// TestResolveShell_WSL_LinuxOnlyStaysOnSh asserts that a script whose
// cwd and run are both pure Linux still uses sh on WSL. Skipped on
// non-WSL. Without this guard the helper would over-trigger on every
// WSL session, breaking the common "I'm doing Linux dev under WSL"
// case.
func TestResolveShell_WSL_LinuxOnlyStaysOnSh(t *testing.T) {
	if !platform.IsWSL() {
		t.Skip("WSL-only")
	}
	s := &ScriptConfig{
		Run: "go test ./...",
		Cwd: "/home/user/proj",
	}
	shell, args := s.ResolveShell()
	assert.Equal(t, "sh", shell, "WSL + pure Linux paths must stay on sh")
	assert.Equal(t, []string{"-c", "go test ./..."}, args)
}

// TestResolveShell_DoesNotWriteIntoConfigSlice: the explicit shell-args branch
// appended Run onto the config's own ShellArgs. With spare capacity that wrote
// into the shared backing array, so concurrent starts of the same script raced
// on it and an earlier caller's args could change under it.
func TestResolveShell_DoesNotWriteIntoConfigSlice(t *testing.T) {
	backing := make([]string, 1, 4)
	backing[0] = "-lc"
	s := &ScriptConfig{Run: "echo one", Shell: "bash", ShellArgs: backing}
	_, first := s.ResolveShell()
	s.Run = "echo two"
	_, _ = s.ResolveShell()
	assert.Equal(t, []string{"-lc", "echo one"}, first, "a later call rewrote an earlier result")
	assert.Equal(t, []string{"-lc"}, s.ShellArgs)
	assert.Equal(t, "-lc", backing[:2][0])
	assert.Equal(t, "", backing[:2][1], "ResolveShell wrote into the config's backing array")
}

// TestResolveShell_PowerShellSkipsProfile pins that a script or hook run
// through PowerShell without shell-args does not load the user's profile.
// A slow profile outlasted the hook timeout before the command ran.
func TestResolveShell_PowerShellSkipsProfile(t *testing.T) {
	for _, shell := range []string{"powershell.exe", "pwsh", `C:\Program Files\PowerShell\7\pwsh.exe`} {
		s := &ScriptConfig{Run: "Write-Host hi", Shell: shell}
		got, args := s.ResolveShell()
		assert.Equal(t, shell, got)
		assert.Equal(t, []string{"-NoLogo", "-NoProfile", "-Command", "Write-Host hi"}, args, shell)
	}
}

// TestResolveShell_ExplicitShellArgsKeepProfileChoice: shell-args is the
// way back to the profile, so it is used as given.
func TestResolveShell_ExplicitShellArgsKeepProfileChoice(t *testing.T) {
	s := &ScriptConfig{Run: "Write-Host hi", Shell: "pwsh", ShellArgs: []string{"-Command"}}
	_, args := s.ResolveShell()
	assert.Equal(t, []string{"-Command", "Write-Host hi"}, args)
}
