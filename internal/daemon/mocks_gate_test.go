package daemon

import (
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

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
