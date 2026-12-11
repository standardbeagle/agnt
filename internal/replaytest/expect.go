package replaytest

import (
	"context"
	"fmt"
	"time"
)

// A step can start work the page finishes later: a click that loads several
// pages one after another, a fetch on a timer. The recording saw those
// requests follow the step (Step.Expects); replay waits for them after the
// step before it checks the step and moves on, so a flow that ended right
// after such a click no longer passes without loading anything.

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
func (l *expectLedger) await(ctx context.Context, rs *replayServer, step *Step) ([]ExpectedRequest, time.Duration) {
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
// after it that replay never got.
func expectedMissingMessage(step *Step, missing []ExpectedRequest, waited time.Duration) string {
	names := make([]string, len(missing))
	for i, e := range missing {
		names[i] = e.String()
	}
	return fmt.Sprintf("step %d: %d request(s) the recording saw after this step were not made within %s: %s. The page did not do what it did while recording (the step's work never started, or stopped)",
		step.Index, len(missing), waited.Round(100*time.Millisecond), joinFew(names, maxMissFields))
}
