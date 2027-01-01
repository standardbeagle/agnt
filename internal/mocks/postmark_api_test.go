package mocks

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// The Postmark mock against what Postmark did on a sandbox server
// (testdata/postmark/, docs/mocks/postmark-observed.md). Each test names the
// coverage row (docs/mocks/postmark-coverage.md) it proves.

type pmFix struct {
	Status   int            `json:"status"`
	Response any            `json:"response"`
	Payload  map[string]any `json:"payload"`
}

func pmFixture(t *testing.T, row string) pmFix {
	t.Helper()
	b, err := os.ReadFile("testdata/postmark/" + row + ".json")
	if err != nil {
		t.Fatal(err)
	}
	var f pmFix
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func (f pmFix) obj() map[string]any { return f.Response.(map[string]any) }

// pmSameShape fails unless got has the fixture's field names with the same
// JSON types (and no others), recursing into objects and the first element
// of lists.
func pmSameShape(t *testing.T, what string, got, want any) {
	t.Helper()
	kind := func(v any) string {
		switch v.(type) {
		case nil:
			return "null"
		case map[string]any:
			return "object"
		case []any:
			return "list"
		case float64:
			return "number"
		case string:
			return "string"
		case bool:
			return "bool"
		}
		return fmt.Sprintf("%T", v)
	}
	wm, wok := want.(map[string]any)
	gm, gok := got.(map[string]any)
	if wok && gok {
		var wk, gk []string
		for k := range wm {
			wk = append(wk, k)
		}
		for k := range gm {
			gk = append(gk, k)
		}
		sort.Strings(wk)
		sort.Strings(gk)
		if !slices.Equal(wk, gk) {
			t.Errorf("%s: fields %v, Postmark's are %v", what, gk, wk)
			return
		}
		for k := range wm {
			// A nullable field may be null on one side.
			if wm[k] == nil || gm[k] == nil {
				continue
			}
			if k == "Metadata" { // the app's own keys
				pmSameShape(t, what+"."+k, map[string]any{}, map[string]any{})
				continue
			}
			pmSameShape(t, what+"."+k, gm[k], wm[k])
		}
		return
	}
	wl, wok := want.([]any)
	gl, gok := got.([]any)
	if wok && gok {
		if len(wl) > 0 && len(gl) > 0 {
			pmSameShape(t, what+"[0]", gl[0], wl[0])
		}
		return
	}
	if kind(got) != kind(want) {
		t.Errorf("%s: %s, Postmark's is %s", what, kind(got), kind(want))
	}
}

// pmSame checks status, ErrorCode and Message against a fixture, with the
// fixture's addresses and ids replaced as given.
func pmSame(t *testing.T, row string, p reply, replace ...string) {
	t.Helper()
	f := pmFixture(t, row)
	want := f.obj()
	msg := str(want["Message"])
	for i := 0; i+1 < len(replace); i += 2 {
		msg = strings.ReplaceAll(msg, replace[i], replace[i+1])
	}
	if p.Code != f.Status || p.JSON["ErrorCode"] != want["ErrorCode"] || str(p.JSON["Message"]) != msg {
		t.Fatalf("%s: got %d %v %q\nPostmark: %d %v %q", row, p.Code, p.JSON["ErrorCode"], p.JSON["Message"], f.Status, want["ErrorCode"], msg)
	}
}

func pmList(t *testing.T, p reply, key string) []any {
	t.Helper()
	if p.Code != 200 {
		t.Fatalf("status %d: %s", p.Code, p.Raw)
	}
	l, _ := p.JSON[key].([]any)
	return l
}

func (r *rig) pmSend(to string, extra ...string) map[string]any {
	r.t.Helper()
	more := ""
	for _, e := range extra {
		more += "," + e
	}
	return r.must(r.postmark("POST", "/email", `{"From":"shop@example.com","To":"`+to+`","Subject":"s","TextBody":"t"`+more+`}`), 200)
}

// pmHooks collects the webhooks a rig is sent, by RecordType.
func (r *rig) pmHook(recordType string) map[string]any {
	r.t.Helper()
	for range 30 {
		_, b := r.hook()
		var e map[string]any
		if err := json.Unmarshal(b, &e); err != nil {
			r.t.Fatalf("webhook body: %v: %s", err, b)
		}
		if e["RecordType"] == recordType {
			return e
		}
	}
	r.t.Fatalf("no %s webhook", recordType)
	return nil
}

func pmBounceByEmail(t *testing.T, r *rig, email string) map[string]any {
	t.Helper()
	l := pmList(t, r.postmark("GET", "/bounces?count=50&offset=0&emailFilter="+email, ""), "Bounces")
	if len(l) == 0 {
		t.Fatalf("no bounce for %s", email)
	}
	return l[0].(map[string]any)
}

// R1: a hard bounce. The send succeeds, the bounce record matches Postmark's
// fields, the address goes inactive and is suppressed, the next send is 406.
func TestPostmarkR1HardBounce(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
	hook := r.pmHook("Bounce")
	b := pmBounceByEmail(t, r, "hardbounce@")
	want := pmFixture(t, "R1_bounce_hard").obj()["Bounces"].([]any)[0]
	pmSameShape(t, "bounce", b, want)
	if b["Type"] != "HardBounce" || b["Inactive"] != true || b["CanActivate"] != true || b["MessageID"] != sent["MessageID"] || b["RecordType"] != "Bounce" {
		t.Fatalf("bounce: %v", b)
	}
	pmSameShape(t, "Bounce webhook", hook, pmFixture(t, "W1_Bounce").Payload)
	pmSame(t, "R3_all_inactive", r.postmark("POST", "/email", `{"From":"shop@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`))
	dump := r.must(r.postmark("GET", "/message-streams/outbound/suppressions/dump", ""), 200)
	if s := asList(dump["Suppressions"]); len(s) != 1 || asMap(s[0])["SuppressionReason"] != "HardBounce" || asMap(s[0])["Origin"] != "Recipient" {
		t.Fatalf("suppressions: %v", dump)
	}
}

// R2: each bounce-testing address produces the bounce type Postmark's sandbox
// did, with its TypeCode, Name, Description and Inactive.
func TestPostmarkR2BounceTypesPerAddress(t *testing.T) {
	r := newRig(t, "postmark")
	for _, x := range pmFixture(t, "Q3_bounce_list").obj()["Bounces"].([]any) {
		want := x.(map[string]any)
		email := str(want["Email"])
		extra := []string{}
		if strings.HasPrefix(email, "test@") {
			extra = append(extra, `"Headers":[{"Name":"X-PM-Bounce-Type","Value":"SoftBounce"}]`)
		}
		r.pmSend(email, extra...)
		got := pmBounceByEmail(t, r, email)
		for _, k := range []string{"Type", "TypeCode", "Name", "Description", "Inactive", "CanActivate"} {
			if got[k] != want[k] {
				t.Errorf("%s: %s %v, Postmark %v", email, k, got[k], want[k])
			}
		}
	}
	// InboundError produced no bounce on sandbox.
	r.pmSend("inbounderror@bounce-testing.postmarkapp.com")
	if l := pmList(t, r.postmark("GET", "/bounces?count=50&offset=0&emailFilter=inbounderror", ""), "Bounces"); len(l) != 0 {
		t.Fatalf("inbounderror bounced: %v", l)
	}
}

// R3: some recipients inactive: 200 with Postmark's "will not deliver" text;
// all inactive: 406. Cc or Bcc alone is a valid send with no To in the reply.
func TestPostmarkR3SomeRecipientsInactive(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
	mixed := r.postmark("POST", "/email", `{"From":"shop@example.com","To":"alice@blackhole.postmarkapp.com,hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`)
	pmSame(t, "R3_some_inactive", mixed)
	if str(mixed.JSON["MessageID"]) == "" {
		t.Fatalf("a partly delivered send has a MessageID: %s", mixed.Raw)
	}
	if last := r.mail[len(r.mail)-1]; len(last.To) != 1 || last.To[0] != "alice@blackhole.postmarkapp.com" {
		t.Fatalf("delivered to %v, want only the active recipient", last.To)
	}
	cc := r.must(r.postmark("POST", "/email", `{"From":"shop@example.com","Cc":"bob@example.com","Subject":"s","TextBody":"t"}`), 200)
	if _, has := cc["To"]; has {
		t.Fatalf("a Cc-only reply has no To (observed): %v", cc)
	}
	pmSameShape(t, "Cc-only reply", cc, pmFixture(t, "R3_only_cc").obj())
}

// R4: a spam complaint (mocks event): SpamComplaint record and webhook as
// documented, the address deactivated for good (CanActivate false, the
// suppression cannot be deleted).
func TestPostmarkR4SpamComplaint(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.pmSend("ann@example.com", `"Tag":"welcome","Metadata":{"order":"7"}`)
	r.pmHook("Delivery")
	if _, err := r.set.Trigger("postmark", "spam_complaint", map[string]any{"message_id": sent["MessageID"]}); err != nil {
		t.Fatal(err)
	}
	hook := r.pmHook("SpamComplaint")
	pmSameShape(t, "SpamComplaint webhook", hook, pmFixture(t, "W1_SpamComplaint").Payload)
	if hook["Inactive"] != true || hook["CanActivate"] != false || hook["TypeCode"] != float64(100001) {
		t.Fatalf("complaint: %v", hook)
	}
	sc := r.pmHook("SubscriptionChange")
	pmSameShape(t, "SubscriptionChange webhook", sc, pmFixture(t, "W1_SubscriptionChange").Payload)
	if sc["SuppressionReason"] != "SpamComplaint" || sc["SuppressSending"] != true {
		t.Fatalf("subscription change: %v", sc)
	}
	pmCode(t, r.postmark("POST", "/email", `{"From":"shop@example.com","To":"ann@example.com","Subject":"s","TextBody":"t"}`), 422, 406)
	pmCode(t, r.postmark("PUT", fmt.Sprintf("/bounces/%v/activate", hook["ID"]), ""), 422, 1003)
	del := r.must(r.postmark("POST", "/message-streams/outbound/suppressions/delete", `{"Suppressions":[{"EmailAddress":"ann@example.com"}]}`), 200)
	if asMap(asList(del["Suppressions"])[0])["Status"] != "Failed" {
		t.Fatalf("a SpamComplaint suppression was deleted: %v", del)
	}
	free := newFreeRig(t, "postmark")
	if _, err := free.set.Trigger("postmark", "spam_complaint", map[string]any{"message_id": "x"}); err == nil || !strings.Contains(err.Error(), "agnt Pro") {
		t.Fatalf("the complaint event is Pro: %v", err)
	}
}

// R5: an unsubscribe suppresses the address on that stream only.
func TestPostmarkR5UnsubscribePerStream(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.pmSend("ann@example.com", `"MessageStream":"broadcast"`)
	r.pmHook("Delivery")
	if _, err := r.set.Trigger("postmark", "unsubscribe", map[string]any{"message_id": sent["MessageID"]}); err != nil {
		t.Fatal(err)
	}
	sc := r.pmHook("SubscriptionChange")
	if sc["MessageStream"] != "broadcast" || sc["SuppressionReason"] != "ManualSuppression" || sc["Origin"] != "Recipient" {
		t.Fatalf("subscription change: %v", sc)
	}
	pmCode(t, r.postmark("POST", "/email", `{"From":"shop@example.com","To":"ann@example.com","Subject":"s","TextBody":"t","MessageStream":"broadcast"}`), 422, 406)
	r.pmSend("ann@example.com") // outbound still delivers
}

// R6: activation as observed: 200 with the record as it was, then active; a
// second activation and a soft bounce's are 200; SMTPApiError is 1003.
func TestPostmarkR6Reactivation(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
	b := pmBounceByEmail(t, r, "hardbounce@")
	path := fmt.Sprintf("/bounces/%v/activate", b["ID"])
	first := r.must(r.postmark("PUT", path, ""), 200)
	if first["Message"] != "OK" || asMap(first["Bounce"])["Inactive"] != true {
		t.Fatalf("the reply carries the bounce as it was (Inactive true, observed): %v", first)
	}
	pmSameShape(t, "activation", first, pmFixture(t, "R6_activate_first").obj())
	after := r.must(r.postmark("GET", fmt.Sprintf("/bounces/%v", b["ID"]), ""), 200)
	if after["Inactive"] != false || after["CanActivate"] != true {
		t.Fatalf("after activation: %v", after)
	}
	r.must(r.postmark("PUT", path, ""), 200)
	r.pmSend("hardbounce@bounce-testing.postmarkapp.com")

	r.pmSend("softbounce@bounce-testing.postmarkapp.com")
	r.must(r.postmark("PUT", fmt.Sprintf("/bounces/%v/activate", pmBounceByEmail(t, r, "softbounce@")["ID"]), ""), 200)
	r.pmSend("smtpapierror@bounce-testing.postmarkapp.com")
	pmSame(t, "R6_cannot_activate", r.postmark("PUT", fmt.Sprintf("/bounces/%v/activate", pmBounceByEmail(t, r, "smtpapierror@")["ID"]), ""))
}

// R7: the suppressions API, per stream.
func TestPostmarkR7Suppressions(t *testing.T) {
	r := newRig(t, "postmark")
	made := r.must(r.postmark("POST", "/message-streams/outbound/suppressions", `{"Suppressions":[{"EmailAddress":"supp1@example.com"},{"EmailAddress":"not-an-email"}]}`), 200)
	pmSameShape(t, "create", made["Suppressions"].([]any)[1], pmFixture(t, "R7_suppress").obj()["Suppressions"].([]any)[1])
	if l := asList(made["Suppressions"]); asMap(l[0])["Status"] != "Suppressed" || asMap(l[1])["Message"] != "An invalid email address was provided." {
		t.Fatalf("create: %v", made)
	}
	dump := r.must(r.postmark("GET", "/message-streams/outbound/suppressions/dump", ""), 200)
	pmSameShape(t, "dump", dump, pmFixture(t, "R7_dump").obj())
	if other := r.must(r.postmark("GET", "/message-streams/broadcast/suppressions/dump", ""), 200); len(asList(other["Suppressions"])) != 0 {
		t.Fatalf("suppressions are per stream: %v", other)
	}
	pmSame(t, "R3_suppressed", r.postmark("POST", "/email", `{"From":"shop@example.com","To":"supp1@example.com","Subject":"s","TextBody":"t"}`), "supp2@blackhole.postmarkapp.com", "supp1@example.com")
	r.must(r.postmark("POST", "/message-streams/outbound/suppressions/delete", `{"Suppressions":[{"EmailAddress":"supp1@example.com"}]}`), 200)
	r.pmSend("supp1@example.com")
}

// R8: with confirmed senders declared, another From is Postmark's 400.
func TestPostmarkR8UnconfirmedSender(t *testing.T) {
	r := newRig(t, "postmark")
	r.set.servers["postmark"].cfg.Senders = []string{"@example.com"}
	r.pmSend("ann@example.org")
	p := r.postmark("POST", "/email", `{"From":"nobody@unconfirmed.example","To":"ann@example.org","Subject":"s","TextBody":"t"}`)
	pmSame(t, "R8_unconfirmed_from", p)
}

// L1, L2: recipient and batch limits a correct app can still meet.
func TestPostmarkL1L2Limits(t *testing.T) {
	r := newRig(t, "postmark")
	r.set.servers["postmark"].cfg.Senders = []string{"@example.com"}
	var to []string
	for i := range 51 {
		to = append(to, fmt.Sprintf("r%d@example.com", i))
	}
	pmSame(t, "L1_over_50", r.postmark("POST", "/email", `{"From":"shop@example.com","To":"`+strings.Join(to, ",")+`","Subject":"s","TextBody":"t"}`))
	r.pmSend(strings.Join(to[:50], ","))

	r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
	batch := r.postmark("POST", "/email/batch", `[{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t"},
		{"From":"shop@example.com","To":"not-an-address","Subject":"s","TextBody":"t"},
		{"From":"x@unconfirmed.example","To":"a@example.com","Subject":"s","TextBody":"t"},
		{"From":"shop@example.com","To":"hardbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"},
		{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","Metadata":{"kkkkkkkkkkkkkkkkkkkkk":"v"}}]`)
	var got []map[string]any
	json.Unmarshal([]byte(batch.Raw), &got)
	want := pmFixture(t, "L2_batch_mixed").Response.([]any)
	if batch.Code != 200 || len(got) != len(want) {
		t.Fatalf("batch: %d %s", batch.Code, batch.Raw)
	}
	for i := range want {
		if got[i]["ErrorCode"] != asMap(want[i])["ErrorCode"] {
			t.Errorf("batch item %d: ErrorCode %v, Postmark %v", i, got[i]["ErrorCode"], asMap(want[i])["ErrorCode"])
		}
	}
	pmSame(t, "L2_batch_object", r.postmark("POST", "/email/batch", `{"Messages":[]}`))
	if p := r.postmark("POST", "/email/batch", `[]`); p.Code != 200 || p.Raw != "[]\n" && p.Raw != "[]" {
		t.Fatalf("empty batch: %d %q", p.Code, p.Raw)
	}
	many := "[" + strings.TrimSuffix(strings.Repeat(`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t"},`, 501), ",") + "]"
	pmSame(t, "L2_batch_501", r.postmark("POST", "/email/batch", many))
}

// L3: Postmark's documented size limits: 10 MB a message, 50 MB a batch.
func TestPostmarkL3SizeLimits(t *testing.T) {
	t.Parallel()
	r := newRig(t, "postmark")
	big := strings.Repeat("x", 10<<20)
	if p := r.postmark("POST", "/email", `{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"`+big+`"}`); p.Code != 413 {
		t.Fatalf("over 10 MB: %d", p.Code)
	}
	body := strings.Repeat("y", 6<<20)
	pmCode(t, r.postmark("POST", "/email", `{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"`+body+`"}`), 422, 300)
	if p := r.postmark("POST", "/email/batch", `[{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"`+strings.Repeat("z", 4<<20)+`"},{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"`+strings.Repeat("z", 4<<20)+`"},{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"`+strings.Repeat("z", 4<<20)+`"}]`); p.Code != 200 {
		t.Fatalf("a 12 MB batch is under 50 MB: %d", p.Code)
	}
}

// L4: template failures and Mustachio rendering, against the sandbox's
// own validate results.
func TestPostmarkL4Templates(t *testing.T) {
	r := newRig(t, "postmark")
	html := `<p>{{#items}}<b>{{title}}</b>{{/items}}{{^items}}none{{/items}} {{person.first}} {{{raw}}}</p>`
	text := "{{#each items}}- {{title}}\n{{/each}}"
	model := `{"name":"Ann","items":[{"title":"a"},{"title":"b"}],"person":{"first":"Ann"},"raw":"<i>r</i>"}`
	for row, body := range map[string]string{
		"L4_validate_ok":      `{"Subject":"Hi {{name}}","HtmlBody":` + jsonQ(html) + `,"TextBody":` + jsonQ(text) + `,"TestRenderModel":` + model + `,"TemplateType":"Standard"}`,
		"L4_validate_bad":     `{"Subject":"Hi {{name","HtmlBody":"<p>{{#items}}x</p>","TextBody":"ok","TemplateType":"Standard"}`,
		"L4_validate_nomodel": `{"Subject":"Hi {{name}}","HtmlBody":"<p>{{person.first}}</p>","TemplateType":"Standard"}`,
	} {
		got := r.must(r.postmark("POST", "/templates/validate", body), 200)
		want := pmFixture(t, row).obj()
		gb, _ := json.Marshal(got)
		wb, _ := json.Marshal(want)
		if string(gb) != string(wb) {
			t.Errorf("%s:\n mock     %s\n Postmark %s", row, gb, wb)
		}
	}
	r.must(r.postmark("POST", "/templates", `{"Name":"t1","Alias":"t1","Subject":"Hi {{name}}","HtmlBody":`+jsonQ(html)+`,"TextBody":`+jsonQ(text)+`}`), 200)
	r.must(r.postmark("POST", "/email/withTemplate", `{"From":"shop@example.com","To":"a@example.com","TemplateAlias":"t1","TemplateModel":{"name":"Ann","items":[{"title":"a"}],"person":{"first":"Ann"},"raw":"<i>r</i>"}}`), 200)
	full := pmFixture(t, "L4_render_full").obj()
	if m := r.mail[len(r.mail)-1]; m.Subject != full["Subject"] || m.HTML != full["HtmlBody"] || m.Text != full["TextBody"] {
		t.Errorf("render: %q %q %q\nPostmark: %q %q %q", m.Subject, m.HTML, m.Text, full["Subject"], full["HtmlBody"], full["TextBody"])
	}
	r.must(r.postmark("POST", "/email/withTemplate", `{"From":"shop@example.com","To":"a@example.com","TemplateAlias":"t1","TemplateModel":{}}`), 200)
	empty := pmFixture(t, "L4_render_empty").obj()
	if m := r.mail[len(r.mail)-1]; m.Subject != empty["Subject"] || m.HTML != empty["HtmlBody"] || m.Text != empty["TextBody"] {
		t.Errorf("render empty: %q %q %q\nPostmark: %q %q %q", m.Subject, m.HTML, m.Text, empty["Subject"], empty["HtmlBody"], empty["TextBody"])
	}
	pmSame(t, "L4_unknown_alias", r.postmark("POST", "/email/withTemplate", `{"From":"shop@example.com","To":"a@example.com","TemplateAlias":"nope","TemplateModel":{}}`))
	pmSame(t, "L4_no_model", r.postmark("POST", "/email/withTemplate", `{"From":"shop@example.com","To":"a@example.com","TemplateAlias":"t1"}`))
	pmSame(t, "L4_unparsable", r.postmark("POST", "/templates", `{"Name":"bad","Alias":"bad","Subject":"x","HtmlBody":"<p>{{#a}}unclosed</p>"}`))
}

func jsonQ(s string) string { b, _ := json.Marshal(s); return string(b) }

// L5: an unknown stream and the inbound stream.
func TestPostmarkL5Streams(t *testing.T) {
	r := newRig(t, "postmark")
	pmSame(t, "L5_unknown_stream", r.postmark("POST", "/email", `{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","MessageStream":"nope"}`))
	pmSame(t, "L5_inbound_stream", r.postmark("POST", "/email", `{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","MessageStream":"inbound"}`))
	r.set.servers["postmark"].cfg.Streams = []string{"receipts"}
	r.pmSend("a@example.com", `"MessageStream":"receipts"`)
	pmSameShape(t, "stream", r.must(r.postmark("GET", "/message-streams/outbound", ""), 200), pmFixture(t, "H1_stream").obj())
	pmSame(t, "H1_stream_unknown", r.postmark("GET", "/message-streams/nope", ""))
}

// P3: a lost response is checked by searching for the send. The search finds
// every send the mock accepted: past the body budget only bodies go, with a
// marker, and past the message limit sends are refused, never forgotten.
func TestPostmarkP3SearchNeverDropsASend(t *testing.T) {
	old, oldN := pmOutboundBytes, pmMaxOutbound
	pmOutboundBytes, pmMaxOutbound = 1, 3
	t.Cleanup(func() { pmOutboundBytes, pmMaxOutbound = old, oldN })
	r := newRig(t, "postmark")
	first := r.pmSend("a@example.com", `"Metadata":{"order":"1"}`)
	r.pmSend("b@example.com")
	r.pmSend("c@example.com")
	found := pmList(t, r.postmark("GET", "/messages/outbound?count=50&offset=0&metadata_order=1", ""), "Messages")
	if len(found) != 1 || asMap(found[0])["MessageID"] != first["MessageID"] {
		t.Fatalf("the first send must still be found: %v", found)
	}
	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%v/details", first["MessageID"]), ""), 200)
	if d["TextBody"] != pmBodyDropped {
		t.Fatalf("a dropped body says so: %q", d["TextBody"])
	}
	p := r.postmark("POST", "/email", `{"From":"shop@example.com","To":"d@example.com","Subject":"s","TextBody":"t"}`)
	if p.Code != 422 || !strings.Contains(str(p.JSON["Message"]), "refused rather than forgetting") {
		t.Fatalf("past the limit a send is refused loudly: %d %s", p.Code, p.Raw)
	}
}

// P5: a missing, malformed or unknown token: Postmark's 401, ErrorCode 10.
func TestPostmarkP5BadToken(t *testing.T) {
	r := newRig(t, "postmark")
	r.set.servers["postmark"].cfg.Token = "0b1f3b1e-6c9a-4d2e-9a43-1d5f0e7c2a8f"
	for row, tok := range map[string]string{"A_auth_malformed": "x", "A_auth_unknown": "00000000-0000-0000-0000-000000000000"} {
		p := r.do("postmark", "POST", "/email", `{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t"}`, pmTok, tok)
		f := pmFixture(t, row).obj()
		if p.Code != 401 || p.JSON["ErrorCode"] != float64(10) || !strings.HasPrefix(str(p.JSON["Message"]), str(f["Message"])) {
			t.Errorf("%s: %d %s", row, p.Code, p.Raw)
		}
	}
	pmSame(t, "A_auth_none", r.do("postmark", "POST", "/email", `{}`))
	ok := r.must(r.do("postmark", "POST", "/email", `{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t"}`, pmTok, "POSTMARK_API_TEST"), 200)
	if ok["Message"] != pmFixture(t, "A_api_test_token").obj()["Message"] {
		t.Fatalf("POSTMARK_API_TEST: %v", ok)
	}
}

// W2, W5: a webhook the app answers 5xx is retried on Postmark's schedule
// with X-PM-Retries-Remaining counting down and the same trace id; a 4xx is
// dropped.
func TestPostmarkW5WebhookRetries(t *testing.T) {
	old := pmRetry
	pmRetry = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond, time.Millisecond, time.Millisecond, time.Millisecond}
	t.Cleanup(func() { pmRetry = old })
	var mu sync.Mutex
	var seen []http.Header
	status := 500
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		mu.Lock()
		seen = append(seen, q.Header.Clone())
		n := len(seen)
		mu.Unlock()
		if n < 3 {
			w.WriteHeader(status)
		}
	}))
	t.Cleanup(web.Close)
	set := openWith(t, ServiceConfig{Name: "postmark", Webhook: web.URL})
	pmSendTo(t, set, "a@example.com")
	wait.Until(t, "three webhook attempts", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(seen) >= 3
	}, wait.Within(5*time.Second))
	mu.Lock()
	defer mu.Unlock()
	if len(seen) != 3 {
		t.Fatalf("attempts %d, want 3 (two 500s, then 200)", len(seen))
	}
	for i, h := range seen {
		if h.Get("X-PM-Retries-Remaining") != fmt.Sprint(6-i) || h.Get("X-PM-Webhook-Trace-Id") != seen[0].Get("X-PM-Webhook-Trace-Id") || h.Get("X-PM-Webhook-Trace-Id") == "" {
			t.Errorf("attempt %d: remaining %q trace %q", i+1, h.Get("X-PM-Retries-Remaining"), h.Get("X-PM-Webhook-Trace-Id"))
		}
	}
	if pmRetryOn(404) || pmRetryOn(422) || !pmRetryOn(408) || !pmRetryOn(429) || !pmRetryOn(503) {
		t.Fatal("Postmark retries 5xx, 408 and 429 and drops any other 4xx")
	}
}

