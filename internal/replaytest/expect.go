package replaytest

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/chromedp"
)

// A step can start work the page finishes later: a click that loads several
// pages one after another, a fetch on a timer. The recording saw those
// requests follow the step (Step.Expects); both lanes wait for them after the
// step before they check it and move on, so a flow that ended right after
// such a click no longer passes without loading anything, and compare times
// the same work in each lane. Replay counts the requests it answered from
// those recordings (replayServer); the live lane counts the page's own
// requests that completed, by method, origin and templated path
// (liveRequests).

// requestCounter counts what a run's page has asked for, by recording key.
type requestCounter interface {
	// hasRecording reports whether the scenario still has a recording e
	// names: one an edit dropped is not waited for.
	hasRecording(e ExpectedRequest) bool
	// servedCount is how many requests of key have completed so far.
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
// recordings are. A request counts once it has completed, answered or
// failed; one the page canceled does not. A redirect counts each hop, as the
// proxy recorded each.
type liveRequests struct {
	baseOrigin string
	version    int
	keys       map[string]bool

	mu      sync.Mutex
	pending map[network.RequestID]string
	done    map[string]int
}

// watchLiveRequests starts counting the page's requests on ctx's target,
// from the Network domain chromedp enables on every target.
func watchLiveRequests(ctx context.Context, sc *Scenario) *liveRequests {
	lr := &liveRequests{baseOrigin: originOf(sc.BaseURL), version: sc.Version, keys: map[string]bool{},
		pending: map[network.RequestID]string{}, done: map[string]int{}}
	for _, r := range sc.Recordings {
		lr.keys[servedKey(r.Match.Method, r.Match.Origin, r.Match.Path)] = true
	}
	chromedp.ListenTarget(ctx, func(ev interface{}) {
		switch e := ev.(type) {
		case *network.EventRequestWillBeSent:
			if e.Request == nil {
				return
			}
			lr.mu.Lock()
			if prev, ok := lr.pending[e.RequestID]; ok && e.RedirectResponse != nil {
				lr.done[prev]++
			}
			if k, ok := lr.key(e.Request.Method, e.Request.URL); ok {
				lr.pending[e.RequestID] = k
			} else {
				delete(lr.pending, e.RequestID)
			}
			lr.mu.Unlock()
		case *network.EventLoadingFinished:
			lr.finish(e.RequestID, true)
		case *network.EventLoadingFailed:
			lr.finish(e.RequestID, !e.Canceled)
		}
	})
	return lr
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

func (lr *liveRequests) finish(id network.RequestID, count bool) {
	lr.mu.Lock()
	defer lr.mu.Unlock()
	if k, ok := lr.pending[id]; ok {
		if count {
			lr.done[k]++
		}
		delete(lr.pending, id)
	}
}

func (lr *liveRequests) hasRecording(e ExpectedRequest) bool { return lr.keys[e.key()] }

func (lr *liveRequests) servedCount(key string) int {
	lr.mu.Lock()
	defer lr.mu.Unlock()
	return lr.done[key]
}
