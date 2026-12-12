package replaytest

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

func TestUncapturedPostCannotMatch(t *testing.T) {
	const missing = "[request body not captured: chunked or unknown length]"
	log := []proxy.LogEntry{{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "POST", URL: "/api", RequestBody: missing}}}
	capture := &proxy.ReplayRecording{Calls: []proxy.ReplayCall{{Method: "POST", URL: "/api", RequestBody: missing}}}
	for _, source := range []*proxy.ReplayRecording{capture, nil} {
		sc := Assemble("post", "http://h", log, source)
		_, err := newReplayServer(sc, "", nil).take(reqData, "POST", "http://h/api", "different")
		assert.Error(t, err, "uncaptured request matched an arbitrary POST")
		assert.NotEmpty(t, sc.Stats().Unreplayable)
	}
}

func TestSettleFailsWithOutstandingRequests(t *testing.T) {
	rs := newReplayServer(&Scenario{}, "", nil)
	rs.inflight.Add(2)
	rs.settle(0)
	require.Len(t, rs.Failures(), 1)
	assert.Contains(t, rs.Failures()[0], "2 request")
}

func captureScenario(t *testing.T) *Scenario {
	t.Helper()
	capture := &proxy.ReplayRecording{
		TargetURL:    "http://localhost:3000",
		ProxyOrigins: []string{"http://localhost:3858"},
		Calls: []proxy.ReplayCall{
			{Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/auth/signin?test=true", Status: 200,
				Headers: map[string]string{"Content-Type": "text/html", "Content-Encoding": "gzip", "Content-Length": "99"},
				Body:    `<!DOCTYPE html><a href="http://localhost:3858/build?__devtool_frame=ab12">b</a>`},
			{Kind: proxy.ReplayKindData, Method: "GET", URL: "/api/auth/csrf", Status: 200,
				Headers: map[string]string{"Content-Type": "application/json"}, Body: `{"csrfToken":"real-csrf-value-123"}`},
			{Kind: proxy.ReplayKindData, Method: "POST", URL: "/api/auth/callback/dev", Status: 200,
				RequestContentType: "application/x-www-form-urlencoded",
				RequestBody:        "email=test%40example.com&csrfToken=real-csrf-value-123&callbackUrl=http%3A%2F%2Flocalhost%3A3858%2Fauth%2Fsignin%3Ftest%3Dtrue%26__devtool_frame%3Dab12&json=true",
				Headers:            map[string]string{"Content-Type": "application/json"},
				Body:               `{"url":"http://localhost:3858/auth/signin?test=true&__devtool_frame=ab12"}`},
			{Kind: proxy.ReplayKindData, Method: "GET", URL: "/api/conversations?limit=5", Status: 200, Body: `{"conversations":[]}`},
			{Kind: proxy.ReplayKindData, Method: "GET", URL: "/api/blob", Status: 200, Undecodable: `content coding "compress" has no decoder`},
		},
	}
	sc := Assemble("signin", "http://localhost:3000", nil, capture)
	Redact(sc, RedactRules{})
	return sc
}

// The proxy's recording becomes document and data recordings: whole bodies,
// the proxy's origin and frame marker rewritten to what the page sees at
// replay, decoded bodies without a stale Content-Encoding, and an undecodable
// body recorded as unreplayable with no body.
func TestAssembleFromProxyCapture(t *testing.T) {
	sc := captureScenario(t)
	require.Len(t, sc.Recordings, 5)
	doc := sc.Recordings[0]
	assert.Equal(t, KindDocument, doc.Kind)
	assert.Equal(t, "/auth/signin", doc.Match.Path)
	assert.Equal(t, []string{"test"}, doc.Match.QueryKeys)
	assert.Equal(t, `<!DOCTYPE html><a href="http://localhost:3000/build">b</a>`, sc.Blobs[doc.BodyRef])
	assert.NotContains(t, doc.Headers, "Content-Encoding")
	assert.NotContains(t, doc.Headers, "Content-Length")

	cb := sc.Recordings[2]
	assert.Equal(t, `{"url":"http://localhost:3000/auth/signin?test=true"}`, sc.Blobs[cb.BodyRef])
	assert.NotContains(t, cb.RequestBody, "3858")
	assert.NotContains(t, cb.RequestBody, "__devtool_frame")
	assert.NotContains(t, cb.RequestBody, "real-csrf", "the CSRF token is redacted in the stored request body")

	assert.Equal(t, "/api/conversations", sc.Recordings[3].Match.Path, "a plain word is not an id")
	blob := sc.Recordings[4]
	assert.NotEmpty(t, blob.Unreplayable)
	assert.Empty(t, sc.Blobs[blob.BodyRef])
	assert.Equal(t, "/auth/signin?test=true", sc.Steps[0].Selector)

	st := sc.Stats()
	assert.Equal(t, 1, st.Documents)
	require.Len(t, st.Unreplayable, 1)
	assert.Contains(t, st.Unreplayable[0], "GET /api/blob")
}

