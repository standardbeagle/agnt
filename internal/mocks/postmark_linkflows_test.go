package mocks

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

func (r *rig) pmBounceAfter(d time.Duration) {
	srv := r.set.Server("postmark")
	srv.mu.Lock()
	srv.prov.(*postmark).bounceAfter = d
	srv.mu.Unlock()
}

func pmEventTypes(t *testing.T, r *rig, id any) []string {
	t.Helper()
	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%v/details", id), ""), 200)
	var out []string
	for _, e := range asList(d["MessageEvents"]) {
		out = append(out, str(asMap(e)["Type"]))
	}
	return out
}

// R1: a bounce is reported after the send, not with it. Until then the
// message is Sent with no bounce, and the address still takes mail.
func TestPostmarkBounceArrivesLater(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newRig(t, "postmark")
		r.pmBounceAfter(400 * time.Millisecond)
		first := r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
		if b := pmList(t, r.postmark("GET", "/bounces?count=10&offset=0", ""), "Bounces"); len(b) != 0 {
			t.Fatalf("the bounce is reported with the send: %v", b)
		}
		if ev := pmEventTypes(t, r, first["MessageID"]); slices.Contains(ev, "Bounced") {
			t.Fatalf("the message shows a bounce before the wait: %v", ev)
		}
		second := r.pmSend("hardbounce@bounce-testing.postmarkapp.com") // accepted: not inactive yet
		if h := r.pmHook("Bounce"); h["MessageID"] != first["MessageID"] && h["MessageID"] != second["MessageID"] {
			t.Fatalf("the bounce is for one of the sends: %v", h)
		}
		wait.Until(t, "first Postmark bounce", func() bool {
			return slices.Contains(pmEventTypes(t, r, first["MessageID"]), "Bounced")
		})
		if ev := pmEventTypes(t, r, first["MessageID"]); !slices.Contains(ev, "Bounced") {
			t.Fatalf("after the wait the message shows its bounce: %v", ev)
		}
		if p := r.postmark("POST", "/email", `{"From":"shop@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`); p.Code != 422 || p.JSON["ErrorCode"] != float64(406) {
			t.Fatalf("after the bounce the address is inactive: %d %s", p.Code, p.Raw)
		}
	})
}

// A reset in the wait drops the pending bounce: it belongs to a run that is
// gone.
func TestPostmarkResetDropsAPendingBounce(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newRig(t, "postmark")
		r.pmBounceAfter(200 * time.Millisecond)
		r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
		r.set.Reset(0)
		time.Sleep(500 * time.Millisecond)
		if b := pmList(t, r.postmark("GET", "/bounces?count=10&offset=0", ""), "Bounces"); len(b) != 0 {
			t.Fatalf("a bounce from before the reset was recorded after it: %v", b)
		}
	})
}

// A delivered message can bounce later: the Delivery webhook, then the
// Bounce, for the same recipient, and the address goes inactive.
func TestPostmarkDeliveredThenBounced(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.pmSend("later@example.com")
	if h := r.pmHook("Delivery"); h["Recipient"] != "later@example.com" {
		t.Fatalf("delivery: %v", h)
	}
	if _, err := r.set.Trigger("postmark", "bounce", map[string]any{"message_id": sent["MessageID"], "type": "Nope"}); err == nil {
		t.Fatal("an unknown bounce type is refused")
	}
	if _, err := r.set.Trigger("postmark", "bounce", map[string]any{"message_id": sent["MessageID"], "recipient": "later@example.com"}); err != nil {
		t.Fatal(err)
	}
	if h := r.pmHook("Bounce"); h["Email"] != "later@example.com" || h["MessageID"] != sent["MessageID"] {
		t.Fatalf("bounce: %v", h)
	}
	if ev := pmEventTypes(t, r, sent["MessageID"]); !slices.Equal(ev, []string{"Delivered", "Bounced"}) {
		t.Fatalf("events: %v", ev)
	}
	if p := r.postmark("POST", "/email", `{"From":"shop@example.com","To":"later@example.com","Subject":"s","TextBody":"t"}`); p.JSON["ErrorCode"] != float64(406) {
		t.Fatalf("a hard bounce makes the address inactive: %s", p.Raw)
	}
}

