package secaudit

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ProbeLabelHeader marks every request this package sends. The proxy and the
// incident pipeline never see these (the prober dials the upstream directly,
// not through the proxy), but a dev server's own logs will show the marker, so
// an operator can tell a probe apart from real traffic, and so can any WAF.
const ProbeLabelHeader = "X-Agnt-Security-Probe"

// client is the guarded HTTP sender. It dials ONLY the target's pre-resolved
// IPs (so a DNS answer cannot rebind the host mid-run), refuses redirects off
// the target, counts every request against the budget, rate-limits, and
// detects the dev server dying.
type client struct {
	target *Target
	budget Budget
	nonce  string // per-run label value

	consent     Consent
	destructive bool // the endpoint under test looked destructive as observed

	http *http.Client

	mu       sync.Mutex
	sent     int
	firstOK  bool // a request has succeeded at least once
	deadHost bool // connection refused seen after a prior success → server likely down
	deadBy   string

	ticker *time.Ticker
	sem    chan struct{}
}

func newProbeNonce() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func newClient(target *Target, budget Budget, consent Consent) *client {
	budget = budget.Clamp()
	interval := time.Second / time.Duration(budget.MaxRatePerSec)
	if interval <= 0 {
		interval = time.Millisecond
	}

	// A dialer that ignores the hostname in the address and connects only to
	// the pre-resolved, guard-approved IPs. This is the rebinding defence at
	// the socket: even if something reached here with a public host, the dial
	// never leaves the admitted IP set.
	allowed := make(map[string]bool, len(target.IPs))
	for _, ip := range target.IPs {
		allowed[ip.String()] = true
	}
	baseDialer := &net.Dialer{Timeout: 5 * time.Second}
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		_, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		var lastErr error
		for _, ip := range target.IPs {
			// Re-assert the guard at dial time: belt and braces against a
			// target constructed without ResolveTarget.
			if !isPrivateProbeIP(ip) {
				lastErr = &ErrTargetRefused{Target: ip.String(), Reason: "non-private dial target"}
				continue
			}
			c, err := baseDialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return c, nil
			}
			lastErr = err
		}
		if lastErr == nil {
			lastErr = errors.New("no admitted address to dial")
		}
		return nil, lastErr
	}

	transport := &http.Transport{
		DialContext:           dial,
		DialTLSContext:        nil,
		TLSClientConfig:       &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // local dev target only; guard restricts to private IPs
		MaxIdleConns:          8,
		MaxIdleConnsPerHost:   4,
		IdleConnTimeout:       15 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second,
		DisableCompression:    true,
	}

	return &client{
		target:  target,
		budget:  budget,
		nonce:   newProbeNonce(),
		consent: consent,
		http: &http.Client{
			Transport: transport,
			Timeout:   12 * time.Second,
			// Never follow a redirect: a 302 to another host would leave the
			// guarded origin, and the redirect itself is evidence (open
			// redirect). The probe inspects the Location header instead.
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		ticker: time.NewTicker(interval),
		sem:    make(chan struct{}, budget.MaxConcurrency),
	}
}

func (c *client) close() {
	c.ticker.Stop()
	c.http.CloseIdleConnections()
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
}

// send issues one probe request against the target origin. path must start with
// "/"; the origin is always the guarded target, never anything in the caller's
// input. It enforces the rate limit, the concurrency cap and the request cap,
// labels the request, and watches for the server dying.
func (c *client) send(ctx context.Context, method, path string, headers map[string]string, body string) (*probeResponse, error) {
	if int64(len(body)) > int64(c.budget.MaxBodyBytes) {
		return nil, &PolicyError{Reason: "request body is over the size cap"}
	}
	if err := authorize(method, path, c.destructive, c.consent); err != nil {
		return nil, err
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

	// Rate limit.
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-c.ticker.C:
	}
	// Concurrency cap.
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case c.sem <- struct{}{}:
	}
	defer func() { <-c.sem }()

	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	url := c.target.Origin() + path

	var bodyReader io.Reader
	if body != "" {
		bodyReader = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set(ProbeLabelHeader, c.nonce)
	req.Header.Set("User-Agent", "agnt-security-baseline/"+c.nonce)
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	start := time.Now()
	resp, err := c.http.Do(req)
	elapsed := time.Since(start)
	if err != nil {
		// Distinguish "server went away" from an ordinary per-request error.
		if c.looksLikeHostDown(err) {
			c.mu.Lock()
			if c.firstOK && !c.deadHost {
				c.deadHost = true
				c.deadBy = fmt.Sprintf("%s %s", method, path)
			}
			down := c.deadHost
			c.mu.Unlock()
			if down {
				return nil, fmt.Errorf("%w: after %s %s (%v)", ErrServerDown, method, path, err)
			}
		}
		return nil, err
	}
	defer resp.Body.Close()

	c.mu.Lock()
	c.firstOK = true
	c.mu.Unlock()

	limited := io.LimitReader(resp.Body, int64(c.budget.MaxBodyBytes))
	raw, _ := io.ReadAll(limited)
	// Drain the rest so the connection can be reused, but bounded so a huge
	// body cannot stall the run.
	_, _ = io.CopyN(io.Discard, resp.Body, 1<<20)

	return &probeResponse{
		Status:  resp.StatusCode,
		Headers: resp.Header.Clone(),
		Body:    string(raw),
		Elapsed: elapsed,
	}, nil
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
