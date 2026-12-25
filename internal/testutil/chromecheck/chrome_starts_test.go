//go:build chromee2e

package chromecheck

import "testing"

// TestChromeStarts is the first step of make test-chrome-e2e: make stops here
// when Chrome cannot start, before any package starts its own.
func TestChromeStarts(t *testing.T) {
	Require(SandboxOptions()...)
}
