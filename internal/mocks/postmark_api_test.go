package mocks

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"
)

func pmList(t *testing.T, p reply, key string) []any {
	t.Helper()
	if p.Code != 200 {
		t.Fatalf("status %d: %s", p.Code, p.Raw)
	}
	l, _ := p.JSON[key].([]any)
	return l
}

// An app that lost a response looks the send up before sending again, so the
// Messages API reports what the mock captured, newest first, with filters.
func TestPostmarkOutboundSearchAndDetails(t *testing.T) {
	r := newRig(t, "postmark")
	first := r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"ada@example.com","Cc":"cc@example.com","Subject":"one","TextBody":"t1","Tag":"invite"}`), 200)
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"bob@example.com","Subject":"two","HtmlBody":"<p>h2</p>","Tag":"invoice"}`), 200)

	all := r.postmark("GET", "/messages/outbound?count=50&offset=0", "")
	msgs := pmList(t, all, "Messages")
	if all.JSON["TotalCount"] != float64(2) || len(msgs) != 2 || msgs[0].(map[string]any)["Subject"] != "two" {
		t.Fatalf("search: %s", all.Raw)
	}
	for q, want := range map[string]int{
		"recipient=ADA@example.com": 1, "recipient=cc@example.com": 1, "recipient=nobody@example.com": 0,
		"tag=invoice": 1, "fromemail=a@example.com": 2, "status=sent": 2, "status=queued": 0,
		"fromdate=2000-01-01&todate=2999-12-31": 2, "todate=2000-01-01": 0,
	} {
		got := r.postmark("GET", "/messages/outbound?Count=50&Offset=0&"+q, "")
		if n := len(pmList(t, got, "Messages")); n != want || got.JSON["TotalCount"] != float64(want) {
			t.Errorf("%s: %d messages (TotalCount %v), want %d", q, n, got.JSON["TotalCount"], want)
		}
	}
	page := r.postmark("GET", "/messages/outbound?count=1&offset=1", "")
	if l := pmList(t, page, "Messages"); len(l) != 1 || l[0].(map[string]any)["Subject"] != "one" || page.JSON["TotalCount"] != float64(2) {
		t.Fatalf("paging: %s", page.Raw)
	}

	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%s/details", first["MessageID"]), ""), 200)
	if d["TextBody"] != "t1" || d["Status"] != "Sent" || len(d["Recipients"].([]any)) != 2 {
		t.Fatalf("details: %v", d)
	}
	if ev := d["MessageEvents"].([]any); len(ev) != 2 || ev[0].(map[string]any)["Type"] != "Delivered" {
		t.Fatalf("events: %v", d["MessageEvents"])
	}
	pmCode(t, r.postmark("GET", "/messages/outbound/no-such-id/details", ""), 422, 701)
}

// count and offset are required, and a filter the mock does not apply is
// refused instead of being ignored.
func TestPostmarkSearchRefusals(t *testing.T) {
	r := newRig(t, "postmark")
	// Postmark's codes: 700 for a message query, 1000 for a bounce query.
	for _, path := range []string{"/messages/outbound", "/messages/outbound?count=0&offset=0", "/messages/outbound?count=501&offset=0",
		"/messages/outbound?count=500&offset=9600", "/messages/outbound?count=10&offset=0&fromdate=yesterday",
		"/messages/outbound?count=10&offset=0&status=bounced", "/messages/outbound?count=10&offset=0&metadata_a=1&metadata_b=2"} {
		pmCode(t, r.postmark("GET", path, ""), 422, 700)
	}
	for _, path := range []string{"/bounces?count=10", "/bounces?count=10&offset=0&inactive=maybe", "/bounces?count=10&offset=0&type=Bogus"} {
		pmCode(t, r.postmark("GET", path, ""), 422, 1000)
	}
	for _, path := range []string{"/messages/outbound?count=10&offset=0&color=x", "/bounces?count=10&offset=0&color=x"} {
		if p := r.postmark("GET", path, ""); p.Code != 501 {
			t.Errorf("%s: %d %s, want 501", path, p.Code, p.Raw)
		}
	}
	// Documented filters and values are accepted.
	for _, path := range []string{"/messages/outbound?count=10&offset=0&status=processed", "/bounces?count=10&offset=0&messagestream=outbound&type=SoftBounce"} {
		r.must(r.postmark("GET", path, ""), 200)
	}
}

