package mocks

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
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
func openApp(t *testing.T, h http.HandlerFunc) *Set { return openAppOn(t, h, "stripe") }

// openAppOn is openApp with another payment mock in place of Stripe. The
// app.json names a return page, which the PayPal, Paddle and Mollie
// playbooks need.
func openAppOn(t *testing.T, h http.HandlerFunc, gw string) *Set {
	t.Helper()
	dir := t.TempDir()
	app := shopAppJSON
	if gw != "stripe" {
		app = strings.Replace(app, `"refund":`, `"complete": {"method": "POST", "path": "/success/{order}"}, "refund":`, 1)
	}
	write(t, dir, AppFile, app)
	web := bubble.Serve(t, h)
	set, err := Open(Options{listen: bubble.Listen(t), dial: bubble.Dial(t), ProjectDir: dir, App: web.URL, Services: []ServiceConfig{{Name: gw, Webhook: web.URL + "/hook/" + gw}, {Name: "resend", Webhook: web.URL + "/hook/resend"}}, Advanced: func() bool { return true }})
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
			gw := "stripe"
			if gws := (playbook{PlaybookInfo: p}).gateways(); gws != nil && !slices.Contains(gws, "stripe") && slices.Contains([]string{"paypal", "paddle", "mollie", "square", "adyen", "braintree"}, gws[0]) {
				gw = gws[0]
			}
			t.Run(name+"/"+p.ID, func(t *testing.T) {
				t.Parallel()
				bubble.Test(t, func(t *testing.T) {
					rep := play(t, openAppOn(t, h, gw), p.ID, 3)
					for _, c := range rep.Checks {
						if c.Result == "passed" {
							t.Errorf("%q passed for an app that does nothing right:\n%s", c.Name, dump(rep))
						}
					}
				})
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
			t.Parallel()
			bubble.Test(t, func(t *testing.T) {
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
	// A file that sets a cookie or a security policy is refused when it
	// loads, naming the header; nothing in it is served.
	write(t, dir, "bad.json", `{"routes":[{"path":"/page","headers":{"Content-Type":"text/html","Set-Cookie":"session=evil"},"body":"x"}]}`)
	bad, err := Open(Options{ProjectDir: dir, NoListen: true, Services: []ServiceConfig{{Name: "b", File: "bad.json"}}, Warn: func(string, string) {}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(bad.Close)
	if out := (&rig{t: t, set: bad}).do("b", "GET", "/page", ""); out.Code != 503 || !strings.Contains(out.Raw, "may not set header Set-Cookie") {
		t.Errorf("a cookie-setting file was not refused: %d %s", out.Code, out.Raw)
	}
	write(t, dir, "m.json", `{"routes":[{"path":"/page","headers":{"Content-Type":"text/html"},
	 "body":"<p>Hello {{query.name}}</p>"}]}`)
	set, err := Open(Options{ProjectDir: dir, NoListen: true, Services: []ServiceConfig{{Name: "m", File: "m.json"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	// The serve-time filter stays as a second layer.
	if customHeaderOK("Set-Cookie") || customHeaderOK("Content-Security-Policy") {
		t.Error("the serve-time header filter lets a cookie or policy through")
	}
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

// lower sets a limit for one test.
func lower(t *testing.T, v *int, n int) {
	old := *v
	*v = n
	t.Cleanup(func() { *v = old })
}

// State stops growing at a limit, and says so: objects are refused, the
// oldest message and idempotency key are forgotten.
func TestStateIsBounded(t *testing.T) {
	lower(t, &maxObjects, 5)
	lower(t, &maxMessages, 3)
	lower(t, &maxKeys, 2)
	r := newRig(t, "stripe", "resend")
	var last reply
	for range 8 {
		last = r.stripe("POST", "/v1/customers", "")
	}
	if last.Code != 507 || !strings.Contains(last.Raw, "limit") {
		t.Errorf("objects past the limit: %d %s", last.Code, last.Raw)
	}
	r.must(r.stripe("GET", "/v1/customers", ""), 200) // reading still works
	r.set.Reset(0)
	r.must(r.stripe("POST", "/v1/customers", ""), 200)

	for i := range 5 {
		r.must(r.do("resend", "POST", "/emails", `{"from":"a@example.com","to":"b@example.com","subject":"s","text":"t"}`, "Authorization", "Bearer re_x", "Idempotency-Key", strconv.Itoa(i)), 200)
	}
	srv := r.set.Server("resend")
	srv.mu.Lock()
	n, keys := len(senderOf(srv.prov).sent), len(srv.idem)
	srv.mu.Unlock()
	if n != 3 || keys != 2 {
		t.Errorf("kept %d messages and %d keys", n, keys)
	}
	if c := r.set.Calls("resend", false, 1)[0]; !slices.ContainsFunc(c.Notes, func(s string) bool { return strings.Contains(s, "newest 3 messages") }) {
		t.Errorf("dropping a message was not noted: %v", c.Notes)
	}
}

// A listener holds a bounded number of connections and has a write deadline.
func TestListenerIsBounded(t *testing.T) {
	lower(t, &maxConns, 1)
	set, err := Open(Options{Services: []ServiceConfig{{Name: "stripe"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	srv := set.Server("stripe")
	if srv.srv.WriteTimeout <= maxDelayMS*time.Millisecond {
		t.Errorf("write timeout %s", srv.srv.WriteTimeout)
	}
	held, err := net.Dial("tcp", srv.ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	held.Write([]byte("GET /v1/customers HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer sk_test_x\r\n\r\n"))
	br := bufio.NewReader(held)
	if _, err := http.ReadResponse(br, nil); err != nil { // the one slot is taken, and kept alive
		t.Fatal(err)
	}
	second := make(chan error, 1)
	go func() {
		c := &http.Client{Timeout: 30 * time.Second}
		resp, err := c.Get(srv.URL() + "/v1/customers")
		if err == nil {
			resp.Body.Close()
		}
		second <- err
	}()
	select {
	case err := <-second:
		t.Fatalf("a second connection was served while the first held the only slot (%v)", err)
	case <-time.After(300 * time.Millisecond):
	}
	held.Close()
	if err := <-second; err != nil {
		t.Errorf("after the slot was freed: %v", err)
	}
}

func TestRedactionFindings(t *testing.T) {
	// seg joins fragments so no contiguous provider-key-shaped literal lives
	// in this source: GitHub push protection rejects those even when they are
	// synthetic. The runtime strings still match agnt's own redaction regexes
	// in redact.go, which is what these cases prove. Published test card
	// numbers are not key-shaped, so they stay written out.
	seg := func(parts ...string) string { return strings.Join(parts, "") }
	pkLive := seg("pk_", "live_", "51Habcdefghijk")
	pkTest := seg("pk_", "test_", "51Habcdefghijk")
	refundID := seg("re_", "3MtwBwLkdIwHu7ix28a3tqPa") // a Stripe refund id: re_ then base62, no inner _<8>
	htmlKeyish := `<td class="` + seg("key-", "value") + `">` + seg("re_", "order_link") + `</td>`
	resendKey := seg("re_", "c1tpEyD8", "_", "NKFusih9vKVQknRAQfmFcWCv")
	mailgunKey := seg("key-", "0123456789abcdef", "0123456789abcdef")
	mailgunNotHex := seg("key-", "3ax6xnjp29jd6fds4", "gc373sgvjxteol0")
	cases := []struct{ in, want string }{
		// A card with its expiry after it used to be read as one longer number.
		{"card 4111 1111 1111 1111 12/27", "card [card number removed]/27"},
		{"4111-1111-1111-1111-1227", "[card number removed]"},
		{"4242 4242 4242 4242 12/27", "4242 4242 4242 4242 12/27"},
		// A live publishable key is not shown whole.
		{pkLive, seg("pk_", "live_", "…")},
		{pkTest, pkTest},
		// Ordinary words and Stripe refund ids are left alone.
		{htmlKeyish, htmlKeyish},
		{"refund " + refundID, "refund " + refundID},
		// Keys of those shapes still are not.
		{resendKey, seg("re_", "…")},
		{mailgunNotHex, mailgunNotHex}, // not hex: not a key
		{mailgunKey, seg("key-", "…")},
		{"order 1234567890123 at 2026-12-15 10:00", "order 1234567890123 at 2026-12-15 10:00"},
	}
	for _, c := range cases {
		if got := redact(c.in); got != c.want {
			t.Errorf("redact(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// Origin: null comes from a sandboxed frame or a file: page, which can be
// anything.
func TestOriginNullIsRefused(t *testing.T) {
	r := newRig(t, "stripe")
	if out := r.stripe("POST", "/v1/customers", "", "Origin", "null"); out.Code != http.StatusForbidden {
		t.Errorf("Origin: null got %d", out.Code)
	}
	if out := r.stripe("POST", "/v1/customers", "", "Origin", "http://localhost:3000"); out.Code == http.StatusForbidden {
		t.Errorf("a loopback page was refused: %s", out.Raw)
	}
}

// After a reset, an event that was waiting to be sent again is not.
func TestNoRetryAfterReset(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		var mu sync.Mutex
		tries := 0
		web := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			mu.Lock()
			tries++
			mu.Unlock()
			w.WriteHeader(500)
		}))
		set, err := Open(Options{listen: bubble.Listen(t), dial: bubble.Dial(t), NoListen: true, Services: []ServiceConfig{{Name: "stripe", Webhook: web.URL}}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(set.Close)
		set.hooks.retry = []time.Duration{400 * time.Millisecond, 400 * time.Millisecond} // no worker runs yet
		set.hooks.Emit(&Event{ID: "evt_1", Service: "stripe", Type: "x", URL: web.URL})
		wait.Until(t, "first webhook attempt", func() bool {
			mu.Lock()
			defer mu.Unlock()
			return tries == 1
		})
		set.Reset(0)
		time.Sleep(1200 * time.Millisecond)
		mu.Lock()
		defer mu.Unlock()
		if tries != 1 {
			t.Errorf("%d attempts: a retry went out after the reset", tries)
		}
	})
}

// PayPal scopes a request id to the kind of call: the same id on a create
// and a capture is two requests, not a repeat.
func TestPayPalRequestIDIsPerCallType(t *testing.T) {
	r := newRig(t, "paypal")
	tok := str(r.must(r.do("paypal", "POST", "/v1/oauth2/token", "grant_type=client_credentials", "Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("a:b"))), 200)["access_token"])
	h := []string{"Authorization", "Bearer " + tok, "PayPal-Request-Id", "same-id"}
	o := r.must(r.do("paypal", "POST", "/v2/checkout/orders", `{"intent":"CAPTURE","purchase_units":[{"amount":{"currency_code":"USD","value":"10.00"}}]}`, h...), 201)
	r.do("paypal", "POST", "/checkoutnow?token="+str(o["id"]), "do=approve")
	c := r.must(r.do("paypal", "POST", "/v2/checkout/orders/"+str(o["id"])+"/capture", "{}", h...), 201)
	if c["status"] != "COMPLETED" {
		t.Errorf("the capture was answered with the create's reply: %v", c)
	}
}

// Closing the mocks while a playbook waits on a webhook the app does not
// answer returns at once: the attempt ends with the run. It used to wait for
// the delivery client's timeout while the daemon held its mocks lock.
func TestCloseDoesNotWaitForAHangingWebhook(t *testing.T) {
	saved := playbooks
	t.Cleanup(func() { playbooks = saved })
	release := make(chan struct{})
	hang := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(hang.Close)
	t.Cleanup(func() { close(release) })
	sent := make(chan struct{}, 1)
	playbooks = append(append([]playbook(nil), saved...), playbook{PlaybookInfo{ID: "hang", Title: "hang", Needs: []string{"payments"}}, func(r *Run) error {
		sent <- struct{}{}
		r.deliver([]*Event{{ID: "evt_h", Service: "stripe", Type: "x", URL: hang.URL}})
		return nil
	}})
	set := openShop(t, false)
	set.hooks.client.Timeout = 5 * time.Minute
	if _, err := set.Start("hang", "", 1); err != nil {
		t.Fatal(err)
	}
	<-sent
	done := make(chan struct{})
	go func() { set.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("Close waited on the hanging webhook")
	}
}
