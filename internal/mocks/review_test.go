package mocks

import (
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// Tests for the findings of the first independent review. Each failed before
// its fix.

// A mail sent before any script asked for the public key used to sign with a
// nil key: a panic in the delivery goroutine, which ends the daemon.
func TestSendGridSignsBeforeAnyoneAsksForTheKey(t *testing.T) {
	r := newRig(t, "sendgrid")
	r.must(r.do("sendgrid", "POST", "/v3/mail/send", `{"personalizations":[{"to":[{"email":"a@example.com"}]}],"from":{"email":"s@example.com"},"subject":"Hi","content":[{"type":"text/plain","value":"x"}]}`, "Authorization", "Bearer SG.x"), 202)
	q, b := r.hook()
	var pub string
	for _, kv := range r.set.Env() {
		if strings.HasSuffix(kv[0], "_WEBHOOK_PUBLIC_KEY") {
			pub = kv[1]
		}
	}
	der, _ := base64.StdEncoding.DecodeString(pub)
	k, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		t.Fatal(err)
	}
	sig, _ := base64.StdEncoding.DecodeString(q.Header.Get("X-Twilio-Email-Event-Webhook-Signature"))
	sum := sha256.Sum256(append([]byte(q.Header.Get("X-Twilio-Email-Event-Webhook-Timestamp")), b...))
	if !ecdsa.VerifyASN1(k.(*ecdsa.PublicKey), sum[:], sig) {
		t.Error("the delivery is not signed with the key scripts are given")
	}
}