// A hard bounce is listed by the Bounce API; activating it lets sends to the
// address through again, which is what a bounce-handling app does.
func TestPostmarkBouncesAndActivation(t *testing.T) {
	r := newRig(t, "postmark")
	pm := r.set.Server("postmark").prov.(*postmark)
	pm.bounces = []string{"dead@example.com"}
	send := `{"From":"a@example.com","To":"dead@example.com","Subject":"s","TextBody":"t","Tag":"invite"}`
	sent := r.must(r.postmark("POST", "/email", send), 200)
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`), 200)
	pmCode(t, r.postmark("POST", "/email", send), 422, 406)

	stats := r.must(r.postmark("GET", "/deliverystats", ""), 200)
	if stats["InactiveMails"] != float64(1) || len(stats["Bounces"].([]any)) != 2 {
		t.Fatalf("deliverystats: %v", stats)
	}
	all := r.postmark("GET", "/bounces?count=10&offset=0", "")
	if l := pmList(t, all, "Bounces"); len(l) != 2 {
		t.Fatalf("bounces: %s", all.Raw)
	}
	for q, want := range map[string]int{"inactive=true": 1, "inactive=false": 1, "emailFilter=dead@example.com": 1, "type=HardBounce": 2, "type=SoftBounce": 0, "tag=invite": 1, fmt.Sprintf("messageID=%s", sent["MessageID"]): 1} {
		if n := len(pmList(t, r.postmark("GET", "/bounces?count=10&offset=0&"+q, ""), "Bounces")); n != want {
			t.Errorf("%s: %d bounces, want %d", q, n, want)
		}
	}
	dead := pmList(t, r.postmark("GET", "/bounces?count=10&offset=0&inactive=true", ""), "Bounces")[0].(map[string]any)
	id := fmt.Sprint(int64(dead["ID"].(float64)))
	if got := r.must(r.postmark("GET", "/bounces/"+id, ""), 200); got["Email"] != "dead@example.com" || got["MessageID"] != sent["MessageID"] {
		t.Fatalf("bounce: %v", got)
	}
	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%s/details", sent["MessageID"]), ""), 200)
	if ev := d["MessageEvents"].([]any)[0].(map[string]any); ev["Type"] != "Bounced" || ev["Details"].(map[string]any)["BounceID"] != id {
		t.Fatalf("message events: %v", d["MessageEvents"])
	}

	pm.bounces = nil // the address works again once it is reactivated
	act := r.must(r.postmark("PUT", "/bounces/"+id+"/activate", ""), 200)
	if act["Message"] != "OK" || act["Bounce"].(map[string]any)["Inactive"] != false {
		t.Fatalf("activate: %v", act)
	}
	pmCode(t, r.postmark("POST", "/email", send), 200, 0)
	if s := r.must(r.postmark("GET", "/deliverystats", ""), 200); s["InactiveMails"] != float64(0) {
		t.Fatalf("after activation: %v", s)
	}
	pmCode(t, r.postmark("GET", "/bounces/999999999999", ""), 422, 1001)
	pmCode(t, r.postmark("PUT", "/bounces/abc/activate", ""), 422, 1001)
}

// metadata_<key> search finds a send by what the app tagged it with: an app
// asks it whether a message already went out before it sends again, so a lost
// answer does not mail twice. subject and messagestream narrow it too.
func TestPostmarkOutboundMetadataSearch(t *testing.T) {
	r := newFreeRig(t, "postmark")
	for i, to := range []string{"ada@example.com", "bob@example.com", "ada@example.com"} {
		r.must(r.postmark("POST", "/email", fmt.Sprintf(`{"From":"a@example.com","To":"%s","Subject":"Order %d","TextBody":"t","MessageStream":"outbound","Metadata":{"order":"o-%d","tenant":"t1"}}`, to, i, i)), 200)
	}
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"cy@example.com","Subject":"News","TextBody":"t","MessageStream":"broadcast","Metadata":{"order":"o-9"}}`), 200)
	for q, want := range map[string]int{
		"metadata_order=o-1":                           1,
		"Metadata_order=o-1":                           1,
		"metadata_order=o-404":                         0,
		"metadata_tenant=t1":                           3,
		"metadata_tenant=t1&recipient=ada@example.com": 2,
		"metadata_missing=x":                           0,
		"subject=order":                                3,
		"subject=Order%201":                            1,
		"messagestream=broadcast":                      1,
		"messagestream=outbound":                       3,
		"":                                             3, // the outbound stream unless one is named
	} {
		got := r.postmark("GET", "/messages/outbound?count=50&offset=0&"+q, "")
		if n := len(pmList(t, got, "Messages")); n != want || got.JSON["TotalCount"] != float64(want) {
			t.Errorf("%s: %d messages (TotalCount %v), want %d", q, n, got.JSON["TotalCount"], want)
		}
	}
	hit := pmList(t, r.postmark("GET", "/messages/outbound?count=50&offset=0&metadata_order=o-1", ""), "Messages")[0].(map[string]any)
	if hit["Subject"] != "Order 1" || hit["Metadata"].(map[string]any)["tenant"] != "t1" {
		t.Errorf("found: %v", hit)
	}
}

