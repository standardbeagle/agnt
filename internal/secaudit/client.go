package secaudit

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

// ProbeLabelHeader marks every request this package sends. The proxy and the
// incident pipeline never see these (the prober dials the upstream directly,
// not through the proxy), but a dev server's own logs will show the marker, so
// an operator can tell a probe apart from real traffic, and so can any WAF.
const ProbeLabelHeader = "X-Agnt-Security-Probe"

// client is the guard layer. Every request passes through do, which applies
// the consent and skip policy, the body cap, the request cap, the rate limit,
// the concurrency cap and the label, and only then hands the single admitted
// request to a Transport: the direct sender (Go, pinned IPs, no session) or,
// for a ViaPage request, the page sender (same-origin fetch, app's session).
type client struct {
	target *Target
	budget Budget
	nonce  string // per-run label value

	consent     Consent
	destructive bool // the endpoint under test looked destructive as observed

	direct *directTransport
	page   Transport // nil when no trusted page is attached
	track  func(method, path string) func(status int, failed bool)

	mu       sync.Mutex
	sent     int
	firstOK  bool // a request has succeeded at least once
	deadHost bool // connection refused seen after a prior success → server likely down
	deadBy   string
	created  []CreatedRecord // write requests that returned a 2xx, for cleanup/reporting

	ticker *time.Ticker
	sem    chan struct{}

	// session, when the caller supplied one, is added to every direct
	// request that does not set that header itself and is not marked
	// NoSession. It is never logged, echoed or stored: runState.add scrubs
	// its value out of every finding.
	session *Session

	// The answer window: statuses seen since the last resetWindow. A check
	// whose window holds only 401/403 answers never reached the code it
	// tests, so it is reported not tested rather than passed.
	winAll, win401, win403 int
}

// Session is a credential the caller supplied for the authenticated half of
// the probe: one request header (Authorization or Cookie, typically for a dev
// test account). agnt never captures the app's own session; this is only ever
// what the operator handed it, held in memory for the run.
type Session struct {
	Header string `json:"header"`
	Value  string `json:"value"`
}

// resetWindow starts a new answer window (see winAll).
func (c *client) resetWindow() {
	c.mu.Lock()
	c.winAll, c.win401, c.win403 = 0, 0, 0
	c.mu.Unlock()
}

// windowAuthWalled reports whether every answer since resetWindow was a 401,
// or with also403 a 401 or 403 (and there was at least one).
func (c *client) windowAuthWalled(also403 bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	walled := c.win401
	if also403 {
		walled += c.win403
	}
	return c.winAll > 0 && c.winAll == walled
}

// hasSession reports whether the caller supplied a session.
func (c *client) hasSession() bool { return c.session != nil && c.session.Value != "" }

func newProbeNonce() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// shortNonce is a 4-byte hex tag to make a probe canary unique per run.
func shortNonce() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func newClient(target *Target, budget Budget, consent Consent) *client {
	budget = budget.Clamp()
	interval := time.Second / time.Duration(budget.MaxRatePerSec)
	if interval <= 0 {
		interval = time.Millisecond
	}
	return &client{
		target:  target,
		budget:  budget,
		nonce:   newProbeNonce(),
		consent: consent,
		direct:  newDirectTransport(target),
		ticker:  time.NewTicker(interval),
		sem:     make(chan struct{}, budget.MaxConcurrency),
	}
}

func (c *client) close() {
	c.ticker.Stop()
	c.direct.close()
}

// ErrBudgetExhausted is returned by send when the request cap is reached.
var ErrBudgetExhausted = errors.New("probe request budget exhausted")

// ErrServerDown is returned once the dev server stops answering after it had
// answered before. The run stops and reports which request preceded it.
var ErrServerDown = errors.New("dev server stopped responding")

// probeResponse is the trimmed, redacted result a probe reasons about.
type probeResponse struct {
	Status  int
	Headers http.Header
	Body    string // capped at budget.MaxBodyBytes; NOT redacted, so never stored: runState.add redacts
	Elapsed time.Duration
	ViaPage bool // sent from the page with the app's session
}

