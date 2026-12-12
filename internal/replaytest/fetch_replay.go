package replaytest

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"reflect"
	"regexp"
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

	"github.com/standardbeagle/agnt/internal/proxy"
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

	mu     sync.Mutex
	queues map[string][]*replayQueued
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

// StaticAssetOutcome counts static assets fetched live (from the recorded
// app URL, or base_url) that did not arrive: refused with 401/403 (the
// server wants credentials), or never answered (nothing listening). The
// replay tool's hint says which happened.
type StaticAssetOutcome struct {
	Refused       int    `json:"refused,omitempty"`
	RefusedStatus int    `json:"refused_status,omitempty"`
	Unreachable   int    `json:"unreachable,omitempty"`
	UnreachableBy string `json:"unreachable_error,omitempty"`
}

// Empty reports whether every static asset arrived.
func (o StaticAssetOutcome) Empty() bool { return o.Refused == 0 && o.Unreachable == 0 }

// Add folds another run's outcome into o.
func (o *StaticAssetOutcome) Add(p StaticAssetOutcome) {
	o.Refused += p.Refused
	o.Unreachable += p.Unreachable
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

type replayQueued struct {
	rec  *Recording
	left int
	// used counts the requests this recording answered.
	used int
}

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
		n := r.Hits
		if n < 1 {
			n = 1
		}
		k := matchKey(r.Match.Method, r.Match.Origin, TemplatePathFor(r.Match.Path, sc.Version), r.Match.QueryKeys)
		qe := &replayQueued{rec: r, left: n}
		rs.queues[k] = append(rs.queues[k], qe)
		rs.order = append(rs.order, qe)
	}
	return rs
}

// matchKey is recKeyFor without the body signature: the body is checked per
// candidate (requestBodyMatches).
func matchKey(method, origin, templatedPath string, queryKeys []string) string {
	keys := append([]string(nil), queryKeys...)
	sort.Strings(keys)
	key := strings.ToUpper(method) + " " + origin + templatedPath
	if len(keys) > 0 {
		key += " ?" + strings.Join(keys, ",")
	}
	return key
}

// requestKind is what replay does with a paused request.
type requestKind int

const (
	reqStatic requestKind = iota
	reqDocument
	reqData
	reqPassThrough // not http(s): data:, blob:, chrome-extension:
)

func classifyResource(rt network.ResourceType, rawURL string) requestKind {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return reqPassThrough
	}
	switch rt {
	case network.ResourceTypeDocument:
		return reqDocument
	case network.ResourceTypeXHR, network.ResourceTypeFetch, network.ResourceTypeEventSource,
		network.ResourceTypeOther, network.ResourceTypePing, network.ResourceTypePrefetch, network.ResourceTypePreflight:
		if proxy.IsStaticAssetPath(u.Path) {
			return reqStatic
		}
		return reqData
	}
	return reqStatic
}

// take finds and consumes the recording that answers a request, or explains
// why there is none.
func (rs *replayServer) take(kind requestKind, method, rawURL, body string) (*Recording, error) {
	origin := originOf(rawURL)
	if origin == rs.baseOrigin {
		origin = ""
	}
	path, keys := splitPathQuery(rawURL)
	query := queryValuesOf(rawURL)
	k := matchKey(method, origin, TemplatePathFor(path, rs.version), keys)
	rs.mu.Lock()
	defer rs.mu.Unlock()
	q := rs.queues[k]
	// queryMiss is the query keys whose values differ, for the closest
	// candidate that matched on everything else.
	var queryMiss []string
	// Recordings that match are used in recorded order, each for as many
	// requests as it was recorded for (Hits); once all are used up, the last
	// one keeps answering. A page that asks once more than it did while
	// recording (a refetch on focus, a retry) gets the latest answer, not a
	// miss.
	var last *replayQueued
	for _, c := range q {
		isDoc := c.rec.Kind == KindDocument
		if isDoc != (kind == reqDocument) {
			continue
		}
		if !requestBodyMatches(c.rec, body, rs.ignoreFields) {
			continue
		}
		if d := queryDiff(c.rec, query, rs.ignoreQuery); len(d) > 0 {
			if queryMiss == nil || len(d) < len(queryMiss) {
				queryMiss = d
			}
			continue
		}
		if c.left > 0 {
			c.left--
			c.used++
			rs.countServed(c.rec)
			return c.rec, nil
		}
		last = c
	}
	if last != nil {
		last.used++
		rs.countServed(last.rec)
		return last.rec, nil
	}
	rs.unmatched[servedKey(strings.ToUpper(method), origin, TemplatePathFor(path, rs.version))]++
	if queryMiss != nil {
		return nil, fmt.Errorf("no recording of %s has these query values; the closest differs in %s (edit set_ignore_query names parameters not to compare)", k, joinFew(queryMiss, maxMissFields))
	}
	return nil, rs.missError(k, q, kind, body)
}