// An address at the inactive domain hard-bounces and becomes inactive, so an
// app's 406 path and an operator's reactivate-and-send-again step can be
// tested without a playbook. It is a simulated bounce, so Pro.
func TestPostmarkInactiveDomain(t *testing.T) {
	r := newRig(t, "postmark")
	send := `{"From":"a@example.com","To":"Rae <rae@` + pmInactiveDomain + `>","Subject":"s","TextBody":"t"}`
	r.must(r.postmark("POST", "/email", send), 200)
	pmCode(t, r.postmark("POST", "/email", send), 422, 406)
	pmCode(t, r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"rae@`+pmInactiveDomain+`","TemplateAlias":"w","TemplateModel":{}}`), 422, 406)

	dead := pmList(t, r.postmark("GET", "/bounces?count=10&offset=0&inactive=true", ""), "Bounces")
	if len(dead) != 1 {
		t.Fatalf("inactive bounces: %v", dead)
	}
	b := dead[0].(map[string]any)
	if b["Email"] != "rae@"+pmInactiveDomain || b["CanActivate"] != true {
		t.Errorf("bounce: %v", b)
	}
	act := r.must(r.postmark("PUT", fmt.Sprintf("/bounces/%d/activate", int64(b["ID"].(float64))), ""), 200)
	if act["Bounce"].(map[string]any)["Inactive"] != false {
		t.Errorf("activate: %v", act)
	}
	r.must(r.postmark("POST", "/email", send), 200) // "send again" is accepted, and bounces again
	pmCode(t, r.postmark("POST", "/email", send), 422, 406)

	free := newFreeRig(t, "postmark")
	free.proRefused(free.postmark("POST", "/email", send), "postmark inactive domain")
	free.proRefused(free.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"rae@`+pmInactiveDomain+`","TemplateAlias":"w","TemplateModel":{}}`), "postmark inactive domain template")
}

// bounceHook waits for the Bounce webhook of one message.
func (r *rig) bounceHook(messageID any) map[string]any {
	r.t.Helper()
	for range 20 {
		_, b := r.hook()
		var e map[string]any
		if err := json.Unmarshal(b, &e); err != nil {
			r.t.Fatalf("webhook body: %v: %s", err, b)
		}
		if e["RecordType"] == "Bounce" && e["MessageID"] == messageID {
			return e
		}
	}
	r.t.Fatal("no Bounce webhook")
	return nil
}

