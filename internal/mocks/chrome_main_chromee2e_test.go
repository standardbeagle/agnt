//go:build chromee2e

package mocks

import (
	"os"
	"testing"

	"github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
)

// TestMain fails the package at the first Chrome that cannot start. These tests run
// it without its sandbox, on their own fixture pages.
func TestMain(m *testing.M) {
	chromecheck.Require(chromedp.NoSandbox)
	os.Exit(m.Run())
}
