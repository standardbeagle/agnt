package mocks

import (
	"crypto/ecdsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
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
