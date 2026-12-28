//go:build chromee2e

package chromedp

import (
	"context"
	"testing"

	"github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// TestRealChrome_EndingOnItsOwnIsReported ends a real Chrome in the two ways
// nobody asked agnt for, and requires the report to tell them apart.
func TestRealChrome_EndingOnItsOwnIsReported(t *testing.T) {
	skipIfBrowserDisabled(t)
	for name, tc := range map[string]struct {
		end     func(t *testing.T, s *AutomationSession)
		crashed bool
		status  string
	}{
		"killed": {func(t *testing.T, s *AutomationSession) {
			require.NoError(t, s.proc.Load().Process.Kill())
		}, true, "signal: killed"},
		"closed": {func(t *testing.T, s *AutomationSession) {
			// The connection can drop before the answer arrives.
			_ = s.Run(chromedp.ActionFunc(func(ctx context.Context) error {
				return browser.Close().Do(cdp.WithExecutor(ctx, chromedp.FromContext(ctx).Browser))
			}))
		}, false, "exit status 0"},
	} {
		t.Run(name, func(t *testing.T) {
			m := NewSessionManager()
			reported := onExit(m)
			s, err := m.Start(context.Background(), name, SessionConfig{ID: name, URL: "about:blank", Headless: true, NoSandbox: chromecheck.NoSandbox()})
			require.NoError(t, err)
			tc.end(t, s)
			require.Same(t, s, wait.For(t, "the exit report", reported))
			t.Logf("record: %+v", *s.Exit())
			require.Equal(t, tc.crashed, s.Exit().Crashed)
			require.Equal(t, tc.status, s.Exit().Status)
		})
	}
}
