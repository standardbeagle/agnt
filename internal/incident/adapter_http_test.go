package incident

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func httpEntry(method, url string, status int) proxy.HTTPLogEntry {
	return proxy.HTTPLogEntry{Method: method, URL: url, StatusCode: status}
}

func TestFromHTTPEntry_StormFingerprint_MergesDistinctURLsSameProxy(t *testing.T) {
	a, okA := FromHTTPEntry(httpEntry("GET", "/api/users", 500), "dev")
	b, okB := FromHTTPEntry(httpEntry("GET", "/api/orders", 503), "dev")
	require.True(t, okA)
	require.True(t, okB)
	assert.Equal(t, a.Fingerprint, b.Fingerprint,
		"any 5xx from the same proxy shares one storm fingerprint")
	assert.Equal(t, "5xx", a.Category)
}

func TestFromHTTPEntry_StormFingerprint_DistinctPerProxy(t *testing.T) {
	a, _ := FromHTTPEntry(httpEntry("GET", "/api/users", 500), "dev")
	b, _ := FromHTTPEntry(httpEntry("GET", "/api/users", 500), "staging")
	assert.NotEqual(t, a.Fingerprint, b.Fingerprint,
		"two proxies' storms must not merge")
}

func TestFromHTTPEntry_StormFingerprint_4xxDistinctFrom5xx(t *testing.T) {
	a, _ := FromHTTPEntry(httpEntry("GET", "/x", 500), "dev")
	b, _ := FromHTTPEntry(httpEntry("GET", "/x", 404), "dev")
	assert.NotEqual(t, a.Fingerprint, b.Fingerprint)
	assert.Equal(t, "5xx", a.Category)
	assert.Equal(t, "4xx", b.Category)
}

func TestFromHTTPEntry_SummaryKeepsURL(t *testing.T) {
	ev, _ := FromHTTPEntry(httpEntry("GET", "/api/users", 500), "dev")
	assert.Contains(t, ev.Summary, "/api/users",
		"summary keeps the human URL even though the fingerprint drops it")
	assert.Equal(t, "/api/users", ev.Ctx.URL)
}

// TestFromHTTPEntry_ReadinessSentinelIsNotAnIncident pins the filter that used
// to live in get_errors. The gate answers every request with this 503 for the
// whole startup race, so without the filter a multi-service project opens with
// an inbox full of its own retry signal — and the real backend error, when it
// arrives, is buried under it.
func TestFromHTTPEntry_ReadinessSentinelIsNotAnIncident(t *testing.T) {
	t.Parallel()

	body := `{"error":"` + proxy.ReadinessSentinel + `","message":"waiting for api","retry_after_ms":500}`
	cases := []struct {
		name string
		he   proxy.HTTPLogEntry
		want bool // want an incident?
	}{
		{
			name: "sentinel in body",
			he:   proxy.HTTPLogEntry{Method: "GET", URL: "/api/x", StatusCode: 503, ResponseBody: body},
		},
		{
			name: "sentinel in synthetic error field",
			he:   proxy.HTTPLogEntry{Method: "GET", URL: "/api/x", StatusCode: 503, Error: proxy.ReadinessSentinel},
		},
		{
			// A genuine upstream 503 must still be reported: the filter keys on
			// the marker, not on the status code.
			name: "real 503 without the marker",
			he:   proxy.HTTPLogEntry{Method: "GET", URL: "/api/x", StatusCode: 503, ResponseBody: "upstream overloaded"},
			want: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, ok := FromHTTPEntry(tc.he, "dev")
			if ok != tc.want {
				t.Errorf("FromHTTPEntry produced incident=%v, want %v", ok, tc.want)
			}
		})
	}
}

// A request the client abandoned (tab closed, AbortController) is recorded by
// the proxy as 499. It is not a backend failure and must not become an
// incident — before, the same request arrived as an error-severity http_5xx.
func TestFromHTTPEntry_ClientClosedRequestIsNotAnIncident(t *testing.T) {
	he := httpEntry("GET", "/api/slow", proxy.StatusClientClosedRequest)
	he.Error = "context canceled"
	_, ok := FromHTTPEntry(he, "dev")
	assert.False(t, ok)

	_, ok = FromHTTPEntry(httpEntry("GET", "/api/slow", 502), "dev")
	assert.True(t, ok, "premise: a real 502 is still an incident")
}

func TestFromHTTPEntry_BodyTruncationKeepsRunesWhole(t *testing.T) {
	he := httpEntry("GET", "/x", 500)
	he.ResponseBody = strings.Repeat("€", 400) // 3-byte runes: 500 falls mid-rune
	ev, ok := FromHTTPEntry(he, "dev")
	require.True(t, ok)
	require.True(t, ev.PayloadRef != nil || len(ev.payload) > 0)
	assert.True(t, utf8.Valid(ev.payload), "stored payload must be valid UTF-8")
}

// agnt's own routes are agnt's traffic: the persona chip's /__agnt/oidc/state
// probe answered 404 by an app without dev-oidc surfaced as an http_4xx
// warning. Neither /__agnt/* nor /__devtool* is ever an app incident.
func TestFromHTTPEntry_AgntRoutesAreNotIncidents(t *testing.T) {
	for _, u := range []string{
		"/__agnt/oidc/state",
		"http://localhost:4000/__agnt/oidc/state?x=1",
		"/__devtool_metrics",
		"/__devtool/bundle.js",
	} {
		_, ok := FromHTTPEntry(httpEntry("GET", u, 404), "dev")
		assert.False(t, ok, u)
		_, ok = FromHTTPEntry(httpEntry("GET", u, 500), "dev")
		assert.False(t, ok, u)
	}
	// Near misses: the app's own paths that merely look similar still count.
	for _, u := range []string{"/api/__agnt/oidc/state", "/__agntish", "/devtool/x"} {
		_, ok := FromHTTPEntry(httpEntry("GET", u, 404), "dev")
		assert.True(t, ok, u)
	}
}
