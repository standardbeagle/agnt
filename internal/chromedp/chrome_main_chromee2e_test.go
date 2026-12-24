//go:build chromee2e

package chromedp

import (
	"os"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
)

// TestMain fails the package at the first Chrome that cannot start.
func TestMain(m *testing.M) {
	chromecheck.Require(NewSession(SessionConfig{Headless: true, NoSandbox: chromecheck.NoSandbox()}).buildAllocatorOpts(1280, 720)...)
	os.Exit(m.Run())
}
