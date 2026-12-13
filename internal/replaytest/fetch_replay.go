package replaytest

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	cdpproto "github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/preload"
	"github.com/chromedp/chromedp"
)

// Replay transport for a browser agnt drives.
//
// The driver serves recordings through the Chrome DevTools Protocol's Fetch
// domain (Fetch.enable, Fetch.requestPaused, Fetch.fulfillRequest): Chrome
// pauses every request the page makes, and the driver answers it from the
// scenario before anything reaches the network. Nothing runs in the page, so
// the app's Content-Security-Policy (worker-src 'self', no blob:) has nothing
// to block, and documents are served the same way as API calls: with every
// backend down, the page still loads.
//
//   - Documents and API/data calls are answered from the scenario's
//     recordings. A scenario recorded before documents were recorded (no
//     recording has Kind "document") loads its documents live.
//   - Static assets (scripts, styles, images, fonts) are never served from a
//     recording: they continue to the front end, or to StaticBaseURL when the
//     driver has one (a static server for the built front end).
//   - A document or data request with no recording is answered with status
//     599 and the body {"__replay_miss":true} (the unmatched policy the
//     in-page worker always had), and the run fails naming it. So does a
//     request whose recording is Unreplayable.
//   - A speculative prefetch with no recording (prefetchSignal) is answered
//     204 and listed in the run's notes, not its failures.
//
// The in-page worker bundle (worker_bundle.go) remains for browsers agnt does
// not drive.

// replayMissBody is what an unmatched data request receives.
const replayMissBody = `{"__replay_miss":true}`

// replayServer answers one run's paused requests from a scenario.
type replayServer struct {
	version    int
	baseOrigin string
	staticBase *url.URL
	blobs      map[string]string
	preset     *FuzzPreset
	serveDocs  bool
	// ignoreFields is the scenario's IgnoreBodyFields; ignoreQuery its
	// IgnoreQuery.
	ignoreFields []string
	ignoreQuery  []string

	// hold is how long an unmatched request is held before it fails the
	// run (UnmatchedHold; tests shorten it).
	hold time.Duration

	mu      sync.Mutex
	queues  map[string][]*replayQueued
	cursors map[replayRequest]int
	// order is every recording's queue entry in recorded order (Unused).
	order    []*replayQueued
	failures []string
	notes    []string
	// held are unmatched requests waiting out the hold, by Network request
	// id; canceled are the ids the page canceled (Network.loadingFailed
	// with canceled), kept so a cancel that arrives before its request is
	// held still counts.
	held     map[network.RequestID]chan struct{}
	canceled map[network.RequestID]bool
	// inflight counts paused requests being handled.
	inflight atomic.Int64

	// auth is the run's credentials: their headers go on a static asset
	// fetched live from an origin they are for (and the cookies too, on one
	// fetched from base_url), never on another origin's.
	auth *Auth
	// staticLive are the Network ids of static assets continued to the live
	// front end, whose outcome (staticOutcome) the network events report.
	staticLive map[network.RequestID]bool
	static     StaticAssetOutcome
	// served counts the requests answered from a recording, by the
	// recording's servedKey, for the wait after a step (Step.Expects).
	served map[string]int
	// unmatched counts the requests no recording answered, by the same
	// key: a step's expected request that was made but matched nothing is
	// not one that was never made (expectedMissingMessage).
	unmatched map[string]int
}

// requestGone reports whether Chrome refused to answer a paused request
// because it is no longer paused: the page abandoned it (it navigated, or
// removed the element that asked) while replay was answering. Nothing is
// waiting for the answer, so it is a note, not a failure.
func requestGone(err error) bool {
	return err != nil && strings.Contains(err.Error(), "Invalid InterceptionId")
}

// chromeRefused records an error Chrome returned for answering a paused
// request: a note when the page had abandoned the request (requestGone),
// else a failure. It reports whether it was a failure.
func (rs *replayServer) chromeRefused(what string, err error) bool {
	if requestGone(err) {
		rs.note(fmt.Sprintf("%s: the page abandoned the request before its answer (%v); not counted as a failure", what, err))
		return false
	}
	rs.fail(fmt.Sprintf("%s: %v", what, err))
	return true
}

