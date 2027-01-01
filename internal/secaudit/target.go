// Package secaudit runs an active security baseline against a dev app's own
// API through the proxy's configured upstream. It is the server half of agnt's
// security audit (the page half lives in
// internal/proxy/scripts/audit-security.js). The whole package exists behind
// one safety boundary: it only ever sends requests to the proxy's own
// configured upstream, and only when that upstream resolves to a loopback,
// private, link-local or tailnet address. There is no agent-settable override.
//
// This is a baseline, not a penetration test: it finds obvious holes so an app
// can move out of development. A clean run does not prove an app is secure.
package secaudit

import (
	"context"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
)

// ErrTargetRefused is returned when the upstream is not a private/loopback
// target the prober may touch. It is deliberately a sentinel so callers (and
// tests) can assert the refusal came from the guard, not from a network error.
type ErrTargetRefused struct {
	Target string
	Reason string
}

func (e *ErrTargetRefused) Error() string {
	return fmt.Sprintf("security probe refused for %q: %s", e.Target, e.Reason)
}

// Target is a resolved, guard-approved probe destination. Scheme and Host are
// the only parts a probe may use; every probe path is appended to this origin,
// so an endpoint string can never redirect the prober to another host.
type Target struct {
	Scheme string // "http" or "https"
	Host   string // host:port, as the upstream was configured
	// IPs are the resolved addresses, every one of which passed the guard.
	// The prober dials these directly so a later DNS answer cannot rebind the
	// name to a public address between the check and the connection.
	IPs []net.IP

	// dial connects to an admitted address; nil is this machine's network. A
	// test sets it. It can't widen what is probed: the guard checks each
	// address first.
	dial func(ctx context.Context, network, addr string) (net.Conn, error)
}

// Origin returns the scheme://host the probe paths are appended to.
func (t *Target) Origin() string { return t.Scheme + "://" + t.Host }

// defaultResolver is the production name resolver. Tests inject their own.
func defaultResolver(ctx context.Context, host string) ([]net.IPAddr, error) {
	return net.DefaultResolver.LookupIPAddr(ctx, host)
}

// ResolveTarget parses the proxy's configured upstream URL and admits it only
// when every resolved address is one the prober may touch. It is the single
// gate every probe passes; there is deliberately no parameter that relaxes it.
//
// The resolver is injected so the DNS-rebinding guard is testable: production
// passes defaultResolver, which is net.DefaultResolver.
func ResolveTarget(rawURL string, resolve func(context.Context, string) ([]net.IPAddr, error)) (*Target, error) {
	if resolve == nil {
		resolve = defaultResolver
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, &ErrTargetRefused{Target: rawURL, Reason: "upstream URL did not parse: " + err.Error()}
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, &ErrTargetRefused{Target: rawURL, Reason: "only http and https upstreams are probed, not " + u.Scheme}
	}
	host := u.Hostname()
	if host == "" {
		return nil, &ErrTargetRefused{Target: rawURL, Reason: "upstream URL has no host"}
	}

	// A literal IP is checked directly — no name to resolve, no rebinding
	// window. A hostname is resolved and EVERY answer must pass: one public
	// address among them is a refusal, so a name that resolves to both
	// 127.0.0.1 and a public IP (a rebinding setup) cannot slip through.
	var ips []net.IP
	if lit := net.ParseIP(host); lit != nil {
		ips = []net.IP{lit}
	} else if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		// localhost is reserved for loopback (RFC 6761); resolve it to pin the
		// addresses the prober will dial, but it never needs admitting by name.
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		addrs, _ := resolve(ctx, host)
		for _, a := range addrs {
			ips = append(ips, a.IP)
		}
		if len(ips) == 0 {
			ips = []net.IP{net.IPv4(127, 0, 0, 1)}
		}
	} else {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		addrs, err := resolve(ctx, host)
		if err != nil {
			return nil, &ErrTargetRefused{Target: rawURL, Reason: "upstream host did not resolve: " + err.Error()}
		}
		if len(addrs) == 0 {
			return nil, &ErrTargetRefused{Target: rawURL, Reason: "upstream host resolved to no addresses"}
		}
		for _, a := range addrs {
			ips = append(ips, a.IP)
		}
	}

	for _, ip := range ips {
		if !isPrivateProbeIP(ip) {
			return nil, &ErrTargetRefused{
				Target: rawURL,
				Reason: fmt.Sprintf("upstream resolves to %s, which is not a loopback or private address; the active probe only ever touches a local dev server", ip),
			}
		}
	}

	return &Target{Scheme: u.Scheme, Host: u.Host, IPs: ips}, nil
}

// isPrivateProbeIP reports whether ip is an address the prober may connect to:
// loopback or private (RFC 1918 / ULA), and nothing else. It is deliberately
// narrower than the proxy's TLS-fallback rule: link-local is refused because it
// holds cloud metadata services (169.254.169.254), and a tailnet address is
// another machine, not this developer's dev server.
func isPrivateProbeIP(ip net.IP) bool {
	if ip == nil || platform.IsTailnetPeerAddress(ip.String()) {
		return false // tailnet IPv6 sits inside the private ULA range
	}
	return ip.IsLoopback() || ip.IsPrivate()
}
