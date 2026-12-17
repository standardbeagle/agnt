package mocks

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const pmSend = `{"From":"a@example.com","To":"b@example.com","Subject":"s","TextBody":"t"}`

// The mocks tool could not make a service fail, so a run had to put a chaos
// proxy in front of the mock. A fault installed on the service now acts on its
// own listener, in the provider's error shape, until it is spent or cleared.
func TestFaultHTTPErrorUntilSpent(t *testing.T) {
	r := newRig(t, "postmark")
	f, err := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{429}, Path: "^/email$", MaxHits: 2})
	if err != nil {
		t.Fatal(err)
	}
	if f.ID == "" {
		t.Fatal("fault has no id")
	}
	pmCode(t, r.postmark("POST", "/email", pmSend), 429, 0)
	pmCode(t, r.postmark("POST", "/email", pmSend), 429, 0)
	pmCode(t, r.postmark("POST", "/email", pmSend), 200, 0)
	if got := r.set.Faults()["postmark"]; len(got) != 1 || got[0].Applied != 2 {
		t.Fatalf("faults: %+v, want one applied twice", got)
	}
	if calls := r.set.Calls("postmark", false, 10); len(calls) < 3 || calls[len(calls)-1].Fault == "" {
		t.Fatalf("the faulted call does not name its fault: %+v", calls)
	}
}

// A path or method that does not match is left alone; clear removes the rest.
func TestFaultMatchAndClear(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{503}, Methods: []string{"get"}}); err != nil {
		t.Fatal(err)
	}
	pmCode(t, r.postmark("POST", "/email", pmSend), 200, 0)
	if p := r.postmark("GET", "/templates?Count=10&Offset=0", ""); p.Code != 503 {
		t.Fatalf("GET under a get fault: %d %s", p.Code, p.Raw)
	}
	if err := r.set.ClearFaults("", ""); err != nil {
		t.Fatal(err)
	}
	if len(r.set.Faults()) != 0 {
		t.Fatalf("faults after clear: %+v", r.set.Faults())
	}
	if p := r.postmark("GET", "/templates?Count=10&Offset=0", ""); p.Code != 200 {
		t.Fatalf("GET after clear: %d %s", p.Code, p.Raw)
	}
}

// lost_response: the mock does the work, then the caller sees the connection
// close with no answer. The send is captured all the same.
func TestFaultLostResponseOnTheListener(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "lost_response", MaxHits: 1}); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("POST", r.set.Server("postmark").URL()+"/email", strings.NewReader(pmSend))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(pmTok, "POSTMARK_API_TEST")
	resp, err := http.DefaultClient.Do(req)
	if err == nil {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		t.Fatalf("lost_response answered %d %s; want a dropped connection", resp.StatusCode, b)
	}
	// The work is visible through the mock's own API (read under its lock);
	// r.mail is written on the server's goroutine.
	deadline := time.Now().Add(10 * time.Second)
	for {
		got := r.postmark("GET", "/messages/outbound?count=10&offset=0", "")
		if got.JSON["TotalCount"] == float64(1) {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the mock did not do the work once: %s", got.Raw)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestFaultRefusals(t *testing.T) {
	r := newRig(t, "postmark")
	for want, f := range map[string]FaultSpec{
		"needs status":                {Type: "http_error"},
		"not an error status":         {Type: "http_error", Status: []int{200}},
		"latency_ms":                  {Type: "latency"},
		"not one a mock can act":      {Type: "truncate"},
		"probability":                 {Type: "packet_loss", Probability: 2},
		"regular expression":          {Type: "packet_loss", Path: "("},
		"apply only to an http_error": {Type: "latency", LatencyMs: 10, Status: []int{500}},
		"applies only to a latency":   {Type: "http_error", Status: []int{500}, LatencyMs: 10},
		"is not one of":               {Type: "packet_loss", Methods: []string{"PSOT"}},
		"over 512 characters":         {Type: "packet_loss", Path: strings.Repeat("a", 513)},
	} {
		if _, err := r.set.AddFault("postmark", f); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%+v: %v, want %q", f, err, want)
		}
	}
	if _, err := r.set.AddFault("stripe", FaultSpec{Type: "packet_loss"}); err == nil || !strings.Contains(err.Error(), "not in the mocks block") {
		t.Errorf("unknown service: %v", err)
	}
	free := newFreeRig(t, "postmark")
	if _, err := free.set.AddFault("postmark", FaultSpec{Type: "packet_loss"}); err == nil || !strings.Contains(err.Error(), "agnt Pro") {
		t.Errorf("free tier: %v", err)
	}
	if len(free.set.Faults()) != 0 {
		t.Errorf("a refused fault was installed: %+v", free.set.Faults())
	}
}

