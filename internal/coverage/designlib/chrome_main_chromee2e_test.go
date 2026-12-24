//go:build chromee2e

package designlib

import (
	"os"
	"testing"

	"github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
)

// TestMain fails the package at the first Chrome that cannot start.
func TestMain(m *testing.M) {
	chromecheck.Require(chromedp.Flag("no-sandbox", chromecheck.NoSandbox()))
	os.Exit(m.Run())
}
