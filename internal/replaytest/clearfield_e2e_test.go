//go:build chromee2e

package replaytest

// An input step on an empty <textarea> must not fail. chromedp.Clear errors
// with "node does not have child #text node" there (found replaying the story
// app's create-world dialog), and on a filled controlled field the clear must
// reach the framework's state, not just the DOM.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

const clearFieldPage = `<!doctype html><html><body>
<textarea id="empty"></textarea>
<input id="filled" value="old text">
<pre id="state"></pre>
<script>
// Stands in for a controlled input: state follows input events only.
const state = { filled: "old text" };
const f = document.getElementById("filled");
f.addEventListener("input", () => { state.filled = f.value; document.getElementById("state").textContent = state.filled; });
</script></body></html>`

func TestClearFieldJS_EmptyTextareaAndControlledInput(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(clearFieldPage))
	}))
	defer srv.Close()

	alloc, cancelAlloc := chromedp.NewExecAllocator(context.Background(), append(chromedp.DefaultExecAllocatorOptions[:],
		chromedp.Flag("headless", true), chromedp.Flag("no-sandbox", true), chromedp.Flag("disable-gpu", true))...)
	defer cancelAlloc()
	ctx, cancel := chromedp.NewContext(alloc)
	defer cancel()
	ctx, tcancel := context.WithTimeout(ctx, 30*time.Second)
	defer tcancel()

	var empty, filled, st string
	require.NoError(t, chromedp.Run(ctx,
		chromedp.Navigate(srv.URL),
		chromedp.WaitVisible("#empty", chromedp.ByQuery),
		chromedp.Evaluate(clearFieldJS("#empty"), nil),
		chromedp.SendKeys("#empty", "A world of glass", chromedp.ByQuery),
		chromedp.Evaluate(clearFieldJS("#filled"), nil),
		chromedp.SendKeys("#filled", "new", chromedp.ByQuery),
		chromedp.Value("#empty", &empty, chromedp.ByQuery),
		chromedp.Value("#filled", &filled, chromedp.ByQuery),
		chromedp.Text("#state", &st, chromedp.ByQuery),
	))
	require.Equal(t, "A world of glass", empty)
	require.Equal(t, "new", filled, "the old value must be replaced, not appended to")
	require.Equal(t, "new", st, "framework state must follow the clear and the typing")
}
