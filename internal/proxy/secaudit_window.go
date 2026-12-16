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
	// results is what the browser's in-page checks reported with page-done,
	// already bounded and validated (see pageResults).
	results []secaudit.Finding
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
// closes the window, so a dead tab cannot leave a fault behind. It returns
// what the browser's in-page checks reported with page-done (nil on any other
// exit).
func (ps *ProxyServer) runPageWindow(ctx context.Context, nonce, connID string, connDone <-chan struct{}) []secaudit.Finding {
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
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.results
}

// Bounds on what page-done may carry: one result per browser check, a few
// spare, each field clipped. The connection is trusted, but the record is
// still bounded.
const (
	maxPageResults     = 64
	maxPageResultField = 2048
)

// pageResults reads page-done's findings: only browser-engine checks the
// registry lists, only the three statuses, every string clipped. Anything
// else is dropped, never guessed into a report.
func pageResults(raw interface{}) []secaudit.Finding {
	list, _ := raw.([]interface{})
	browser := map[string]bool{}
	for _, c := range secaudit.Checks {
		if c.Engine == "browser" {
			browser[c.ID] = true
		}
	}
	clip := func(m map[string]interface{}, k string) string {
		v, _ := m[k].(string)
		if len(v) > maxPageResultField {
			v = v[:maxPageResultField]
		}
		return strings.ToValidUTF8(v, "")
	}
	var out []secaudit.Finding
	for _, item := range list {
		if len(out) == maxPageResults {
			break
		}
		m, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		f := secaudit.Finding{Check: clip(m, "check"), Side: "page", Status: secaudit.CheckStatus(clip(m, "status"))}
		if !browser[f.Check] {
			continue
		}
		switch f.Status {
		case secaudit.StatusFound, secaudit.StatusPassed, secaudit.StatusNotTested:
		default:
			continue
		}
		f.Severity = secaudit.Severity(clip(m, "severity"))
		f.Confidence = secaudit.Confidence(clip(m, "confidence"))
		f.Where, f.What, f.Evidence = clip(m, "where"), clip(m, "what"), clip(m, "evidence")
		f.Fix, f.Reason = clip(m, "fix"), clip(m, "reason")
		if e := clip(m, "exercised_as"); e == secaudit.ExercisedPageSession {
			f.ExercisedAs = e
		}
		out = append(out, f)
	}
	return out
}

// mergePageResults puts the in-page checks' results into the run's report,
// so status and the MCP tool show them, not only the panel that ran them. A
// check's in-page result replaces any outcome the report already had for it
// (the browser actually exercised it).
func mergePageResults(rep *secaudit.APIReport, results []secaudit.Finding) {
	if len(results) == 0 {
		return
	}
	byCheck := map[string]*secaudit.CheckOutcome{}
	var order []string
	for _, f := range results {
		o := byCheck[f.Check]
		if o == nil {
			o = &secaudit.CheckOutcome{Check: f.Check, Status: f.Status, Reason: f.Reason, ExercisedAs: f.ExercisedAs}
			byCheck[f.Check] = o
			order = append(order, f.Check)
		}
		switch {
		case f.Status == secaudit.StatusFound:
			o.Found++
			o.Status, o.Reason = secaudit.StatusFound, ""
			rep.Findings = append(rep.Findings, f)
		case f.Status == secaudit.StatusPassed && o.Status == secaudit.StatusNotTested:
			o.Status, o.Reason = secaudit.StatusPassed, ""
		}
	}
	kept := rep.Checks[:0]
	for _, c := range rep.Checks {
		if byCheck[c.Check] == nil {
			kept = append(kept, c)
		}
	}
	rep.Checks = kept
	for _, id := range order {
		rep.Checks = append(rep.Checks, *byCheck[id])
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

// securityProbeOpHeader names the GraphQL operation of a labelled request. The
// re-exercise frame's api-tracker sets it beside the probe label on a
// same-origin call whose body is one named GraphQL operation, so a fault can
// single out the session query on a URL every operation shares.
const securityProbeOpHeader = "X-Agnt-Security-Probe-Op"

var graphqlNameRe = regexp.MustCompile(`^[_A-Za-z][_0-9A-Za-z]{0,127}$`)

// addPageFault adds the window's one fault: a 503 on an exact same-origin path,
// matching only requests labelled with the open window's nonce. A non-empty
// operation narrows it to requests naming that GraphQL operation.
func (ps *ProxyServer) addPageFault(w *secPageWindow, path string, methods []string, operation string) (string, error) {
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || strings.ContainsAny(path, "\r\n\\") || len(path) > 2048 {
		return "", errors.New("path must be a same-origin path starting with a single /")
	}
	if i := strings.IndexByte(path, '?'); i >= 0 {
		path = path[:i]
	}
	if operation != "" && !graphqlNameRe.MatchString(operation) {
		return "", errors.New("operation must be a GraphQL operation name")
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
		if operation != "" && r.Header.Get(securityProbeOpHeader) != operation {
			return false
		}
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