// The Bounce webhook and the Bounce API agree on whether the address was
// deactivated: Postmark's test address bounces but stays active, the inactive
// domain deactivates.
func TestPostmarkBounceWebhookMatchesTheAPI(t *testing.T) {
	r := newRig(t, "postmark")
	for _, c := range []struct {
		to       string
		inactive bool
		next     int
	}{{"hardbounce@bounce-testing.postmarkapp.com", false, 200}, {"rae@" + pmInactiveDomain, true, 422}} {
		sent := r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"`+c.to+`","Subject":"s","TextBody":"t"}`), 200)
		hook := r.bounceHook(sent["MessageID"])
		api := r.must(r.postmark("GET", fmt.Sprintf("/bounces/%d", int64(hook["ID"].(float64))), ""), 200)
		for _, k := range []string{"Inactive", "CanActivate"} {
			if hook[k] != c.inactive || api[k] != c.inactive {
				t.Errorf("%s: %s is %v in the webhook and %v in the API, want %v", c.to, k, hook[k], api[k], c.inactive)
			}
		}
		if p := r.postmark("POST", "/email", `{"From":"a@example.com","To":"`+c.to+`","Subject":"s","TextBody":"t"}`); p.Code != c.next {
			t.Errorf("%s: next send %d, want %d", c.to, p.Code, c.next)
		}
	}
}

// A batch body that is not a JSON array is refused, not answered 200 with
// nothing sent.
func TestPostmarkBatchNeedsAnArray(t *testing.T) {
	r := newFreeRig(t, "postmark")
	for _, body := range []string{`{"Messages":[` + pmSend + `]}`, ""} {
		pmCode(t, r.postmark("POST", "/email/batch", body), 422, 402)
	}
	if l := r.postmark("POST", "/email/batch", "[]"); l.Code != 200 {
		t.Errorf("empty batch: %d %s", l.Code, l.Raw)
	}
}

// Reset forgets the Messages and Bounce logs and the inactive addresses.
func TestPostmarkResetForgetsTheLogs(t *testing.T) {
	r := newRig(t, "postmark")
	r.must(r.postmark("POST", "/email", pmSend), 200)
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"rae@`+pmInactiveDomain+`","Subject":"s","TextBody":"t"}`), 200)
	r.set.Reset(0)
	if n := sentCount(r); n != 0 {
		t.Errorf("%v messages after reset", n)
	}
	if s := r.must(r.postmark("GET", "/deliverystats", ""), 200); s["InactiveMails"] != float64(0) {
		t.Errorf("deliverystats after reset: %v", s)
	}
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"rae@`+pmInactiveDomain+`","Subject":"s","TextBody":"t"}`), 200)
}

// When the bounce log is full, the last bounce of an address that is still
// inactive is kept: its ID is the only way to reactivate the address.
func TestPostmarkBounceEvictionKeepsTheWayBack(t *testing.T) {
	old := maxMessages
	maxMessages = 3
	t.Cleanup(func() { maxMessages = old })
	r := newRig(t, "postmark")
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"rae@`+pmInactiveDomain+`","Subject":"s","TextBody":"t"}`), 200)
	for range 5 {
		r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`), 200)
	}
	dead := pmList(t, r.postmark("GET", "/bounces?count=10&offset=0&inactive=true", ""), "Bounces")
	if len(dead) != 1 {
		t.Fatalf("the inactive address's bounce was evicted: %v", dead)
	}
	r.must(r.postmark("PUT", fmt.Sprintf("/bounces/%d/activate", int64(dead[0].(map[string]any)["ID"].(float64))), ""), 200)
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"rae@`+pmInactiveDomain+`","Subject":"s","TextBody":"t"}`), 200)
}

// Times are in Postmark's zone, US Eastern, both in answers and in date
// filters, so a ReceivedAt read back can be searched for.
func TestPostmarkDatesAreEastern(t *testing.T) {
	r := newFreeRig(t, "postmark")
	r.must(r.postmark("POST", "/email", pmSend), 200)
	m := pmList(t, r.postmark("GET", "/messages/outbound?count=10&offset=0", ""), "Messages")[0].(map[string]any)
	at, err := time.Parse("2006-01-02T15:04:05.0000000Z07:00", m["ReceivedAt"].(string))
	if err != nil {
		t.Fatal(err)
	}
	if _, off := at.Zone(); off != -5*3600 && off != -4*3600 {
		t.Fatalf("ReceivedAt %s is not in US Eastern", m["ReceivedAt"])
	}
	wall := at.Format("2006-01-02T15:04:05")
	from := at.Add(-time.Second).Format("2006-01-02T15:04:05")
	to := at.Add(time.Second).Format("2006-01-02T15:04:05")
	if n := len(pmList(t, r.postmark("GET", "/messages/outbound?count=10&offset=0&fromdate="+from+"&todate="+to, ""), "Messages")); n != 1 {
		t.Errorf("searching %s ±1s (Eastern, no offset) found %d", wall, n)
	}
}