// W5: an event the app answers with a 4xx other than 408 and 429 is dropped,
// not retried (documented).
func TestPostmarkW5WebhookDroppedOn4xx(t *testing.T) {
	old := pmRetry
	pmRetry = []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	t.Cleanup(func() { pmRetry = old })
	var mu sync.Mutex
	n := 0
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		mu.Lock()
		n++
		mu.Unlock()
		w.WriteHeader(404)
	}))
	t.Cleanup(web.Close)
	set := openWith(t, ServiceConfig{Name: "postmark", Webhook: web.URL})
	pmSendTo(t, set, "a@example.com")
	if err := set.hooks.settle(t.Context()); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if n != 1 {
		t.Fatalf("a 404 was tried %d times, want once (Postmark drops it)", n)
	}
}

// W3, W4: held webhooks are released late, or reversed so a Delivery arrives
// after the Bounce of a later message.
func TestPostmarkW3W4HoldAndRelease(t *testing.T) {
	r := newRig(t, "postmark")
	if _, err := r.set.Trigger("postmark", "webhooks_hold", nil); err != nil {
		t.Fatal(err)
	}
	r.pmSend("a@example.com,hardbounce@bounce-testing.postmarkapp.com") // one message: a Delivery and a Bounce
	select {
	case <-r.got:
		t.Fatal("a held webhook was sent")
	case <-time.After(100 * time.Millisecond):
	}
	out, err := r.set.Trigger("postmark", "webhooks_release", map[string]any{"order": "reverse", "delay_seconds": 0.05})
	if ids, _ := asMap(out)["released"].([]string); err != nil || len(ids) < 2 {
		t.Fatalf("release: %v %v", out, err)
	}
	var types []string
	var ids []any
	for range 3 {
		_, b := r.hook()
		var e map[string]any
		json.Unmarshal(b, &e)
		types, ids = append(types, str(e["RecordType"])), append(ids, e["MessageID"])
	}
	// Sent in the order Delivery, Bounce, SubscriptionChange; released in
	// reverse, the Delivery of the same message arrives after its Bounce.
	if !slices.Equal(types, []string{"SubscriptionChange", "Bounce", "Delivery"}) || ids[1] != ids[2] {
		t.Fatalf("reversed order: %v %v", types, ids)
	}
}

