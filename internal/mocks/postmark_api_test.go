package mocks

import (
	"fmt"
	"testing"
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
	for _, path := range []string{"/messages/outbound", "/messages/outbound?count=0&offset=0", "/messages/outbound?count=501&offset=0", "/bounces?count=10"} {
		pmCode(t, r.postmark("GET", path, ""), 422, 1100)
	}
	for _, path := range []string{"/messages/outbound?count=10&offset=0&color=x", "/bounces?count=10&offset=0&messagestream=outbound"} {
		if p := r.postmark("GET", path, ""); p.Code != 501 {
			t.Errorf("%s: %d %s, want 501", path, p.Code, p.Raw)
		}
	}
	pmCode(t, r.postmark("GET", "/messages/outbound?count=10&offset=0&fromdate=yesterday", ""), 422, 0)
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
	pmCode(t, r.postmark("GET", "/bounces/999999999999", ""), 422, 407)
	pmCode(t, r.postmark("PUT", "/bounces/abc/activate", ""), 422, 407)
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
		"metadata_tenant=t1&metadata_order=o-2":        1,
		"metadata_tenant=t1&recipient=ada@example.com": 2,
		"metadata_missing=x":                           0,
		"subject=order":                                3,
		"subject=Order%201":                            1,
		"messagestream=broadcast":                      1,
		"messagestream=outbound":                       3,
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
