package daemon

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
)

// A script agnt starts in WSL can be a Windows program. The mocks listen on
// WSL's 127.0.0.1, which Windows reaches only through WSL's own forwarding of
// localhost. The user can have that turned off, and another Windows program can
// hold the same port. Then the app calls nothing, or something else, so it is
// tried from Windows and the user is told. No listener is widened for it.

// windowsReachWait is how long a mock's port may take to show up on Windows:
// WSL forwards a new port a moment after it is opened.
const windowsReachWait = 10 * time.Second

var windowsProgram = regexp.MustCompile(`(?i)\.(exe|cmd|bat)\b`)

// startsWindowsProgram reports whether a command line names a Windows program.
// One started further down, by a package script for example, is not seen.
func startsWindowsProgram(command string, args []string) bool {
	return windowsProgram.MatchString(command + " " + strings.Join(args, " "))
}

// checkMocksFromWindows tries the project's mocks from Windows, once for each
// set of mocks, when a script of a daemon in WSL starts a Windows program. It
// does not hold up the launch. After a failure the next launch tries again.
func (d *Daemon) checkMocksFromWindows(projectPath, processID, command string, args []string) {
	if !platform.IsWSL() || !startsWindowsProgram(command, args) {
		return
	}
	m := d.mocksFor(projectPath)
	if m == nil || !m.triedFromWindows.CompareAndSwap(false, true) {
		return
	}
	go d.reportMocksFromWindows(projectPath, processID, m, reachFromWindows)
}

func (d *Daemon) reportMocksFromWindows(projectPath, processID string, m *projectMocks, reach func(ctx context.Context, origin string) error) {
	ctx, cancel := context.WithTimeout(d.ctx, windowsReachWait)
	defer cancel()
	// All at once: one that does not answer must not use up the others' time.
	origins := m.Origins()
	errs := make([]error, len(origins))
	var wg sync.WaitGroup
	for i, origin := range origins {
		wg.Go(func() { errs[i] = reach(ctx, origin) })
	}
	wg.Wait()
	var failed []string
	for i, err := range errs {
		if err != nil {
			failed = append(failed, fmt.Sprintf("%s (%v)", origins[i], err))
		}
	}
	// Mocks that were replaced or stopped meanwhile say nothing about the new ones.
	if len(failed) == 0 || d.ctx.Err() != nil || d.mocksFor(projectPath) != m {
		return
	}
	m.triedFromWindows.Store(false)
	d.recordStartupEntry(processID, stripProcessPrefix(processID), "warning", "mocks_unreachable_from_windows",
		"mocks: this script runs a Windows program, and from Windows the mocks in WSL do not answer: "+strings.Join(failed, ", ")+
			". Its calls are NOT mocked. Windows reaches WSL's localhost unless localhostForwarding=false is set in %UserProfile%\\.wslconfig; "+
			"remove that and run `wsl --shutdown`, give the mock another port if a Windows program holds this one, or run agnt on Windows", 0)
}

// reachFromWindows asks a mock with Windows' own curl until it answers or ctx
// ends. The mock refuses a Host that is not this machine before it logs a call,
// so the question leaves no trace in its log, and its refusal shows that it is
// the mock that answered.
func reachFromWindows(ctx context.Context, origin string) error {
	curl, err := exec.LookPath("curl.exe")
	if err != nil {
		curl = "/mnt/c/Windows/System32/curl.exe" // the Windows PATH can be left out of WSL's
	}
	return askMock(ctx, curl, origin)
}

func askMock(ctx context.Context, curl, origin string) error {
	last := errors.New("no answer in time")
	for {
		cmd := exec.CommandContext(ctx, curl, "-sS", "--noproxy", "*", "--max-time", "3", "-H", "Host: agnt-probe.invalid", origin+"/")
		cmd.WaitDelay = time.Second
		out, err := cmd.CombinedOutput()
		if strings.HasPrefix(string(out), "agnt mock:") {
			return nil
		}
		if ctx.Err() != nil {
			return last
		}
		var exit *exec.ExitError
		switch {
		case err == nil:
			last = errors.New("another program answers on that port")
		case errors.As(err, &exit):
			last = errors.New(strings.TrimSpace(string(out)))
		default: // curl.exe did not run at all, and will not
			return fmt.Errorf("could not be tried: %w", err)
		}
		select {
		case <-ctx.Done():
			return last
		case <-time.After(500 * time.Millisecond):
		}
	}
}
