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
		if !re.MatchString(value) || re.MatchString("x "+value) {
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
