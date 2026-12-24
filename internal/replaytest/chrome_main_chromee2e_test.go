//go:build chromee2e

package replaytest

import (
	"os"
	"testing"

	"github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
)

// TestMain fails the package at the first Chrome that cannot start.
func TestMain(m *testing.M) {
	opts := []chromedp.ExecAllocatorOption{chromedp.Flag("no-sandbox", NoSandboxFromEnv())}
	if p := os.Getenv(ChromePathEnv); p != "" {
		opts = append(opts, chromedp.ExecPath(p))
	}
	chromecheck.Require(opts...)
	os.Exit(m.Run())
}
