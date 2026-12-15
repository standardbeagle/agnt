package secaudit

import (
	"context"
	"errors"
	"net"
	"testing"
)

func staticResolver(ips ...string) func(context.Context, string) ([]net.IPAddr, error) {
	return func(context.Context, string) ([]net.IPAddr, error) {
		var out []net.IPAddr
		for _, s := range ips {
			out = append(out, net.IPAddr{IP: net.ParseIP(s)})
		}
		return out, nil
	}
}

func TestResolveTarget_AdmitsLocalUpstreams(t *testing.T) {
	cases := []struct {
		name string
		url  string
		res  func(context.Context, string) ([]net.IPAddr, error)
	}{
		{"loopback literal", "http://127.0.0.1:3000", nil},
		{"ipv6 loopback", "http://[::1]:3000", nil},
		{"localhost name", "http://localhost:5173", staticResolver("127.0.0.1")},
		{"private 10", "http://10.0.0.4:8080", nil},
		{"private 192.168", "http://192.168.1.50:8080", nil},
		{"name resolving private", "http://dev.internal:80", staticResolver("10.1.2.3")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tgt, err := ResolveTarget(tc.url, tc.res)
			if err != nil {
				t.Fatalf("expected admit, got refusal: %v", err)
			}
			if len(tgt.IPs) == 0 {
				t.Fatalf("admitted target has no resolved IPs")
			}
		})
	}
}

func TestResolveTarget_RefusesPublicUpstream(t *testing.T) {
	_, err := ResolveTarget("http://example.com", staticResolver("93.184.216.34"))
	var refused *ErrTargetRefused
	if !errors.As(err, &refused) {
		t.Fatalf("expected ErrTargetRefused, got %v", err)
	}
}

func TestResolveTarget_RefusesPublicLiteral(t *testing.T) {
	_, err := ResolveTarget("https://8.8.8.8", nil)
	var refused *ErrTargetRefused
	if !errors.As(err, &refused) {
		t.Fatalf("public literal must be refused, got %v", err)
	}
}

// A name that resolves to BOTH a loopback and a public address (a DNS
// rebinding setup) must be refused: one public answer among the set is enough.
func TestResolveTarget_RefusesRebindingMix(t *testing.T) {
	_, err := ResolveTarget("http://rebind.test:3000", staticResolver("127.0.0.1", "93.184.216.34"))
	var refused *ErrTargetRefused
	if !errors.As(err, &refused) {
		t.Fatalf("mixed loopback+public resolution must be refused, got %v", err)
	}
}

func TestResolveTarget_RefusesNonHTTPScheme(t *testing.T) {
	for _, u := range []string{"ftp://127.0.0.1", "file:///etc/passwd", "ws://127.0.0.1:3000"} {
		if _, err := ResolveTarget(u, nil); err == nil {
			t.Fatalf("scheme in %q must be refused", u)
		}
	}
}

func TestResolveTarget_RefusesUnspecified(t *testing.T) {
	if _, err := ResolveTarget("http://0.0.0.0:8080", nil); err == nil {
		t.Fatalf("0.0.0.0 must be refused as a dial target")
	}
}

func TestResolveTarget_RefusesResolveFailure(t *testing.T) {
	failing := func(context.Context, string) ([]net.IPAddr, error) {
		return nil, errors.New("nxdomain")
	}
	if _, err := ResolveTarget("http://nope.invalid", failing); err == nil {
		t.Fatalf("a resolve failure must be a refusal, not an admit")
	}
}

// Mutation guard: isPrivateProbeIP is the control. If it ever returns true for
// a public address, every probe target check downstream silently opens up.
func TestIsPrivateProbeIP_PublicIsNeverPrivate(t *testing.T) {
	for _, s := range []string{"93.184.216.34", "8.8.8.8", "1.1.1.1", "169.254.169.254", "fe80::1", "100.101.102.103", "fd7a:115c:a1e0::1", "0.0.0.0", "2606:4700:4700::1111"} {
		if isPrivateProbeIP(net.ParseIP(s)) {
			t.Fatalf("isPrivateProbeIP(%s) = true; a public address must never be probeable", s)
		}
	}
	for _, s := range []string{"127.0.0.1", "::1", "10.0.0.1", "192.168.0.1", "172.16.0.1", "fd00::1"} {
		if !isPrivateProbeIP(net.ParseIP(s)) {
			t.Fatalf("isPrivateProbeIP(%s) = false; a local address must be probeable", s)
		}
	}
}
