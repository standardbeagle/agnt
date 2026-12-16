package mocks

import (
	"io"
	"net/http"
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
	f, err := r.set.AddFault("postmark", Fault{Type: "http_error", Status: []int{429}, Path: "^/email$", MaxHits: 2})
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
	if _, err := r.set.AddFault("postmark", Fault{Type: "http_error", Status: []int{503}, Methods: []string{"get"}}); err != nil {
		t.Fatal(err)
	}
	pmCode(t, r.postmark("POST", "/email", pmSend), 200, 0)
	if p := r.postmark("GET", "/templates?Count=10&Offset=0", ""); p.Code != 503 {
		t.Fatalf("GET under a get fault: %d %s", p.Code, p.Raw)
	}
	if err := r.set.ClearFaults(""); err != nil {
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
	if _, err := r.set.AddFault("postmark", Fault{Type: "lost_response", MaxHits: 1}); err != nil {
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
	for want, f := range map[string]Fault{
		"needs status":           {Type: "http_error"},
		"not an error status":    {Type: "http_error", Status: []int{200}},
		"latency_ms":             {Type: "latency"},
		"not one a mock can act": {Type: "truncate"},
		"probability":            {Type: "packet_loss", Probability: 2},
		"regular expression":     {Type: "packet_loss", Path: "("},
	} {
		if _, err := r.set.AddFault("postmark", f); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%+v: %v, want %q", f, err, want)
		}
	}
	if _, err := r.set.AddFault("stripe", Fault{Type: "packet_loss"}); err == nil || !strings.Contains(err.Error(), "not in the mocks block") {
		t.Errorf("unknown service: %v", err)
	}
	free := newFreeRig(t, "postmark")
	if _, err := free.set.AddFault("postmark", Fault{Type: "packet_loss"}); err == nil || !strings.Contains(err.Error(), "agnt Pro") {
		t.Errorf("free tier: %v", err)
	}
	if len(free.set.Faults()) != 0 {
		t.Errorf("a refused fault was installed: %+v", free.set.Faults())
	}
}

// Reset clears the faults too.
func TestFaultClearedByReset(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.AddFault("postmark", Fault{Type: "http_error", Status: []int{500}}); err != nil {
		t.Fatal(err)
	}
	r.set.Reset(0)
	pmCode(t, r.postmark("POST", "/email", pmSend), 200, 0)
}
