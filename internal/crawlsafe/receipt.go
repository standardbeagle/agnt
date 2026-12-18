package crawlsafe

import (
	"context"
	"fmt"
	"maps"
	"net/netip"
	"slices"
	"time"
)

type Backend struct {
	PID   int
	Start time.Time
}

type Pins map[string][]string

func addresses(ips []string) []string {
	sorted := slices.Clone(ips)
	slices.Sort(sorted)
	return slices.Compact(sorted)
}

// Preferred mirrors the proxy's IPv4-first localhost dial.
func (pins Pins) Preferred() map[string]string {
	out := make(map[string]string, len(pins))
	for host, ips := range pins {
		for i, ip := range ips {
			addr, _ := netip.ParseAddr(ip)
			if i == 0 || addr.Is4() {
				out[host] = ip
			}
			if addr.Is4() {
				break
			}
		}
	}
	return out
}

type Receipt struct {
	ConfigHash     string
	Pins           Pins
	Backends       map[string]Backend
	MocksID        uint64
	OIDCGeneration uint64
}

// Changed also supports checking the receipt immediately before a script.
func (r Receipt) Changed(now Receipt) string {
	switch {
	case r.ConfigHash != now.ConfigHash:
		return "config hash changed"
	case !maps.EqualFunc(r.Pins, now.Pins, func(a, b []string) bool { return slices.Equal(addresses(a), addresses(b)) }):
		return "pinned addresses changed"
	case len(r.Backends) != len(now.Backends):
		return "backend set changed"
	}
	for name, b := range r.Backends {
		other, ok := now.Backends[name]
		if !ok || b.PID != other.PID {
			return name + " PID changed"
		}
		if !b.Start.Equal(other.Start) {
			return name + " start time changed"
		}
	}
	if r.MocksID != now.MocksID {
		return "mocks instance changed"
	}
	if r.OIDCGeneration != now.OIDCGeneration {
		return "dev-oidc generation changed"
	}
	return ""
}

// Observe bounds one snapshot, including filesystem reads that cannot
// take a context. A late result can never be used by the next tick.
func Observe(parent context.Context, current func(context.Context) (Receipt, error)) (Receipt, error) {
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	type observation struct {
		receipt Receipt
		err     error
	}
	done := make(chan observation, 1)
	go func() {
		r, err := current(ctx)
		done <- observation{r, err}
	}()
	select {
	case <-ctx.Done():
		return Receipt{}, ctx.Err()
	case result := <-done:
		if ctx.Err() != nil {
			return Receipt{}, ctx.Err()
		}
		return result.receipt, result.err
	}
}

// Watch blocks until cancellation, a change or three consecutive failed observations.
func (r Receipt) Watch(ctx context.Context, interval time.Duration, current func(context.Context) (Receipt, error), stop func(string)) {
	r.Pins = maps.Clone(r.Pins)
	for host, ips := range r.Pins {
		r.Pins[host] = slices.Clone(ips)
	}
	r.Backends = maps.Clone(r.Backends)
	if interval <= 0 {
		interval = 2 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	failures := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			now, err := Observe(ctx, current)
			if ctx.Err() != nil {
				return
			}
			if err != nil {
				failures++
				if failures == 3 {
					stop(fmt.Sprintf("cannot re-check the receipt: %v", err))
					return
				}
				continue
			}
			failures = 0
			if reason := r.Changed(now); reason != "" {
				stop(reason)
				return
			}
		}
	}
}