// UnmatchedHold is how long replay holds a request it has no recording for
// before answering it with the miss and failing the run. A page that cancels
// such a request in that time (an aborted fetch it resends with other
// variables, a superseded query) did not need its answer: the run lists it in
// its notes instead. The page sees the cancel when it makes it; only a
// request it keeps waiting on is delayed by the hold.
const UnmatchedHold = 1500 * time.Millisecond

// newReplayServer builds the matcher for sc. preset ("" for none) mutates
// data responses; staticBase, when set, receives static assets (and, for a
// scenario without recorded documents, documents) in place of sc.BaseURL.
func newReplayServer(sc *Scenario, preset string, staticBase *url.URL) *replayServer {
	rs := &replayServer{
		version:      sc.Version,
		baseOrigin:   originOf(sc.BaseURL),
		staticBase:   staticBase,
		blobs:        sc.Blobs,
		queues:       map[string][]*replayQueued{},
		cursors:      map[replayRequest]int{},
		ignoreFields: sc.IgnoreBodyFields,
		ignoreQuery:  sc.IgnoreQuery,
		hold:         UnmatchedHold,
		staticLive:   map[network.RequestID]bool{},
		held:         map[network.RequestID]chan struct{}{},
		canceled:     map[network.RequestID]bool{},
		served:       map[string]int{},
		unmatched:    map[string]int{},
	}
	if p, ok := Preset(preset); ok {
		rs.preset = &p
	}
	for i := range sc.Recordings {
		r := &sc.Recordings[i]
		if r.Kind == KindDocument {
			rs.serveDocs = true
		}
		k := matchKey(r.Match.Method, r.Match.Origin, TemplatePathFor(r.Match.Path, sc.Version), r.Match.QueryKeys)
		qe := &replayQueued{rec: r, left: max(1, r.Hits)}
		rs.queues[k] = append(rs.queues[k], qe)
		rs.order = append(rs.order, qe)
	}
	return rs
}

// holdUnmatched holds an unmatched request for rs.hold and reports whether
// the page canceled it meanwhile: such a request is never answered (Chrome
// has dropped it) and is not a failure. A request with no Network id cannot
// be matched to a cancel and is not held.
func (rs *replayServer) holdUnmatched(ctx context.Context, id network.RequestID) bool {
	if id == "" || rs.hold <= 0 {
		return false
	}
	rs.mu.Lock()
	if rs.canceled[id] {
		rs.mu.Unlock()
		return true
	}
	ch := make(chan struct{})
	rs.held[id] = ch
	rs.mu.Unlock()
	t := time.NewTimer(rs.hold)
	defer t.Stop()
	select {
	case <-ch:
		return true
	case <-t.C:
	case <-ctx.Done():
	}
	rs.mu.Lock()
	defer rs.mu.Unlock()
	delete(rs.held, id)
	return rs.canceled[id]
}

// cancel records that the page canceled request id, releasing its hold.
func (rs *replayServer) cancel(id network.RequestID) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	rs.canceled[id] = true
	if ch, ok := rs.held[id]; ok {
		delete(rs.held, id)
		close(ch)
	}
}

// settle waits, up to limit, for every paused request to be answered or
// canceled, so a request still held when the steps end is counted.
func (rs *replayServer) settle(limit time.Duration) {
	deadline := time.Now().Add(limit)
	for rs.inflight.Load() > 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if n := rs.inflight.Load(); n > 0 {
		rs.fail(fmt.Sprintf("replay did not settle: %d request(s) still in flight", n))
	}
}

func (rs *replayServer) fail(msg string) {
	rs.mu.Lock()
	rs.failures = append(rs.failures, msg)
	rs.mu.Unlock()
}

// noteOnce adds msg unless the run already has it.
func (rs *replayServer) noteOnce(msg string) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, n := range rs.notes {
		if n == msg {
			return
		}
	}
	rs.notes = append(rs.notes, msg)
}

func (rs *replayServer) note(msg string) {
	rs.mu.Lock()
	rs.notes = append(rs.notes, msg)
	rs.mu.Unlock()
}

// Notes returns what the run asked for, could not be served, and did not
// need: speculative prefetches.
func (rs *replayServer) Notes() []string {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return append([]string(nil), rs.notes...)
}

// Failures returns what the run asked for and could not be served.
func (rs *replayServer) Failures() []string {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return append([]string(nil), rs.failures...)
}

