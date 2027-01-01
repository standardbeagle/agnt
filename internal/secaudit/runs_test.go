package secaudit

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// hangingServer answers nothing until the test ends, so only a cancel can end
// the run early.
func hangingServer(t *testing.T) *httptest.Server {
	release := make(chan struct{})
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	return srv
}

func TestCancel_StopsARunWithinASecond(t *testing.T) {
	srv := hangingServer(t)
	tgt := loopbackTarget(t, srv)
	key := t.Name()
	started := make(chan struct{})
	var once sync.Once
	done, err := StartRun(key, RunMeta{}, func(ctx context.Context, env RunEnv) *APIReport {
		return Run(ctx, tgt, sampleEndpoints(), Config{Track: env.Track, Progress: func(p Progress) {
			env.Progress(p)
			if p.Requests > 0 {
				once.Do(func() { close(started) })
			}
		}})
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	<-started
	time.Sleep(200 * time.Millisecond) // the run is now blocked on a hanging request
	begin := time.Now()
	found, ended := CancelRun(key, 3*time.Second)
	if !found || !ended {
		t.Fatalf("cancel: found=%v ended=%v", found, ended)
	}
	if d := time.Since(begin); d > time.Second {
		t.Fatalf("cancel took %v, want under a second", d)
	}
	<-done
	st := RunStatusOf(key)
	if st.State != RunDone || st.Report == nil || st.Report.Stopped != "cancelled" {
		t.Fatalf("want a done run stopped as cancelled, got %+v", st)
	}
	if !st.Progress.Cancelling {
		t.Error("status does not say the run was cancelled")
	}
}

// A page request blocked in the browser is cancelled too.
type blockingPage struct{}

func (blockingPage) ExecInPage(ctx context.Context, _ string) (string, error) {
	<-ctx.Done()
	return "", ctx.Err()
}

func TestCancel_StopsAPageRequest(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer srv.Close()
	cl := newClient(loopbackTarget(t, srv), Budget{}, Consent{})
	cl.page = &PageTransport{Exec: blockingPage{}}
	defer cl.close()
	ctx, cancel := context.WithCancel(context.Background())
	errc := make(chan error, 1)
	go func() { _, err := cl.do(ctx, Request{Method: "GET", Path: "/x", ViaPage: true}); errc <- err }()
	time.Sleep(100 * time.Millisecond)
	begin := time.Now()
	cancel()
	select {
	case err := <-errc:
		if err == nil || time.Since(begin) > time.Second {
			t.Fatalf("err=%v after %v", err, time.Since(begin))
		}
	case <-time.After(2 * time.Second):
		t.Fatal("a page request ignored the cancel")
	}
}

func TestStartRun_OnePerKey(t *testing.T) {
	key := t.Name()
	block := make(chan struct{})
	done, err := StartRun(key, RunMeta{}, func(ctx context.Context, _ RunEnv) *APIReport {
		select {
		case <-block:
		case <-ctx.Done():
		}
		return &APIReport{}
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := StartRun(key, RunMeta{}, func(context.Context, RunEnv) *APIReport { return nil }, nil); err != ErrRunInProgress {
		t.Fatalf("second run while one is going: %v", err)
	}
	close(block)
	<-done
	done2, err := StartRun(key, RunMeta{}, func(context.Context, RunEnv) *APIReport { return &APIReport{Target: "second"} }, nil)
	if err != nil {
		t.Fatalf("a new run after the first ended: %v", err)
	}
	<-done2
	if RunStatusOf(key).Report.Target != "second" {
		t.Fatal("the finished run did not replace the old report")
	}
}

// Progress reaches the caller during the run and ends in "done", and counts
// what it says it counts.
func TestProgress_Events(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, vulnerableApp())
		defer srv.Close()
		var mu sync.Mutex
		var events []Progress
		rep := Run(context.Background(), loopbackTarget(t, srv), sampleEndpoints(), Config{
			Consent: Consent{StateChanging: true},
			Progress: func(p Progress) {
				mu.Lock()
				events = append(events, p)
				mu.Unlock()
			},
		})
		mu.Lock()
		defer mu.Unlock()
		if len(events) < 3 {
			t.Fatalf("only %d progress events", len(events))
		}
		last := events[len(events)-1]
		found := 0
		for _, f := range rep.Findings {
			if f.Status == StatusFound {
				found++
			}
		}
		if last.Phase != "done" || last.EndpointsDone != last.EndpointsTotal || last.Requests != rep.RequestsSent || last.Findings != found {
			t.Fatalf("last event %+v does not match the report (requests %d, findings %d)", last, rep.RequestsSent, found)
		}
		sawCurrent := false
		for _, e := range events {
			if e.Phase == "endpoints" && e.Current != "" {
				sawCurrent = true
			}
		}
		if !sawCurrent {
			t.Error("no event named the endpoint under test")
		}
	})
}

// A request that times out on its own is one failed request, not the end of
// the run: the run's own context decides that.
func TestStopReason_OnlyTheRunContextEndsTheRun(t *testing.T) {
	live := &runState{runCtx: context.Background()}
	if r := stopReason(live, &APIReport{}, context.DeadlineExceeded); r != "" {
		t.Fatalf("a request timeout stopped the run: %q", r)
	}
	if r := stopReason(live, &APIReport{}, context.Canceled); r != "" {
		t.Fatalf("a request's own cancel stopped the run: %q", r)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if r := stopReason(&runState{runCtx: ctx}, &APIReport{}, context.Canceled); r != "cancelled" {
		t.Fatalf("got %q", r)
	}
}
