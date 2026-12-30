//go:build chromee2e

package chromedp

import (
	"context"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/testutil/chromecheck"
)

// TestHeadlessPageHearsFocusAndBlur: a headless page has to be told of focus and
// blur like one in a window, after a navigation too and while another session
// is open.
func TestHeadlessPageHearsFocusAndBlur(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	manager := NewSessionManager()
	start := func(id string) *AutomationSession {
		s, err := manager.Start(ctx, id, SessionConfig{
			NoSandbox: chromecheck.NoSandbox(), ID: id, URL: "about:blank", Headless: true,
		})
		if err != nil {
			t.Fatalf("start %s: %v", id, err)
		}
		t.Cleanup(func() { _ = s.Stop(context.Background()) })
		return s
	}
	session := start("focus")
	start("focus-other")

	const page = `data:text/html,<input id=a onfocus="heard.push('focus')" onblur="heard.push('blur')"><script>heard=[]</script>`
	var heard string
	if err := session.Run(
		cdp.Navigate(page),
		cdp.Evaluate(`a.focus(); a.blur(); heard.join(' ')`, &heard),
	); err != nil {
		t.Fatal(err)
	}
	if heard != "focus blur" {
		t.Errorf("the page heard %q, want %q", heard, "focus blur")
	}
}
