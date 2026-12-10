package replaytest

import (
	"errors"
	"testing"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// iad is ia with the page's document id and path at the event.
func iad(kind, sel string, pageTime float64, seq int64, doc, href string) proxy.LogEntry {
	e := ia(kind, sel, pageTime, seq)
	e.Interaction.Doc, e.Interaction.Href = doc, href
	return e
}

// A click or submit whose next event happened in another document loaded a
// page; one whose next event is in the same document on another path changed
// the route; one that stayed put marks nothing. The last step loaded a page
// when the proxy recorded a document after it. The proxy's frame marker is
// not part of a path.
func TestRecorderMarksNavigations(t *testing.T) {
	sub := iad("submit", "#settings", 2001, 3, "d1", "/settings?__devtool_frame=ab12")
	sub.Interaction.Submitter = "#save"
	last := iad("submit", "#account", 6001, 2, "d3", "/account")
	last.Interaction.Submitter = "#update"
	entries := []proxy.LogEntry{
		iad("click", "#tab-advanced", 1000, 1, "d1", "/settings"), // stays on the page
		iad("click", "#save", 2000, 2, "d1", "/settings"),         // merged into the submit
		sub, // posts, 302, new document
		iad("click", "nav >> role=link[name=\"Account\"]", 3000, 1, "d2", "/settings?updated=1"), // client-side route
		iad("input", "#name", 4000, 2, "d2", "/account"),
		iad("click", "#update", 6000, 1, "d3", "/account"),
		last,
	}
	start := time.UnixMilli(500)
	capture := &proxy.ReplayRecording{Calls: []proxy.ReplayCall{
		{Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/settings", Time: start},
		{Kind: proxy.ReplayKindDocument, Method: "POST", URL: "/settings", Time: time.UnixMilli(2300)},
		{Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/settings?updated=1", Time: time.UnixMilli(2400)},
		{Kind: proxy.ReplayKindDocument, Method: "POST", URL: "/account", Time: time.UnixMilli(6200)},
		{Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/account?saved=1&__devtool_frame=cd34", Time: time.UnixMilli(6300)},
	}}
	sc := Assemble("nav", "http://h", entries, capture)
	require.Len(t, sc.Steps, 6, "%+v", sc.Steps)
	assert.Nil(t, sc.Steps[1].Navigation, "a click that stayed on its page does not wait")
	assert.Equal(t, &StepNavigation{Kind: NavDocument, Path: "/settings?updated=1"}, sc.Steps[2].Navigation)
	assert.Equal(t, &StepNavigation{Kind: NavSameDocument, Path: "/account"}, sc.Steps[3].Navigation)
	assert.Nil(t, sc.Steps[4].Navigation, "an input never waits")
	assert.Equal(t, &StepNavigation{Kind: NavDocument, Path: "/account?saved=1"}, sc.Steps[5].Navigation)

	// An older page script stamps no document: nothing is marked, and
	// replay does not wait.
	old := AssembleScenario("old", "http://h", []proxy.LogEntry{ia("click", "#a", 1, 1), ia("click", "#b", 2, 1)})
	for _, st := range old.Steps {
		assert.Nil(t, st.Navigation)
	}
}

// A body read that finds the DOM replaced under it is read again, a bounded
// number of times; any other error is returned at once.
func TestReadFreshRetriesAReplacedDocument(t *testing.T) {
	replaced := errors.New("could not retrieve attribute \"outerHTML\": No node with given id found (-32000)")
	calls := 0
	out, err := readFresh(func() (string, error) {
		calls++
		if calls < 3 {
			return "", replaced
		}
		return "<body>new</body>", nil
	}, 5, time.Millisecond)
	require.NoError(t, err)
	assert.Equal(t, "<body>new</body>", out)
	assert.Equal(t, 3, calls)

	calls = 0
	_, err = readFresh(func() (string, error) { calls++; return "", replaced }, 4, time.Millisecond)
	assert.ErrorIs(t, err, replaced)
	assert.Equal(t, 4, calls, "bounded")

	calls = 0
	other := errors.New("context deadline exceeded")
	_, err = readFresh(func() (string, error) { calls++; return "", other }, 4, time.Millisecond)
	assert.ErrorIs(t, err, other)
	assert.Equal(t, 1, calls, "not a replaced document: no retry")
}

// Chrome refusing to answer a request the page already abandoned is a note;
// any other refusal fails the run.
func TestChromeRefusedAbandonedRequestIsANote(t *testing.T) {
	rs := newReplayServer(&Scenario{BaseURL: "http://h"}, "", nil)
	assert.False(t, rs.chromeRefused("serve static asset http://h/spin.gif", errors.New("Invalid InterceptionId. (-32602)")))
	assert.Empty(t, rs.Failures())
	require.Len(t, rs.Notes(), 1)
	assert.Contains(t, rs.Notes()[0], "the page abandoned the request")

	assert.True(t, rs.chromeRefused("serve GET http://h/api", errors.New("Invalid http status code or phrase (-32602)")))
	require.Len(t, rs.Failures(), 1)
	assert.Contains(t, rs.Failures()[0], "Invalid http status code")
}

// Live static fetches get the call's credentials only on the origins they
// are for; another origin gets none.
func TestStaticRequestHeadersOnlyForNamedOrigins(t *testing.T) {
	a, err := ResolveAuth(AuthInput{
		Headers:       map[string]string{"Authorization": "Bearer tok-123456"},
		HeaderOrigins: []string{"http://static.widgets.test:9000"},
		Cookies:       []CookieInput{{Name: "sid", Value: "sid-abcdef"}, {Name: "edge", Value: "e1", Domain: ".widgets.test"}},
	}, "http://127.0.0.1:3000", "", envOf(nil))
	require.NoError(t, err)

	h := a.staticRequestHeaders("http://127.0.0.1:3000/assets/app.js")
	assert.Equal(t, "Bearer tok-123456", h.Get("Authorization"))
	assert.Equal(t, "sid=sid-abcdef", h.Get("Cookie"))

	h = a.staticRequestHeaders("http://static.widgets.test:9000/app.js")
	assert.Equal(t, "Bearer tok-123456", h.Get("Authorization"))
	assert.Equal(t, "edge=e1", h.Get("Cookie"))

	assert.Nil(t, a.staticRequestHeaders("http://cdn.other.test/lib.js"))
	assert.Nil(t, a.staticRequestHeaders("http://127.0.0.1:3001/app.js"), "another port is another origin")
	var none *Auth
	assert.Nil(t, none.staticRequestHeaders("http://127.0.0.1:3000/app.js"))
	assert.False(t, none.namesOrigin("http://127.0.0.1:3000/"))
}

// Static assets that did not arrive are counted by why: refused or not
// answered.
func TestStaticAssetOutcome(t *testing.T) {
	assert.True(t, connectionFailure("net::ERR_CONNECTION_REFUSED"))
	assert.False(t, connectionFailure("net::ERR_ABORTED"))
	assert.False(t, connectionFailure("net::ERR_BLOCKED_BY_CLIENT"))
	rs := newReplayServer(&Scenario{BaseURL: "http://h"}, "", nil)
	assert.True(t, rs.StaticAssets().Empty())
	rs.markStaticLive(network.RequestID("1"))
	assert.True(t, rs.isStaticLive("1"))
	assert.False(t, rs.isStaticLive("2"))
	rs.staticRefused(403)
	rs.staticRefused(401)
	rs.staticUnreachable("net::ERR_CONNECTION_REFUSED")
	st := rs.StaticAssets()
	assert.Equal(t, StaticAssetOutcome{Refused: 2, RefusedStatus: 403, Unreachable: 1, UnreachableBy: "net::ERR_CONNECTION_REFUSED"}, st)
}
