package replaytest

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	cdpproto "github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/chromedp"
)

// A step can start work the page finishes later: a click that loads several
// pages one after another, a fetch on a timer. The recording saw those
// requests follow the step (Step.Expects); both lanes wait for them after the
// step before they check it and move on, so a flow that ended right after
// such a click no longer passes without loading anything, and compare times
// the same work in each lane. Replay counts the requests it answered from
// those recordings when the page asked (replayServer); the live lane counts
// the page's own requests when it sends them, by method, origin and templated
// path (liveRequests). Neither waits for an answer, so a beacon sent as the
// page goes away, a call whose answer is slow or never read, and a call the
// page canceled count the same in both.

// requestCounter counts what a run's page has asked for, by recording key.
type requestCounter interface {
	// hasRecording reports whether the scenario still has a recording e
	// names: one an edit dropped is not waited for.
	hasRecording(e ExpectedRequest) bool
	// servedCount is how many requests of key the page has made so far:
	// replay's answered from a recording, the live page's sent.
	servedCount(key string) int
}

// minSettle is the least a step settles for after its action, as replay
// always did.
const minSettle = 300 * time.Millisecond

// maxExpectWait caps the wait for a step's expected requests.
const maxExpectWait = 90 * time.Second

// expectPoll is how often the wait checks what has been served.
const expectPoll = 50 * time.Millisecond

// expectWait bounds the wait for es: twice the recorded gap from the step to
// the last of them, plus a second, at most maxExpectWait. Replay answers from
// the recording at once, so only the page's own delays (timers, a chain of
// loads) take the time they took live; twice that leaves room for a slower
// machine.
func expectWait(es []ExpectedRequest) time.Duration {
	var gap int64
	for _, e := range es {
		gap = max(gap, e.AfterMs)
	}
	return min(2*time.Duration(gap)*time.Millisecond+time.Second, maxExpectWait)
}

// expectLedger counts the requests the run's steps so far expect, by
// recording key. Counting from the start of the run, not per step, lets a
// request that came a little early at replay (during the step before) still
// count.
type expectLedger struct {
	want map[string]int
}

func newExpectLedger() *expectLedger { return &expectLedger{want: map[string]int{}} }

// await waits until rs has served every request step expects, or until
// expectWait passes, and returns the ones that did not come, with the wait it
// gave them. A request whose recording the scenario no longer has (an edit
// dropped it) is not waited for. A request that never came is forgiven once
// reported, so a later step does not wait for it again.
func (l *expectLedger) await(ctx context.Context, rs requestCounter, step *Step) ([]ExpectedRequest, time.Duration) {
	var es []ExpectedRequest
	for _, e := range step.Expects {
		if e.Count < 1 || !rs.hasRecording(e) {
			continue
		}
		l.want[e.key()] += e.Count
		es = append(es, e)
	}
	if len(es) == 0 {
		return nil, 0
	}
	limit := expectWait(es)
	deadline := time.Now().Add(limit)
	for {
		var missing []ExpectedRequest
		for _, e := range es {
			if got := rs.servedCount(e.key()); got < l.want[e.key()] {
				missing = append(missing, e)
			}
		}
		if len(missing) == 0 {
			return nil, limit
		}
		if !time.Now().Before(deadline) || ctx.Err() != nil {
			for _, e := range missing {
				l.want[e.key()] = rs.servedCount(e.key())
			}
			return missing, limit
		}
		select {
		case <-ctx.Done():
		case <-time.After(expectPoll):
		}
	}
}

// expectedMissingMessage names, for a step, the requests the recording saw
// after it that the run never got. One the page made but no recording
// answered (replay's unmatched request, a failure of its own) is named as
// that, not as never made.
func expectedMissingMessage(step *Step, missing []ExpectedRequest, waited time.Duration, rc requestCounter) string {
	var notMade, unmatched []string
	for _, e := range missing {
		if u, ok := rc.(interface{ unmatchedCount(string) int }); ok && u.unmatchedCount(e.key()) > 0 {
			unmatched = append(unmatched, e.String())
			continue
		}
		notMade = append(notMade, e.String())
	}
	wait := waited.Round(100 * time.Millisecond)
	if len(unmatched) == 0 {
		return fmt.Sprintf("step %d: %d request(s) the recording saw after this step were not made within %s: %s. The page did not do what it did while recording (the step's work never started, or stopped)",
			step.Index, len(notMade), wait, joinFew(notMade, maxMissFields))
	}
	msg := fmt.Sprintf("step %d: %d request(s) the recording saw after this step were made but matched no recording within %s: %s (see the unmatched request's failure)",
		step.Index, len(unmatched), wait, joinFew(unmatched, maxMissFields))
	if len(notMade) > 0 {
		msg += fmt.Sprintf("; %d were not made: %s", len(notMade), joinFew(notMade, maxMissFields))
	}
	return msg
}

