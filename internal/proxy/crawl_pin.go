package proxy

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"strings"
)

// Route before pool selection, including ReverseProxy's upgrade requests.
type crawlRouter struct {
	server *ProxyServer
	shared http.RoundTripper
}

// Unwrap is the shared transport every non-crawl request goes through: the
// TLS fallback for an HTTPS target, else the swappable base pool.
func (r crawlRouter) Unwrap() http.RoundTripper { return r.shared }

func (r crawlRouter) RoundTrip(req *http.Request) (*http.Response, error) {
	if nonce := req.Header.Get("X-Agnt-Crawl-Run"); nonce != "" {
		if p, ok := r.server.crawlPins.Load(nonce); ok {
			return p.(*crawlPool).RoundTrip(req)
		}
	}
	return r.shared.RoundTrip(req)
}

type crawlPool struct {
	http.RoundTripper
	closeIdle func()
}

// SetCrawlPin gives one run fresh pools, independent of ordinary traffic.
func (ps *ProxyServer) SetCrawlPin(nonce string, pins map[string]string) {
	if nonce == "" {
		return
	}
	snapshot := make(map[string]string, len(pins))
	for host, ip := range pins {
		snapshot[strings.ToLower(host)] = ip
	}
	base := ps.baseTransport
	if ps.tlsFallback != nil {
		base = ps.tlsFallback.secure
	}
	tr := base.cur.Load().Clone()
	tr.Proxy = nil
	tr.DialTLS, tr.DialTLSContext = nil, nil
	tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		ip := net.ParseIP(snapshot[strings.ToLower(host)])
		if err != nil || !ip.IsLoopback() {
			return nil, fmt.Errorf("crawl dial pin refused host %q", host)
		}
		return ps.upstreamDial(ctx, network, net.JoinHostPort(ip.String(), port))
	}
	pool := &crawlPool{tr, tr.CloseIdleConnections}
	if shared := ps.tlsFallback; shared != nil {
		fallback := NewTLSFallbackTransport(tr, shared.onSkipped)
		// The actual destination is the snapshot, even if DNS has changed.
		fallback.allow = func(host string) bool { return net.ParseIP(snapshot[strings.ToLower(host)]).IsLoopback() }
		fallback.onRefused = shared.onRefused
		pool = &crawlPool{fallback, fallback.closeIdle}
	}
	if prev, ok := ps.crawlPins.Swap(nonce, pool); ok {
		prev.(*crawlPool).closeIdle()
	}
}

func (ps *ProxyServer) ClearCrawlPin(nonce string) {
	if p, ok := ps.crawlPins.LoadAndDelete(nonce); ok {
		p.(*crawlPool).closeIdle()
	}
}