// A body over the mock's limit is Postmark's 413, not a JSON error.
func TestPostmarkTooLargeIs413(t *testing.T) {
	r := newFreeRig(t, "postmark")
	if p := r.postmark("POST", "/email", `{"TextBody":"`+strings.Repeat("a", maxBody)+`"}`); p.Code != 413 {
		t.Errorf("an oversized body: %d", p.Code)
	}
}

// A bounce whose CanActivate is false is refused with Postmark's 1003, as is a
// second activation; recovery code that skips the check is caught.
func TestPostmarkActivateNeedsCanActivate(t *testing.T) {
	r := newRig(t, "postmark")
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`), 200)
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"rae@`+pmInactiveDomain+`","Subject":"s","TextBody":"t"}`), 200)
	for _, b := range pmList(t, r.postmark("GET", "/bounces?count=10&offset=0", ""), "Bounces") {
		bounce := b.(map[string]any)
		path := fmt.Sprintf("/bounces/%d/activate", int64(bounce["ID"].(float64)))
		if bounce["CanActivate"] == true {
			r.must(r.postmark("PUT", path, ""), 200)
		}
		pmCode(t, r.postmark("PUT", path, ""), 422, 1003)
	}
}

// Postmark's send checks: at most 50 recipients in all, and every Cc and Bcc
// address must parse.
func TestPostmarkRecipientChecks(t *testing.T) {
	r := newFreeRig(t, "postmark")
	many := strings.TrimSuffix(strings.Repeat("x@example.com,", 51), ",")
	pmCode(t, r.postmark("POST", "/email", `{"From":"a@example.com","To":"`+many+`","Subject":"s","TextBody":"t"}`), 422, 300)
	pmCode(t, r.postmark("POST", "/email", `{"From":"a@example.com","To":"b@example.com","Cc":"not an address","Subject":"s","TextBody":"t"}`), 422, 300)
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"`+strings.TrimSuffix(strings.Repeat("x@example.com,", 50), ",")+`","Subject":"s","TextBody":"t"}`), 200)
}

// An offset near the integer limit is refused, not a panic in the slice.
func TestPostmarkHugeOffset(t *testing.T) {
	r := newFreeRig(t, "postmark")
	pmCode(t, r.postmark("GET", "/messages/outbound?count=1&offset=9223372036854775807", ""), 422, 700)
	pmCode(t, r.postmark("GET", "/bounces?count=1&offset=9223372036854775807", ""), 422, 1000)
}

// A search refused for a filter the mock does not apply is listed with the
// unsupported calls, where an assistant looks for what the mock could not do.
func TestPostmarkRefusedFilterIsLoggedUnsupported(t *testing.T) {
	r := newFreeRig(t, "postmark")
	if p := r.postmark("GET", "/messages/outbound?count=10&offset=0&color=x", ""); p.Code != 501 {
		t.Fatalf("%d %s", p.Code, p.Raw)
	}
	if c := r.set.Calls("postmark", true, 10); len(c) != 1 {
		t.Fatalf("unsupported calls: %+v", c)
	}
}

// Webhooks and message events name the bare address, as Postmark does, and
// the Messages API keeps each address's display name, also in a list.
func TestPostmarkAddressesAndNames(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"Rae <rae@example.com>","Cc":"Bo <bo@example.com>, cy@example.com","Subject":"s","TextBody":"t"}`), 200)
	for range 3 {
		_, b := r.hook()
		var e map[string]any
		json.Unmarshal(b, &e)
		if rc := str(e["Recipient"]); strings.Contains(rc, "<") {
			t.Errorf("webhook Recipient %q is not a bare address", rc)
		}
	}
	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%s/details", sent["MessageID"]), ""), 200)
	to := d["To"].([]any)[0].(map[string]any)
	cc := d["Cc"].([]any)
	if to["Name"] != "Rae" || to["Email"] != "rae@example.com" || len(cc) != 2 || cc[0].(map[string]any)["Name"] != "Bo" || cc[1].(map[string]any)["Name"] != nil {
		t.Errorf("To %v Cc %v", to, cc)
	}
	for _, ev := range d["MessageEvents"].([]any) {
		if rc := str(ev.(map[string]any)["Recipient"]); strings.Contains(rc, "<") {
			t.Errorf("event Recipient %q is not a bare address", rc)
		}
	}
}

