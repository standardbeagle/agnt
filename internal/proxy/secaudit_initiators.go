package proxy

import (
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

// maxInitiators bounds the initiator store: one entry per method and path,
// the oldest evicted when a new key arrives at the cap.
const maxInitiators = 500

// initiatorStore remembers, per observed request (method and path, without
// the query), the control and app code the page reported as sending it. The
// security audit reads it to link a finding to its control and call site.
// Only trusted connections write to it. Reader: the security run's endpoint
// list (MCP report and panel); it is never shown on its own.
type initiatorStore struct {
	mu sync.Mutex
	m  map[string]initiatorEntry
}

type initiatorEntry struct {
	in secaudit.Initiator
	at time.Time
}

var initiatorMethods = map[string]bool{"GET": true, "HEAD": true, "POST": true, "PUT": true, "PATCH": true, "DELETE": true, "OPTIONS": true}

// cleanInitiatorField strips control characters and caps the length.
func cleanInitiatorField(s string, max int) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	return truncateUTF8(strings.TrimSpace(s), max)
}

func (st *initiatorStore) note(method, path string, in secaudit.Initiator, now time.Time) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.m == nil {
		st.m = map[string]initiatorEntry{}
	}
	key := method + " " + path
	if _, ok := st.m[key]; !ok && len(st.m) >= maxInitiators {
		oldest, oldestAt := "", now
		for k, e := range st.m {
			if oldest == "" || e.at.Before(oldestAt) {
				oldest, oldestAt = k, e.at
			}
		}
		delete(st.m, oldest)
	}
	st.m[key] = initiatorEntry{in: in, at: now}
}

func (st *initiatorStore) get(method, path string) (secaudit.Initiator, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	e, ok := st.m[method+" "+path]
	return e.in, ok
}

// handleAPIInitiator records what a trusted page reported about who sent one
// of its own same-origin calls. A frame from an untrusted connection, about
// the audit's own labelled call, or naming anything but a same-origin path is
// dropped.
func (c *wsConnState) handleAPIInitiator(msg *wsMessage) {
	if !c.trusted || getStringField(msg.Data, "probe") != "" {
		return
	}
	method := strings.ToUpper(strings.TrimSpace(getStringField(msg.Data, "method")))
	path, _, _ := strings.Cut(getStringField(msg.Data, "url"), "?") // keyed by path alone; a query value is never kept
	if !initiatorMethods[method] || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || len(path) > 2048 || strings.ContainsAny(path, "\r\n\\") {
		return
	}
	in := secaudit.Initiator{
		Control:  cleanInitiatorField(getStringField(msg.Data, "control"), 300),
		Label:    cleanInitiatorField(getStringField(msg.Data, "label"), 120),
		CallSite: cleanInitiatorField(getStringField(msg.Data, "call_site"), 300),
	}
	if in.Control == "" && in.CallSite == "" {
		return
	}
	c.ps.initiators.note(method, path, in, time.Now())
}

// WithInitiators returns a copy of eps with each endpoint's initiator filled
// in from what the page reported, where it did.
func (ps *ProxyServer) WithInitiators(eps []secaudit.Endpoint) []secaudit.Endpoint {
	out := make([]secaudit.Endpoint, len(eps))
	for i, ep := range eps {
		out[i] = ep
		m := strings.ToUpper(strings.TrimSpace(ep.Method))
		if m == "" {
			m = "GET"
		}
		p, _, _ := strings.Cut(ep.Path, "?")
		if in, ok := ps.initiators.get(m, p); ok {
			in := in
			out[i].Initiator = &in
		}
	}
	return out
}