// Reset clears the faults too.
func TestFaultClearedByReset(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{500}}); err != nil {
		t.Fatal(err)
	}
	r.set.Reset(0)
	pmCode(t, r.postmark("POST", "/email", pmSend), 200, 0)
}

// sendOnListener posts a Postmark send to the real listener with a client
// timeout, and reports whether an answer came back.
func sendOnListener(t *testing.T, r *rig, timeout time.Duration) (int, error) {
	t.Helper()
	req, _ := http.NewRequest("POST", r.set.Server("postmark").URL()+"/email", strings.NewReader(pmSend))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(pmTok, "POSTMARK_API_TEST")
	resp, err := (&http.Client{Timeout: timeout}).Do(req)
	if err != nil {
		return 0, err
	}
	io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	return resp.StatusCode, nil
}

// sentCount is how many sends the mock captured, read through its own API.
func sentCount(r *rig) float64 {
	n, _ := r.postmark("GET", "/messages/outbound?count=10&offset=0", "").JSON["TotalCount"].(float64)
	return n
}

// Faults that match one request act in a fixed order: an http_error beats a
// lost_response, which gets its hit back and is not named in the log; a
// latency fault still slows the error down.
func TestFaultsActInOrder(t *testing.T) {
	r := newRig(t, "postmark")
	lost, err := r.set.AddFault("postmark", FaultSpec{Type: "lost_response", MaxHits: 1, Path: "^/email$"})
	if err != nil {
		t.Fatal(err)
	}
	fail, err := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{503}, MaxHits: 1, Path: "^/email$"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "latency", LatencyMs: 150, Path: "^/email$"}); err != nil {
		t.Fatal(err)
	}
	began := time.Now()
	pmCode(t, r.postmark("POST", "/email", pmSend), 503, 100)
	if took := time.Since(began); took < 150*time.Millisecond {
		t.Errorf("the error came back in %s; the latency fault was skipped", took)
	}
	calls := r.set.Calls("postmark", false, 1)
	if f := calls[0].Fault; !strings.Contains(f, fail.ID) || strings.Contains(f, lost.ID) {
		t.Errorf("call names faults %q; want %s and not %s", f, fail.ID, lost.ID)
	}
	for _, f := range r.set.Faults()["postmark"] {
		if f.ID == lost.ID && f.Applied != 0 {
			t.Errorf("the pre-empted lost_response spent a hit: %+v", f)
		}
	}
	if sentCount(r) != 0 {
		t.Fatal("an http_error fault did the work")
	}
	// The http_error is spent; the lost_response still has its one hit.
	if _, err := sendOnListener(t, r, 5*time.Second); err == nil {
		t.Fatal("lost_response answered; its hit was spent by the request the http_error failed")
	}
}

