//go:build chromee2e

package chromecheck

import (
	"testing"

	"github.com/chromedp/chromedp"
)

// TestChromeStarts is the first step of make test-chrome-e2e: make stops here
// when Chrome cannot start, before any package starts its own.
func TestChromeStarts(t *testing.T) {
	Require(chromedp.Flag("no-sandbox", NoSandbox()))
}
