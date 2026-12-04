//go:build windows

package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
	"golang.org/x/term"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/platform"
)

// consoleRestore captures the console state mutated by runWithConPTY so
// the deferred restore path stays declarative. Returned by
// enterConsoleRawMode and consumed by its Restore() method.
type consoleRestore struct {
	restoreModes func()
}

// Restore puts the terminal back the way enterConsoleRawMode found it.
// Always disables win32-input-mode FIRST while VT processing is still
// enabled, then restores raw-mode and stdout console mode. Idempotent —
// safe to call from a deferred function.
func (c *consoleRestore) Restore() {
	// Disable win32-input-mode BEFORE restoring console modes — must
	// happen while VT processing is still enabled.
	fmt.Fprint(os.Stdout, "\x1b[?9001l")
	if c.restoreModes != nil {
		c.restoreModes()
	}
}

// enterConsoleRawMode saves the current stdout console mode, puts stdin
// into raw mode, and enables ENABLE_VIRTUAL_TERMINAL_PROCESSING on
// stdout so ConPTY-emitted escape sequences render correctly. Returns a
// consoleRestore that the caller MUST defer Restore() on. If enabling VT
// output fails after stdin entered raw mode, stdin is restored before the
// error is returned.
func enterConsoleRawMode() (*consoleRestore, error) {
	stdout, _ := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE)
	restore, err := setupWindowsConsoleModes(os.Stdin.Fd(), uintptr(stdout), consoleModeCalls{
		get: func(handle uintptr) (uint32, error) {
			var mode uint32
			err := windows.GetConsoleMode(windows.Handle(handle), &mode)
			return mode, err
		},
		set: func(handle uintptr, mode uint32) error { return windows.SetConsoleMode(windows.Handle(handle), mode) },
	})
	if err != nil {
		return nil, err
	}
	return &consoleRestore{restoreModes: restore}, nil
}

// setupSessionJob creates a Windows Job Object and assigns the PTY child
// PID to it so all descendant processes (dev servers, npm, etc.) are
// killed when agnt exits. Returns a closer the caller MUST defer if
// non-nil.
//
// The returned handle is always zero: nothing is published to the daemon
// as SessionJobHandle. A handle value means something only inside the
// process that owns it; in the daemon the same number names an unrelated
// object, and acting on it there closed or terminated that object. The
// job is torn down from this process alone, by the closer and by
// JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE when agnt exits or is killed.
//
// Surfaces failure to BOTH the debug log AND stderr — silent-failure
// prohibition (.claude/rules/daemon-architecture.md). Without the job
// object, grandchild dev servers can survive `agnt run` termination —
// the exact bug the job object exists to prevent.
func setupSessionJob(pid int) (handle uint64, closer func()) {
	jobHandle, err := platform.CreateSessionJobObject()
	if err != nil {
		debug.Warn("job", "failed to create session job object: %v", err)
		fmt.Fprintf(os.Stderr, "warning: failed to create session job object: %v (child processes may survive agnt exit)\n", err)
		return 0, nil
	}
	closer = func() { _ = platform.ReleaseSessionJobObject(jobHandle) }
	if err := platform.AssignPIDToSessionJob(jobHandle, pid); err != nil {
		debug.Warn("job", "failed to assign PTY child to session job: %v", err)
		fmt.Fprintf(os.Stderr, "warning: failed to assign PTY child to session job: %v\n", err)
		// Closer still returned so the empty job's handle is released.
	}
	return 0, closer
}

// getTerminalSize tries multiple methods to get terminal size.
// VS Code and other embedded terminals may not report size correctly on stdin.
func getTerminalSize() (width, height int) {
	// Method 1: Try stdin
	if w, h, err := term.GetSize(int(os.Stdin.Fd())); err == nil && w > 0 && h > 0 {
		return w, h
	}
	// Method 2: Try stdout
	if w, h, err := term.GetSize(int(os.Stdout.Fd())); err == nil && w > 0 && h > 0 {
		return w, h
	}
	// Method 3: Windows Console API
	if w, h, err := getConsoleSize(); err == nil && w > 0 && h > 0 {
		return w, h
	}
	return 80, 24
}

// getConsoleSize gets the current console size via the Windows Console API.
func getConsoleSize() (width, height int, err error) {
	handle, err := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE)
	if err != nil {
		return 80, 24, err
	}

	var info windows.ConsoleScreenBufferInfo
	err = windows.GetConsoleScreenBufferInfo(handle, &info)
	if err != nil {
		return 80, 24, err
	}

	width = int(info.Window.Right - info.Window.Left + 1)
	height = int(info.Window.Bottom - info.Window.Top + 1)
	return width, height, nil
}

