package replaytest

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
)

// StaticAssetOutcome counts static assets fetched live (from the recorded
// app URL, or base_url) that did not arrive: refused with 401/403 (the
// server wants credentials), or never answered (nothing listening). The
// replay tool's hint says which happened. Missing names the scripts and
// stylesheets that got another error status, such as 404.
type StaticAssetOutcome struct {
	Refused       int    `json:"refused,omitempty"`
	RefusedStatus int    `json:"refused_status,omitempty"`
	Unreachable   int    `json:"unreachable,omitempty"`
	UnreachableBy string `json:"unreachable_error,omitempty"`

	Missing []string `json:"missing,omitempty"`
}

// Empty reports whether every static asset arrived.
func (o StaticAssetOutcome) Empty() bool {
	return o.Refused == 0 && o.Unreachable == 0 && len(o.Missing) == 0
}

// Add folds another run's outcome into o.
func (o *StaticAssetOutcome) Add(p StaticAssetOutcome) {
	o.Refused += p.Refused
	o.Unreachable += p.Unreachable
	o.Missing = append(o.Missing, p.Missing...)
	if o.RefusedStatus == 0 {
		o.RefusedStatus = p.RefusedStatus
	}
	if o.UnreachableBy == "" {
		o.UnreachableBy = p.UnreachableBy
	}
}

// staticRefused and staticUnreachable record a static asset that did not
// arrive.
func (rs *replayServer) staticRefused(status int) {
	rs.mu.Lock()
	rs.static.Refused++
	if rs.static.RefusedStatus == 0 {
		rs.static.RefusedStatus = status
	}
	rs.mu.Unlock()
}

func (rs *replayServer) staticUnreachable(why string) {
	rs.mu.Lock()
	rs.static.Unreachable++
	if rs.static.UnreachableBy == "" {
		rs.static.UnreachableBy = why
	}
	rs.mu.Unlock()
}

func (rs *replayServer) staticMissing(what string) {
	rs.mu.Lock()
	rs.static.Missing = append(rs.static.Missing, what)
	rs.mu.Unlock()
}

// StaticAssets reports the static assets that did not arrive.
func (rs *replayServer) StaticAssets() StaticAssetOutcome {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return rs.static
}

// connectionFailure reports whether a Network errorText says the server was
// not reached (nothing listening, no route, no answer), as opposed to a
// request the page canceled or the browser blocked.
func connectionFailure(errorText string) bool {
	for _, s := range []string{"ERR_CONNECTION_REFUSED", "ERR_CONNECTION_RESET", "ERR_CONNECTION_CLOSED", "ERR_CONNECTION_TIMED_OUT",
		"ERR_ADDRESS_UNREACHABLE", "ERR_NAME_NOT_RESOLVED", "ERR_EMPTY_RESPONSE", "ERR_TIMED_OUT", "ERR_PROXY_CONNECTION_FAILED", "ERR_TUNNEL_CONNECTION_FAILED"} {
		if strings.Contains(errorText, s) {
			return true
		}
	}
	return false
}

func (rs *replayServer) markStaticLive(id network.RequestID) {
	if id == "" {
		return
	}
	rs.mu.Lock()
	rs.staticLive[id] = true
	rs.mu.Unlock()
}

func (rs *replayServer) isStaticLive(id network.RequestID) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return rs.staticLive[id]
}

// staticClient fetches static assets from the static base. Its transport
// asks for and decodes gzip itself, so a body arrives decoded.
var staticClient = &http.Client{Timeout: 15 * time.Second}

// serveStatic answers a static asset from the static base. The driver fetches
// it and fulfills the request, rather than continuing the request with a new
// URL on another origin, which left the page waiting on Chrome for Testing
// 159 (the replay e2e hung there and passed on Chrome stable).
func (rs *replayServer) serveStatic(ctx context.Context, ev *fetch.EventRequestPaused, to string) {
	fail := func(why string) {
		rs.fail(fmt.Sprintf("static asset %s from %s: %s", ev.Request.URL, to, why))
		_ = fetch.FailRequest(ev.RequestID, network.ErrorReasonFailed).Do(ctx)
	}
	req, err := http.NewRequestWithContext(ctx, ev.Request.Method, to, nil)
	if err != nil {
		fail(err.Error())
		return
	}
	for k, vs := range rs.auth.staticRequestHeaders(to) {
		req.Header[k] = vs
	}
	client := *staticClient
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return fmt.Errorf("stopped after 10 redirects")
		}
		if !rs.auth.namesOrigin(req.URL.String()) {
			for k := range via[0].Header {
				req.Header.Del(k)
			}
			req.Header.Del("Cookie")
		}
		return nil
	}
	resp, err := client.Do(req)
	if err != nil {
		rs.staticUnreachable(err.Error())
		fail(err.Error())
		return
	}
	switch {
	case resp.StatusCode == 401 || resp.StatusCode == 403:
		rs.staticRefused(resp.StatusCode)
	case resp.StatusCode >= 400 && (ev.ResourceType == network.ResourceTypeScript || ev.ResourceType == network.ResourceTypeStylesheet):
		rs.staticMissing(fmt.Sprintf("%s (%d)", to, resp.StatusCode))
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		fail(err.Error())
		return
	}
	// An error status is passed on as it is: a missing favicon is the
	// static server's answer, as it would be the app's.
	h := map[string]string{}
	for k, vs := range resp.Header {
		h[k] = strings.Join(vs, ", ")
	}
	if err := fulfill(ctx, ev.RequestID, resp.StatusCode, fulfillHeaders(h), body); err != nil && ctx.Err() == nil {
		rs.chromeRefused("serve static asset "+ev.Request.URL, err)
	}
}

// staticURL is rawURL redirected to the static base, or "" to leave it: only
// the app's own origin moves.
func (rs *replayServer) staticURL(rawURL string) string {
	if rs.staticBase == nil || originOf(rawURL) != rs.baseOrigin {
		return ""
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return ""
	}
	u.Scheme, u.Host = rs.staticBase.Scheme, rs.staticBase.Host
	if p := strings.TrimRight(rs.staticBase.Path, "/"); p != "" {
		u.Path = p + u.Path
	}
	return u.String()
}
