package mocks

import (
	"strings"
	"testing"
	"time"
)

func TestCrawlLease(t *testing.T) {
	r := crawlRig(t, "stripe")
	s := r.set
	f := FaultSpec{Type: "http_error", Status: []int{503}}
	if _, err := s.AddFault("stripe", f); err != nil {
		t.Fatal(err)
	}
	release, err := s.Lease("a", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	refused := func(name string, err error) {
		t.Helper()
		if err == nil || !strings.HasPrefix(err.Error(), "a crawl owns the mocks until ") {
			t.Fatalf("%s: %v", name, err)
		}
		if _, e := time.Parse(time.RFC3339, strings.TrimPrefix(err.Error(), "a crawl owns the mocks until ")); e != nil {
			t.Fatal(e)
		}
	}
	_, err = s.Lease("b", time.Minute)
	refused("second lease", err)
	_, err = s.AddFault("stripe", f)
	refused("fault", err)
	refused("clear", s.ClearFaults("stripe", ""))
	_, err = s.Trigger("stripe", "webhooks_hold", nil)
	refused("event", err)
	_, err = s.Trigger("stripe", "advance_time", map[string]any{"by": "1h"})
	refused("time", err)
	_, err = s.advanceTime(map[string]any{"by": "1h"})
	refused("advance", err)
	_, err = s.Start("unknown", "stripe", 1)
	refused("playbook", err)
	refused("reset", s.Reset(1))
	_, err = s.Panel("reset", nil)
	refused("panel", err)
	refused("wrong owner", s.LeasedReset("b", 1))
	if _, err = s.Panel("list", nil); err != nil || len(s.Faults()["stripe"]) != 1 {
		t.Fatal("reads or faults changed", err)
	}
	if err = s.LeasedReset("a", 1); err != nil || len(s.Faults()["stripe"]) != 0 {
		t.Fatal("owner reset", err)
	}
	release()
	if err = s.Reset(1); err != nil {
		t.Fatal(err)
	}
	old, err := s.Lease("a", time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(5 * time.Millisecond)
	if err = s.LeasedReset("a", 1); err == nil {
		t.Fatal("expired owner")
	}
	if err = s.Reset(1); err != nil {
		t.Fatal(err)
	}
	next, err := s.Lease("a", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer next()
	old()
	refused("stale release", s.Reset(1))
}

func TestCrawlSafety_StopsOnLiveKey(t *testing.T) {
	r := crawlRig(t, "postmark")
	var hits []string
	r.set.OnLiveKey(func(service, prefix string) { hits = append(hits, service+" "+prefix) })
	keys := map[string]string{"sk_live_": "sk_live_sensitive", "rk_live_": "rk_live_sensitive", "pk_live_": "pk_live_sensitive",
		"live_": "live_sensitive" + strings.Repeat("x", 21), "pdl_live_apikey_": "pdl_live_apikey_" + strings.Repeat("x", 26) + "_sensitive"}
	for i, p := range []string{"sk_live_", "rk_live_", "pk_live_", "live_", "pdl_live_apikey_"} {
		out := r.do("postmark", "GET", "/templates", "", "X-Postmark-Server-Token", keys[p], "X-Agnt-Crawl-Run", "nonce")
		if out.Code != 401 || strings.Contains(out.Raw, "sensitive") || len(hits) != i+1 || hits[i] != "postmark "+p {
			t.Fatalf("%+v %v", out, hits)
		}
		if c := r.set.Calls("postmark", false, 1)[0]; !strings.Contains(strings.Join(c.Notes, " "), "live key") {
			t.Fatal(c)
		}
	}
	r.do("postmark", "GET", "/templates", "", "X-Postmark-Server-Token", "POSTMARK_API_TEST", "X-Agnt-Crawl-Run", "nonce")
	if r.set.Calls("postmark", false, 1)[0].CrawlNonce != "nonce" {
		t.Fatal("missing nonce")
	}
	if len(hits) != 5 {
		t.Fatal(hits)
	}
}

func crawlRig(t *testing.T, name string) *rig {
	s, err := Open(Options{NoListen: true, Advanced: func() bool { return true }, Services: []ServiceConfig{{Name: name}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return &rig{t: t, set: s}
}

func TestCrawlLiveKeyRoutes(t *testing.T) {
	r := crawlRig(t, "stripe")
	var hits int
	r.set.OnLiveKey(func(service, prefix string) {
		if service != "stripe" || prefix != "live_" {
			t.Error(service, prefix)
		}
		hits++
	})
	fill := strings.Repeat("x", 24)
	for i, c := range [][2]string{{"/stripe.js?key=live_secret" + fill + "", ""}, {"/v1/customers?token=live%5Fsecret" + fill + "", ""}, {"/v1/customers", "token=live_secret" + fill + ""}} {
		out := r.do("stripe", "GET", c[0], c[1])
		if out.Code != 401 || hits != i+1 {
			t.Errorf("case %d status %d hits %d", i, out.Code, hits)
		}
	}
	for _, c := range r.set.Calls("", false, 10) {
		full, _ := r.set.CallByID(c.ID)
		if strings.Contains(string(jsonBytes(full)), "secret") {
			t.Error(full)
		}
	}
}

func TestLiveKeyRequestShapes(t *testing.T) {
	for name, prefix := range map[string]string{"mollie": "live_", "paddle": "pdl_live_apikey_"} {
		value := prefix + strings.Repeat("x", 20)
		if got := redact(value); got != prefix+"…" {
			t.Errorf("%s redaction retained credential material", name)
		}
		re := LiveKeyPattern(name)
		if !re.MatchString(value) || !re.MatchString("x "+value) || re.MatchString("x"+value) {
			t.Fatal(name)
		}
		for _, body := range []string{"bad% " + value, `{"key":"` + strings.ReplaceAll(value, "_", `\u005F`) + `"}`, "?k=" + value} {
			if got := liveKey(nil, "", []byte(body)); got != prefix {
				t.Errorf("%s got %q", name, got)
			}
		}
		if liveKey(nil, "x"+value, nil) != "" {
			t.Fatal("missing word boundary")
		}
	}
	if liveKey(nil, "live_mode", nil) != "" {
		t.Fatal("matched mode")
	}
}

func TestServedScriptChecksBodyBeforeDispatch(t *testing.T) {
	r := crawlRig(t, "stripe")
	get := func(body string) reply { return r.do("stripe", "GET", "/stripe.js", body) }
	if out := get(""); out.Code != 200 || out.Raw != stripeWebJS || len(r.set.Calls("stripe", false, 0)) != 0 {
		t.Fatal("script missing or logged as API call")
	}
	key := strings.Join([]string{"sk", "live", strings.Repeat("hidden", 4)}, "_")
	if out := get("key=" + key); out.Code != 401 || strings.Contains(out.Raw, "hidden") {
		t.Fatal("live key not refused safely")
	}
	if out := get(strings.Repeat("a", maxBody+1)); out.Code != 413 {
		t.Fatal(out.Code)
	}
	calls := r.set.Calls("stripe", false, 0)
	if len(calls) != 2 || calls[0].Status != 413 || calls[1].Status != 401 || strings.Contains(string(jsonBytes(calls)), "hidden") {
		t.Fatal("unexpected refusal log")
	}
}

func TestServedTrackedRedirectLiveKey(t *testing.T) {
	r := crawlRig(t, "postmark")
	path := trackPrefix + "message/1"
	const destination = "http://localhost/products"
	srv := r.set.Server("postmark")
	srv.mu.Lock()
	srv.prov.(*postmark).tracked = map[string]pmTracked{path: {link: destination}}
	srv.mu.Unlock()
	if out := r.do("postmark", "GET", path, ""); out.Code != 302 || out.Header.Get("Location") != destination || len(r.set.Calls("postmark", false, 0)) != 0 {
		t.Fatal("tracking redirect missing or logged as API call")
	}
	key := strings.Join([]string{"sk", "live", strings.Repeat("hidden", 4)}, "_")
	out := r.do("postmark", "GET", path, "", "Authorization", key)
	if out.Code != 401 || out.Header.Get("Location") != "" || len(r.set.Calls("postmark", false, 0)) != 1 {
		t.Fatal("expected logged live-key refusal before redirect")
	}
}

func TestLeasedMutations(t *testing.T) {
	s := openShop(t, false)
	for _, tc := range []struct {
		name string
		run  func(string) error
	}{
		{"event", func(o string) error { _, err := s.LeasedTrigger(o, "stripe", "webhooks_hold", nil); return err }},
		{"clock", func(o string) error {
			_, err := s.LeasedTrigger(o, "stripe", "advance_time", map[string]any{"by": "1h"})
			return err
		}},
		{"fault", func(o string) error {
			_, err := s.LeasedAddFault(o, "stripe", FaultSpec{Type: "http_error", Status: []int{503}})
			return err
		}},
		{"playbook", func(o string) error { _, err := s.LeasedStart(o, "webhook-never", "stripe", 3); return err }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, owner := range []string{"", "a"} {
				if err := tc.run(owner); err == nil {
					t.Fatal("accepted without lease", owner)
				}
			}
			release, err := s.Lease("a", time.Minute)
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			if err := tc.run("b"); err == nil || !strings.Contains(err.Error(), "crawl owns") {
				t.Fatal("other owner", err)
			}
			if err := s.LeasedReset("a", 3); err != nil {
				t.Fatal(err)
			}
			if err := tc.run("a"); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestRenewLease(t *testing.T) {
	s := crawlRig(t, "stripe").set
	release, err := s.Lease("a", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	before := s.lease.until
	if s.RenewLease("b", time.Hour) == nil || s.RenewLease("a", 0) == nil || s.lease.until != before {
		t.Fatal("invalid renewal")
	}
	if err := s.RenewLease("a", time.Hour); err != nil || !s.lease.until.After(before.Add(58*time.Minute)) {
		t.Fatal("extension", err)
	}
	s.lease.until = time.Now().Add(-time.Minute)
	if s.RenewLease("a", time.Hour) == nil {
		t.Fatal("revived expired lease")
	}
	release()
	if s.lease != nil || s.RenewLease("a", time.Hour) == nil {
		t.Fatal("renewed after release")
	}
}

func TestTestValues(t *testing.T) {
	values := TestValues()
	if values["postmark"]["token"] != "POSTMARK_API_TEST" {
		t.Fatal("postmark token")
	}
	stripe := values["stripe"]
	for name, id := range map[string]string{"card_visa": "pm_card_visa", "card_declined": "pm_card_visa_chargeDeclined", "card_insufficient_funds": "pm_card_visa_chargeDeclinedInsufficientFunds", "card_3ds": "pm_card_authenticationRequired", "card_3ds_declined": "pm_card_threeDSecureRequiredChargeDeclined"} {
		if cardByPM[id] == nil || stripe[name] != cardByPM[id].number {
			t.Errorf("%s must match %s", name, id)
		}
	}
	for id := range cardByPM {
		if strings.HasPrefix(id, "pm_card_") && stripe[id] != id {
			t.Error(id)
		}
	}
}

func TestLeasedPlaybookLifecycle(t *testing.T) {
	s := openShop(t, false)
	if !s.KnownOperation("stripe", "playbook", "webhook-never") {
		t.Fatal("expected declared Stripe playbook")
	}
	release, err := s.Lease("crawl", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, err := s.LeasedStart("crawl", "webhook-never", "stripe", 42); err != nil {
		t.Fatal(err)
	}
	s.StopLeasedPlaybook("crawl")
	if s.State().Running != "" {
		t.Fatal("leased playbook still running at reset")
	}
	if err := s.LeasedReset("crawl", 42); err != nil {
		t.Fatal(err)
	}
}
