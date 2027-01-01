package secaudit

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// fakePage answers the way a page's fetch would, and records each script.
type fakePage struct {
	calls   atomic.Int32
	scripts []string
	answer  string
}

func (f *fakePage) ExecInPage(_ context.Context, script string) (string, error) {
	f.calls.Add(1)
	f.scripts = append(f.scripts, script)
	return f.answer, nil
}

func pageClient(t *testing.T, consent Consent, page *fakePage) *client {
	t.Helper()
	srv := bubble.Serve(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	t.Cleanup(srv.Close)
	cl := newClient(loopbackTarget(t, srv), Budget{}, consent)
	cl.page = &PageTransport{Exec: page}
	t.Cleanup(cl.close)
	return cl
}

// Every guard runs before the page is asked to do anything.
func TestPageSender_GuardsRunBeforeThePage(t *testing.T) {
	page := &fakePage{answer: `{"status":200,"type":"basic","headers":{},"body":"ok"}`}
	cl := pageClient(t, Consent{}, page)
	refused := []Request{
		{Method: "POST", Path: "/api/items", ViaPage: true},                                     // no state-change consent
		{Method: "GET", Path: "/logout", ViaPage: true},                                         // skip list
		{Method: "DELETE", Path: "/api/items/1", ViaPage: true},                                 // DELETE opt-in
		{Method: "GET", Path: "//evil.example/x", ViaPage: true},                                // leaves the origin
		{Method: "GET", Path: "/\\evil.example/x", ViaPage: true},                               // leaves the origin
		{Method: "GET", Path: "/x", Headers: map[string]string{"Cookie": "a=b"}, ViaPage: true}, // browser-owned header
		{Method: "TRACE", Path: "/x", ViaPage: true},
		{Method: "GET", Path: "/x", Body: strings.Repeat("A", int(Budget{}.Clamp().MaxBodyBytes)+1), ViaPage: true},
	}
	for _, r := range refused {
		if _, err := cl.do(context.Background(), r); err == nil {
			t.Errorf("%s %s was admitted", r.Method, r.Path)
		}
	}
	if page.calls.Load() != 0 {
		t.Fatalf("the page was asked to send %d refused request(s)", page.calls.Load())
	}
	if cl.requestsSent() != 0 {
		t.Fatalf("refused requests counted against the budget: %d", cl.requestsSent())
	}
}

// An admitted request reaches the page as one fixed, labelled fetch, with its
// values JSON-encoded rather than spliced into code.
func TestPageSender_SendsOneLabelledFetch(t *testing.T) {
	page := &fakePage{answer: `{"status":201,"type":"basic","headers":{"content-type":"application/json"},"body":"{\"id\":7}"}`}
	cl := pageClient(t, Consent{StateChanging: true}, page)
	tricky := `x');alert(1);('`
	resp, err := cl.do(context.Background(), Request{Method: "post", Path: "/api/items?q=" + tricky, Body: `{"name":"` + tricky + `"}`, ViaPage: true})
	if err != nil {
		t.Fatal(err)
	}
	if resp.Status != 201 || !resp.ViaPage || resp.Headers.Get("Content-Type") != "application/json" {
		t.Fatalf("response not parsed: %+v", resp)
	}
	if page.calls.Load() != 1 {
		t.Fatalf("want one page call, got %d", page.calls.Load())
	}
	script := page.scripts[0]
	i := strings.LastIndex(script, "})(")
	var spec struct {
		Method  string            `json:"method"`
		Path    string            `json:"path"`
		Headers map[string]string `json:"headers"`
		Body    string            `json:"body"`
	}
	if i < 0 || json.Unmarshal([]byte(strings.TrimSuffix(script[i+3:], ")")), &spec) != nil {
		t.Fatalf("the request is not passed as one JSON value:\n%s", script)
	}
	if spec.Method != "POST" || spec.Path != "/api/items?q="+tricky || spec.Body != `{"name":"`+tricky+`"}` {
		t.Fatalf("request changed on the way: %+v", spec)
	}
	if spec.Headers[ProbeLabelHeader] != cl.nonce {
		t.Fatalf("the page request is not labelled: %v", spec.Headers)
	}
	for _, must := range []string{"credentials:'same-origin'", "redirect:'manual'", "fetch(s.path", "s.path.charAt(1)==='/'", "s.path.charAt(1)==='\\\\'"} {
		if !strings.Contains(script, must) {
			t.Errorf("script lacks %s", must)
		}
	}
	if strings.Contains(script[:i], tricky) {
		t.Fatal("request text reached the code part of the script")
	}
}

func TestPageSender_NoPageMeansNotSent(t *testing.T) {
	srv := bubble.Serve(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer srv.Close()
	cl := newClient(loopbackTarget(t, srv), Budget{}, Consent{})
	defer cl.close()
	if _, err := cl.do(context.Background(), Request{Method: "GET", Path: "/x", ViaPage: true}); !errors.Is(err, ErrPageUnavailable) {
		t.Fatalf("want ErrPageUnavailable, got %v", err)
	}
}

// A caller cannot overwrite the label, on either sender.
func TestClient_LabelCannotBeReplaced(t *testing.T) {
	var got atomic.Value
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.Store(r.Header.Get(ProbeLabelHeader))
	}))
	defer srv.Close()
	cl := newClient(loopbackTarget(t, srv), Budget{}, Consent{})
	defer cl.close()
	if _, err := cl.send(context.Background(), "GET", "/", map[string]string{"x-agnt-security-probe": "forged"}, ""); err != nil {
		t.Fatal(err)
	}
	if got.Load() != cl.nonce {
		t.Fatalf("label = %v, want the run's nonce", got.Load())
	}
}

// Checked on the headers handed to the transport, so map order cannot hide a
// second, caller-supplied copy of the label.
func TestClient_LabelCannotBeReplacedOnThePage(t *testing.T) {
	page := &fakePage{answer: `{"status":200,"headers":{},"body":""}`}
	cl := pageClient(t, Consent{}, page)
	if _, err := cl.do(context.Background(), Request{Method: "GET", Path: "/x", ViaPage: true,
		Headers: map[string]string{"x-agnt-security-probe": "forged", "X-AGNT-SECURITY-PROBE": "forged2"}}); err != nil {
		t.Fatal(err)
	}
	s := page.scripts[0]
	var spec struct {
		Headers map[string]string `json:"headers"`
	}
	i := strings.LastIndex(s, "})(")
	if err := json.Unmarshal([]byte(strings.TrimSuffix(s[i+3:], ")")), &spec); err != nil {
		t.Fatal(err)
	}
	n := 0
	for k, v := range spec.Headers {
		if strings.EqualFold(k, ProbeLabelHeader) {
			n++
			if v != cl.nonce {
				t.Errorf("label %s=%s", k, v)
			}
		}
	}
	if n != 1 {
		t.Fatalf("want exactly one label header, got %d: %v", n, spec.Headers)
	}
}
