package daemon

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const mocksKDL = "mocks {\n services {\n stripe\n resend\n}\n}"

func dialable(u string) bool {
	p, _ := url.Parse(u)
	c, err := net.DialTimeout("tcp", p.Host, time.Second)
	if err == nil {
		c.Close()
	}
	return err == nil
}

func TestMocks_AppliedChangedAndRetired(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	assert.False(t, d.applyMocks(dir, outboxConfig(t, "")))
	assert.Nil(t, d.mocksFor(dir))

	require.True(t, d.applyMocks(dir, outboxConfig(t, mocksKDL)))
	m := d.mocksFor(dir)
	require.NotNil(t, m)
	stripe := m.Server("stripe").URL()
	assert.True(t, strings.HasPrefix(stripe, "http://127.0.0.1:"), stripe)
	assert.Nil(t, d.mocksFor(normalizePath(t.TempDir())), "another project sees nothing")
	assert.False(t, d.applyMocks(dir, outboxConfig(t, mocksKDL)), "the same config changes nothing")
	assert.Same(t, m, d.mocksFor(dir))

	require.True(t, d.applyMocks(dir, outboxConfig(t, "mocks {\n services {\n stripe\n}\n}")))
	assert.Nil(t, d.mocksFor(dir).Server("resend"))
	assert.False(t, dialable(stripe), "the old listener is closed")

	now := d.mocksFor(dir).Server("stripe").URL()
	d.retireMocks(dir)
	assert.Nil(t, d.mocksFor(dir))
	assert.False(t, dialable(now), "the last session closes the port")
}

// A name agnt does not know must not pass silently as a running mock.
func TestMocks_ProblemsReachTheLog(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	d.applyMocks(dir, outboxConfig(t, "mocks {\n services {\n strype\n stock {\n file \"missing.json\"\n}\n}\n}"))
	var said string
	for _, e := range d.startupErrorStore.Query(StartupLogFilter{}) {
		said += e.EventType + ": " + e.Message + "\n"
	}
	assert.Contains(t, said, `no mock called "strype"`)
	// A file that cannot be read yet still runs, refusing calls until it can.
	assert.Contains(t, said, "missing.json")
	assert.Contains(t, said, "503 until the file is fixed")
}

func TestMocks_LaunchEnvironment(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "web")
	d.applyMocks(dir, outboxConfig(t, mocksKDL))
	m := d.mocksFor(dir)
	env := envMap(d.launchEnviron(dir, id, nil))
	assert.Equal(t, m.Server("stripe").URL(), env["AGNT_MOCK_STRIPE_URL"])
	assert.True(t, strings.HasPrefix(env["STRIPE_WEBHOOK_SECRET"], "whsec_"))
	assert.Equal(t, m.Server("resend").URL(), env["RESEND_BASE_URL"])

	env = envMap(d.launchEnviron(dir, id, []string{"RESEND_BASE_URL=https://api.resend.example"}))
	assert.Equal(t, "https://api.resend.example", env["RESEND_BASE_URL"], "the script's own value wins")
	assert.NotEmpty(t, startupEvents(d, id, "mocks_env_overridden"), "and the log says so")
}

// The app sends to the Resend mock; the message is in the outbox too.
func TestMocks_MailReachesTheOutbox(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	d.applyOutbox(dir, outboxConfig(t, "outbox {\n}"))
	d.applyMocks(dir, outboxConfig(t, mocksKDL))
	req, _ := http.NewRequest("POST", d.mocksFor(dir).Server("resend").URL()+"/emails", strings.NewReader(`{"from":"shop@example.test","to":"rae@example.test","subject":"Hello","text":"t"}`))
	req.Header.Set("Authorization", "Bearer re_test")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	resp.Body.Close()
	require.Equal(t, 200, resp.StatusCode)
	list := d.outboxFor(dir).box.List("", 10)
	require.Len(t, list, 1)
	assert.Equal(t, "Hello", list[0].Subject)
}

// The page's Stripe.js tag is pointed at the stand-in, and the stand-in's
// calls reach the mock through the proxy.
func TestMocks_ThroughTheProxy(t *testing.T) {
	assert.Equal(t, "/__devtool_mocks/", mocks.WebPrefix)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, `<html><head><script src="https://js.stripe.com/v3/"></script></head><body>shop</body></html>`)
	}))
	defer app.Close()
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	d.applyMocks(dir, outboxConfig(t, mocksKDL))
	p, err := d.proxym.Create(t.Context(), proxy.ProxyConfig{ID: "mocks-page", TargetURL: app.URL, ListenPort: 0, Path: dir})
	require.NoError(t, err)
	p.SetMocks(d.mocksFor(dir))
	base := p.ListenerOrigin()
	get := func(path string) (int, string) {
		req, _ := http.NewRequest("GET", base+path, nil)
		req.Header.Set("Accept", "text/html")
		req.Header.Set("Sec-Fetch-Dest", "iframe")
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	_, page := get("/")
	assert.NotContains(t, page, "js.stripe.com")
	assert.Contains(t, page, `src="/__devtool_mocks/stripe/stripe.js"`)
	code, js := get("/__devtool_mocks/stripe/stripe.js")
	assert.Equal(t, 200, code)
	assert.Contains(t, js, "window.Stripe")
	code, body := get("/__devtool_mocks/stripe/v1/payment_intents/pi_x?key=pk_test_1&client_secret=pi_x_secret_y")
	assert.Equal(t, 404, code, body)
	assert.Contains(t, body, "No such payment_intent")
	d.retireMocks(dir)
	code, _ = get("/__devtool_mocks/stripe/stripe.js")
	assert.Equal(t, 404, code)
}

func TestMocks_OverTheHub(t *testing.T) {
	dir := normalizePath(t.TempDir())
	d := newReviewBatchDaemon(t)
	c := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, c.Connect())
	defer c.Close()
	scope := protocol.DirectoryFilter{Directory: dir}
	r, err := c.Mocks("STATUS", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, false, r["active"])
	_, err = c.Mocks("LOG", scope, nil)
	assert.ErrorContains(t, err, "no mocks")

	d.applyMocks(dir, outboxConfig(t, mocksKDL))
	r, err = c.Mocks("STATUS", scope, nil)
	require.NoError(t, err)
	assert.Len(t, r["services"], 2)
	resp, err := http.Get(d.mocksFor(dir).Server("stripe").URL() + "/v1/tax/calculations/x")
	require.NoError(t, err)
	resp.Body.Close()
	r, err = c.Mocks("LOG", scope, map[string]interface{}{"unsupported": true})
	require.NoError(t, err)
	require.Len(t, r["calls"], 1)
	id := r["calls"].([]interface{})[0].(map[string]interface{})["id"].(string)
	r, err = c.Mocks("SHOW", scope, map[string]interface{}{"id": id})
	require.NoError(t, err)
	assert.Contains(t, r["notice"], "data")
	// The daemon socket meets the Pro gate too, not only the MCP tool.
	_, err = c.Mocks("RUN", scope, map[string]interface{}{"id": "webhook-late"})
	assert.ErrorContains(t, err, "playbooks are part of agnt Pro")
	_, err = c.Mocks("EVENT", scope, map[string]interface{}{"service": "resend", "event": "dispute"})
	assert.ErrorContains(t, err, "redeliver")
}

// An autostart called off before it reached the mocks does not start them:
// its session has gone, and nothing would stop them again.
func TestMocks_CancelledAutostartStartsNone(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	assert.False(t, d.applyMocksCtx(ctx, dir, outboxConfig(t, mocksKDL)))
	assert.Nil(t, d.mocksFor(dir))
}