// enable turns on request interception for the session's page. taskCtx is
// the session's long-lived chromedp context: the listener lives as long as
// it does.
func (rs *replayServer) enable(taskCtx context.Context) error {
	c := chromedp.FromContext(taskCtx)
	if c == nil || c.Target == nil {
		return fmt.Errorf("replay: no browser target to intercept requests on")
	}
	execCtx := cdpproto.WithExecutor(taskCtx, c.Target)
	chromedp.ListenTarget(taskCtx, func(ev interface{}) {
		switch e := ev.(type) {
		case *fetch.EventRequestPaused:
			rs.inflight.Add(1)
			go func() {
				defer rs.inflight.Add(-1)
				rs.handle(execCtx, e)
			}()
		case *network.EventLoadingFailed:
			// chromedp enables the Network domain on every target; a
			// request the page aborts ends here with Canceled set.
			if e.Canceled {
				rs.cancel(e.RequestID)
			} else if rs.isStaticLive(e.RequestID) && connectionFailure(e.ErrorText) {
				rs.staticUnreachable(e.ErrorText)
			} else if rs.isStaticLive(e.RequestID) && e.CorsErrorStatus != nil {
				// Refused by Chrome itself, never sent: say so, or the run
				// fails on a missing element with no reason given.
				rs.noteOnce(fmt.Sprintf("Chrome blocked a static file before sending it (%s)", e.CorsErrorStatus.CorsError))
			}
		case *network.EventResponseReceived:
			if e.Response != nil && (e.Response.Status == 401 || e.Response.Status == 403) && rs.isStaticLive(e.RequestID) {
				rs.staticRefused(int(e.Response.Status))
			}
		case *preload.EventPrefetchStatusUpdated:
			rs.speculative("prefetch", e.PrefetchURL, e.Status)
		case *preload.EventPrerenderStatusUpdated:
			if e.Key != nil {
				rs.speculative("prerender", e.Key.URL, e.Status)
			}
		}
	})
	if err := fetch.Enable().WithPatterns([]*fetch.RequestPattern{{URLPattern: "*", RequestStage: fetch.RequestStageRequest}}).Do(execCtx); err != nil {
		return err
	}
	// Speculation rules prefetch and prerender in the browser process, where
	// the page's Fetch interception does not see them. The replay browser
	// runs with preloading off (replayPreferences); the Preload domain is
	// how a run knows that held.
	if err := preload.Enable().Do(execCtx); err != nil {
		rs.noteOnce(fmt.Sprintf("this Chrome has no Preload domain (%v): a speculative prefetch or prerender that reached the live server would not be noticed", err))
	}
	return nil
}

// speculative judges a prefetch or prerender attempt Chrome reported. One
// that started (Running, Ready, Success) fetched its page from the live
// server, outside replay's interception: the run fails, naming it, since a
// navigation can then be served from it and leave its recording unused. An
// attempt Chrome refused (preloading off) or that is only pending is fine.
func (rs *replayServer) speculative(kind, rawURL string, status preload.IngStatus) {
	switch status {
	case preload.IngStatusRunning, preload.IngStatusReady, preload.IngStatusSuccess:
	default:
		return
	}
	msg := fmt.Sprintf("speculative %s of %s reached the network outside replay (the page's speculation rules ran though the replay browser has preloading off): the live server, if up, served it, and a navigation there may not use its recording", kind, rawURL)
	rs.mu.Lock()
	defer rs.mu.Unlock()
	for _, f := range rs.failures {
		if f == msg {
			return
		}
	}
	rs.failures = append(rs.failures, msg)
}