// liveRequests counts the live page's requests by recording key: method,
// origin (empty for the app's own) and path templated as the scenario's
// recordings are. A request counts when the page sends it, as replay counts
// one when it answers it from a recording: whether its answer arrives later,
// slowly, streamed, never, or after the page canceled it is no matter, since
// replay counts those too. A redirect counts each hop, as the proxy recorded
// each.
//
// The page's Network domain reports what it sends
// (Network.requestWillBeSent), except a beacon sent while the page unloads
// (navigator.sendBeacon from pagehide or unload, a ping): Chrome sends it
// after the document is gone and reports it to no target, so the live lane
// also pauses beacons over Fetch, as replay pauses every request, and
// continues them at once (enableLiveFetch). A request seen both ways counts
// once, by its Network id and URL. A keepalive fetch() from an unloading page
// goes unreported the same way but is not a beacon, so it is not paused: the
// live lane can miss it, waits its limit and names it (a known residual;
// pausing every fetch would slow the lane compare times).
type liveRequests struct {
	baseOrigin string
	version    int
	keys       map[string]bool

	mu   sync.Mutex
	sent map[string]int
	// seen is every request counted, by Network id, method and URL.
	seen map[string]bool
}

// watchLiveRequests starts counting the page's requests on ctx's target,
// from the Network domain chromedp enables on every target.
func watchLiveRequests(ctx context.Context, sc *Scenario) *liveRequests {
	lr := newLiveRequests(sc)
	chromedp.ListenTarget(ctx, lr.observe)
	return lr
}

func newLiveRequests(sc *Scenario) *liveRequests {
	lr := &liveRequests{baseOrigin: originOf(sc.BaseURL), version: sc.Version, keys: map[string]bool{},
		sent: map[string]int{}, seen: map[string]bool{}}
	for _, r := range sc.Recordings {
		lr.keys[servedKey(r.Match.Method, r.Match.Origin, r.Match.Path)] = true
	}
	return lr
}

// observe counts a request the page sent: a Network.requestWillBeSent (one
// per request, and one per redirect hop, each sent again) or a request the
// live lane's Fetch interception paused. What becomes of the request after
// (finished, failed, canceled, never answered) is not looked at.
func (lr *liveRequests) observe(ev interface{}) {
	switch e := ev.(type) {
	case *network.EventRequestWillBeSent:
		if e.Request != nil {
			lr.sent1(string(e.RequestID), e.Request.Method, e.Request.URL)
		}
	case *fetch.EventRequestPaused:
		if e.Request != nil {
			id := string(e.NetworkID)
			if id == "" {
				id = "fetch:" + string(e.RequestID)
			}
			lr.sent1(id, e.Request.Method, e.Request.URL+e.Request.URLFragment)
		}
	}
}

// sent1 counts one request the page sent, once whichever way it was seen.
func (lr *liveRequests) sent1(id, method, rawURL string) {
	if i := strings.IndexByte(rawURL, '#'); i >= 0 {
		rawURL = rawURL[:i]
	}
	k, ok := lr.key(method, rawURL)
	if !ok {
		return
	}
	lr.mu.Lock()
	defer lr.mu.Unlock()
	if seen := id + " " + strings.ToUpper(method) + " " + rawURL; !lr.seen[seen] {
		lr.seen[seen] = true
		lr.sent[k]++
	}
}

// livePingPattern pauses beacons (resource type Ping): the one kind of
// request the page's Network domain may not report (liveRequests).
var livePingPattern = &fetch.RequestPattern{URLPattern: "*", ResourceType: network.ResourceTypePing, RequestStage: fetch.RequestStageRequest}

// enableLiveFetch pauses, in the live lane, the page's beacons, counts each
// in lr and continues it at once, unchanged; with request headers in a, it
// also pauses the requests to their origins and continues them with the
// headers added (Auth.headerPatterns). One Fetch.enable carries both, since
// a second would replace the first's patterns.
func enableLiveFetch(taskCtx context.Context, lr *liveRequests, a *Auth) error {
	c := chromedp.FromContext(taskCtx)
	if c == nil || c.Target == nil {
		return fmt.Errorf("no browser target to watch requests on")
	}
	execCtx := cdpproto.WithExecutor(taskCtx, c.Target)
	chromedp.ListenTarget(taskCtx, func(ev interface{}) {
		if e, ok := ev.(*fetch.EventRequestPaused); ok {
			lr.observe(e)
			go a.continueWithHeaders(execCtx, e)
		}
	})
	patterns := append([]*fetch.RequestPattern{livePingPattern}, a.headerPatterns()...)
	return fetch.Enable().WithPatterns(patterns).Do(execCtx)
}

// key names a live request as the recording of it would be named.
func (lr *liveRequests) key(method, rawURL string) (string, bool) {
	if !strings.HasPrefix(rawURL, "http://") && !strings.HasPrefix(rawURL, "https://") {
		return "", false
	}
	origin := originOf(rawURL)
	if origin == lr.baseOrigin {
		origin = ""
	}
	path, _ := splitPathQuery(rawURL)
	return servedKey(strings.ToUpper(method), origin, TemplatePathFor(path, lr.version)), true
}

func (lr *liveRequests) hasRecording(e ExpectedRequest) bool { return lr.keys[e.key()] }

func (lr *liveRequests) servedCount(key string) int {
	lr.mu.Lock()
	defer lr.mu.Unlock()
	return lr.sent[key]
}