// Postmark needs a To address and a JSON body.
func TestPostmarkNeedsToAndJSON(t *testing.T) {
	r := newFreeRig(t, "postmark")
	pmCode(t, r.postmark("POST", "/email", `{"From":"a@example.com","Cc":"b@example.com","Subject":"s","TextBody":"t"}`), 422, 300)
	if p := r.postmark("POST", "/email", "From=a@example.com&To=b@example.com&TextBody=t"); p.Code != 415 {
		t.Errorf("a form body: %d %s", p.Code, p.Raw)
	}
}

// A filter given twice, or metadata_ with no key, is refused rather than
// guessed; documented values are read as Postmark reads them.
func TestPostmarkQueryEdges(t *testing.T) {
	r := newFreeRig(t, "postmark")
	for _, path := range []string{"/messages/outbound?count=10&offset=0&tag=a&Tag=b", "/messages/outbound?count=10&offset=0&tag=a&tag=b", "/messages/outbound?count=10&offset=0&metadata_=x"} {
		if p := r.postmark("GET", path, ""); p.Code != 501 {
			t.Errorf("%s: %d %s", path, p.Code, p.Raw)
		}
	}
	for _, path := range []string{"/bounces?count=10&offset=0&inactive=True", "/bounces?count=10&offset=0&type=ChallengeVerification"} {
		r.must(r.postmark("GET", path, ""), 200)
	}
}

// A date-only todate runs to the next midnight, also on a clock-change day.
func TestPostmarkToDateOnAClockChangeDay(t *testing.T) {
	_, to, bad := pmDates(map[string]string{"todate": "2026-11-01"}, 700)
	if bad != nil {
		t.Fatal(bad)
	}
	want := time.Date(2026, 11, 2, 0, 0, 0, 0, pmZone()).Add(-time.Nanosecond)
	if !to.Equal(want) {
		t.Errorf("todate 2026-11-01 ends %s, want %s", to, want)
	}
}

// The inactive limit counts the addresses a send would make inactive, so one
// 50-recipient send cannot push an inactive address's only bounce out of the
// log; an already-inactive recipient is still 406, not the limit.
func TestPostmarkInactiveLimit(t *testing.T) {
	old := maxMessages
	maxMessages = 3
	t.Cleanup(func() { maxMessages = old })
	r := newRig(t, "postmark")
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"r0@`+pmInactiveDomain+`","Subject":"s","TextBody":"t"}`), 200)
	three := `{"From":"a@example.com","To":"r1@` + pmInactiveDomain + `, r2@` + pmInactiveDomain + `, r3@` + pmInactiveDomain + `","Subject":"s","TextBody":"t"}`
	pmCode(t, r.postmark("POST", "/email", three), 422, 300)
	pmCode(t, r.postmark("POST", "/email", `{"From":"a@example.com","To":"r0@`+pmInactiveDomain+`","Subject":"s","TextBody":"t"}`), 422, 406)
	r.must(r.postmark("POST", "/email", pmSend), 200) // active recipients still work
	if n := len(pmList(t, r.postmark("GET", "/bounces?count=10&offset=0&inactive=true", ""), "Bounces")); n != 1 {
		t.Fatalf("%d inactive bounces, want the one", n)
	}
}

// A ReceivedAt read back, seven fractional digits and all, works as an exact
// fromdate and todate for its own message.
func TestPostmarkExactReceivedAtFindsItsMessage(t *testing.T) {
	r := newFreeRig(t, "postmark")
	r.must(r.postmark("POST", "/email", pmSend), 200)
	at := pmList(t, r.postmark("GET", "/messages/outbound?count=10&offset=0", ""), "Messages")[0].(map[string]any)["ReceivedAt"].(string)
	q := "/messages/outbound?count=10&offset=0&fromdate=" + url.QueryEscape(at) + "&todate=" + url.QueryEscape(at)
	if n := len(pmList(t, r.postmark("GET", q, ""), "Messages")); n != 1 {
		t.Fatalf("fromdate=todate=%s found %d", at, n)
	}
}

// Metadata is shown redacted, and still searched as sent.
func TestPostmarkMetadataRedactedButSearchable(t *testing.T) {
	r := newFreeRig(t, "postmark")
	secret := "sk_test_" + strings.Repeat("a1", 16)
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"b@example.com","Subject":"s","TextBody":"t","Metadata":{"order":"o-1","key":"`+secret+`"}}`), 200)
	got := r.postmark("GET", "/messages/outbound?count=10&offset=0&metadata_key="+secret, "")
	l := pmList(t, got, "Messages")
	if len(l) != 1 {
		t.Fatalf("search by the sent value found %d", len(l))
	}
	if strings.Contains(got.Raw, secret) {
		t.Errorf("the secret metadata value is shown: %s", got.Raw)
	}
}