// Without the proxy capture (an older daemon), the traffic log is used for
// data calls only; static assets and documents are not recorded, and a body
// the log replaced with a placeholder is unreplayable, never served as text.
func TestAssembleFromLogSkipsAssetsAndPlaceholders(t *testing.T) {
	entries := []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/_next/static/chunks/a.js", StatusCode: 200,
			RequestHeaders:  map[string]string{"Sec-Fetch-Dest": "script"},
			ResponseHeaders: map[string]string{"Content-Type": "application/javascript"}, ResponseBody: "[content-encoded gzip body not captured: 796 bytes]", ResponseBodyIncomplete: true}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/favicon.ico", StatusCode: 200,
			RequestHeaders: map[string]string{"Sec-Fetch-Dest": "image"}, ResponseBody: "[image/x-icon body not captured: 2908 bytes]", ResponseBodyIncomplete: true}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/auth/signin", StatusCode: 200,
			RequestHeaders:  map[string]string{"Sec-Fetch-Dest": "iframe"},
			ResponseHeaders: map[string]string{"Content-Type": "text/html"}, ResponseBody: "<html>"}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/?_rsc=x", StatusCode: 200,
			RequestHeaders:  map[string]string{"Sec-Fetch-Dest": "empty", "Rsc": "1"},
			ResponseHeaders: map[string]string{"Content-Type": "text/x-component"}, ResponseBody: "[content-encoded gzip body not captured: 1101 bytes]", ResponseBodyIncomplete: true}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/scenarios", StatusCode: 200,
			RequestHeaders:  map[string]string{"Sec-Fetch-Dest": "empty"},
			ResponseHeaders: map[string]string{"Content-Type": "application/json"}, ResponseBody: `{"a":` + proxy.TruncatedBodySuffix, ResponseBodyIncomplete: true}},
	}
	sc := AssembleScenario("log", "http://h", entries)
	require.Len(t, sc.Recordings, 2, "%+v", sc.Recordings)
	rsc := sc.Recordings[0]
	assert.Equal(t, "/", rsc.Match.Path)
	assert.NotEmpty(t, rsc.Unreplayable)
	assert.Empty(t, sc.Blobs[rsc.BodyRef], "a placeholder is never stored as the body")
	st := sc.Stats()
	assert.Equal(t, []string{"GET /api/scenarios"}, st.Truncated, "the truncated list names no asset")
}

func TestScrubProxyRefs(t *testing.T) {
	o := []string{"http://localhost:3858"}
	cases := map[string]string{
		"http://localhost:3858/a?__devtool_frame=ab12":                "http://localhost:3000/a",
		"/a?x=1&__devtool_frame=ab12":                                 "/a?x=1",
		"/a?__devtool_frame=ab12&x=1":                                 "/a?x=1",
		`src="/a?x=1&amp;__devtool_frame=ab12"`:                       `src="/a?x=1"`,
		"cb=http%3A%2F%2Flocalhost%3A3858%2Fa%3F__devtool_frame%3Dab": "cb=http%3A%2F%2Flocalhost%3A3000%2Fa",
		"cb=%2Fa%3F__devtool_frame%3Dab%26x%3D1":                      "cb=%2Fa%3Fx%3D1",
		"cb=%2Fa%3Fx%3D1%26__devtool_frame%3Dab12":                    "cb=%2Fa%3Fx%3D1",
	}
	for in, want := range cases {
		assert.Equal(t, want, scrubProxyRefs(in, o, "http://localhost:3000"), in)
	}
}

