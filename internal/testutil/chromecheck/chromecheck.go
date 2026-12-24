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
)

// NoSandboxEnv is the documented opt-in for hosts where Chrome's sandbox
// cannot start. Only the exact value "1" sets it.
const NoSandboxEnv = "AGNT_CHROME_NO_SANDBOX"

// NoSandbox reports whether the environment opts in to Chrome without its sandbox.
func NoSandbox() bool { return os.Getenv(NoSandboxEnv) == "1" }

// startTimeout is far above a healthy start on a loaded machine.
const startTimeout = 90 * time.Second

// Require starts and stops Chrome with chromedp's defaults and opts, the flags
// the package's tests use. If it cannot start, Require ends the test binary as
// failed, so no test starts another. It does nothing where the tests skip by
// their own rule: SKIP_BROWSER_TESTS is set, or there is no Chrome.
// Call it from TestMain.
func Require(opts ...chromedp.ExecAllocatorOption) {
	if os.Getenv("SKIP_BROWSER_TESTS") != "" {
		return
	}
	if err := start(opts...); err != nil {
		fmt.Fprintf(os.Stderr, "FAIL: Chrome does not start here, so no browser test was run: %v\n"+
			"If its sandbox is what failed, %s=1 runs these tests without it (docs/mcp-tools.md, Chrome sandbox).\n", err, NoSandboxEnv)
		os.Exit(1)
	}
}

func start(opts ...chromedp.ExecAllocatorOption) error {
	var cmd *exec.Cmd
	all := slices.Concat(chromedp.DefaultExecAllocatorOptions[:], opts, []chromedp.ExecAllocatorOption{
		chromedp.WSURLReadTimeout(startTimeout),
		chromedp.ModifyCmdFunc(func(c *exec.Cmd) { cmd = c }),
	})
	alloc, stop := chromedp.NewExecAllocator(context.Background(), all...)
	ctx, cancel := chromedp.NewContext(alloc)
	err := chromedp.Run(ctx)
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