// A latency fault holds the answer after the work, as a slow provider does: a
// caller that gives up waiting finds the send done, the case behind a retry
// that mails twice.
func TestFaultLatencyAfterTheWork(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "latency", LatencyMs: 3000, Path: "^/email$"}); err != nil {
		t.Fatal(err)
	}
	if _, err := sendOnListener(t, r, 300*time.Millisecond); err == nil {
		t.Fatal("the caller got an answer inside the latency")
	}
	deadline := time.Now().Add(10 * time.Second)
	for sentCount(r) != 1 {
		if time.Now().After(deadline) {
			t.Fatal("the send was not done although the caller timed out on a slow answer")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// packet_loss: the request never reaches the provider, so nothing is done.
func TestFaultPacketLossDoesNoWork(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "packet_loss", MaxHits: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := sendOnListener(t, r, 5*time.Second); err == nil {
		t.Fatal("packet_loss answered")
	}
	if code, err := sendOnListener(t, r, 5*time.Second); err != nil || code != 200 {
		t.Fatalf("after the one dropped request: %d %v", code, err)
	}
	if n := sentCount(r); n != 1 {
		t.Fatalf("%v sends captured; the dropped request must do nothing", n)
	}
}

// Faults are Pro and the license is read per request: once it is removed a
// request a fault would hit is refused with the Pro message, never answered as
// if the fault were gone, so a failure test cannot pass by the fault vanishing.
func TestFaultStopsWhenProIsRemoved(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{500}, Path: "^/email$"}); err != nil {
		t.Fatal(err)
	}
	pmCode(t, r.postmark("POST", "/email", pmSend), 500, 101)
	r.adv = false
	r.proRefused(r.postmark("POST", "/email", pmSend), "fault after Pro is removed")
	if f := r.set.Faults()["postmark"]; len(f) != 1 || f[0].Applied != 1 {
		t.Errorf("faults %+v: the refused request was counted", f)
	}
	if sentCount(r) != 0 {
		t.Error("a refused request did the work")
	}
}

// clear with an id removes that fault only; an unknown id is an error.
func TestFaultClearOne(t *testing.T) {
	r := newRig(t, "postmark")
	a, _ := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{500}, Methods: []string{"GET"}})
	b, _ := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{503}, Methods: []string{"POST"}})
	if err := r.set.ClearFaults("", a.ID); err != nil {
		t.Fatal(err)
	}
	if f := r.set.Faults()["postmark"]; len(f) != 1 || f[0].ID != b.ID {
		t.Fatalf("faults after clearing %s: %+v", a.ID, f)
	}
	if err := r.set.ClearFaults("postmark", "fault-99"); err == nil {
		t.Error("clearing an unknown fault succeeded")
	}
}

// An injected 401 carries Postmark's authentication code, 10.
func TestFaultInjected401CarriesErrorCode10(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{401}}); err != nil {
		t.Fatal(err)
	}
	pmCode(t, r.postmark("POST", "/email", pmSend), 401, 10)
}

// A writer that cannot be hijacked (the dev proxy's, which carries the
// browser stand-ins' calls) is aborted, never answered: any status, even 502,
// would tell the caller its request arrived.
func TestFaultLostResponseAbortsAWriterThatCannotBeHijacked(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "lost_response", MaxHits: 1}); err != nil {
		t.Fatal(err)
	}
	q := httptest.NewRequest("POST", "http://127.0.0.1/email", strings.NewReader(pmSend))
	q.Header.Set("Content-Type", "application/json")
	q.Header.Set(pmTok, "POSTMARK_API_TEST")
	w := httptest.NewRecorder()
	func() {
		defer func() {
			if v := recover(); v != http.ErrAbortHandler {
				t.Errorf("recovered %v, want http.ErrAbortHandler", v)
			}
		}()
		r.set.Server("postmark").Serve(w, q)
	}()
	if w.Code != 200 || w.Body.Len() != 0 || w.Result().Header.Get("X-Agnt-Mock") != "" {
		t.Errorf("the lost answer wrote a response: %d %q", w.Code, w.Body)
	}
	if c := r.set.Calls("postmark", false, 1); len(c) != 1 || c[0].Status != 0 {
		t.Errorf("call log: %+v, want one call with no status", c)
	}
}