// ClickLocation is the part the link was tracked in; a link only in a part
// TrackLinks leaves alone records no click.
func TestPostmarkClickLocation(t *testing.T) {
	r := newRig(t, "postmark")
	both := r.pmSend("a@example.com", `"TrackLinks":"HtmlAndText","HtmlBody":"<a href='https://example.org/h'>h</a>","TextBody":"see https://example.org/t"`)
	for link, want := range map[string]string{"https://example.org/h": "HTML", "https://example.org/t": "Text"} {
		c, err := r.set.Trigger("postmark", "click", map[string]any{"message_id": both["MessageID"], "link": link})
		if err != nil || asMap(c)["ClickLocation"] != want {
			t.Fatalf("%s: %v %v, want %s", link, c, err, want)
		}
	}
	htmlOnly := r.pmSend("b@example.com", `"TrackLinks":"HtmlOnly","HtmlBody":"<p>x</p>","TextBody":"see https://example.org/t"`)
	if _, err := r.set.Trigger("postmark", "click", map[string]any{"message_id": htmlOnly["MessageID"], "link": "https://example.org/t"}); err == nil || !strings.Contains(err.Error(), "untracked") {
		t.Fatalf("a link only in the untracked part: %v", err)
	}
}

// With TrackLinks on, the recipient's links go through the mock and
// redirect to the original; each visit is a click from its part. The
// opens and clicks API lists the documented fields.
func TestPostmarkTrackLinksRedirect(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("plain@example.com", `"HtmlBody":"<a href='https://example.org/p'>p</a>"`)
	if got := messageLinks(r.mail[len(r.mail)-1].HTML, ""); !slices.Equal(got, []string{"https://example.org/p"}) {
		t.Fatalf("TrackLinks None leaves links alone: %v", got)
	}
	sent := r.pmSend("t@example.com", `"TrackLinks":"HtmlAndText","HtmlBody":"<a href=\"https://example.org/a?x=1&amp;y=2\">a</a>","TextBody":"go https://example.org/b."`)
	m := r.mail[len(r.mail)-1]
	links := messageLinks(m.HTML, m.Text)
	base := r.set.Server("postmark").URL() + trackPrefix
	if len(links) != 2 || !strings.HasPrefix(links[0], base) || !strings.HasPrefix(links[1], base) {
		t.Fatalf("tracked links go through the mock: %v", links)
	}
	if !strings.HasSuffix(m.Text, ".") {
		t.Fatalf("punctuation after a link stays: %q", m.Text)
	}
	if target, ok := r.set.clickTarget(links[0]); !ok || target != "https://example.org/a?x=1&y=2" {
		t.Fatalf("clickTarget: %q %v", target, ok)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for i, want := range []string{"https://example.org/a?x=1&y=2", "https://example.org/b"} {
		resp, err := client.Get(links[i])
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusFound || resp.Header.Get("Location") != want {
			t.Fatalf("%s: %d %q, want 302 to %s", links[i], resp.StatusCode, resp.Header.Get("Location"), want)
		}
	}
	clicks := pmList(t, r.postmark("GET", fmt.Sprintf("/messages/outbound/clicks/%v?count=10&offset=0", sent["MessageID"]), ""), "Clicks")
	if len(clicks) != 2 {
		t.Fatalf("each visit is a click: %v", clicks)
	}
	var where []string
	for _, c := range clicks {
		cm := asMap(c)
		if _, ok := cm["Metadata"]; ok {
			t.Fatalf("the clicks API lists the documented fields, without the webhook's Metadata: %v", cm)
		}
		where = append(where, str(cm["ClickLocation"]))
	}
	slices.Sort(where)
	if !slices.Equal(where, []string{"HTML", "Text"}) {
		t.Fatalf("click locations: %v", where)
	}
	resp, err := http.Get(base + "nope/1")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 404 {
		t.Fatalf("an unknown tracking link: %d", resp.StatusCode)
	}
}

// The opens API lists the documented fields: no FirstOpen, ReadSeconds or
// Metadata, which only the webhook has.
func TestPostmarkOpensAPIView(t *testing.T) {
	r := newRig(t, "postmark")
	on := r.pmSend("o@example.com", `"TrackOpens":true,"HtmlBody":"<p>x</p>","Metadata":{"k":"v"}`)
	if _, err := r.set.Trigger("postmark", "open", map[string]any{"message_id": on["MessageID"]}); err != nil {
		t.Fatal(err)
	}
	o := asMap(pmList(t, r.postmark("GET", "/messages/outbound/opens?count=10&offset=0", ""), "Opens")[0])
	for _, k := range []string{"FirstOpen", "ReadSeconds", "Metadata"} {
		if _, ok := o[k]; ok {
			t.Fatalf("the opens API has %s: %v", k, o)
		}
	}
	for _, k := range []string{"RecordType", "Client", "OS", "Platform", "UserAgent", "Geo", "MessageID", "MessageStream", "ReceivedAt", "Tag", "Recipient"} {
		if _, ok := o[k]; !ok {
			t.Fatalf("the opens API lacks %s: %v", k, o)
		}
	}
}

// W1: the Delivery webhook has the documented example's shape, and its
// Metadata is redacted like every other webhook's.
func TestPostmarkDeliveryWebhookShape(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("d@example.com", `"Metadata":{"key":"sk_test_abcdefghijkl123"}`)
	h := r.pmHook("Delivery")
	pmSameShape(t, "Delivery webhook", h, pmFixture(t, "W1_Delivery").Payload)
	if m := asMap(h["Metadata"]); strings.Contains(str(m["key"]), "abcdefghijkl") {
		t.Fatalf("the Delivery webhook's Metadata is not redacted: %v", m)
	}
}

// R5/R6: an unsubscribe outlives a later hard bounce being reactivated: the
// reactivation lifts the bounce, and the address stays unsubscribed.
func TestPostmarkUnsubscribeSurvivesReactivation(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.pmSend("u@example.com")
	if _, err := r.set.Trigger("postmark", "unsubscribe", map[string]any{"message_id": sent["MessageID"]}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.set.Trigger("postmark", "bounce", map[string]any{"message_id": sent["MessageID"]}); err != nil {
		t.Fatal(err)
	}
	b := pmBounceByEmail(t, r, "u@example.com")
	r.must(r.postmark("PUT", fmt.Sprintf("/bounces/%v/activate", b["ID"]), ""), 200)
	if p := r.postmark("POST", "/email", `{"From":"shop@example.com","To":"u@example.com","Subject":"s","TextBody":"t"}`); p.JSON["ErrorCode"] != float64(406) {
		t.Fatalf("reactivating the bounce made an unsubscribed address mailable again: %s", p.Raw)
	}
	if got := r.must(r.postmark("GET", fmt.Sprintf("/bounces/%v", b["ID"]), ""), 200); got["Inactive"] != false {
		t.Fatalf("the reactivated bounce still says Inactive: %v", got["Inactive"])
	}
	srv := r.set.Server("postmark")
	srv.mu.Lock()
	s, _ := srv.prov.(*postmark).suppressedOn("outbound", "u@example.com")
	srv.mu.Unlock()
	if s.Reason != "ManualSuppression" {
		t.Fatalf("the unsubscribe underneath is back: %+v", s)
	}
}

// A click names a whole link the message had, even after its body was
// dropped from memory.
func TestPostmarkClickNeedsARealLinkAfterBodiesDrop(t *testing.T) {
	old := pmOutboundBytes
	pmOutboundBytes = 1
	t.Cleanup(func() { pmOutboundBytes = old })
	r := newRig(t, "postmark")
	first := r.pmSend("a@example.com", `"TrackLinks":"HtmlOnly","HtmlBody":"<a href='https://example.org/real'>x</a>"`)
	r.pmSend("b@example.com") // pushes the first message's body out
	if _, err := r.set.Trigger("postmark", "click", map[string]any{"message_id": first["MessageID"], "link": "https://example.org/never-sent"}); err == nil {
		t.Fatal("a click on a link the message never had was accepted after its body was dropped")
	}
	if _, err := r.set.Trigger("postmark", "click", map[string]any{"message_id": first["MessageID"], "link": "https://example.org/real"}); err != nil {
		t.Fatalf("the real link: %v", err)
	}
	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%v/details", first["MessageID"]), ""), 200)
	var summary string
	for _, e := range asList(d["MessageEvents"]) {
		if em := asMap(e); em["Type"] == "LinkClicked" {
			summary = str(asMap(em["Details"])["Summary"])
		}
	}
	if summary != "Tracked Link 'https://example.org/real' was clicked from the HTMLBody." {
		t.Fatalf("LinkClicked summary, worded as documented: %q", summary)
	}
}

// Section 3: wrong types are refused loudly; limits count characters.
func TestPostmarkRefusesWrongTypes(t *testing.T) {
	r := newRig(t, "postmark")
	for name, extra := range map[string]string{
		"TextBody a number":     `"TextBody":5`,
		"a header not an obj":   `"Headers":["X-A: 1"]`,
		"a header with no name": `"Headers":[{"Value":"1"}]`,
		"a header value number": `"Headers":[{"Name":"X-A","Value":1}]`,
		"MessageStream a list":  `"MessageStream":["outbound"]`,
	} {
		p := r.postmark("POST", "/email", `{"From":"shop@example.com","To":"w@example.com","Subject":"s","HtmlBody":"h",`+extra+`}`)
		if p.Code < 400 || p.Code >= 500 {
			t.Errorf("%s: %d %s, want a 4xx", name, p.Code, p.Raw)
		}
	}
	jp := strings.Repeat("日", 30) // 30 characters, 90 bytes: within 80 characters
	r.pmSend("j@example.com", `"Metadata":{"note":"`+jp+`"}`)
}