func TestRequestBodyMatching(t *testing.T) {
	// A form whose CSRF token was redacted matches whatever token the page
	// posts back (it was served the redacted one).
	rec := &Recording{RequestBody: "email=test%40example.com&csrfToken=%5Bredacted%3Afield%5D&json=true"}
	assert.True(t, requestBodyMatches(rec, "json=true&csrfToken=%5Bredacted%3Afield%5D&email=test%40example.com", nil), "field order does not matter")
	assert.True(t, requestBodyMatches(rec, "email=test%40example.com&csrfToken=anything&json=true", nil))
	assert.False(t, requestBodyMatches(rec, "email=other%40example.com&csrfToken=x&json=true", nil), "an unredacted field must match")
	assert.False(t, requestBodyMatches(rec, "email=test%40example.com&json=true", nil), "a missing field does not match")

	j := &Recording{RequestBody: `{"title":"RT world","token":"[redacted:field]","tags":["a"]}`}
	assert.True(t, requestBodyMatches(j, `{"tags":["a"],"token":"live","title":"RT world"}`, nil))
	assert.False(t, requestBodyMatches(j, `{"tags":["a"],"token":"live","title":"other"}`, nil))

	sig := &Recording{RequestBodySig: bodySig(`{"carrier":"ups"}`)}
	assert.True(t, requestBodyMatches(sig, `{"carrier":"ups"}`, nil))
	assert.False(t, requestBodyMatches(sig, `{"carrier":"dhl"}`, nil))
	assert.True(t, requestBodyMatches(&Recording{}, "anything", nil))

	text := &Recording{RequestBody: "Bearer [redacted:token] go"}
	assert.True(t, requestBodyMatches(text, "Bearer abc.def go", nil))
}

func TestReplayServerMatchesByKindHitsAndBody(t *testing.T) {
	sc := captureScenario(t)
	rs := newReplayServer(sc, "", nil)
	assert.True(t, rs.serveDocs)

	doc, err := rs.take(reqDocument, "GET", "http://localhost:3000/auth/signin?test=true", "")
	require.NoError(t, err)
	assert.Equal(t, KindDocument, doc.Kind)
	again, err := rs.take(reqDocument, "GET", "http://localhost:3000/auth/signin?test=true", "")
	require.NoError(t, err, "once its hits are used, the last recording keeps answering")
	assert.Same(t, doc, again)
	_, err = rs.take(reqData, "GET", "http://localhost:3000/api/auth/csrf", "")
	require.NoError(t, err)
	_, err = rs.take(reqDocument, "GET", "http://localhost:3000/api/conversations?limit=1", "")
	assert.Error(t, err, "a data recording never answers a document request")

	post := "email=test%40example.com&csrfToken=%5Bredacted%3Afield%5D&callbackUrl=http%3A%2F%2Flocalhost%3A3000%2Fauth%2Fsignin%3Ftest%3Dtrue&json=true"
	rec, err := rs.take(reqData, "POST", "http://localhost:3000/api/auth/callback/dev", post)
	require.NoError(t, err, "sign-in with a dev credentials provider matches after redaction")
	assert.Equal(t, 200, rec.Status)

	_, err = rs.take(reqData, "GET", "http://localhost:3000/api/unknown", "")
	assert.ErrorContains(t, err, "no recording of GET /api/unknown")
}

// A scenario saved at version 1 stored /api/conversations as /api/:id; replay
// templates requests with that rule, so it still matches.
func TestReplayServerKeepsLegacyTemplating(t *testing.T) {
	sc := &Scenario{Version: 1, BaseURL: "http://h", Blobs: map[string]string{"b": "{}"},
		Recordings: []Recording{{Match: MatchKey{Method: "GET", Path: "/api/:id"}, Status: 200, BodyRef: "b", Hits: 1}}}
	rs := newReplayServer(sc, "", nil)
	assert.False(t, rs.serveDocs, "no document recordings: documents load live")
	_, err := rs.take(reqData, "GET", "http://h/api/conversations", "")
	assert.NoError(t, err)
}

func TestClassifyResource(t *testing.T) {
	assert.Equal(t, reqDocument, classifyResource(network.ResourceTypeDocument, "http://h/a"))
	assert.Equal(t, reqData, classifyResource(network.ResourceTypeFetch, "http://h/api"))
	assert.Equal(t, reqData, classifyResource(network.ResourceTypeXHR, "http://h/api"))
	assert.Equal(t, reqStatic, classifyResource(network.ResourceTypeFetch, "http://h/_next/static/x.js"))
	assert.Equal(t, reqStatic, classifyResource(network.ResourceTypeScript, "http://h/app.js"))
	assert.Equal(t, reqStatic, classifyResource(network.ResourceTypeImage, "http://h/a.png"))
	assert.Equal(t, reqPassThrough, classifyResource(network.ResourceTypeFetch, "data:text/plain,x"))
}

