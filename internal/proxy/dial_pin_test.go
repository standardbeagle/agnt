package proxy

import (
	"context"
	"net"
	"testing"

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
