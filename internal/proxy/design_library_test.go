package proxy

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func designLibProxy(t *testing.T, allowed *bool) (*ProxyServer, *designlib.Store) {
	t.Helper()
	ps := newGateProxy(t)
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	obs := designlib.PageObs{V: 1, URL: "/", Title: "Home", Tokens: map[string]map[string]designlib.TokenUse{
		"color_background": {"#2563eb": {N: 3}}}}
	require.NoError(t, obs.Validate())
	st.Add(obs, time.Now())
	require.NoError(t, st.PutShot("0123abcd", append([]byte("\x89PNG\r\n\x1a\n"), 1, 2, 3)))
	free, err := designlib.OpenFree(t.TempDir())
	require.NoError(t, err)
	ps.SetDesignLibrary(&DesignLibraryHooks{Name: "Shop", Allowed: func() bool { return *allowed },
		Open: func() (*designlib.Store, error) { return st, nil }, OpenFree: func() (*designlib.Store, error) { return free, nil }})
	return ps, st
}

func serveLib(ps *ProxyServer, path, remote, host string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, "http://"+host+path, nil)
	r.RemoteAddr = remote
	w := httptest.NewRecorder()
	ps.serveDesignLibrary(w, r)
	return w
}

func localHost(t *testing.T, ps *ProxyServer) string {
	t.Helper()
	u := ps.ListenerOrigin()
	require.NotEmpty(t, u, "premise: the gate proxy listens")
	return httptest.NewRequest(http.MethodGet, u, nil).Host
}

func TestDesignLibrary_LocalBrowserGetsAScriptlessPage(t *testing.T) {
	allowed := true
	ps, _ := designLibProxy(t, &allowed)
	w := serveLib(ps, designlib.ViewPath, "127.0.0.1:50000", localHost(t, ps))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	csp := w.Header().Get("Content-Security-Policy")
	assert.Contains(t, csp, "default-src 'none'")
	assert.NotContains(t, csp, "script-src")
	assert.Contains(t, csp, "style-src 'nonce-")
	assert.NotContains(t, w.Body.String(), "<script")
	assert.Contains(t, w.Body.String(), "#2563eb")
	nonce := strings.TrimSuffix(strings.SplitN(strings.SplitN(csp, "'nonce-", 2)[1], "'", 2)[0], "")
	assert.Contains(t, w.Body.String(), `<style nonce="`+nonce+`">`)

	shot := serveLib(ps, designlib.ShotsPath+"0123abcd.png", "127.0.0.1:50000", localHost(t, ps))
	assert.Equal(t, http.StatusOK, shot.Code)
	assert.Equal(t, "image/png", shot.Header().Get("Content-Type"))
	for _, bad := range []string{"../library.json", "0123abcd.png/../../library.json", "ffffffff.png", "0123ABCD.png"} {
		assert.Equal(t, http.StatusNotFound, serveLib(ps, designlib.ShotsPath+bad, "127.0.0.1:50000", localHost(t, ps)).Code, bad)
	}
}

// A tunnel visitor must not read the app's page list and selectors.
func TestDesignLibrary_UntrustedCallerRefused(t *testing.T) {
	allowed := true
	ps, _ := designLibProxy(t, &allowed)
	w := serveLib(ps, designlib.ViewPath, "203.0.113.9:4000", "demo.example.com")
	assert.Equal(t, http.StatusForbidden, w.Code)
	assert.NotContains(t, w.Body.String(), "#2563eb")
}

// The Pro check is made per request: removing the licence closes the page.
func TestDesignLibrary_ProGateIsLive(t *testing.T) {
	allowed := true
	ps, _ := designLibProxy(t, &allowed)
	host := localHost(t, ps)
	require.Equal(t, http.StatusOK, serveLib(ps, designlib.ViewPath, "127.0.0.1:50000", host).Code, "premise")
	allowed = false
	w := serveLib(ps, designlib.ViewPath, "127.0.0.1:50000", host)
	assert.Equal(t, http.StatusPaymentRequired, w.Code)
	assert.Contains(t, w.Body.String(), "component_extract")
	assert.Contains(t, w.Body.String(), designlib.FreeOption)
	assert.Contains(t, w.Body.String(), `design_library {action: "summary"}`)
	assert.Equal(t, http.StatusNotFound, serveLib(ps, designlib.ShotsPath+"0123abcd.png", "127.0.0.1:50000", host).Code,
		"without the licence the library's screenshots are not served")
}

