package daemon

import (
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// post sends a form (or JSON) body to a mock listener and returns the status
// and raw body.
func post(t *testing.T, url, body string, hdr ...string) (int, string) {
	t.Helper()
	req, err := http.NewRequest("POST", url, strings.NewReader(body))
	require.NoError(t, err)
	if strings.HasPrefix(body, "{") {
		req.Header.Set("Content-Type", "application/json")
	} else {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// The advanced_testing gate is enforced at the daemon's own mock listeners,
// and a licence installed or removed while the daemon runs takes effect at the
// next request — no restart, no reapplied config.
func TestMocks_AdvancedGateIsLiveAtTheDaemon(t *testing.T) {
	var advanced atomic.Bool // the operator's licence; starts off (free tier).
	d := NewForTest(t, DaemonConfig{
		SocketPath:            shortSockPath(t),
		MaxClients:            4,
		WriteTimeout:          2 * time.Second,
		StartupMonitorTimeout: 150 * time.Millisecond,
		Advanced:              advanced.Load,
	})
	dir := normalizePath(t.TempDir())
	require.True(t, d.applyMocks(dir, outboxConfig(t, "mocks {\n services {\n stripe\n paypal\n}\n}")))
	m := d.mocksFor(dir)
	require.NotNil(t, m)
	stripe := m.Server("stripe").URL()
	paypal := m.Server("paypal").URL()
	sk := []string{"Authorization", "Bearer sk_test_abc"}

	proRefused := func(label string, code int, body string) {
		assert.Equal(t, 402, code, "%s: want a Pro refusal", label)
		assert.Contains(t, body, "agnt mock", "%s", label)
		assert.Contains(t, body, "Pro", "%s", label)
	}

	// Free tier: the basic happy-path Stripe payment works; the catcher works.
	code, body := post(t, stripe+"/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa", sk...)
	require.Equal(t, 200, code, body)
	assert.Contains(t, body, `"status":"succeeded"`)

	// Free tier: a Pro operation, a Pro gateway and a chaos card are all refused.
	code, body = post(t, stripe+"/v1/coupons", "percent_off=25&duration=once", sk...)
	proRefused("coupon on free tier", code, body)
	code, body = post(t, stripe+"/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa_chargeDeclined", sk...)
	proRefused("decline card on free tier", code, body)
	code, body = post(t, paypal+"/v2/checkout/orders", `{"intent":"CAPTURE","purchase_units":[{"amount":{"currency_code":"USD","value":"10.00"}}]}`, "Authorization", "Bearer A")
	proRefused("paypal on free tier", code, body)

	// The operator installs the licence. No restart, no reapplied config.
	advanced.Store(true)

	code, body = post(t, stripe+"/v1/coupons", "percent_off=25&duration=once", sk...)
	require.Equal(t, 200, code, "coupon works once advanced_testing is granted, live: %s", body)

	// Removing the licence takes effect live too.
	advanced.Store(false)
	code, body = post(t, stripe+"/v1/coupons", "percent_off=25&duration=once", sk...)
	proRefused("coupon after the licence is removed", code, body)
}

// A hostile GraphQL document sent to the daemon's own Braintree listener gets
// a clean error, and the daemon and the mock keep answering. (The
// unrecoverable-crash cases run in a child process in internal/mocks.)
func TestMocks_HostileGraphQLDoesNotTakeDownTheDaemon(t *testing.T) {
	d := NewForTest(t, DaemonConfig{
		SocketPath:            shortSockPath(t),
		MaxClients:            4,
		WriteTimeout:          2 * time.Second,
		StartupMonitorTimeout: 150 * time.Millisecond,
		Advanced:              func() bool { return true },
	})
	dir := normalizePath(t.TempDir())
	require.True(t, d.applyMocks(dir, outboxConfig(t, "mocks {\n services {\n braintree\n}\n}")))
	bt := d.mocksFor(dir).Server("braintree").URL() + "/graphql"
	hdr := []string{"Authorization", "Basic cHViOnByaXY=", "Braintree-Version", "2019-01-01"}
	for _, q := range []string{
		`{"query":"query { ping ...A } fragment A on Query { ...A }"}`,
		`{"query":"query { ping ...A } fragment A on Query { ...B } fragment B on Query { ...A }"}`,
		`{"query":"query ` + strings.Repeat("{ ping ", 100000) + `"}`,
	} {
		code, body := post(t, bt, q, hdr...)
		assert.Equal(t, 200, code)
		assert.Contains(t, body, `"errorClass":"VALIDATION"`)
		code, body = post(t, bt, `{"query":"query { ping }"}`, hdr...)
		require.Equal(t, 200, code)
		require.Contains(t, body, `"ping":"pong"`)
	}
	assert.NotNil(t, d.mocksFor(dir), "the daemon still holds the project's mocks")
}

// MOCKS FAULT installs a fault on a service, which then fails on its own
// listener; clear removes it. Without advanced_testing it is refused at the
// daemon too, not only in the MCP tool.
func TestMocks_FaultOverTheHub(t *testing.T) {
	var advanced atomic.Bool
	d := NewForTest(t, DaemonConfig{
		SocketPath:            shortSockPath(t),
		MaxClients:            4,
		WriteTimeout:          2 * time.Second,
		StartupMonitorTimeout: 150 * time.Millisecond,
		Advanced:              advanced.Load,
	})
	dir := normalizePath(t.TempDir())
	require.True(t, d.applyMocks(dir, outboxConfig(t, "mocks {\n services {\n stripe\n}\n}")))
	stripe := d.mocksFor(dir).Server("stripe").URL()
	c := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, c.Connect())
	defer c.Close()
	scope := protocol.DirectoryFilter{Directory: dir}
	fault := map[string]interface{}{"service": "stripe", "fault": map[string]interface{}{"type": "http_error", "status": []int{503}, "path": "^/v1/payment_intents"}}
	pay := func() (int, string) {
		return post(t, stripe+"/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa", "Authorization", "Bearer sk_test_abc")
	}

	_, err := c.Mocks("FAULT", scope, fault)
	assert.ErrorContains(t, err, "agnt Pro")
	code, body := pay()
	require.Equal(t, 200, code, "a refused fault installs nothing: %s", body)

	advanced.Store(true)
	r, err := c.Mocks("FAULT", scope, fault)
	require.NoError(t, err)
	assert.NotEmpty(t, r["added"].(map[string]interface{})["id"])
	code, _ = pay()
	assert.Equal(t, 503, code)
	r, err = c.Mocks("STATUS", scope, nil)
	require.NoError(t, err)
	assert.Len(t, r["faults"].(map[string]interface{})["stripe"], 1)

	// clear with an id removes that fault only.
	r, err = c.Mocks("FAULT", scope, map[string]interface{}{"service": "stripe", "fault": map[string]interface{}{"type": "latency", "latency_ms": 1, "path": "^/v1/customers"}})
	require.NoError(t, err)
	_, err = c.Mocks("FAULT", scope, map[string]interface{}{"clear": true, "id": r["added"].(map[string]interface{})["id"]})
	require.NoError(t, err)
	r, err = c.Mocks("STATUS", scope, nil)
	require.NoError(t, err)
	assert.Len(t, r["faults"].(map[string]interface{})["stripe"], 1, "clearing one fault by id left the other")

	_, err = c.Mocks("FAULT", scope, map[string]interface{}{"clear": true})
	require.NoError(t, err)
	code, body = pay()
	assert.Equal(t, 200, code, "cleared: %s", body)
}