// send issues one direct probe request (no session).
func (c *client) send(ctx context.Context, method, path string, headers map[string]string, body string) (*probeResponse, error) {
	return c.do(ctx, Request{Method: method, Path: path, Headers: headers, Body: body})
}

// sendNoSession sends a direct request without the caller-supplied session,
// for the signed-out leg of a comparison.
func (c *client) sendNoSession(ctx context.Context, method, path string, headers map[string]string, body string) (*probeResponse, error) {
	return c.do(ctx, Request{Method: method, Path: path, Headers: headers, Body: body, NoSession: true})
}

// sendPage sends from the page with the app's own session (same-origin fetch).
// It returns ErrPageUnavailable when no trusted page is attached, so a probe
// that needs a session can record itself not tested.
func (c *client) sendPage(ctx context.Context, method, path string, headers map[string]string, body string) (*probeResponse, error) {
	return c.do(ctx, Request{Method: method, Path: path, Headers: headers, Body: body, ViaPage: true})
}

// hasPage reports whether a trusted page sender is attached.
func (c *client) hasPage() bool { return c.page != nil }

// sendBurst sends k identical requests at once for a double-submit test. k is
// clamped to the concurrency ceiling, so the burst never exceeds what the
// concurrency cap already allows; every request still counts against the
// request cap and carries the probe label. It returns one result per request
// (a per-request error in-band), in completion order is not guaranteed.
func (c *client) sendBurst(ctx context.Context, method, path string, headers map[string]string, body string, k int) []burstResult {
	if k > c.budget.MaxConcurrency {
		k = c.budget.MaxConcurrency
	}
	if k < 1 {
		k = 1
	}
	out := make([]burstResult, k)
	var wg sync.WaitGroup
	wg.Add(k)
	for i := 0; i < k; i++ {
		go func(i int) {
			defer wg.Done()
			resp, err := c.do(ctx, Request{Method: method, Path: path, Headers: headers, Body: body, Burst: true})
			out[i] = burstResult{resp: resp, err: err}
		}(i)
	}
	wg.Wait()
	return out
}

type burstResult struct {
	resp *probeResponse
	err  error
}

// pathEscapesOrigin reports a path that a URL resolver would read as another
// origin ("//host", "/\\host") or that is not a path at all.
func pathEscapesOrigin(p string) bool {
	return !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.HasPrefix(p, "/\\") ||
		strings.ContainsAny(p, "\r\n")
}

