package proxy

import (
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
}

func (w *heldWriter) Write(b []byte) (int, error) {
	n, err := w.ResponseRecorder.Write(b)
	close(w.answered)
	<-w.release
	return n, err
}

// heldFlowCall makes one call whose client has its answer while the proxy has
// not recorded the call yet. done closes when the handler returned.
func heldFlowCall(t *testing.T, ps *ProxyServer, path string) (w *heldWriter, done chan struct{}) {
	t.Helper()
	w = &heldWriter{httptest.NewRecorder(), make(chan struct{}), make(chan struct{})}
	done = make(chan struct{})
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("Sec-Fetch-Dest", "empty")
	go func() { defer close(done); ps.handleProxy(w, req) }()
	wait.For(t, "the client to have its answer", w.answered)
	return w, done
}

// A stop right after a call's answer lost that call, and said nothing.
func TestFlowStop_KeepsACallTheClientHasTheAnswerTo(t *testing.T) {
	ps := newFlowTestProxy(t)
	if err := ps.StartFlow("checkout"); err != nil {
		t.Fatal(err)
	}
	w, done := heldFlowCall(t, ps, "/api/last")

	recs := make(chan *FlowRecording, 1)
	go func() {
		rec, _ := ps.StopFlow()
		recs <- rec
	}()
	wait.Until(t, "the stop to have begun", func() bool { return ps.FlowStatus() == nil })
	close(w.release)

	rec := <-recs
	if rec == nil || len(rec.Calls) != 1 || rec.Calls[0].URL != "/api/last" || rec.Calls[0].Body != `{"ok":true}` {
		t.Fatalf("the last call is not in the recording: %+v", rec)
	}
	if rec.InFlight != 0 {
		t.Errorf("InFlight = %d for a call that is recorded", rec.InFlight)
	}
	wait.For(t, "the handler", done)
}

// A call that never ends (an event stream) does not hold the stop: it is
// counted, and what it does later leaves the returned recording alone.
func TestFlowStop_CountsACallThatDoesNotEnd(t *testing.T) {
	ps := newFlowTestProxy(t)
	if err := ps.StartFlow("checkout"); err != nil {
		t.Fatal(err)
	}
	flowReq(ps, "/api/items", "empty", "")
	flowReq(ps, "/logo.png", "image", "")
	w, done := heldFlowCall(t, ps, "/api/events")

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
