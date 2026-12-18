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
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Exercise the production dial wrapper with a DNS answer that changes after
// B2. The fake network records the destination of every attempted dial.
func TestCrawlSafety_PinsResolvedAddress(t *testing.T) {
	ps, err := NewProxyServer(ProxyConfig{ID: "pin", TargetURL: "http://app.test:8080"})
	require.NoError(t, err)
	defer ps.StopChaos()
	answers := map[string]string{"app.test": "127.0.0.2"}
	var destinations []string
	dial := ps.upstreamDialer(func(_ context.Context, network, addr string) (net.Conn, error) {
		host, port, _ := net.SplitHostPort(addr)
		if ip, ok := answers[host]; ok {
			host = ip
		}
		destinations = append(destinations, net.JoinHostPort(host, port))
		a, b := net.Pipe()
		b.Close()
		return a, nil
	})
	ps.SetDialPin(answers)
	answers["app.test"] = "127.0.0.1"
	c, err := dial(t.Context(), "tcp", "app.test:8080")
	require.NoError(t, err)
	c.Close()
	_, err = dial(t.Context(), "tcp", "other.test:8080")
	require.ErrorContains(t, err, "crawl dial pin refused host")
	require.Equal(t, []string{"127.0.0.2:8080"}, destinations)
	ps.ClearDialPin()
	c, err = dial(t.Context(), "tcp", "app.test:8080")
	require.NoError(t, err)
	c.Close()
	require.Equal(t, []string{"127.0.0.2:8080", "127.0.0.1:8080"}, destinations)
}
func TestDialPin_PinsResolvedAddress(t *testing.T) { TestCrawlSafety_PinsResolvedAddress(t) }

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
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()
	pinTestTransport(t, (&net.Dialer{Timeout: time.Second}).DialContext)
	ps, err := NewProxyServer(ProxyConfig{ID: "pin", TargetURL: strings.Replace(upstream.URL, "127.0.0.1", "app.test", 1)})
	require.NoError(t, err)
	defer ps.StopChaos()
	ps.SetDialPin(map[string]string{"app.test": "127.0.0.1"})
	defer ps.ClearDialPin()
	w := httptest.NewRecorder()
	ps.proxy.ServeHTTP(w, httptest.NewRequest("GET", "http://localhost/resource", nil))
	require.Equal(t, http.StatusNoContent, w.Code)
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
	ps.SetDialPin(pins)
	req := httptest.NewRequest("GET", "http://localhost/socket", nil)
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	w := httptest.NewRecorder()
	ps.handleProxy(w, req)
	require.Equal(t, http.StatusNoContent, w.Code)
	secure, err := NewProxyServer(ProxyConfig{ID: "tls", TargetURL: "https://app.test:8080"})
	require.NoError(t, err)
	defer secure.StopChaos()
	secure.SetDialPin(pins)
	for _, pool := range []*swapTransport{ps.baseTransport, secure.tlsFallback.secure, secure.tlsFallback.insecure} {
		tr := pool.cur.Load()
		proxy, err := tr.Proxy(req)
		require.NoError(t, err)
		require.Nil(t, proxy)
		c, err := tr.DialContext(t.Context(), "tcp", "app.test:8080")
		require.NoError(t, err)
		c.Close()
	}
}

func TestServedByProxyMatchesTheMux(t *testing.T) {
	for _, p := range []string{"/__devtool_metrics", "/__devtool_beacon", "/__devtool_axe", "/__devtool_html2canvas", "/__devtool_impeccable",
		"/__devtool/agnt.js", "/__devtool_outbox/view/1", "/__devtool_mocks/stripe/v1/x", "/__agnt/design-library/", "/__agnt/oidc/authorize"} {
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