// do is the one gate in front of both transports.
func (c *client) do(ctx context.Context, req Request) (*probeResponse, error) {
	req.Method = strings.ToUpper(strings.TrimSpace(req.Method))
	if req.Method == "" {
		req.Method = "GET"
	}
	if !strings.HasPrefix(req.Path, "/") {
		req.Path = "/" + req.Path
	}
	if pathEscapesOrigin(req.Path) {
		return nil, &PolicyError{Reason: "path would leave the target origin"}
	}
	if int64(len(req.Body)) > int64(c.budget.MaxBodyBytes) {
		return nil, &PolicyError{Reason: "request body is over the size cap"}
	}
	if err := authorize(req.Method, req.Path, c.destructive, c.consent); err != nil {
		return nil, err
	}
	var tr Transport = c.direct
	if req.ViaPage {
		if c.page == nil {
			return nil, ErrPageUnavailable
		}
		if why := pageCanSend(req); why != "" {
			return nil, &PolicyError{Reason: why + "; this request stays on the direct sender, without a session"}
		}
		tr = c.page
	}
	c.mu.Lock()
	if c.deadHost {
		c.mu.Unlock()
		return nil, ErrServerDown
	}
	if c.sent >= c.budget.MaxRequests {
		c.mu.Unlock()
		return nil, ErrBudgetExhausted
	}
	c.sent++
	c.mu.Unlock()

	if !req.Burst {
		select { // rate limit (a bounded burst skips only this spacing)
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-c.ticker.C:
		}
	}
	select { // concurrency cap
	case <-ctx.Done():
		return nil, ctx.Err()
	case c.sem <- struct{}{}:
	}
	defer func() { <-c.sem }()

	// The label is set last so no caller header can replace it.
	h := make(map[string]string, len(req.Headers)+2)
	for k, v := range req.Headers {
		if strings.EqualFold(k, ProbeLabelHeader) {
			continue
		}
		h[k] = v
	}
	h[ProbeLabelHeader] = c.nonce
	if !req.ViaPage {
		h["User-Agent"] = "agnt-security-baseline/" + c.nonce
		if c.hasSession() && !req.NoSession && !hasHeader(h, c.session.Header) {
			h[c.session.Header] = c.session.Value
		}
	}
	req.Headers = h

	var ended func(status int, failed bool)
	if c.track != nil {
		ended = c.track(req.Method, req.Path)
	}
	resp, err := tr.Do(ctx, req, int64(c.budget.MaxBodyBytes))
	if ended != nil {
		if err != nil {
			ended(0, true)
		} else {
			ended(resp.Status, false)
		}
	}
	if err != nil {
		if !req.ViaPage && c.looksLikeHostDown(err) {
			c.mu.Lock()
			if c.firstOK && !c.deadHost {
				c.deadHost = true
				c.deadBy = fmt.Sprintf("%s %s", req.Method, req.Path)
			}
			down := c.deadHost
			c.mu.Unlock()
			if down {
				return nil, fmt.Errorf("%w: after %s %s (%v)", ErrServerDown, req.Method, req.Path, err)
			}
		}
		return nil, err
	}
	c.mu.Lock()
	c.firstOK = true
	c.winAll++
	switch resp.Status {
	case 401:
		c.win401++
	case 403:
		c.win403++
	}
	c.mu.Unlock()
	c.noteIfCreated(req, resp)
	return resp, nil
}

func hasHeader(h map[string]string, name string) bool {
	for k := range h {
		if strings.EqualFold(k, name) {
			return true
		}
	}
	return false
}

// noteIfCreated records a probe-created record: a write (POST/PUT/PATCH) that
// returned a 2xx. The id is read from the response body when it carries one;
// an empty id means a record was created but its id could not be read. Cleanup
// and the "left behind" list are built from this at the end of the run.
func (c *client) noteIfCreated(req Request, resp *probeResponse) {
	if resp == nil || resp.Status < 200 || resp.Status >= 300 {
		return
	}
	switch req.Method {
	case "POST", "PUT", "PATCH":
	default:
		return
	}
	c.mu.Lock()
	c.created = append(c.created, CreatedRecord{Method: req.Method, Path: stripQuery(req.Path), ID: extractID(resp.Body)})
	c.mu.Unlock()
}

// createdRecords returns a copy of the probe-created records seen so far.
func (c *client) createdRecords() []CreatedRecord {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]CreatedRecord, len(c.created))
	copy(out, c.created)
	return out
}

// idFieldRe reads an id/_id field from a JSON response body.
var idFieldRe = regexp.MustCompile(`"_?id"\s*:\s*"?([A-Za-z0-9_-]{1,64})"?`)

func extractID(body string) string {
	m := idFieldRe.FindStringSubmatch(body)
	if m == nil {
		return ""
	}
	return m[1]
}

// looksLikeHostDown reports whether err means the dev server is not accepting
// connections (refused / reset / no route), as opposed to a normal HTTP error.
func (c *client) looksLikeHostDown(err error) bool {
	if err == nil {
		return false
	}
	s := strings.ToLower(err.Error())
	for _, m := range []string{"connection refused", "connection reset", "no route to host", "network is unreachable", "econnrefused"} {
		if strings.Contains(s, m) {
			return true
		}
	}
	// A dial timeout to a formerly-live loopback server is also "down".
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() && strings.Contains(s, "dial") {
		return true
	}
	return false
}

// requestsSent is the count so far, for the report.
func (c *client) requestsSent() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sent
}

// serverDiedAfter returns the request that preceded the server going down, or "".
func (c *client) serverDiedAfter() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.deadBy
}