func TestDesignLibrary_NotMounted(t *testing.T) {
	ps := newGateProxy(t)
	assert.Equal(t, http.StatusNotFound, serveLib(ps, designlib.ViewPath, "127.0.0.1:50000", localHost(t, ps)).Code)
}

// A library mounted without a licence check is closed, not open.
func TestDesignLibrary_NoLicenceCheckIsClosed(t *testing.T) {
	ps := newGateProxy(t)
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	ps.SetDesignLibrary(&DesignLibraryHooks{Name: "Shop", Open: func() (*designlib.Store, error) { return st, nil }})
	assert.Equal(t, http.StatusPaymentRequired, serveLib(ps, designlib.ViewPath, "127.0.0.1:50000", localHost(t, ps)).Code)
}

func TestDesignLibrary_MatrixTrustedAndScriptless(t *testing.T) {
	allowed := true
	server, store := designLibProxy(t, &allowed)
	observation := designlib.PageObs{V: 1, URL: "/", Components: []designlib.PageComponent{{Kind: "button", Name: "Save", Family: "abcdef12", FP: "12345678", Sel: "#save", N: 1}}}
	require.NoError(t, observation.Validate())
	store.Add(observation, time.Now())
	path := designlib.ViewPath + "?matrix=abcdef12&x=0&y=1"
	trusted := serveLib(server, path, "127.0.0.1:50000", localHost(t, server))
	require.Equal(t, http.StatusOK, trusted.Code)
	require.Contains(t, trusted.Body.String(), `id="matrix"`)
	require.Contains(t, trusted.Body.String(), "no model bound")
	require.NotContains(t, trusted.Body.String(), "<script")
	require.Contains(t, trusted.Header().Get("Content-Security-Policy"), "default-src 'none'")
	refused := serveLib(server, path, "203.0.113.9:4000", "demo.example.com")
	require.Equal(t, http.StatusForbidden, refused.Code)
	require.NotContains(t, refused.Body.String(), "no model bound")
}

type crawlHooks struct {
	plan    *designlib.CrawlPlan
	status  *designlib.CrawlProgress
	startOK error
	started []string
	stopped int
}

// crawlProxy mounts a library with one component and scripted crawl hooks.
func crawlProxy(t *testing.T, allowed *bool) (*ProxyServer, *crawlHooks) {
	t.Helper()
	ps, st := designLibProxy(t, allowed)
	obs := designlib.PageObs{V: 1, URL: "/b", Title: "B", Components: []designlib.PageComponent{{FP: "0123abcd", Family: "abcdef12", Kind: "button", Name: "button", N: 1, Sel: "#b"}}}
	require.NoError(t, obs.Validate())
	st.Add(obs, time.Now())
	h := &crawlHooks{}
	hooks := *ps.designLib.Load()
	hooks.StoredPlan = func(string, string) (*designlib.CrawlPlan, error) { return h.plan, nil }
	hooks.Start = func(family, selector, path string, plan bool) (string, error) {
		h.started = append(h.started, strings.Join([]string{family, selector, path, strconv.FormatBool(plan)}, "|"))
		return "run1", h.startOK
	}
	hooks.Stop = func() error { h.stopped++; return nil }
	hooks.Status = func() *designlib.CrawlProgress { return h.status }
	ps.SetDesignLibrary(&hooks)
	return ps, h
}