// The log keeps the answer a lost_response hid: a lost 401 did no work.
func TestFaultLostResponseLogsTheLostAnswer(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "lost_response", MaxHits: 1}); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest("POST", r.set.Server("postmark").URL()+"/email", strings.NewReader(pmSend))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(pmTok, "not-a-token")
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
		t.Fatal("lost_response answered")
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		if c := r.set.Calls("postmark", false, 1); len(c) == 1 {
			full, _ := r.set.CallByID(c[0].ID)
			if !strings.Contains(full.Fault, "would have been 401") || !strings.Contains(full.Response, "(not received)") || !strings.Contains(full.Response, `"ErrorCode":10`) {
				t.Fatalf("call: fault %q response %q", full.Fault, full.Response)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("no call logged")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// A service holds at most 20 faults.
func TestFaultCap(t *testing.T) {
	r := newRig(t, "postmark")
	for i := range maxFaults {
		if _, err := r.set.AddFault("postmark", FaultSpec{Type: "packet_loss", Path: fmt.Sprintf("^/nothing-%d$", i)}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "packet_loss"}); err == nil || !strings.Contains(err.Error(), "clear them first") {
		t.Fatalf("fault 21: %v", err)
	}
}

// A latency fault holds a dropped request too, so "slow, then gone" is slow.
func TestFaultLatencyHoldsADrop(t *testing.T) {
	for _, kind := range []string{"packet_loss", "lost_response"} {
		r := newRig(t, "postmark")
		if _, err := r.set.AddFault("postmark", FaultSpec{Type: kind, Path: "^/email$"}); err != nil {
			t.Fatal(err)
		}
		if _, err := r.set.AddFault("postmark", FaultSpec{Type: "latency", LatencyMs: 300, Path: "^/email$"}); err != nil {
			t.Fatal(err)
		}
		began := time.Now()
		if _, err := sendOnListener(t, r, 5*time.Second); err == nil {
			t.Fatalf("%s answered", kind)
		}
		if took := time.Since(began); took < 300*time.Millisecond {
			t.Errorf("%s dropped after %s; the latency fault did not hold it", kind, took)
		}
	}
}

// Fault ids are unique across services, so clear with an id and no service
// removes one fault, never another service's fault with the same number.
func TestFaultIDsAreUniqueAcrossServices(t *testing.T) {
	r := newRig(t, "postmark", "resend")
	a, err := r.set.AddFault("postmark", FaultSpec{Type: "packet_loss"})
	if err != nil {
		t.Fatal(err)
	}
	b, err := r.set.AddFault("resend", FaultSpec{Type: "packet_loss"})
	if err != nil {
		t.Fatal(err)
	}
	if a.ID == b.ID {
		t.Fatalf("both services' first faults are %s", a.ID)
	}
	if err := r.set.ClearFaults("", a.ID); err != nil {
		t.Fatal(err)
	}
	if f := r.set.Faults(); len(f["postmark"]) != 0 || len(f["resend"]) != 1 {
		t.Fatalf("after clearing %s: %+v", a.ID, f)
	}
}

// A fault's path is matched without the query string, as documented, so an
// anchored path reaches a search with its parameters.
func TestFaultPathIgnoresTheQuery(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "http_error", Status: []int{503}, Path: "^/messages/outbound$"}); err != nil {
		t.Fatal(err)
	}
	pmCode(t, r.postmark("GET", "/messages/outbound?count=10&offset=0", ""), 503, 100)
}

// A fault that no operation can reach comes back with a warning.
func TestFaultWarnsWhenItReachesNoOperation(t *testing.T) {
	r := newRig(t, "postmark")
	f, err := r.set.AddFault("postmark", FaultSpec{Type: "packet_loss", Path: "^/emails$"})
	if err != nil {
		t.Fatal(err)
	}
	if f.Warning == "" {
		t.Error("a fault on ^/emails$ (no such operation) gave no warning")
	}
	g, _ := r.set.AddFault("postmark", FaultSpec{Type: "packet_loss", Path: "^/bounces/[0-9]+/activate$", Methods: []string{"PUT"}})
	if g.Warning != "" {
		t.Errorf("a fault on a real operation warned: %s", g.Warning)
	}
}

