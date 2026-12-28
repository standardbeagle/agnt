package proxy

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"
)

// Each keep-alive connection returns its dial destination and a unique ID.
func connectionIDs(t *testing.T) {
	var next atomic.Int32
	pinTestTransport(t, func(_ context.Context, _, address string) (net.Conn, error) {
		client, server := net.Pipe()
		id := fmt.Sprintf("%s/%d", address, next.Add(1))
		go func() {
			defer server.Close()
			br := bufio.NewReader(server)
			for {
				if _, err := http.ReadRequest(br); err != nil {
					return
				}
				if _, err := fmt.Fprintf(server, "HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n%s", len(id), id); err != nil {
					return
				}
			}
		}()
		return client, nil
	})
}

func TestDialPinIsolatedConnections(t *testing.T) {
	connectionIDs(t)
	http.DefaultTransport.(*http.Transport).Proxy = nil
	const upstream = "http://app.test:8080"
	ps, err := NewProxyServer(ProxyConfig{ID: "pin", TargetURL: upstream})
	require.NoError(t, err)
	defer ps.StopChaos()
	defer ps.baseTransport.closeIdle()
	get := func(nonce string) string {
		req := httptest.NewRequest("GET", "http://localhost/resource", nil)
		req.Header.Set("X-Agnt-Crawl-Run", nonce)
		w := httptest.NewRecorder()
		ps.proxy.ServeHTTP(w, req)
		require.Equal(t, 200, w.Code)
		return w.Body.String()
	}
	shared := get("")
	ps.SetCrawlPin("refuse", nil)
	defer ps.ClearCrawlPin("refuse")
	// Force a fresh ordinary dial while the registered pin refuses this host.
	ps.baseTransport.closeIdle()
	ordinary := get("")
	require.NotEqual(t, shared, ordinary)
	shared = ordinary
	require.Equal(t, shared, get("unknown"))
	pins := map[string]string{"app.test": "127.0.0.2"}
	ps.SetCrawlPin("run", pins)
	delete(pins, "app.test")
	crawl := get("run")
	require.NotEqual(t, shared, crawl)
	require.Equal(t, crawl, get("run"))
	ps.ClearCrawlPin("run")
	require.Equal(t, shared, get("run"))
	pool, _ := ps.crawlPins.Load("refuse")
	_, err = pool.(*crawlPool).RoundTrip(httptest.NewRequest("GET", upstream, nil))
	require.ErrorContains(t, err, "crawl dial pin refused")
}

// Use a fresh proxy function because http.ProxyFromEnvironment caches the
// first environment it sees. Simulate DNS changing after preflight.
func pinTestTransport(t *testing.T, dial upstreamDialFunc) {
	t.Helper()
	t.Setenv("HTTP_PROXY", "http://proxy.test:9999")
	old := http.DefaultTransport
	transport := old.(*http.Transport).Clone()
	transport.Proxy = func(*http.Request) (*url.URL, error) { return url.Parse(os.Getenv("HTTP_PROXY")) }
	transport.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, err
		}
		if host == "app.test" || host == "proxy.test" {
			address = net.JoinHostPort("127.0.0.2", port)
		}
		return dial(ctx, network, address)
	}
	http.DefaultTransport = transport
	t.Cleanup(func() { http.DefaultTransport = old })
}

func TestDialPinHTTPProxyAndResolver(t *testing.T) {
	connectionIDs(t)
	ps, err := NewProxyServer(ProxyConfig{ID: "pin", TargetURL: "http://app.test:8080"})
	require.NoError(t, err)
	defer ps.StopChaos()
	defer ps.baseTransport.closeIdle()
	ps.SetCrawlPin("run", map[string]string{"app.test": "127.0.0.1"})
	defer ps.ClearCrawlPin("run")
	w := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "http://localhost/resource", nil)
	req.Header.Set("X-Agnt-Crawl-Run", "run")
	ps.proxy.ServeHTTP(w, req)
	require.Equal(t, "127.0.0.1:8080/1", w.Body.String())
}

func TestDialPinTransportPoolsAndUpgrade(t *testing.T) {
	pinTestTransport(t, func(ctx context.Context, network, address string) (net.Conn, error) {
		if address != "127.0.0.1:8080" {
			return nil, fmt.Errorf("unexpected dial to %s", address)
		}
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			req, err := http.ReadRequest(bufio.NewReader(server))
			if err != nil {
				return
			}
			if req.Header.Get("Upgrade") == "websocket" {
				io.WriteString(server, "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
			}
		}()
		return client, nil
	})
	pins := map[string]string{"app.test": "127.0.0.1"}
	ps, err := NewProxyServer(ProxyConfig{ID: "pin", TargetURL: "http://app.test:8080"})
	require.NoError(t, err)
	defer ps.StopChaos()
	defer ps.baseTransport.closeIdle()
	ps.SetCrawlPin("run", pins)
	req := httptest.NewRequest("GET", "http://localhost/socket", nil)
	req.Header.Set("X-Agnt-Crawl-Run", "run")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	w := httptest.NewRecorder()
	ps.handleProxy(w, req)
	require.Equal(t, http.StatusNoContent, w.Code)
	secure, err := NewProxyServer(ProxyConfig{ID: "tls", TargetURL: "https://app.test:8080"})
	require.NoError(t, err)
	defer secure.StopChaos()
	secure.SetCrawlPin("run", pins)
	p, _ := secure.crawlPins.Load("run")
	fallback := p.(*crawlPool).RoundTripper.(*TLSFallbackTransport)
	require.True(t, fallback.allow("app.test"))
	require.False(t, fallback.allow("other.test"))
	for _, pool := range []*swapTransport{fallback.secure, fallback.insecure} {
		tr := pool.cur.Load()
		require.Nil(t, tr.Proxy)
		c, err := tr.DialContext(t.Context(), "tcp", "app.test:8080")
		require.NoError(t, err)
		c.Close()
	}
}

func TestServedByProxyMatchesTheMux(t *testing.T) {
	for _, p := range []string{"/__devtool_metrics", "/__devtool_beacon", "/__devtool_axe", "/__devtool_html2canvas", "/__devtool_impeccable",
		"/__devtool/agnt.js", "/__devtool_outbox/view/1", "/__devtool_mocks/stripe/v1/x", "/__agnt/design-library/", "/__agnt/inventory/one/", "/__agnt/oidc/authorize"} {
		if !ServedByProxy(p) {
			t.Errorf("%s is on the proxy's mux but ServedByProxy says no", p)
		}
	}
	// Unregistered reserved-looking paths fall through to the app.
	for _, p := range []string{"/__devtool_unknown", "/__agnt/other", "/__agnt", "/__agnt/oidcx", "/api/__devtool_beacon"} {
		if ServedByProxy(p) {
			t.Errorf("%s reaches the app, but ServedByProxy says the proxy serves it", p)
		}
	}
}
