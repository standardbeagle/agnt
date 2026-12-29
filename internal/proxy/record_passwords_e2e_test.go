//go:build chromee2e

package proxy

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// A login page whose #pw copies what is typed into its value attribute, as a
// React controlled input does, and whose #show button shows it as text.
const recordPasswordsLoginPage = `<!DOCTYPE html><html><head><title>Login</title></head><body>
<form onsubmit="event.preventDefault()">
<input id="user" type="text"><input id="pw" type="password">
<button id="show" type="button">Show</button></form>
<script>
var pw = document.getElementById('pw');
pw.addEventListener('input', function () { pw.setAttribute('value', pw.value); });
document.getElementById('show').addEventListener('click', function () { pw.type = 'text'; });
</script></body></html>`

// In a real Chrome: without record-passwords nothing typed into a password
// field reaches the proxy, shown as text or not; with it the typed value is
// recorded, and page markup stays redacted.
func TestE2E_RecordPasswords(t *testing.T) {
	skipIfNoBrowser(t)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(w, recordPasswordsLoginPage)
	}))
	t.Cleanup(backend.Close)

	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:], cdp.Flag("no-sandbox", true), cdp.Flag("disable-gpu", true))...)
	t.Cleanup(allocCancel)

	// login types into both fields, shows the password, types on, and returns
	// the inputs recorded on the password field, the whole traffic log as JSON
	// and the page's own interaction history.
	login := func(t *testing.T, optIn bool) (typed []*InteractionEvent, log, history string) {
		ps := startRecordPasswordsProxy(t, backend.URL, optIn)
		ctx, cancel := cdp.NewContext(allocCtx)
		t.Cleanup(cancel)
		ctx, tcancel := context.WithTimeout(ctx, 180*time.Second) // liveness bound only
		t.Cleanup(tcancel)

		inputs := func(id string) (out []*InteractionEvent) {
			for _, e := range ps.Logger().Query(LogFilter{Limit: 1000, Types: []LogEntryType{LogTypeInteraction}}) {
				if e.Interaction.EventType == "input" && e.Interaction.Target.ID == id {
					out = append(out, e.Interaction)
				}
			}
			return out
		}
		url := fmt.Sprintf("http://127.0.0.1:%d/?%s=f1", ps.BoundPort(), frameMarkerParam)
		require.NoError(t, cdp.Run(ctx,
			cdp.Navigate(url),
			cdp.WaitVisible(`#pw`, cdp.ByID),
			cdp.SendKeys(`#user`, "alice", cdp.ByID),
			cdp.SendKeys(`#pw`, "hunter2", cdp.ByID),
			cdp.Click(`#show`, cdp.ByID),
		))
		wait.Until(t, "the typed password to be reported", func() bool { return len(inputs("pw")) == 1 })
		require.NoError(t, cdp.Run(ctx,
			cdp.SendKeys(`#pw`, "-hunter3", cdp.ByID),
			cdp.Click(`#show`, cdp.ByID),
		))
		wait.Until(t, "the typing in the shown field to be reported", func() bool { return len(inputs("pw")) == 2 })
		wait.Until(t, "the mirrored value attribute to be reported", func() bool {
			return len(ps.Logger().Query(LogFilter{Limit: 1000, Types: []LogEntryType{LogTypeMutation}})) > 0
		})
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`JSON.stringify(window.__devtool_interactions.getHistory(500))`, &history)))
		require.Len(t, inputs("user"), 1)
		assert.Equal(t, "alice", inputs("user")[0].Value, "premise: typed text is recorded")

		raw, err := json.Marshal(ps.Logger().Query(LogFilter{Limit: 1000}))
		require.NoError(t, err)
		return inputs("pw"), string(raw), history
	}

	t.Run("off records nothing", func(t *testing.T) {
		typed, log, history := login(t, false)
		for _, in := range typed {
			assert.Empty(t, in.Value)
			assert.True(t, in.Password)
		}
		assert.NotContains(t, log, "hunter")
		assert.NotContains(t, history, "hunter")
	})
	t.Run("on records the value", func(t *testing.T) {
		typed, log, history := login(t, true)
		assert.Equal(t, "hunter2", typed[0].Value)
		assert.Equal(t, "hunter2-hunter3", typed[1].Value)
		assert.True(t, typed[1].Password, "shown as text, it is still a password field")
		assert.Contains(t, log, `"new_value":"[redacted]"`, "the mutation log stays redacted")
		assert.NotContains(t, log, `"new_value":"hunter`)
		assert.NotContains(t, history, "hunter", "the page keeps no copy")
	})
}
