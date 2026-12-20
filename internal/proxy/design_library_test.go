package proxy

import (
	"net/http"
	"net/http/httptest"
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