// W6: opens and clicks are recorded by mocks events, refused when tracking
// was off, and returned by the opens and clicks APIs in the documented shape.
func TestPostmarkW6OpensAndClicks(t *testing.T) {
	r := newRig(t, "postmark")
	off := r.pmSend("a@example.com")
	if _, err := r.set.Trigger("postmark", "open", map[string]any{"message_id": off["MessageID"]}); err == nil {
		t.Fatal("an open on a message sent with TrackOpens off is refused")
	}
	text := r.pmSend("c@example.com", `"TrackOpens":true`)
	if _, err := r.set.Trigger("postmark", "open", map[string]any{"message_id": text["MessageID"]}); err == nil {
		t.Fatal("an open on a text-only message is refused: the pixel is in the HTML part")
	}
	on := r.pmSend("b@example.com", `"TrackOpens":true,"TrackLinks":"HtmlAndText","HtmlBody":"<a href='https://example.org/x'>x</a>"`)
	if _, err := r.set.Trigger("postmark", "click", map[string]any{"message_id": on["MessageID"], "link": "https://example.org/not-in-it"}); err == nil {
		t.Fatal("a click on a link the message does not have is refused")
	}
	if _, err := r.set.Trigger("postmark", "open", map[string]any{"message_id": on["MessageID"]}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.set.Trigger("postmark", "click", map[string]any{"message_id": on["MessageID"], "link": "https://example.org/x"}); err != nil {
		t.Fatal(err)
	}
	pmSameShape(t, "Open webhook", r.pmHook("Open"), pmFixture(t, "W1_Open").Payload)
	pmSameShape(t, "Click webhook", r.pmHook("Click"), pmFixture(t, "W1_Click").Payload)
	if l := pmList(t, r.postmark("GET", "/messages/outbound/opens?count=10&offset=0", ""), "Opens"); len(l) != 1 {
		t.Fatalf("opens: %v", l)
	}
	if l := pmList(t, r.postmark("GET", fmt.Sprintf("/messages/outbound/clicks/%v?count=10&offset=0", on["MessageID"]), ""), "Clicks"); len(l) != 1 {
		t.Fatalf("clicks: %v", l)
	}
	pmSame(t, "W6_opens_unknown", r.postmark("GET", "/messages/outbound/opens/00000000-0000-4000-8000-000000000000?count=5&offset=0", ""))
	if p := r.postmark("GET", "/messages/outbound/clicks/00000000-0000-4000-8000-000000000000?count=5&offset=0", ""); p.Code != 200 || p.JSON["TotalCount"] != float64(0) {
		t.Fatalf("clicks for an unknown message are an empty list (observed): %s", p.Raw)
	}
}

// Q1: search matching rules and errors, as observed.
func TestPostmarkQ1Search(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("Alice <alice@example.com>", `"Tag":"bt-probe","Metadata":{"bt":"HardBounce"}`)
	r.pmSend("bob@example.com", `"Tag":"other","Subject":"bt HardBounce"`)
	all := r.must(r.postmark("GET", "/messages/outbound?count=50&offset=0", ""), 200)
	pmSameShape(t, "search", all, pmFixture(t, "Q1_search").obj())
	for q, want := range map[string]int{
		"recipient=ALICE@EXAMPLE.COM": 1, "recipient=": 2, "tag=bt-probe": 1, "tag=BT-PROBE": 0, "tag=bt-pro": 0,
		"subject=bt%20hardbounce": 1, "subject=bt%20hard": 0, "metadata_bt=HardBounce": 1, "metadata_bt=hardbounce": 0, "metadata_BT=HardBounce": 0,
		"metadata_bt=HardBounce&metadata_case=ok": 0, "status=processed": 2, "status=queued": 0, "messagestream=broadcast": 0, "fromemail=shop@example.com": 2,
	} {
		if n := len(pmList(t, r.postmark("GET", "/messages/outbound?count=50&offset=0&"+q, ""), "Messages")); n != want {
			t.Errorf("%s: %d, Postmark-observed rule gives %d", q, n, want)
		}
	}
	pmSame(t, "Q1_recipient_partial", r.postmark("GET", "/messages/outbound?count=5&offset=0&recipient=alice", ""))
	pmSame(t, "Q1_from_partial", r.postmark("GET", "/messages/outbound?count=5&offset=0&fromemail=probe", ""))
	pmSame(t, "Q1_no_count", r.postmark("GET", "/messages/outbound?offset=0", ""))
	pmSame(t, "Q1_count_501", r.postmark("GET", "/messages/outbound?count=501&offset=0", ""))
	pmSame(t, "Q1_count_offset", r.postmark("GET", "/messages/outbound?count=5&offset=9996", ""))
	pmSame(t, "Q1_date_bad", r.postmark("GET", "/messages/outbound?count=5&offset=0&fromdate=yesterday", ""))
	// Dates are Eastern wall-clock; a trailing Z is not UTC (observed).
	at := r.set.Now().In(pmZone())
	wall := at.Add(-time.Minute).Format("2006-01-02T15:04:05")
	if n := len(pmList(t, r.postmark("GET", "/messages/outbound?count=5&offset=0&fromdate="+wall+"Z", ""), "Messages")); n != 2 {
		t.Errorf("fromdate with Z read as Eastern: %d", n)
	}
}

// Q2: details, dump and an unknown id.
func TestPostmarkQ2DetailsAndDump(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.pmSend("alice@example.com")
	d := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%v/details", sent["MessageID"]), ""), 200)
	pmSameShape(t, "details", d, pmFixture(t, "Q2_details").obj())
	dump := r.must(r.postmark("GET", fmt.Sprintf("/messages/outbound/%v/dump", sent["MessageID"]), ""), 200)
	if !strings.Contains(str(dump["Body"]), "X-PM-Message-Id: "+str(sent["MessageID"])) {
		t.Fatalf("dump: %v", dump)
	}
	pmSame(t, "Q2_unknown", r.postmark("GET", "/messages/outbound/00000000-0000-0000-0000-000000000000/details", ""))
	pmSame(t, "Q2_unknown", r.postmark("GET", "/messages/outbound/nope/dump", ""))
}

// Q3: bounce reads.
func TestPostmarkQ3BounceReads(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
	r.pmSend("softbounce@bounce-testing.postmarkapp.com")
	b := pmBounceByEmail(t, r, "hardbounce@")
	got := r.must(r.postmark("GET", fmt.Sprintf("/bounces/%v", b["ID"]), ""), 200)
	pmSameShape(t, "bounce get", got, pmFixture(t, "Q3_bounce_get").obj())
	pmSameShape(t, "bounce dump", r.must(r.postmark("GET", fmt.Sprintf("/bounces/%v/dump", b["ID"]), ""), 200), pmFixture(t, "Q3_bounce_dump").obj())
	pmSame(t, "Q3_bounce_unknown", r.postmark("GET", "/bounces/1000", ""))
	pmSame(t, "Q3_bounce_badid", r.postmark("GET", "/bounces/abc", ""))
	for row, q := range map[string]string{"Q3_b_no_count": "offset=0", "Q3_b_count_501": "count=501&offset=0", "Q3_b_offset": "count=5&offset=9996",
		"Q3_b_type_bad": "count=5&offset=0&type=Nope", "Q3_b_inactive_bad": "count=5&offset=0&inactive=maybe", "Q3_b_date_bad": "count=5&offset=0&fromdate=nope"} {
		pmSame(t, row, r.postmark("GET", "/bounces?"+q, ""))
	}
	stats := r.must(r.postmark("GET", "/deliverystats", ""), 200)
	pmSameShape(t, "stats", stats, pmFixture(t, "Q3_stats").obj())
	if l := asList(stats["Bounces"]); len(l) != 3 || asMap(l[0])["Name"] != "All" || stats["InactiveMails"] != float64(1) {
		t.Fatalf("stats: %v", stats)
	}
}

// Q4: GET /server has Postmark's fields.
func TestPostmarkQ4Server(t *testing.T) {
	r := newRig(t, "postmark")
	pmSameShape(t, "server", r.must(r.postmark("GET", "/server", ""), 200), pmFixture(t, "Q4_server").obj())
}

// Section 3: a malformed request is refused loudly, never accepted.
func TestPostmarkMalformedRequestsAreRefused(t *testing.T) {
	r := newRig(t, "postmark")
	for name, c := range map[string]struct{ body, ctype string }{
		"bad JSON":           {`{"From":`, "application/json"},
		"not JSON":           {`From=a`, "application/x-www-form-urlencoded"},
		"no From":            {`{"To":"a@example.com","Subject":"s","TextBody":"t"}`, ""},
		"no recipient":       {`{"From":"shop@example.com","Subject":"s","TextBody":"t"}`, ""},
		"no body":            {`{"From":"shop@example.com","To":"a@example.com","Subject":"s"}`, ""},
		"bad address":        {`{"From":"shop@example.com","To":"nope","Subject":"s","TextBody":"t"}`, ""},
		"Metadata not obj":   {`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","Metadata":"x"}`, ""},
		"Headers not list":   {`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","Headers":"x"}`, ""},
		"bad base64":         {`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","Attachments":[{"Name":"a.txt","ContentType":"text/plain","Content":"@@"}]}`, ""},
		"forbidden file":     {`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","Attachments":[{"Name":"a.exe","ContentType":"x/y","Content":"aGk="}]}`, ""},
		"TrackLinks value":   {`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","TrackLinks":"Sometimes"}`, ""},
		"Metadata 11 fields": {`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","Metadata":{"a":"1","b":"1","c":"1","d":"1","e":"1","f":"1","g":"1","h":"1","i":"1","j":"1","k":"1"}}`, ""},
		"Tag over 1000":      {`{"From":"shop@example.com","To":"a@example.com","Subject":"s","TextBody":"t","Tag":"` + strings.Repeat("t", 1001) + `"}`, ""},
	} {
		hdr := []string{pmTok, pmTestToken}
		if c.ctype != "" {
			hdr = append(hdr, "Content-Type", c.ctype)
		}
		p := r.do("postmark", "POST", "/email", c.body, hdr...)
		if p.Code < 400 || p.Code >= 500 || str(p.JSON["Message"]) == "" && p.Code != 415 {
			t.Errorf("%s: %d %s", name, p.Code, p.Raw)
		}
	}
	if len(r.mail) != 0 {
		t.Fatalf("a malformed request was delivered: %d", len(r.mail))
	}
}

// R4, R5, R6: a weaker suppression never replaces a stronger one, and
// reactivating a bounce lifts only its own hard-bounce suppression.
func TestPostmarkSuppressionPrecedence(t *testing.T) {
	r := newRig(t, "postmark")
	sent := r.pmSend("ann@example.com")
	if _, err := r.set.Trigger("postmark", "spam_complaint", map[string]any{"message_id": sent["MessageID"]}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.set.Trigger("postmark", "unsubscribe", map[string]any{"email": "ann@example.com", "stream": "outbound"}); err != nil {
		t.Fatal(err)
	}
	r.must(r.postmark("POST", "/message-streams/outbound/suppressions/delete", `{"Suppressions":[{"EmailAddress":"ann@example.com"}]}`), 200)
	pmCode(t, r.postmark("POST", "/email", `{"From":"shop@example.com","To":"ann@example.com","Subject":"s","TextBody":"t"}`), 422, 406)

	r.pmSend("softbounce@bounce-testing.postmarkapp.com")
	if _, err := r.set.Trigger("postmark", "unsubscribe", map[string]any{"email": "softbounce@bounce-testing.postmarkapp.com", "stream": "outbound"}); err != nil {
		t.Fatal(err)
	}
	r.must(r.postmark("PUT", fmt.Sprintf("/bounces/%v/activate", pmBounceByEmail(t, r, "softbounce@")["ID"]), ""), 200)
	pmCode(t, r.postmark("POST", "/email", `{"From":"shop@example.com","To":"softbounce@bounce-testing.postmarkapp.com","Subject":"s","TextBody":"t"}`), 422, 406)
}

// W3, W4: a delayed release does not outlive a reset.
func TestPostmarkDelayedReleaseEndsWithReset(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		r := newRig(t, "postmark")
		r.set.Trigger("postmark", "webhooks_hold", nil)
		r.pmSend("a@example.com")
		if _, err := r.set.Trigger("postmark", "webhooks_release", map[string]any{"delay_seconds": 0.2}); err != nil {
			t.Fatal(err)
		}
		r.set.Reset(0)
		select {
		case <-r.got:
			t.Fatal("a webhook released after a reset was sent")
		case <-time.After(500 * time.Millisecond):
		}
	})
}