func postCrawl(t *testing.T, ps *ProxyServer, body string, change func(*http.Request)) *httptest.ResponseRecorder {
	t.Helper()
	host := localHost(t, ps)
	r := httptest.NewRequest(http.MethodPost, "http://"+host+designlib.ViewPath+"crawl", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.Header.Set("Origin", "http://"+host)
	r.RemoteAddr = "127.0.0.1:50000"
	if change != nil {
		change(r)
	}
	w := httptest.NewRecorder()
	ps.serveDesignLibrary(w, r)
	return w
}

func TestDesignLibrary_CrawlStartsOnlyFromItsOwnPage(t *testing.T) {
	allowed := true
	ps, h := crawlProxy(t, &allowed)
	const start = "do=start&family=abcdef12"
	for name, change := range map[string]func(*http.Request){
		"another origin": func(r *http.Request) { r.Header.Set("Origin", "http://evil.example") },
		"no origin":      func(r *http.Request) { r.Header.Del("Origin") },
		"opaque origin":  func(r *http.Request) { r.Header.Set("Origin", "null") },
		"tunnel visitor": func(r *http.Request) {
			r.RemoteAddr, r.Host = "203.0.113.9:4000", "demo.example.com"
			r.Header.Set("Origin", "http://demo.example.com")
		},
		"sandboxed frame": func(r *http.Request) { r.Header.Set("Origin", "null"); r.Header.Set("Sec-Fetch-Site", "cross-site") },
		"cross-site post": func(r *http.Request) { r.Header.Del("Origin"); r.Header.Set("Sec-Fetch-Site", "cross-site") },
	} {
		require.Equal(t, http.StatusForbidden, postCrawl(t, ps, start, change).Code, name)
	}
	require.Equal(t, http.StatusMethodNotAllowed, serveLib(ps, designlib.ViewPath+"crawl", "127.0.0.1:50000", localHost(t, ps)).Code)
	require.Equal(t, http.StatusBadRequest, postCrawl(t, ps, start+"&pad="+strings.Repeat("x", maxDesignActionBody), nil).Code)
	require.Equal(t, http.StatusBadRequest, postCrawl(t, ps, "do=start", nil).Code)
	require.Equal(t, http.StatusBadRequest, postCrawl(t, ps, "do=nuke&family=abcdef12", nil).Code)
	serveLib(ps, designlib.ViewPath+"?crawl=abcdef12", "127.0.0.1:50000", localHost(t, ps))
	require.Empty(t, h.started, "nothing above may start a crawl")

	w := postCrawl(t, ps, start, nil)
	require.Equal(t, http.StatusSeeOther, w.Code, w.Body.String())
	require.Equal(t, designlib.ViewPath+"?crawl=abcdef12&run=run1", w.Header().Get("Location"))
	require.Equal(t, []string{"abcdef12|||false"}, h.started)

	// What Chrome sends from a page with Referrer-Policy: no-referrer.
	w = postCrawl(t, ps, "do=plan&selector=.btn&path=/settings", func(r *http.Request) {
		r.Header.Set("Origin", "null")
		r.Header.Set("Sec-Fetch-Site", "same-origin")
	})
	require.Equal(t, http.StatusSeeOther, w.Code)
	require.Equal(t, designlib.ViewPath+"?crawl=1&path=%2Fsettings&run=run1&selector=.btn", w.Header().Get("Location"))
	require.Equal(t, "|.btn|/settings|true", h.started[1])

	h.startOK = errors.New("a crawl is already running")
	w = postCrawl(t, ps, start, nil)
	require.Equal(t, http.StatusConflict, w.Code)
	require.Contains(t, w.Body.String(), "a crawl is already running")
	require.Equal(t, http.StatusSeeOther, postCrawl(t, ps, "do=stop&family=abcdef12", nil).Code)
	require.Equal(t, 1, h.stopped)
}

func TestDesignLibrary_CrawlPageFollowsItsRun(t *testing.T) {
	allowed := true
	ps, h := crawlProxy(t, &allowed)
	get := func(query string) *httptest.ResponseRecorder {
		return serveLib(ps, designlib.ViewPath+"?"+query, "127.0.0.1:50000", localHost(t, ps))
	}
	h.plan = &designlib.CrawlPlan{Family: "abcdef12", Name: "button", States: 64, Variants: 7, Routes: []string{"/b"}, Basis: "last crawl", NotPlanned: "0"}
	require.Contains(t, get("crawl=abcdef12").Body.String(), "64 states on 1 page")

	h.status = &designlib.CrawlProgress{RunID: "run1", Running: true, Kind: "component", Family: "abcdef12", Phase: "rendering states", StatesDone: 3, StatesPlanned: 64}
	require.Contains(t, get("crawl=abcdef12&run=run1").Body.String(), "3 of 64")
	require.Contains(t, get("crawl=abcdef12").Body.String(), "3 of 64", "a run started elsewhere shows too")

	// The license ended while the crawl ran: only running and Stop are left.
	own := h.status
	h.status = &designlib.CrawlProgress{RunID: "run1", Running: true, Phase: "running"}
	for _, q := range []string{"crawl=abcdef12", "crawl=abcdef12&run=run1"} {
		require.Contains(t, get(q).Body.String(), `value="stop"`, q)
	}
	h.status = own

	h.status.Running = false
	w := get("crawl=abcdef12&run=run1")
	require.Equal(t, http.StatusSeeOther, w.Code)
	require.Equal(t, designlib.ViewPath+"?matrix=abcdef12#matrix", w.Header().Get("Location"))
	require.Contains(t, get("crawl=abcdef12").Body.String(), `value="start"`, "a later visit offers a new crawl")

	h.status.Error = "the crawl was stopped before it finished"
	w = get("crawl=abcdef12&run=run1")
	require.Equal(t, http.StatusOK, w.Code)
	require.Contains(t, w.Body.String(), h.status.Error)

	// A plan run on a page, for a component the library does not know.
	h.status = &designlib.CrawlProgress{RunID: "run2", Kind: "plan", Family: "abcdef99", Name: "badge", Plan: &designlib.CrawlPlan{Family: "abcdef99", Name: "badge", States: 12, Routes: []string{"/settings"}, Basis: "page", NotPlanned: "0"}}
	body := get("crawl=1&selector=.badge&path=/settings&run=run2").Body.String()
	require.Contains(t, body, "12 states on 1 page")
	require.Contains(t, body, `name="family" value="abcdef99"`)
}

func TestDesignLibrary_FreeCallerSeesItsOneComponent(t *testing.T) {
	allowed := false
	ps, _ := crawlProxy(t, &allowed)
	hooks := ps.designLib.Load()
	free, err := hooks.OpenFree()
	require.NoError(t, err)
	obs := designlib.PageObs{V: 1, URL: "/f", Title: "F", Components: []designlib.PageComponent{{FP: "0123abce", Family: "abcdef77", Kind: "button", Name: "button", N: 1, Sel: "#b"}}}
	require.NoError(t, obs.Validate())
	code := func(query string) int {
		return serveLib(ps, designlib.ViewPath+query, "127.0.0.1:50000", localHost(t, ps)).Code
	}
	require.Equal(t, http.StatusPaymentRequired, code(""), "nothing crawled yet")
	free.Add(obs, time.Now())
	require.Equal(t, http.StatusOK, code("?matrix=abcdef77"))
	require.Equal(t, http.StatusOK, code("?crawl=abcdef77"))
	require.Equal(t, http.StatusPaymentRequired, code("?matrix=abcdef12"), "the library's component")
	require.Equal(t, http.StatusSeeOther, code(""), "home is the one component kept")
}
func TestDesignLibrary_SelectorScopePreservedWithFamily(t *testing.T) {
	allowed := true
	ps, h := crawlProxy(t, &allowed)
	h.plan = &designlib.CrawlPlan{Family: "abcdef12", Name: "button", States: 20, Variants: 2, Routes: []string{"/route1", "/route2"}, Basis: "last crawl", NotPlanned: "0"}

	// Starting from a preview that resolved a family must keep selector in the redirect URL.
	w := postCrawl(t, ps, "do=start&family=abcdef12&selector=.btn&path=/route1", nil)
	require.Equal(t, http.StatusSeeOther, w.Code, w.Body.String())
	require.Equal(t, designlib.ViewPath+"?crawl=abcdef12&path=%2Froute1&run=run1&selector=.btn", w.Header().Get("Location"))
	require.Equal(t, []string{"abcdef12|.btn|/route1|false"}, h.started)

	// Re-planning with a selector must not shortcut to a family-wide StoredPlan.
	w = postCrawl(t, ps, "do=plan&family=abcdef12&selector=.btn&path=/route1", nil)
	require.Equal(t, http.StatusSeeOther, w.Code, w.Body.String())
	require.Equal(t, "abcdef12|.btn|/route1|true", h.started[1])

	// Opening a selector crawl page without a finished plan run must not display the family-wide StoredPlan.
	body := serveLib(ps, designlib.ViewPath+"?crawl=abcdef12&selector=.btn&path=/route1", "127.0.0.1:50000", localHost(t, ps)).Body.String()
	require.NotContains(t, body, "20 states on 2 pages")
	require.Contains(t, body, `value="plan"`)
}

// A saved copy is app markup and the live page has a script: neither is for a
// tunnel visitor or an unlicensed caller, and a copy never runs script.
func TestDesignLibrary_SpacingDifferences(t *testing.T) {
	allowed := true
	ps, st := designLibProxy(t, &allowed)
	host := localHost(t, ps)
	values := func(p string) []string { return []string{p, p, p, p, "0px", "0px", "0px", "0px", "-", "-"} }
	for url, b := range map[string]designlib.Box{
		"/a": {Keys: []string{".card"}, Values: values("24px"), N: 6, Sel: "#a"},
		"/b": {Keys: []string{".card"}, Values: values("20px"), N: 2, Sel: "#b"},
	} {
		o := designlib.PageObs{V: 1, URL: url, Boxes: []designlib.Box{b}}
		require.NoError(t, o.Validate())
		st.Add(o, time.Now())
	}
	fp := st.Summary().Differences[0].Versions[0].FP
	_, err := st.ReplaceSnapshots(map[string]designlib.Snapshot{fp: {HTML: "<div data-agnt-snap><script>alert(1)</script></div>", Tag: "<div>", W: 10, H: 10}})
	require.NoError(t, err)

	page := serveLib(ps, designlib.ViewPath, "127.0.0.1:50000", host)
	require.Contains(t, page.Body.String(), designlib.SnapPath+fp)
	require.Contains(t, page.Body.String(), designlib.LivePath+fp)
	require.NotContains(t, page.Body.String(), "<script")

	snap := serveLib(ps, designlib.SnapPath+fp, "127.0.0.1:50000", host)
	require.Equal(t, http.StatusOK, snap.Code)
	require.Equal(t, "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; font-src 'self' https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin",
		snap.Header().Get("Content-Security-Policy"))

	live := serveLib(ps, designlib.LivePath+fp, "127.0.0.1:50000", host)
	require.Equal(t, http.StatusOK, live.Code)
	require.Contains(t, live.Body.String(), `src="/b?__devtool_frame=`)
	require.Contains(t, live.Header().Get("Content-Security-Policy"), "script-src 'nonce-")

	for _, path := range []string{designlib.SnapPath + fp, designlib.LivePath + fp} {
		require.Equal(t, http.StatusForbidden, serveLib(ps, path, "203.0.113.9:4000", "demo.example.com").Code, path)
		require.Equal(t, http.StatusNotFound, serveLib(ps, path[:len(path)-8]+"ffffffff", "127.0.0.1:50000", host).Code, path)
	}
	allowed = false
	for _, path := range []string{designlib.SnapPath + fp, designlib.LivePath + fp} {
		require.Equal(t, http.StatusPaymentRequired, serveLib(ps, path, "127.0.0.1:50000", host).Code, path)
	}
}
