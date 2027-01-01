package proxy

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// heldWriter gives the client its answer and then holds the handler, as the
// scheduler may between the last byte sent and the proxy's own bookkeeping.
type heldWriter struct {
	*httptest.ResponseRecorder
	answered, release chan struct{}
	fail              error // what the write reports after release
}

func (w *heldWriter) Write(b []byte) (int, error) {
	n, err := w.ResponseRecorder.Write(b)
	close(w.answered)
	<-w.release
	if w.fail != nil {
		return 0, w.fail
	}
	return n, err
}

// heldFlowCall makes one call whose client has its answer while the proxy has
// not recorded the call yet. done closes when the handler returned or aborted.
func heldFlowCall(t *testing.T, ps *ProxyServer, path string, fail error) (w *heldWriter, done chan struct{}) {
	t.Helper()
	w, done = startFlowCall(t, ps, path, fail)
	wait.For(t, "the client to have its answer", w.answered)
	return w, done
}

// startFlowCall is heldFlowCall that does not wait for the answer.
func startFlowCall(t *testing.T, ps *ProxyServer, path string, fail error) (w *heldWriter, done chan struct{}) {
	t.Helper()
	w = &heldWriter{httptest.NewRecorder(), make(chan struct{}), make(chan struct{}), fail}
	done = make(chan struct{})
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("Sec-Fetch-Dest", "empty")
	// As under a real server: ReverseProxy panics when the client is gone.
	req = req.WithContext(context.WithValue(req.Context(), http.ServerContextKey, &http.Server{}))
	go func() {
		defer close(done)
		defer func() {
			if p := recover(); p != nil && p != http.ErrAbortHandler {
				t.Errorf("handler panicked: %v", p)
			}
		}()
		ps.handleProxy(w, req)
	}()
	return w, done
}

// A stop right after a call's answer lost that call, and said nothing.
func TestFlowStop_KeepsACallTheClientHasTheAnswerTo(t *testing.T) {
	for name, fail := range map[string]error{"answered": nil, "aborted": errors.New("client went away")} {
		t.Run(name, func(t *testing.T) {
			ps := newFlowTestProxy(t)
			if err := ps.StartFlow("checkout"); err != nil {
				t.Fatal(err)
			}
			w, done := heldFlowCall(t, ps, "/api/last", fail)

			var rec *FlowRecording
			stopped := make(chan struct{})
			go func() {
				defer close(stopped)
				rec, _ = ps.stopFlow(time.Hour) // the call's end is what ends the wait
			}()
			wait.Until(t, "the stop to have begun", func() bool { return ps.FlowStatus() == nil })
			close(w.release)
			wait.For(t, "the stop", stopped)

			if rec == nil || len(rec.Calls) != 1 || rec.Calls[0].URL != "/api/last" || rec.Calls[0].Body != `{"ok":true}` {
				t.Fatalf("the last call is not in the recording: %+v", rec)
			}
			if rec.InFlight != 0 {
				t.Errorf("InFlight = %d for a call that is recorded", rec.InFlight)
			}
			wait.For(t, "the handler", done)
		})
	}
}

// A request from before the start is no part of the recording, however it ends.
func TestFlowStop_LeavesOutARequestFromBeforeTheStart(t *testing.T) {
	ps := newFlowTestProxy(t)
	w, done := heldFlowCall(t, ps, "/api/early", nil)
	if err := ps.StartFlow("checkout"); err != nil {
		t.Fatal(err)
	}
	close(w.release)
	wait.For(t, "the handler", done)
	rec, err := ps.StopFlow()
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.Calls) != 0 || rec.InFlight != 0 {
		t.Errorf("a request from before the start is in the recording: %+v", rec)
	}
}

// A call that never ends (an event stream) does not hold the stop: it is
// counted, and what it does later leaves the returned recording alone.
func TestFlowStop_CountsACallThatDoesNotEnd(t *testing.T) {
	t.Parallel()
	ps := newFlowTestProxy(t)
	if err := ps.StartFlow("checkout"); err != nil {
		t.Fatal(err)
	}
	flowReq(ps, "/api/items", "empty", "")
	flowReq(ps, "/logo.png", "image", "")
	w, done := heldFlowCall(t, ps, "/api/events", nil)

	begun := time.Now()
	rec, err := ps.StopFlow()
	if err != nil {
		t.Fatal(err)
	}
	if waited := time.Since(begun); waited < flowStopGrace {
		t.Errorf("stop gave up after %v, before its grace of %v", waited, flowStopGrace)
	}
	if err := ps.StartFlow("next"); err != nil {
		t.Fatal(err)
	}
	close(w.release)
	wait.For(t, "the handler", done)
	if len(rec.Calls) != 1 || rec.InFlight != 1 {
		t.Errorf("calls %d, in flight %d; want 1 and 1", len(rec.Calls), rec.InFlight)
	}
	next, err := ps.StopFlow()
	if err != nil {
		t.Fatal(err)
	}
	if len(next.Calls) != 0 || next.InFlight != 0 {
		t.Errorf("the next recording took the earlier one's call: %+v", next)
	}
}
