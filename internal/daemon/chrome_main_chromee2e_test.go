//go:build chromee2e

package daemon

import (
	"github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
)

// requireChrome fails the package at the first Chrome that cannot start. It
// starts the one the crawl does. TestMain calls it.
func requireChrome() {
	opts := []chromedp.ExecAllocatorOption{chromedp.Flag("no-sandbox", chromecheck.NoSandbox())}
	for name, value := range designBrowserFlags(nil) {
		opts = append(opts, chromedp.Flag(name, value))
	}
	chromecheck.Require(opts...)
}
