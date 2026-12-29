package daemon

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// A step after Chrome stopped is an error, not a panic.
func TestCrawlBrowserStoppedBetweenSteps(t *testing.T) {
	b := &crawlBrowser{session: newCrawlBrowser(t.TempDir(), nil)}
	require.EqualError(t, b.run(t.Context(), time.Second), "the crawl browser was stopped")
}