// handle answers one paused request. Errors talking to Chrome (the page went
// away mid-request) are dropped: the run is ending.
func (rs *replayServer) handle(ctx context.Context, ev *fetch.EventRequestPaused) {
	if ev.Request == nil {
		_ = fetch.ContinueRequest(ev.RequestID).Do(ctx)
		return
	}
	rawURL := ev.Request.URL + ev.Request.URLFragment
	if i := strings.IndexByte(rawURL, '#'); i >= 0 {
		rawURL = rawURL[:i]
	}
	kind := classifyResource(ev.ResourceType, rawURL)
	if kind == reqPassThrough || kind == reqStatic || (kind == reqDocument && !rs.serveDocs) {
		if kind != reqPassThrough {
			if to := rs.staticURL(rawURL); to != "" {
				rs.serveStatic(ctx, ev, to)
				return
			}
		}
		cont := fetch.ContinueRequest(ev.RequestID)
		if kind != reqPassThrough {
			rs.markStaticLive(ev.NetworkID)
			// A front end behind a sign-in refuses its own scripts without
			// the credentials the call gave; they go only to the origins
			// they are for.
			if rs.auth.HasHeaders() && rs.auth.namesOrigin(rawURL) {
				cont = cont.WithHeaders(rs.auth.mergeHeaders(ev.Request.Headers))
			}
		}
		if err := cont.Do(ctx); err != nil && ctx.Err() == nil {
			if rs.chromeRefused(fmt.Sprintf("continue %s %s", ev.Request.Method, rawURL), err) {
				_ = fetch.FailRequest(ev.RequestID, network.ErrorReasonFailed).Do(ctx)
			}
		}
		return
	}
	origin := headerValue(ev.Request.Headers, "Origin")
	if kind == reqData && ev.Request.Method == "OPTIONS" && headerValue(ev.Request.Headers, "Access-Control-Request-Method") != "" {
		// A CORS preflight. The live server allowed the call (the page got
		// its response while recording); the recording is the actual call.
		_ = fetch.FulfillRequest(ev.RequestID, 204).WithResponseHeaders(preflightHeaders(origin, ev.Request.Headers)).Do(ctx)
		return
	}
	body := postData(ev.Request)
	rec, err := rs.take(kind, ev.Request.Method, rawURL, body)
	what := "data"
	if kind == reqDocument {
		what = "document"
	}
	if err != nil {
		if why := prefetchSignal(ev.ResourceType, ev.Request.Headers); why != "" {
			// A speculative prefetch the flow never needed: the recording
			// has none because the page did not ask for it then. Answered
			// with an empty 204, which a router treats as nothing to cache;
			// a navigation that does need the page asks again, as a
			// request that fails the run if it has no recording.
			rs.note(fmt.Sprintf("prefetch %s %s (%s) has no recording; answered 204, not counted as a failure", ev.Request.Method, rawURL, why))
			_ = fetch.FulfillRequest(ev.RequestID, 204).Do(ctx)
			return
		}
		if rs.holdUnmatched(ctx, ev.NetworkID) {
			rs.note(fmt.Sprintf("unmatched %s request %s %s was canceled by the page within %s; not counted as a failure (%v)", what, ev.Request.Method, rawURL, rs.hold, err))
			return
		}
		rs.fail(fmt.Sprintf("unmatched %s request %s %s: %v", what, ev.Request.Method, rawURL, err))
		rs.fulfillMiss(ctx, ev.RequestID, kind)
		return
	}
	if rec.Unreplayable != "" {
		rs.fail(fmt.Sprintf("%s request %s %s: its recording cannot be replayed: %s", what, ev.Request.Method, rawURL, rec.Unreplayable))
		rs.fulfillMiss(ctx, ev.RequestID, kind)
		return
	}
	status := rec.Status
	if status == 0 {
		status = 200
	}
	var bodyBytes []byte
	blob := rs.blobs[rec.BodyRef]
	if rec.BodyEncoding == "base64" {
		bodyBytes, _ = base64.StdEncoding.DecodeString(blob)
	} else {
		if rs.preset != nil && kind == reqData {
			res := rs.preset.Apply(status, blob)
			status, blob = res.Status, res.Body
		}
		bodyBytes = []byte(blob)
	}
	if status == 204 || status == 205 || status == 304 || status < 200 {
		bodyBytes = nil
	}
	hdrs := fulfillHeaders(rec.Headers)
	if origin != "" && originOf(rawURL) != strings.ToLower(origin) {
		hdrs = withCORS(hdrs, origin)
	}
	if err := fulfill(ctx, ev.RequestID, status, hdrs, bodyBytes); err != nil && ctx.Err() == nil {
		if rs.chromeRefused(fmt.Sprintf("serve %s %s", ev.Request.Method, rawURL), err) {
			_ = fetch.FailRequest(ev.RequestID, network.ErrorReasonFailed).Do(ctx)
		}
	}
}

