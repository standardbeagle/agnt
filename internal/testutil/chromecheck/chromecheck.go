// Package chromecheck starts Chrome once before a package's real-browser
// tests. A Chrome that aborts at launch does so for every test: on a host that
// denies it its sandbox, one run started 134 of them and left a core dump each.
package chromecheck

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"slices"
	"time"

	"github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/platform"
)

// NoSandboxEnv is the documented opt-in for hosts where Chrome's sandbox
// cannot start. Only the exact value "1" sets it.
const NoSandboxEnv = "AGNT_CHROME_NO_SANDBOX"

// NoSandbox reports whether the environment opts in to Chrome without its sandbox.
func NoSandbox() bool { return os.Getenv(NoSandboxEnv) == "1" }

// SandboxOptions turns the sandbox off where the environment opts in, and says
// nothing otherwise: chromedp drops it by itself for root, unless told not to.
func SandboxOptions() []chromedp.ExecAllocatorOption {
	if NoSandbox() {
		return []chromedp.ExecAllocatorOption{chromedp.NoSandbox}
	}
	return nil
}

// startTimeout is far above a healthy start on a loaded machine.
const startTimeout = 90 * time.Second

// startedEnv tells the test binaries a test starts of itself that Chrome is known to start.
const startedEnv = "AGNT_CHROMECHECK_STARTED"

// Require starts and stops Chrome with chromedp's defaults and opts, the flags
// the package's tests use. If it cannot start, Require ends the test binary as
// failed, so no test starts another. It does nothing where the tests skip by
// their own rule: SKIP_BROWSER_TESTS is set, or there is no Chrome.
// Call it from TestMain.
func Require(opts ...chromedp.ExecAllocatorOption) {
	if os.Getenv("SKIP_BROWSER_TESTS") != "" || os.Getenv(startedEnv) != "" {
		return
	}
	if err := start(startTimeout, opts...); err != nil {
		fmt.Fprintf(os.Stderr, "FAIL: Chrome does not start here, so no browser test was run: %v\n"+
			"If its sandbox is what failed, %s=1 runs these tests without it (docs/mcp-tools.md, Chrome sandbox).\n", err, NoSandboxEnv)
		os.Exit(1)
	}
	_ = os.Setenv(startedEnv, "1") // without it a child only checks again
}

// start gives Chrome timeout to show its first page: TestMain has no other limit.
func start(timeout time.Duration, opts ...chromedp.ExecAllocatorOption) error {
	var cmd *exec.Cmd
	all := slices.Concat(chromedp.DefaultExecAllocatorOptions[:], opts, []chromedp.ExecAllocatorOption{
		// the deadline ends a silent Chrome, and that error has its output
		chromedp.WSURLReadTimeout(2 * timeout),
		chromedp.ModifyCmdFunc(func(c *exec.Cmd) {
			platform.KillWithParent(c) // chromedp does this itself, but not beside a ModifyCmdFunc
			cmd = c
		}),
	})
	deadline, release := context.WithTimeout(context.Background(), timeout)
	defer release()
	alloc, stop := chromedp.NewExecAllocator(deadline, all...)
	ctx, cancel := chromedp.NewContext(alloc)
	err := chromedp.Run(ctx)
	if err != nil && deadline.Err() != nil {
		err = fmt.Errorf("no page within %s: %w", timeout, err)
	}
	cancel()
	stop() // waits for the process, so ProcessState is set below
	if err == nil || errors.Is(err, exec.ErrNotFound) {
		return nil
	}
	if cmd == nil || cmd.ProcessState == nil {
		return err
	}
	return fmt.Errorf("%s (%s): %w", cmd.Path, cmd.ProcessState, err)
}