// countServed counts a request answered from rec. rs.mu is held.
func (rs *replayServer) countServed(rec *Recording) {
	rs.served[servedKey(rec.Match.Method, rec.Match.Origin, rec.Match.Path)]++
}

// hasRecording reports whether the scenario has a recording an expected
// request names: one an edit dropped is not waited for.
func (rs *replayServer) hasRecording(e ExpectedRequest) bool {
	for _, q := range rs.order {
		m := q.rec.Match
		if servedKey(m.Method, m.Origin, m.Path) == e.key() {
			return true
		}
	}
	return false
}

// unmatchedCount is how many requests of key no recording answered.
func (rs *replayServer) unmatchedCount(key string) int {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return rs.unmatched[key]
}

// servedCount is how many requests were answered from recordings of key.
func (rs *replayServer) servedCount(key string) int {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	return rs.served[key]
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

// prefetchSignal names the documented signal that marks a request as a
// speculative prefetch, or "" for a request the page needs:
//
//   - Chrome's resource type Prefetch: <link rel=prefetch>;
//   - Sec-Purpose: prefetch (also "prefetch;prerender", speculation rules)
//     or the older Purpose: prefetch;
//   - Next-Router-Prefetch: Next.js's App Router on a prefetch it starts
//     itself. Next 15 sends it ("1") for a <Link>'s default (auto)
//     prefetch, and with Next-Router-Segment-Prefetch under the segment
//     cache; a full prefetch (prefetch={true}, router.prefetch()) carries
//     no such header and cannot be told from a navigation's fetch.
func prefetchSignal(rt network.ResourceType, h network.Headers) string {
	if rt == network.ResourceTypePrefetch {
		return "resource type Prefetch"
	}
	for _, name := range []string{"Sec-Purpose", "Purpose"} {
		if v := strings.ToLower(headerValue(h, name)); v == "prefetch" || strings.HasPrefix(v, "prefetch;") {
			return name + ": " + v
		}
	}
	if v := headerValue(h, "Next-Router-Prefetch"); v != "" && v != "0" {
		return "Next-Router-Prefetch: " + v
	}
	return ""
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
	f := fetch.FulfillRequest(ev.RequestID, int64(status)).WithResponseHeaders(hdrs)
	if http.StatusText(status) == "" {
		f = f.WithResponsePhrase("Status " + strconv.Itoa(status))
	}
	if len(bodyBytes) > 0 {
		f = f.WithBody(base64.StdEncoding.EncodeToString(bodyBytes))
	}
	if err := f.Do(ctx); err != nil && ctx.Err() == nil {
		if rs.chromeRefused(fmt.Sprintf("serve %s %s", ev.Request.Method, rawURL), err) {
			_ = fetch.FailRequest(ev.RequestID, network.ErrorReasonFailed).Do(ctx)
		}
	}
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
	if resp.StatusCode == 401 || resp.StatusCode == 403 {
		rs.staticRefused(resp.StatusCode)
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
	f := fetch.FulfillRequest(ev.RequestID, int64(resp.StatusCode)).WithResponseHeaders(fulfillHeaders(h))
	if http.StatusText(resp.StatusCode) == "" {
		f = f.WithResponsePhrase("Status " + strconv.Itoa(resp.StatusCode))
	}
	if len(body) > 0 {
		f = f.WithBody(base64.StdEncoding.EncodeToString(body))
	}
	if err := f.Do(ctx); err != nil && ctx.Err() == nil {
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

// headerValue reads a request header case-insensitively.
func headerValue(h network.Headers, name string) string {
	for k, v := range h {
		if strings.EqualFold(k, name) {
			if s, ok := v.(string); ok {
				return s
			}
		}
	}
	return ""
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

// requestBodyMatches reports whether body is the request rec recorded. A
// recording with a stored body matches by content (bodyContentMatches); one
// with only a signature matches the same bytes; one with neither matches any
// body. ignore is the scenario's IgnoreBodyFields.
func requestBodyMatches(rec *Recording, body string, ignore []string) bool {
	if rec.Unreplayable == missingRequestBody {
		return false
	}
	switch {
	case rec.RequestBody != "":
		return bodyContentMatches(rec.RequestBody, body, ignore)
	case rec.RequestBodySig != "":
		return bodySig(body) == rec.RequestBodySig
	}
	return true
}

// isRedactedValue reports whether a recorded value is (or carries) a
// redaction placeholder: such a value matches whatever the page sends.
func isRedactedValue(v string) bool {
	return strings.Contains(v, "[redacted:") || strings.Contains(v, RedactedJWT)
}

// bodyContentMatches compares a recorded request body with a live one: a
// JSON body by value, a form body field by field, other text exactly. A
// recorded value redaction rewrote matches any value; so does a field the
// scenario ignores (ignore) or whose value is volatile on both sides
// (volatileBodyValue). Every field name must still be there.
func bodyContentMatches(recorded, actual string, ignore []string) bool {
	if recorded == actual {
		return true
	}
	rt, at := strings.TrimSpace(recorded), strings.TrimSpace(actual)
	if rt != "" && at != "" && (rt[0] == '{' || rt[0] == '[') && json.Valid([]byte(rt)) && json.Valid([]byte(at)) {
		var rv, av any
		if json.Unmarshal([]byte(rt), &rv) == nil && json.Unmarshal([]byte(at), &av) == nil {
			return jsonValueMatches(rv, av, nil, ignore)
		}
	}
	if isFormBody(rt) && isFormBody(at) {
		rq, err1 := url.ParseQuery(rt)
		aq, err2 := url.ParseQuery(at)
		if err1 == nil && err2 == nil {
			if len(rq) != len(aq) {
				return false
			}
			for k, rvs := range rq {
				avs, ok := aq[k]
				if !ok || len(avs) != len(rvs) {
					return false
				}
				if bodyFieldIgnored([]string{k}, ignore) {
					continue
				}
				for i := range rvs {
					if rvs[i] != avs[i] && !isRedactedValue(rvs[i]) && !volatileBodyValue(k, rvs[i], avs[i]) {
						return false
					}
				}
			}
			return true
		}
	}
	if isRedactedValue(recorded) {
		return placeholderPattern(recorded).MatchString(actual)
	}
	return false
}

// jsonValueMatches compares a recorded JSON value with a live one at path
// (the keys and indices from the body's root).
func jsonValueMatches(rec, act any, path []string, ignore []string) bool {
	if len(path) > 0 && bodyFieldIgnored(path, ignore) {
		return true
	}
	switch r := rec.(type) {
	case string:
		if isRedactedValue(r) {
			return true
		}
	case map[string]any:
		a, ok := act.(map[string]any)
		if !ok || len(a) != len(r) {
			return false
		}
		for k, rv := range r {
			av, ok := a[k]
			if !ok || !jsonValueMatches(rv, av, append(path[:len(path):len(path)], k), ignore) {
				return false
			}
		}
		return true
	case []any:
		a, ok := act.([]any)
		if !ok || len(a) != len(r) {
			return false
		}
		for i := range r {
			if !jsonValueMatches(r[i], a[i], append(path[:len(path):len(path)], strconv.Itoa(i)), ignore) {
				return false
			}
		}
		return true
	}
	if reflect.DeepEqual(rec, act) {
		return true
	}
	key := ""
	if len(path) > 0 {
		key = path[len(path)-1]
	}
	return volatileBodyValue(key, rec, act)
}

// bodyFieldIgnored reports whether the field at path is in the scenario's
// IgnoreBodyFields: a bare name matches the field at any depth, a dot path
// matches from the root ("*" for any one key or index).
func bodyFieldIgnored(path []string, ignore []string) bool {
	for _, f := range ignore {
		f = strings.TrimSpace(f)
		if f == "" {
			continue
		}
		if !strings.Contains(f, ".") {
			if path[len(path)-1] == f {
				return true
			}
			continue
		}
		segs := strings.Split(f, ".")
		if len(segs) != len(path) {
			continue
		}
		match := true
		for i, s := range segs {
			if s != "*" && s != path[i] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

var (
	// isoTimestamp is a full ISO 8601 date-time with seconds and a zone, as
	// Date.prototype.toISOString writes it ("2026-12-10T14:17:37.284Z"). A
	// date alone, or a datetime-local value with no zone, is something a
	// user typed and stays exact.
	isoTimestamp = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$`)
	uuidValue    = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	// randomToken is the shape client id generators write (nanoid, the AI
	// SDK's generateId: "Hq7vTnW2pLs9KdXe"): 10-64 URL-safe characters.
	// randomIDToken also requires both upper and lower case letters: a
	// server id (cuid "cmxhn5oh7001xh9c7h5c2xz4b", a slug, a number) is
	// single-case and still compares exactly, since replay serves it back
	// from the recording.
	randomToken = regexp.MustCompile(`^[A-Za-z0-9_-]{10,64}$`)
	hasUpper    = regexp.MustCompile(`[A-Z]`)
	hasLower    = regexp.MustCompile(`[a-z]`)
	// timeFieldName: "lastEditedAt", "created_at", "timestamp", "sentTime",
	// "ts", "epochMs".
	timeFieldName = regexp.MustCompile(`(?i:time|stamp|date|epoch|millis|^ts$|_ts$|_at$)|[a-z]At$`)
	// idFieldName: "requestId", "clientId", "uuid", "idempotencyKey",
	// "nonce", "cid".
	idFieldName = regexp.MustCompile(`(?i)(id|uuid|guid|nonce|key)$`)
)

// volatileBodyValue reports whether a recorded and a live value of the
// request-body field key are both values a page generates afresh on each
// run, so they are not compared:
//
//   - ISO 8601 timestamps with a zone, in any field;
//   - epoch numbers (seconds or milliseconds, 2001-2286) in a field whose
//     name says time (lastEditedAt, created_at, timestamp, ts);
//   - UUIDs, random client tokens (nanoid-style, 10-64 URL-safe characters
//     in mixed case), or any non-empty string in a field named for
//     a nonce, in a field whose name says id (id, requestId, clientId, nonce,
//     idempotencyKey).
//
// Both sides must have the volatile shape: a timestamp that became null, or
// an id that became a name, still fails the match.
func volatileBodyValue(key string, rec, act any) bool {
	rs, rok := rec.(string)
	as, aok := act.(string)
	if rok && aok {
		if isoTimestamp.MatchString(rs) && isoTimestamp.MatchString(as) {
			return true
		}
		if idFieldName.MatchString(key) {
			if uuidValue.MatchString(rs) && uuidValue.MatchString(as) {
				return true
			}
			if randomIDToken(rs) && randomIDToken(as) {
				return true
			}
			if strings.Contains(strings.ToLower(key), "nonce") && rs != "" && as != "" {
				return true
			}
		}
		if timeFieldName.MatchString(key) {
			rn, e1 := strconv.ParseFloat(rs, 64)
			an, e2 := strconv.ParseFloat(as, 64)
			return e1 == nil && e2 == nil && isEpoch(rn) && isEpoch(an)
		}
		return false
	}
	rn, rok := rec.(float64)
	an, aok := act.(float64)
	return rok && aok && timeFieldName.MatchString(key) && isEpoch(rn) && isEpoch(an)
}

// randomIDToken: a generated client id (mixed-case random token), not a
// server id, a word or a number.
func randomIDToken(v string) bool {
	return randomToken.MatchString(v) && hasUpper.MatchString(v) && hasLower.MatchString(v)
}

// isEpoch: seconds or milliseconds since 1970, between 2001 and 2286.
func isEpoch(v float64) bool {
	return (v >= 1e9 && v < 1e10) || (v >= 1e12 && v < 1e13)
}

var placeholderRe = regexp.MustCompile(`\[redacted:[^\]]*\]|` + regexp.QuoteMeta(RedactedJWT))

// placeholderPattern is recorded text as a pattern in which each redaction
// placeholder matches any run of characters.
func placeholderPattern(recorded string) *regexp.Regexp {
	parts := placeholderRe.Split(recorded, -1)
	for i, p := range parts {
		parts[i] = regexp.QuoteMeta(p)
	}
	return regexp.MustCompile(`^(?s)` + strings.Join(parts, `.*?`) + `$`)
}