// resolveCommand resolves a command using multi-step fallback:
//  1. exec.LookPath — direct PATH lookup (fast path)
//  2. PowerShell Get-Command — finds commands PowerShell knows about
//  3. cmd.exe where — finds commands in PATH extensions (.cmd, .bat, etc.)
//  4. PowerShell shell wrap — runs the command inside PowerShell (like Unix bash -ic)
func resolveCommand(command string) (path string, shellWrap bool, err error) {
	if p, err := exec.LookPath(command); err == nil {
		return p, false, nil
	}
	// The inherited PATH may predate an installer's edit (stale parent
	// environment). Merge in the current registry PATH and retry before
	// falling back to slower shell-based resolution. The merged PATH is set on
	// this process so the agent's child environment carries it too.
	if refreshProcessPATH() {
		if p, err := exec.LookPath(command); err == nil {
			return p, false, nil
		}
	}
	if p := resolveViaPowerShell(command); p != "" {
		return p, false, nil
	}
	if p := resolveViaWhere(command); p != "" {
		return p, false, nil
	}
	psPath, err := exec.LookPath("powershell.exe")
	if err != nil {
		return "", false, fmt.Errorf("command not found: %s (powershell.exe also not available for fallback)", command)
	}
	return psPath, true, nil
}

// refreshProcessPATH merges the machine and user PATH currently stored in the
// registry into this process's PATH (see path_refresh.go). It reports whether
// anything was added, and says so on screen: the parent's environment is
// stale, which will also bite other tools started from it.
func refreshProcessPATH() bool {
	fresh := registryPATHs()
	if len(fresh) == 0 {
		return false
	}
	merged, added := mergePathLists(os.Getenv("PATH"), fresh, string(os.PathListSeparator))
	if len(added) == 0 {
		return false
	}
	if err := os.Setenv("PATH", merged); err != nil {
		debug.Warn("run", "PATH refresh: setenv failed: %v", err)
		return false
	}
	notifyUser(overlay.LevelWarn,
		"PATH inherited from the parent process is out of date; added from the registry: %s (restart the terminal host to fix it everywhere)",
		strings.Join(added, "; "))
	return true
}

// registryPATHs returns the machine and user PATH values as stored now,
// environment references expanded. Unreadable keys are skipped.
func registryPATHs() []string {
	var out []string
	for _, src := range []struct {
		root registry.Key
		path string
	}{
		{registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`},
		{registry.CURRENT_USER, `Environment`},
	} {
		k, err := registry.OpenKey(src.root, src.path, registry.QUERY_VALUE)
		if err != nil {
			continue
		}
		v, typ, err := k.GetStringValue("Path")
		_ = k.Close()
		if err != nil || v == "" {
			continue
		}
		if typ == registry.EXPAND_SZ {
			if ex, err := registry.ExpandString(v); err == nil {
				v = ex
			}
		}
		out = append(out, v)
	}
	return out
}

// resolveViaPowerShell uses PowerShell's Get-Command to find a command's path.
func resolveViaPowerShell(command string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	// -NoProfile to skip profile loading for speed.
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-Command",
		fmt.Sprintf("(Get-Command %s -ErrorAction SilentlyContinue).Source", psQuote(command)))
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// resolveViaWhere uses cmd.exe's where command to find executables.
func resolveViaWhere(command string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "cmd.exe", "/c", "where", command)
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) > 0 {
		result := strings.TrimSpace(lines[0])
		if result != "" {
			return result
		}
	}
	return ""
}

// buildPowerShellWrapArgs builds arguments for running a command inside PowerShell.
// PowerShell loads $PROFILE automatically, so commands available in the user's
// PowerShell session (aliases, functions, PATH additions) will be found.
func buildPowerShellWrapArgs(command string, args []string) []string {
	var parts []string
	parts = append(parts, psQuote(command))
	for _, arg := range args {
		parts = append(parts, psQuote(arg))
	}
	cmdStr := strings.Join(parts, " ")
	return []string{"-NoLogo", "-Command", "& { " + cmdStr + " }"}
}

// psQuote quotes a string for safe use in PowerShell commands.
// Uses single quotes and doubles embedded single quotes.
func psQuote(s string) string {
	if !strings.ContainsAny(s, " \t\n'\"\\$`(){}[]<>&|;,@#") {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}