func TestFulfillHeadersDropStaleEncoding(t *testing.T) {
	hs := fulfillHeaders(map[string]string{"Content-Type": "application/json", "Content-Encoding": "gzip", "Content-Length": "10", "Set-Cookie": "[redacted:header]", "X-A": "1"})
	var names []string
	for _, h := range hs {
		names = append(names, h.Name)
	}
	assert.Equal(t, "Content-Type,X-A", strings.Join(names, ","))
}

func TestStaticURLMovesOnlyTheAppOrigin(t *testing.T) {
	base, _ := url.Parse("http://127.0.0.1:9000/front")
	rs := newReplayServer(&Scenario{BaseURL: "http://localhost:3000"}, "", base)
	assert.Equal(t, "http://127.0.0.1:9000/front/_next/static/a.js?v=1", rs.staticURL("http://localhost:3000/_next/static/a.js?v=1"))
	assert.Equal(t, "", rs.staticURL("https://cdn.example.com/a.js"))
}

func TestServeStaticNeverUsesTheAppOrigin(t *testing.T) {
	base, _ := url.Parse("http://127.0.0.1:9000")
	rs := newReplayServer(&Scenario{BaseURL: "http://localhost:3000"}, "", base)
	assert.Equal(t, "http://127.0.0.1:9000/app.js", rs.staticURL("http://localhost:3000/app.js"))
	none := newReplayServer(&Scenario{BaseURL: "http://localhost:3000"}, "", nil)
	assert.Equal(t, "", none.staticURL("http://localhost:3000/app.js"), "without a static base, assets continue to the app")
}

func TestPrefetchSignal(t *testing.T) {
	cases := []struct {
		rt   network.ResourceType
		h    network.Headers
		want string
	}{
		{network.ResourceTypePrefetch, nil, "resource type Prefetch"},
		{network.ResourceTypeFetch, network.Headers{"Next-Router-Prefetch": "1", "RSC": "1"}, "Next-Router-Prefetch: 1"},
		{network.ResourceTypeFetch, network.Headers{"next-router-prefetch": "2"}, "Next-Router-Prefetch: 2"},
		{network.ResourceTypeOther, network.Headers{"Sec-Purpose": "prefetch;prerender"}, "Sec-Purpose: prefetch;prerender"},
		{network.ResourceTypeOther, network.Headers{"Purpose": "prefetch"}, "Purpose: prefetch"},
		// What a navigation's own RSC fetch, and a plain API call, send.
		{network.ResourceTypeFetch, network.Headers{"RSC": "1", "Next-Router-State-Tree": "%5B%5D"}, ""},
		{network.ResourceTypeFetch, network.Headers{"Next-Router-Prefetch": "0"}, ""},
		{network.ResourceTypeXHR, nil, ""},
		{network.ResourceTypeFetch, network.Headers{"Sec-Purpose": "prerender"}, ""},
	}
	for _, c := range cases {
		assert.Equal(t, c.want, prefetchSignal(c.rt, c.h), "%s %v", c.rt, c.h)
	}
}

// An unmatched request is held for the hold window: one the page cancels
// meanwhile (or had canceled before it was held) is not a failure; one it
// keeps waiting on is.
func TestHoldUnmatched_CanceledRequestsAreNotFailures(t *testing.T) {
	rs := newReplayServer(&Scenario{Version: ScenarioVersion, BaseURL: "http://h"}, "", nil)
	rs.hold = 2 * time.Second
	ctx := context.Background()

	done := make(chan bool, 1)
	start := time.Now()
	go func() { done <- rs.holdUnmatched(ctx, "req-1") }()
	require.Eventually(t, func() bool {
		rs.mu.Lock()
		defer rs.mu.Unlock()
		return rs.held["req-1"] != nil
	}, time.Second, 5*time.Millisecond)
	rs.cancel("req-1")
	assert.True(t, <-done, "a request the page cancels while held is canceled")
	assert.Less(t, time.Since(start), rs.hold, "the cancel releases the hold at once")

	rs.cancel("req-2")
	assert.True(t, rs.holdUnmatched(ctx, "req-2"), "a cancel seen before the hold counts")

	rs.hold = 50 * time.Millisecond
	assert.False(t, rs.holdUnmatched(ctx, "req-3"), "a request the page keeps waiting on fails after the hold")
	assert.False(t, rs.holdUnmatched(ctx, ""), "a request with no Network id is not held")
}
