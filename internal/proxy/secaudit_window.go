package proxy

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

// securityPageWindowCap is the longest the security run's in-page phase stays
// open. It is a var only so tests can shorten it.
var securityPageWindowCap = 60 * time.Second

// securityPageFaultMessage is the body of the in-page phase's injected fault.
const securityPageFaultMessage = "agnt security audit: injected fault"

// securityPageResidual is what the in-page phase cannot cover, stated on the
// report whenever the phase ran.
const securityPageResidual = "In-page checks: subresource loads (images, scripts, styles, the document itself) in the re-exercise frame cannot carry the probe label, so they are neither faulted nor kept out of incidents; an error answer to one of them during the re-exercise is reported as ordinary app traffic. App script running in that frame can read the run's nonce while the window is open (at most 60s) and could use it to label its own errors or requests out of incidents for that time."

// secPageWindow is the open in-page phase of a security run: the run is still
// RUNNING (its nonce is live) while the browser re-exercises the app in a
// labelled frame. At most one fault, owned by the run, is active at a time.
type secPageWindow struct {
	nonce  string
	connID string // the connection that started the run; only it drives the phase
	done   chan struct{}
	once   sync.Once

	mu     sync.Mutex
	ruleID string // the active fault's chaos rule, "" when none
}

func (w *secPageWindow) finish() { w.once.Do(func() { close(w.done) }) }

// pageWindowLabel reports whether value is the nonce of this proxy's OPEN
// in-page window. Outside the window (before it opens, during the API phases,
// after any exit) nothing matches, so a stale or guessed value suppresses
// nothing.
func (ps *ProxyServer) pageWindowLabel(value string) bool {
	if value == "" {
		return false
	}
	w := ps.secPage.Load()
	if w == nil || subtle.ConstantTimeCompare([]byte(w.nonce), []byte(value)) != 1 {
		return false
	}
	return secaudit.IsProbeLabel(ps.ID, value)
}

// runPageWindow holds the run open in phase "page" until the first of: the
// opening connection's page-done, cancellation, the opening connection
// closing, or securityPageWindowCap. Every exit removes the run's fault and
// closes the window, so a dead tab cannot leave a fault behind.
func (ps *ProxyServer) runPageWindow(ctx context.Context, nonce, connID string, connDone <-chan struct{}) {
	w := &secPageWindow{nonce: nonce, connID: connID, done: make(chan struct{})}
	ps.secPage.Store(w)
	defer func() {
		ps.clearPageFault(w)
		ps.secPage.CompareAndSwap(w, nil)
	}()
	t := time.NewTimer(securityPageWindowCap)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-w.done:
	case <-connDone:
	case <-t.C:
	}
}

// pageWindowFor returns the open window if connID started it.
func (ps *ProxyServer) pageWindowFor(connID string) (*secPageWindow, error) {
	w := ps.secPage.Load()
	if w == nil {
		return nil, errors.New("no in-page security phase is open (start a run with in_page)")
	}
	if w.connID != connID {
		return nil, errors.New("the in-page phase is driven only by the connection that started the run")
	}
	return w, nil
}

var pageFaultMethods = map[string]bool{"GET": true, "HEAD": true, "POST": true, "PUT": true, "PATCH": true, "DELETE": true, "OPTIONS": true}

// addPageFault adds the window's one fault: a 503 on an exact same-origin path,
// matching only requests labelled with the open window's nonce.
func (ps *ProxyServer) addPageFault(w *secPageWindow, path string, methods []string) (string, error) {
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || strings.ContainsAny(path, "\r\n\\") || len(path) > 2048 {
		return "", errors.New("path must be a same-origin path starting with a single /")
	}
	if i := strings.IndexByte(path, '?'); i >= 0 {
		path = path[:i]
	}
	var ms []string
	for _, m := range methods {
		m = strings.ToUpper(strings.TrimSpace(m))
		if !pageFaultMethods[m] {
			return "", errors.New("unsupported method " + m)
		}
		ms = append(ms, m)
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.ruleID != "" {
		return "", errors.New("a fault is already active; clear it with page-fault-clear first")
	}
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	rule := &ChaosRule{
		ID:           "agnt-secaudit-" + hex.EncodeToString(b),
		Name:         "security audit: in-page fault",
		Type:         ChaosHTTPError,
		URLPattern:   "^" + regexp.QuoteMeta(path) + `(\?.*)?$`,
		Methods:      ms,
		ErrorCodes:   []int{http.StatusServiceUnavailable},
		ErrorMessage: securityPageFaultMessage,
	}
	nonce := w.nonce
	gate := func(r *http.Request) bool {
		v := r.Header.Get(secaudit.ProbeLabelHeader)
		return v == nonce && ps.pageWindowLabel(v)
	}
	if err := ps.chaosEngine.AddProbeRule(rule, gate); err != nil {
		return "", err
	}
	w.ruleID = rule.ID
	return rule.ID, nil
}

// clearPageFault removes the window's fault, if any.
func (ps *ProxyServer) clearPageFault(w *secPageWindow) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.ruleID == "" {
		return false
	}
	removed := ps.chaosEngine.RemoveRule(w.ruleID)
	w.ruleID = ""
	return removed
}