// W5: an event being retried does not hold back the next one.
func TestPostmarkRetryDoesNotBlockLaterEvents(t *testing.T) {
	old := pmRetry
	pmRetry = []time.Duration{2 * time.Second}
	t.Cleanup(func() { pmRetry = old })
	var mu sync.Mutex
	var order []string
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		var e map[string]any
		json.NewDecoder(q.Body).Decode(&e)
		mu.Lock()
		order = append(order, str(e["Recipient"]))
		n := len(order)
		mu.Unlock()
		if n == 1 {
			w.WriteHeader(500)
		}
	}))
	t.Cleanup(web.Close)
	set := openWith(t, ServiceConfig{Name: "postmark", Webhook: web.URL})
	pmSendTo(t, set, "first@example.com")
	pmSendTo(t, set, "second@example.com")
	wait.Until(t, "both webhook deliveries", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(order) >= 2
	}, wait.Within(time.Second))
	mu.Lock()
	defer mu.Unlock()
	if len(order) < 2 || order[1] != "second@example.com" {
		t.Fatalf("the second event waited behind the first one's retry: %v", order)
	}
}

// A recipient the send skipped as inactive cannot open, click or complain;
// To as a JSON list is refused (Postmark takes a comma-separated string);
// redeliver is Pro.
func TestPostmarkEventEdges(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
	mixed := r.must(r.postmark("POST", "/email", `{"From":"shop@example.com","To":"a@example.com,hardbounce@bounce-testing.postmarkapp.com","Subject":"s","HtmlBody":"<p>t</p>","TrackOpens":true}`), 200)
	if _, err := r.set.Trigger("postmark", "open", map[string]any{"message_id": mixed["MessageID"]}); err != nil {
		t.Fatalf("the delivered recipient can open: %v", err)
	}
	fresh := r.must(r.postmark("POST", "/email", `{"From":"shop@example.com","To":"softbounce@bounce-testing.postmarkapp.com","Subject":"s","HtmlBody":"<p>t</p>","TrackOpens":true}`), 200)
	if _, err := r.set.Trigger("postmark", "open", map[string]any{"message_id": fresh["MessageID"]}); err == nil {
		t.Fatal("a recipient whose message bounced opened it")
	}
	if _, err := r.set.Trigger("postmark", "open", map[string]any{"message_id": mixed["MessageID"], "recipient": "hardbounce@bounce-testing.postmarkapp.com"}); err == nil {
		t.Fatal("a skipped recipient opened the message")
	}
	pmCode(t, r.postmark("POST", "/email", `{"From":"shop@example.com","To":["a@example.com"],"Subject":"s","TextBody":"t"}`), 422, 403)
	free := newFreeRig(t, "postmark")
	if _, err := free.set.Trigger("postmark", "redeliver", map[string]any{"event_id": "x"}); err == nil || !strings.Contains(err.Error(), "agnt Pro") {
		t.Fatalf("redeliver is Pro: %v", err)
	}
}