// The idempotency key is in flight only while the work runs: a retry sent
// while the first call is still held by a latency fault gets the stored
// answer, marked replayed, not 409.
func TestFaultLatencyDoesNotHoldTheIdempotencyKey(t *testing.T) {
	r := newRig(t, "stripe")
	if _, err := r.set.AddFault("stripe", FaultSpec{Type: "latency", LatencyMs: 3000, Path: "^/v1/payment_intents$", MaxHits: 1}); err != nil {
		t.Fatal(err)
	}
	post := func() (int, error) {
		req, _ := http.NewRequest("POST", r.set.Server("stripe").URL()+"/v1/payment_intents", strings.NewReader("amount=5&currency=usd"))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Authorization", sk)
		req.Header.Set("Idempotency-Key", "retry-1")
		resp, err := (&http.Client{Timeout: 10 * time.Second}).Do(req)
		if err != nil {
			return 0, err
		}
		resp.Body.Close()
		return resp.StatusCode, nil
	}
	first := make(chan int, 1)
	began := time.Now()
	go func() { code, _ := post(); first <- code }()
	// Wait until the first call's work is done (its key is stored).
	deadline := time.Now().Add(5 * time.Second)
	for len(r.set.Server("stripe").idemKeys()) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("the first call's work never finished")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if code, err := post(); err != nil || code != 200 {
		t.Fatalf("the retry while the first call waits: %d %v, want the stored 200", code, err)
	}
	if time.Since(began) > 2500*time.Millisecond {
		t.Fatal("the retry waited for the first call's delay")
	}
	if code := <-first; code != 200 {
		t.Fatalf("the first call: %d", code)
	}
	replayed := false
	for _, c := range r.set.Calls("stripe", false, 5) {
		replayed = replayed || c.Replayed
	}
	if !replayed {
		t.Error("the retry is not marked replayed")
	}
}

// A caller that gives up during a delay is logged with the answer it missed.
func TestFaultCallerGivesUpDuringTheDelay(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "latency", LatencyMs: 3000, Path: "^/email$"}); err != nil {
		t.Fatal(err)
	}
	if _, err := sendOnListener(t, r, 300*time.Millisecond); err == nil {
		t.Fatal("answered inside the latency")
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		for _, c := range r.set.Calls("postmark", false, 5) {
			if full, _ := r.set.CallByID(c.ID); strings.Contains(full.Fault, "gave up") && strings.Contains(full.Response, "(not received)") {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("the call's log does not say the caller gave up, with the answer it missed")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// A call still held by a fault when the mocks are reset is not logged into
// the cleared log.
func TestResetDropsCallsThatOutliveIt(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", FaultSpec{Type: "latency", LatencyMs: 800, Path: "^/email$"}); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { sendOnListener(t, r, 5*time.Second); close(done) }()
	time.Sleep(200 * time.Millisecond)
	r.set.Reset(0)
	<-done
	if c := r.set.Calls("postmark", false, 10); len(c) != 0 {
		t.Fatalf("a call from before the reset was logged after it: %+v", c)
	}
}

// idemKeys is the idempotency keys the service has stored, read under its lock.
func (srv *Server) idemKeys() []string {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	return append([]string(nil), srv.keys...)
}

// A fault's warning stays with it in the status listing, and goes with it.
func TestFaultWarningIsKept(t *testing.T) {
	r := newRig(t, "postmark")
	f, _ := r.set.AddFault("postmark", FaultSpec{Type: "packet_loss", Path: "^/emails$"})
	if got := r.set.Faults()["postmark"]; len(got) != 1 || got[0].Warning == "" {
		t.Fatalf("status lost the warning: %+v", got)
	}
	if err := r.set.ClearFaults("", f.ID); err != nil {
		t.Fatal(err)
	}
	if _, ok := r.set.faultWarnings.Load(f.ID); ok {
		t.Error("the warning outlived its fault")
	}
}
