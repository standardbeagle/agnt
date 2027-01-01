package secaudit

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"
)

// Request is one probe request. It reaches a Transport only after client.do
// has applied every guard to it: target, consent, skip list, caps, rate,
// concurrency and labelling. A Transport never sees a list, never chooses a
// request, and never applies policy of its own.
type Request struct {
	Method  string
	Path    string // path and query only; the origin is always the guarded target
	Headers map[string]string
	Body    string
	// Burst marks one of a small, bounded set of identical requests a check
	// sends at once (double-submit). It skips only the inter-request rate
	// spacing; the concurrency cap and the request cap still hold, so a burst
	// never exceeds what the concurrency ceiling already permits.
	Burst bool
	// ViaPage sends the request from the page with the app's own session:
	// a same-origin fetch, so the browser attaches the cookies and neither
	// the daemon nor this package ever holds or sees the credential. Without
	// it the request goes from Go, directly to the upstream, with no session.
	ViaPage bool
	// NoSession keeps a caller-supplied session off this request: a check
	// that compares signed-in with signed-out (missing-auth) sends its
	// signed-out leg this way.
	NoSession bool
}

// Transport sends one already-approved request and returns its response. The
// body it returns is capped at maxBody bytes.
type Transport interface {
	Do(ctx context.Context, req Request, maxBody int64) (*probeResponse, error)
}

// ErrPageUnavailable is returned for a ViaPage request when no page sender is
// attached (no trusted browser tab, or a caller that has none: the MCP tool).
var ErrPageUnavailable = errors.New("no trusted page is connected to send this request with the app's session")

// pageForbiddenHeaders are headers a browser fetch cannot set (the browser
// owns them) or that would hand the page a credential to send. A request that
// needs one stays on the direct sender, without a session.
var pageForbiddenHeaders = map[string]bool{
	"cookie": true, "cookie2": true, "host": true, "origin": true, "referer": true,
	"connection": true, "content-length": true, "transfer-encoding": true,
	"keep-alive": true, "te": true, "trailer": true, "upgrade": true, "via": true,
	"date": true, "expect": true, "accept-charset": true, "accept-encoding": true,
	"access-control-request-headers": true, "access-control-request-method": true,
	"dnt": true, "permissions-policy": true,
}

// pageCanSend reports why a request cannot go from the page, or "".
func pageCanSend(req Request) string {
	m := strings.ToUpper(req.Method)
	switch m {
	case "CONNECT", "TRACE", "TRACK":
		return "a browser cannot send " + m
	}
	for k := range req.Headers {
		lk := strings.ToLower(k)
		if pageForbiddenHeaders[lk] || strings.HasPrefix(lk, "proxy-") || strings.HasPrefix(lk, "sec-") {
			return "a browser cannot set the " + k + " header"
		}
	}
	return ""
}

// ── Direct sender: Go to the upstream, pinned IPs, no session ───────────────

type directTransport struct {
	target *Target
	http   *http.Client
}