// R1, R7: a hard bounce and the app's own suppression changes send
// SubscriptionChange webhooks, as documented.
func TestPostmarkSubscriptionChangeWebhooks(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmSend("hardbounce@bounce-testing.postmarkapp.com")
	sc := r.pmHook("SubscriptionChange")
	if sc["SuppressionReason"] != "HardBounce" || sc["Origin"] != "Recipient" || sc["SuppressSending"] != true {
		t.Fatalf("hard bounce: %v", sc)
	}
	r.must(r.postmark("POST", "/message-streams/outbound/suppressions", `{"Suppressions":[{"EmailAddress":"x@example.com"}]}`), 200)
	if sc := r.pmHook("SubscriptionChange"); sc["Origin"] != "Customer" || sc["MessageID"] != nil {
		t.Fatalf("app suppression: %v", sc)
	}
	r.must(r.postmark("POST", "/message-streams/outbound/suppressions/delete", `{"Suppressions":[{"EmailAddress":"x@example.com"},{"EmailAddress":"nope"}]}`), 200)
	if sc := r.pmHook("SubscriptionChange"); sc["SuppressSending"] != false || sc["SuppressionReason"] != nil {
		t.Fatalf("reactivation: %v", sc)
	}
}

// L4: a section over a plain true value keeps the outer scope.
func TestPostmarkSectionOverABool(t *testing.T) {
	if got := pmRender("{{#flag}}Hi {{name}}{{/flag}}", map[string]any{"flag": true, "name": "Ann"}, false); got != "Hi Ann" {
		t.Fatalf("got %q", got)
	}
	if _, bad := pmParse("{{#a}}x{{/b}}"); bad == nil {
		t.Fatal("a mismatched closing tag parses")
	}
}