func fulfill(ctx context.Context, id fetch.RequestID, status int, headers []*fetch.HeaderEntry, body []byte) error {
	f := fetch.FulfillRequest(id, int64(status)).WithResponseHeaders(headers)
	if http.StatusText(status) == "" {
		f = f.WithResponsePhrase("Status " + strconv.Itoa(status))
	}
	if len(body) > 0 {
		f = f.WithBody(base64.StdEncoding.EncodeToString(body))
	}
	return f.Do(ctx)
}

func (rs *replayServer) fulfillMiss(ctx context.Context, id fetch.RequestID, kind requestKind) {
	ct, body := "application/json", replayMissBody
	if kind == reqDocument {
		ct, body = "text/html; charset=utf-8", "<!DOCTYPE html><title>agnt replay: no recording</title><p>agnt replay has no recording for this document."
	}
	// Chrome refuses a status it has no reason phrase for unless one is
	// given ("Invalid http status code or phrase").
	err := fetch.FulfillRequest(id, 599).WithResponsePhrase("agnt replay: no recording").
		WithResponseHeaders([]*fetch.HeaderEntry{{Name: "Content-Type", Value: ct}}).
		WithBody(base64.StdEncoding.EncodeToString([]byte(body))).Do(ctx)
	if err != nil && ctx.Err() == nil {
		rs.fail(fmt.Sprintf("answer an unmatched request: %v", err))
		_ = fetch.FailRequest(id, network.ErrorReasonFailed).Do(ctx)
	}
}

// fulfillHeaders turns recorded headers into a response's. The body is served
// decoded and whole, so a recorded Content-Encoding or Content-Length (or
// Transfer-Encoding) would describe bytes that are not sent; they are dropped.
func fulfillHeaders(h map[string]string) []*fetch.HeaderEntry {
	names := make([]string, 0, len(h))
	for k := range h {
		names = append(names, k)
	}
	sort.Strings(names)
	var out []*fetch.HeaderEntry
	for _, k := range names {
		switch strings.ToLower(k) {
		case "content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive":
			continue
		}
		v := h[k]
		if strings.EqualFold(k, "Set-Cookie") {
			// Several cookies were joined with ", " in the recording; a
			// redacted one is no cookie.
			if strings.Contains(v, "[redacted:") {
				continue
			}
		}
		out = append(out, &fetch.HeaderEntry{Name: k, Value: v})
	}
	return out
}

// withCORS lets a page read a cross-origin response replay serves. The
// recording of a cross-origin call is the body the page read while recording,
// so the live server allowed it; the page's own capture keeps no
// Access-Control headers, and Chrome checks a fulfilled response like a
// network one.
func withCORS(hs []*fetch.HeaderEntry, origin string) []*fetch.HeaderEntry {
	out := hs[:0:0]
	for _, h := range hs {
		if !strings.HasPrefix(strings.ToLower(h.Name), "access-control-allow-") {
			out = append(out, h)
		}
	}
	return append(out,
		&fetch.HeaderEntry{Name: "Access-Control-Allow-Origin", Value: origin},
		&fetch.HeaderEntry{Name: "Access-Control-Allow-Credentials", Value: "true"},
		&fetch.HeaderEntry{Name: "Access-Control-Expose-Headers", Value: "*"},
		&fetch.HeaderEntry{Name: "Vary", Value: "Origin"})
}

// preflightHeaders answers a CORS preflight with what it asks for.
func preflightHeaders(origin string, req network.Headers) []*fetch.HeaderEntry {
	hs := []*fetch.HeaderEntry{
		{Name: "Access-Control-Allow-Origin", Value: origin},
		{Name: "Access-Control-Allow-Credentials", Value: "true"},
		{Name: "Access-Control-Allow-Methods", Value: headerValue(req, "Access-Control-Request-Method")},
		{Name: "Access-Control-Max-Age", Value: "600"},
		{Name: "Vary", Value: "Origin"},
	}
	if h := headerValue(req, "Access-Control-Request-Headers"); h != "" {
		hs = append(hs, &fetch.HeaderEntry{Name: "Access-Control-Allow-Headers", Value: h})
	}
	return hs
}

// postData returns a paused request's body as text.
func postData(r *network.Request) string {
	if r == nil || !r.HasPostData {
		return ""
	}
	var b strings.Builder
	for _, e := range r.PostDataEntries {
		if e == nil {
			continue
		}
		if raw, err := base64.StdEncoding.DecodeString(e.Bytes); err == nil {
			b.Write(raw)
		}
	}
	return b.String()
}