// The Email API's documented field shapes are checked, not passed through.
func TestPostmarkFieldShapes(t *testing.T) {
	r := newFreeRig(t, "postmark")
	base := `"From":"a@example.com","To":"b@example.com","Subject":"s","TextBody":"t"`
	for _, extra := range []string{
		`"TrackLinks":"Always"`,
		`"Metadata":"o-1"`,
		`"Metadata":{"n":1}`,
		`"Attachments":[{"Name":"a.txt"}]`,
		`"Attachments":[{"Name":"a.txt","Content":"not base64!","ContentType":"text/plain"}]`,
	} {
		pmCode(t, r.postmark("POST", "/email", "{"+base+","+extra+"}"), 422, 300)
	}
	sent := r.must(r.postmark("POST", "/email", "{"+base+`,"TrackLinks":"HtmlOnly","Attachments":[{"Name":"a.txt","Content":"aGk=","ContentType":"text/plain"}]}`), 200)
	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%s/details", sent["MessageID"]), ""), 200)
	if a := d["Attachments"].([]any); len(a) != 1 || a[0] != "a.txt" {
		t.Errorf("attachments: %v", d["Attachments"])
	}
}

// A malformed query string is refused: URL.Query would drop the bad pair and
// widen the search.
func TestPostmarkMalformedQueryIsRefused(t *testing.T) {
	r := newFreeRig(t, "postmark")
	if p := r.postmark("GET", "/messages/outbound?count=10&offset=0&tag=%zz", ""); p.Code != 501 {
		t.Fatalf("%d %s", p.Code, p.Raw)
	}
}

// Searches match what was sent, not the cut copy the API shows.
func TestPostmarkSearchMatchesTheSentValue(t *testing.T) {
	r := newFreeRig(t, "postmark")
	long := strings.Repeat("s", 2100) + "needle"
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"b@example.com","Subject":"`+long+`","TextBody":"t"}`), 200)
	if n := len(pmList(t, r.postmark("GET", "/messages/outbound?count=10&offset=0&subject=needle", ""), "Messages")); n != 1 {
		t.Fatalf("a subject past the shown cut is not found: %d", n)
	}
}

// Each recipient's webhook has its own event id, so redeliver names one.
func TestPostmarkWebhookEventIDsPerRecipient(t *testing.T) {
	r := newFreeRig(t, "postmark")
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"b@example.com, c@example.com","Subject":"s","TextBody":"t"}`), 200)
	r.hook()
	r.hook()
	deadline := time.Now().Add(5 * time.Second)
	d := r.set.hooks.Deliveries("postmark", 10)
	for len(d) < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		d = r.set.hooks.Deliveries("postmark", 10)
	}
	if len(d) != 2 || d[0].EventID == d[1].EventID {
		t.Fatalf("deliveries: %+v", d)
	}
}