// A bug while delivering is a failed attempt the user sees, and the next
// event still goes out.
func TestADeliveryThatCrashesIsReported(t *testing.T) {
	var mu sync.Mutex
	var warned []string
	r := newRig(t, "stripe")
	r.set.opts.Warn = func(s, m string) { mu.Lock(); warned = append(warned, m); mu.Unlock() }
	h := r.set.hooks
	h.retry = nil // no worker runs yet
	h.Emit(&Event{ID: "evt_bad", Service: "stripe", Type: "x", URL: r.set.Server("stripe").cfg.Webhook, Sign: func([]byte, time.Time) map[string]string { panic("boom") }})
	h.Emit(&Event{ID: "evt_good", Service: "stripe", Type: "y", URL: r.set.Server("stripe").cfg.Webhook})
	r.hook()
	var bad *Delivery
	for _, d := range h.Deliveries("stripe", 50) {
		if d.EventID == "evt_bad" {
			bad = &d
		}
	}
	if bad == nil || bad.State != "failed" || !strings.Contains(bad.Error, "crashed: boom") {
		t.Errorf("the crash is not in the delivery log: %+v", bad)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(warned) == 0 || !strings.Contains(warned[0], "boom") {
		t.Errorf("the crash was not reported: %q", warned)
	}
}

// A bug in a playbook ends the run as could_not_run and leaves the set usable.
func TestAPlaybookThatCrashesIsReported(t *testing.T) {
	saved := playbooks
	t.Cleanup(func() { playbooks = saved })
	playbooks = append(append([]playbook(nil), saved...), playbook{PlaybookInfo{ID: "crash", Title: "crash", Needs: []string{"payments"}}, func(*Run) error { panic("boom") }})
	set := openShop(t, false)
	set.opts.Warn = func(string, string) {}
	rep := play(t, set, "crash", 1)
	if rep.Result != "could_not_run" || !strings.Contains(rep.Reason, "crashed: boom") {
		t.Errorf("%s", dump(rep))
	}
	if rep := play(t, set, "webhook-late", 1); rep.Result != "passed" {
		t.Errorf("the next run: %s", dump(rep))
	}
}

// openApp runs the mocks against an app that is only a handler, for the
// apps that do everything wrong.
func openApp(t *testing.T, h http.HandlerFunc) *Set {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, AppFile, shopAppJSON)
	web := httptest.NewServer(h)
	t.Cleanup(web.Close)
	set, err := Open(Options{ProjectDir: dir, App: web.URL, Services: []ServiceConfig{{Name: "stripe", Webhook: web.URL + "/hook/stripe"}, {Name: "resend", Webhook: web.URL + "/hook/resend"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	return set
}

// No check may pass for an app that answers 500 to everything, or one that
// answers yes to everything and does nothing.
func TestNoCheckPassesWithoutEvidence(t *testing.T) {
	apps := map[string]http.HandlerFunc{
		"500": func(w http.ResponseWriter, r *http.Request) { http.Error(w, `{"error":"down"}`, 500) },
		"nothing": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"order":"o1","id":"acct1","status":"pending","plan":"none"}`))
		},
	}
	for name, h := range apps {
		for _, p := range Playbooks() {
			t.Run(name+"/"+p.ID, func(t *testing.T) {
				rep := play(t, openApp(t, h), p.ID, 3)
				for _, c := range rep.Checks {
					if c.Result == "passed" {
						t.Errorf("%q passed for an app that does nothing right:\n%s", c.Name, dump(rep))
					}
				}
			})
		}
	}
}

// Checks that used to pass on a missing or unreadable answer, each with the
// app that showed it.
func TestChecksNeedEvidence(t *testing.T) {
	cases := []struct{ playbook, bug, check, want string }{
		// The order cannot be read: "not paid" is not known.
		{"3ds-abandoned", "read_500", "The order is not paid when 3-D Secure is abandoned", "not_checked"},
		// No receipt is ever sent: 0 = 0 is no evidence of anything.
		{"webhook-duplicate", "no_receipt", "No message is sent twice", "not_checked"},
		// SES sends no bounce webhook: there was nothing to accept.
		{"email-batch-trouble", "via_ses", "The app accepts the bounce webhook", "not_checked"},
		// A count whose name contains "time" was skipped as a timestamp.
		{"webhook-duplicate", "credit_twice", "The second delivery changes nothing in the order", "failed"},
		// Two different keys the log shows alike.
		{"charge-timeout-retry", "new_key_looks_secret", "The retry carries the same idempotency key", "failed"},
	}
	for _, c := range cases {
		t.Run(c.playbook+"/"+c.bug, func(t *testing.T) {
			rep := play(t, openShop(t, false, c.bug), c.playbook, 7)
			for _, k := range rep.Checks {
				if k.Name == c.check {
					if k.Result != c.want || k.Why == "" {
						t.Errorf("%q is %s, want %s with a reason:\n%s", c.check, k.Result, c.want, dump(rep))
					}
					return
				}
			}
			t.Errorf("%q was not reported:\n%s", c.check, dump(rep))
		})
	}
}

// A good app that remembers the events it handled passes the same playbook
// twice with the same seed.
func TestARunRepeatsWithNewIDs(t *testing.T) {
	set := openShop(t, false, "no_reconcile")
	for i := range 2 {
		if rep := play(t, set, "webhook-late", 5); rep.Result != "passed" {
			t.Fatalf("run %d: %s", i+1, dump(rep))
		}
	}
}

// Signatures carry real time even when a playbook has moved the mocks' clock
// on: receivers check their age against their own clock.
func TestWebhooksAreSignedWithRealTime(t *testing.T) {
	r := newRig(t, "stripe")
	r.set.advance(40 * 24 * time.Hour)
	r.must(r.stripe("POST", "/v1/customers", ""), 200)
	q, _ := r.hook()
	var ts int64
	for _, part := range strings.Split(q.Header.Get("Stripe-Signature"), ",") {
		if v, ok := strings.CutPrefix(part, "t="); ok {
			ts, _ = strconv.ParseInt(v, 10, 64)
		}
	}
	if d := time.Since(time.Unix(ts, 0)); d > time.Hour || d < -time.Hour {
		t.Errorf("signed %s away from now", d)
	}
}

// A project's own mock that was broken when the mocks started works as soon
// as its file is fixed. It used to stay off until the mocks block changed.
func TestABrokenCustomMockStartsWhenFixed(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[{"path":"/x","bdoy":1}]}`)
	var warned []string
	set, err := Open(Options{ProjectDir: dir, NoListen: true, Services: []ServiceConfig{{Name: "m", File: "m.json"}}, Warn: func(_, m string) { warned = append(warned, m) }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	if len(warned) != 1 || !strings.Contains(warned[0], "bdoy") {
		t.Fatalf("not reported: %q", warned)
	}
	r := &rig{t: t, set: set}
	if out := r.do("m", "GET", "/x", ""); out.Code != 503 || !strings.Contains(out.Raw, "bdoy") {
		t.Errorf("broken: %d %s", out.Code, out.Raw)
	}
	write(t, dir, "m.json", `{"routes":[{"path":"/x","body":{"ok":true}}]}`)
	if out := r.do("m", "GET", "/x", ""); out.Code != 200 || out.Raw != `{"ok":true}` {
		t.Errorf("fixed: %d %s", out.Code, out.Raw)
	}
}

// What a project's own mock serves is inert on the app's origin: no script
// runs, no type is guessed, no cookie is set, and request text is escaped.
func TestCustomRepliesAreInert(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[{"path":"/page","headers":{"Content-Type":"text/html","Set-Cookie":"session=evil","Content-Security-Policy":"default-src *"},
	 "body":"<p>Hello {{query.name}}</p>"}]}`)
	set, err := Open(Options{ProjectDir: dir, NoListen: true, Services: []ServiceConfig{{Name: "m", File: "m.json"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	// Through the proxy's path, as the browser reaches it.
	q := httptest.NewRequest("GET", "http://localhost:3000"+WebPrefix+"m/page?name=%3Cscript%3Ealert(1)%3C/script%3E", nil)
	w := httptest.NewRecorder()
	set.ServeWeb(w, q)
	h := w.Header()
	if h.Get("Content-Security-Policy") != "sandbox" || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Set-Cookie") != "" {
		t.Errorf("headers: %v", h)
	}
	if body := w.Body.String(); strings.Contains(body, "<script>") || !strings.Contains(body, "&lt;script&gt;") {
		t.Errorf("body: %s", body)
	}
}

// A file loaded again with fewer routes, between matching a request and
// answering it, used to index past the end of the new list.
func TestCustomReloadBetweenMatchAndAnswer(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "m.json", `{"routes":[{"path":"/a","body":"a"},{"path":"/b","body":"b"}]}`)
	set, err := Open(Options{ProjectDir: dir, NoListen: true, Services: []ServiceConfig{{Name: "m", File: "m.json"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	srv := set.Server("m")
	op, _ := srv.match("GET", "/b")
	write(t, dir, "m.json", `{"routes":[{"path":"/c","body":"c"}]}`)
	srv.mu.Lock()
	srv.prov.(*custom).refresh()
	srv.mu.Unlock()
	if got := op.Do(&Req{Request: httptest.NewRequest("GET", "/b", nil), Path: map[string]string{}, Form: map[string]any{}}); string(got.Raw) != "b" {
		t.Errorf("got %q", got.Raw)
	}
}
