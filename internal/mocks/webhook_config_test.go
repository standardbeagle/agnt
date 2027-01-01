package mocks

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// hookSink is a loopback app that records the webhooks it is sent.
func hookSink(t *testing.T) (*httptest.Server, chan *http.Request, chan []byte) {
	t.Helper()
	got, body := make(chan *http.Request, 20), make(chan []byte, 20)
	web := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		b, _ := io.ReadAll(q.Body)
		got <- q
		body <- b
	}))
	return web, got, body
}

func openWith(t *testing.T, c ServiceConfig) *Set {
	t.Helper()
	set, err := Open(Options{listen: bubble.Listen(t), dial: bubble.Dial(t), NoListen: true, Seed: 1, Services: []ServiceConfig{c}, Warn: func(n, m string) { t.Errorf("%s: %s", n, m) }, Advanced: func() bool { return true }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	if set.Server(c.Name) == nil {
		t.Fatalf("%s did not start", c.Name)
	}
	return set
}

func pmSendTo(t *testing.T, set *Set, to string) {
	t.Helper()
	q := httptest.NewRequest("POST", "http://127.0.0.1/email", strings.NewReader(`{"From":"shop@example.com","To":"`+to+`","Subject":"s","TextBody":"t"}`))
	q.Header.Set("Content-Type", "application/json")
	q.Header.Set("X-Postmark-Server-Token", "POSTMARK_API_TEST")
	w := httptest.NewRecorder()
	set.Server("postmark").ServeHTTP(w, q)
	if w.Code != 200 {
		t.Fatalf("send: %d %s", w.Code, w.Body)
	}
}

// A webhook on loopback may carry basic-auth credentials (a receiver that
// checks them, as Postmark's own webhook settings allow). They are sent as
// Authorization and never shown: not in the status, not in the delivery log.
func TestWebhookBasicAuth(t *testing.T) {
	web, got, _ := hookSink(t)
	u, _ := url.Parse(web.URL + "/hooks/postmark")
	u.User = url.UserPassword("hooks", "s3cret")
	set := openWith(t, ServiceConfig{Name: "postmark", Webhook: u.String()})
	pmSendTo(t, set, "rae@example.com")
	select {
	case q := <-got:
		user, pw, ok := q.BasicAuth()
		if !ok || user != "hooks" || pw != "s3cret" || q.URL.Path != "/hooks/postmark" {
			t.Errorf("auth %q %q %v at %s", user, pw, ok, q.URL.Path)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no webhook")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := set.hooks.settle(ctx); err != nil {
		t.Fatal(err)
	}
	st, _ := json.Marshal(set.Status())
	log, _ := json.Marshal(set.Deliveries("", 10))
	for what, b := range map[string][]byte{"status": st, "deliveries": log} {
		if strings.Contains(string(b), "s3cret") {
			t.Errorf("%s shows the password: %s", what, b)
		}
		if !strings.Contains(string(b), "hooks") {
			t.Errorf("%s should still name the user: %s", what, b)
		}
	}
}

// A webhook that lists events gets only those, as a Postmark webhook gets
// only the record types it subscribes to. The log says why the rest went
// nowhere.
func TestWebhookEventsSubscribed(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		web, got, body := hookSink(t)
		set := openWith(t, ServiceConfig{Name: "postmark", Webhook: web.URL + "/hook", Events: []string{"bounce", "SpamComplaint"}})
		pmSendTo(t, set, "rae@example.com")
		pmSendTo(t, set, pmBounceAddr)
		select {
		case <-got:
			if b := <-body; !strings.Contains(string(b), `"RecordType":"Bounce"`) {
				t.Errorf("first webhook sent: %s", b)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("no bounce webhook")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := set.hooks.settle(ctx); err != nil {
			t.Fatal(err)
		}
		select {
		case q := <-got:
			t.Errorf("an unsubscribed event was sent: %s %s", q.URL, <-body)
		default:
		}
		var skipped bool
		for _, d := range set.Deliveries("", 10) {
			if d.Type == "Delivery" {
				skipped = d.State == "not_subscribed"
			}
		}
		if !skipped {
			t.Errorf("the log does not say the Delivery event was not subscribed: %+v", set.Deliveries("", 10))
		}
	})
}