func newDirectTransport(target *Target) *directTransport {
	connect := target.dial
	if connect == nil {
		connect = (&net.Dialer{Timeout: 5 * time.Second}).DialContext
	}
	dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
		_, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		var lastErr error
		for _, ip := range target.IPs {
			// Re-assert the guard at dial time: the hostname in addr is
			// ignored, only the admitted IPs are dialled.
			if !isPrivateProbeIP(ip) {
				lastErr = &ErrTargetRefused{Target: ip.String(), Reason: "non-private dial target"}
				continue
			}
			c, err := connect(ctx, network, net.JoinHostPort(ip.String(), port))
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
	return &directTransport{target: target, http: &http.Client{
		Transport: &http.Transport{
			DialContext:           dial,
			TLSClientConfig:       &tls.Config{InsecureSkipVerify: true}, //nolint:gosec // local dev target only; the guard restricts to private IPs
			MaxIdleConns:          8,
			MaxIdleConnsPerHost:   4,
			IdleConnTimeout:       15 * time.Second,
			ResponseHeaderTimeout: 10 * time.Second,
			DisableCompression:    true,
		},
		Timeout: 12 * time.Second,
		// Never follow a redirect: it could leave the guarded origin, and the
		// redirect itself is evidence (open redirect).
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (d *directTransport) Do(ctx context.Context, req Request, maxBody int64) (*probeResponse, error) {
	var body io.Reader
	if req.Body != "" {
		body = strings.NewReader(req.Body)
	}
	hr, err := http.NewRequestWithContext(ctx, req.Method, d.target.Origin()+req.Path, body)
	if err != nil {
		return nil, err
	}
	for k, v := range req.Headers {
		hr.Header.Set(k, v)
	}
	start := time.Now()
	resp, err := d.http.Do(hr)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	// Drain a bounded amount so the connection can be reused.
	_, _ = io.CopyN(io.Discard, resp.Body, 1<<20)
	return &probeResponse{Status: resp.StatusCode, Headers: resp.Header.Clone(), Body: string(raw), Elapsed: time.Since(start)}, nil
}

func (d *directTransport) close() { d.http.CloseIdleConnections() }

// ── Page sender: one same-origin fetch, with the app's session ──────────────

// PageExecutor runs one script in a trusted page of this proxy and returns
// what it evaluated to. The proxy implements it over its trusted-only exec
// path; an untrusted connection never receives the script or supplies the
// answer.
type PageExecutor interface {
	ExecInPage(ctx context.Context, script string) (string, error)
}

// PageTransport sends one approved request as a same-origin fetch from the
// page. The script is generated here, per request, with every value
// JSON-encoded: the page receives a single fixed request, never a list or a
// template to fill, and nothing in it is free-form code.
type PageTransport struct {
	Exec PageExecutor
}

type pageResult struct {
	Status  int               `json:"status"`
	Type    string            `json:"type"`
	Headers map[string]string `json:"headers"`
	Body    string            `json:"body"`
	Error   string            `json:"error"`
}

// pageFetchScript builds the script for one request. Exported to tests only
// through the package.
func pageFetchScript(req Request, maxBody int64) (string, error) {
	spec := map[string]any{
		"method":  strings.ToUpper(req.Method),
		"path":    req.Path,
		"headers": req.Headers,
		"max":     maxBody,
	}
	if req.Body != "" {
		spec["body"] = req.Body
	}
	js, err := json.Marshal(spec)
	if err != nil {
		return "", err
	}
	// A relative path keeps the fetch on the page's own origin (the proxy,
	// which forwards only to the guarded upstream). credentials:'same-origin'
	// attaches the app's cookies and nothing else; redirect:'manual' never
	// follows a redirect; the script reads the response and returns it, and
	// touches nothing else in the page.
	return `(function(s){` +
		`if(typeof s.path!=='string'||s.path.charAt(0)!=='/'||s.path.charAt(1)==='/'||s.path.charAt(1)==='\\'){return JSON.stringify({error:'refused path'});}` +
		`var o={method:s.method,headers:s.headers||{},credentials:'same-origin',redirect:'manual',cache:'no-store'};` +
		`if(s.body!==undefined){o.body=s.body;}` +
		`return fetch(s.path,o).then(function(r){var h={};r.headers.forEach(function(v,k){h[k]=v;});` +
		`return r.text().then(function(t){return JSON.stringify({status:r.status,type:r.type,headers:h,body:t.slice(0,s.max)});});})` +
		`.catch(function(e){return JSON.stringify({error:String(e)});});` +
		`})(` + string(js) + `)`, nil
}

func (p *PageTransport) Do(ctx context.Context, req Request, maxBody int64) (*probeResponse, error) {
	if p == nil || p.Exec == nil {
		return nil, ErrPageUnavailable
	}
	if why := pageCanSend(req); why != "" {
		return nil, &PolicyError{Reason: why + "; this request stays on the direct sender, without a session"}
	}
	script, err := pageFetchScript(req, maxBody)
	if err != nil {
		return nil, err
	}
	start := time.Now()
	out, err := p.Exec.ExecInPage(ctx, script)
	if err != nil {
		return nil, fmt.Errorf("page sender: %w", err)
	}
	var r pageResult
	if err := json.Unmarshal([]byte(out), &r); err != nil {
		return nil, fmt.Errorf("page sender: unreadable result")
	}
	if r.Error != "" {
		return nil, fmt.Errorf("page sender: %s", r.Error)
	}
	h := http.Header{}
	for k, v := range r.Headers {
		h.Set(k, v)
	}
	body := r.Body
	if int64(len(body)) > maxBody {
		body = body[:maxBody]
	}
	// An opaque redirect (redirect:'manual') has status 0 and no readable
	// Location: a redirect is visible only on the direct sender.
	return &probeResponse{Status: r.Status, Headers: h, Body: body, Elapsed: time.Since(start), ViaPage: true}, nil
}
