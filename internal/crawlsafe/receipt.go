package crawlsafe

import (
	"context"
	"maps"
	"time"
)

type Backend struct {
	PID   int
	Start time.Time
}

type Receipt struct {
	ConfigHash     string
	Pins           map[string]string
	Backends       map[string]Backend
	MocksID        string
	OIDCGeneration uint64
}

// Changed also supports checking the receipt immediately before a script.
func (r Receipt) Changed(now Receipt) string {
	switch {
	case r.ConfigHash != now.ConfigHash:
		return "config hash changed"
	case !maps.Equal(r.Pins, now.Pins):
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

// Watch blocks until cancellation or the first change. current must supply
// a consistent snapshot on each tick.
func (r Receipt) Watch(ctx context.Context, interval time.Duration, current func() Receipt, stop func(string)) {
	r.Pins = maps.Clone(r.Pins)
	r.Backends = maps.Clone(r.Backends)
	if interval <= 0 {
		interval = 2 * time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if reason := r.Changed(current()); reason != "" {
				stop(reason)
				return
			}
		}
	}
}
