package mocks

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/outbox"
)

const pmTok = "X-Postmark-Server-Token"

// pmTestToken is a server-token-shaped GUID, so sends answer "OK" as on a
// server (POSTMARK_API_TEST answers "Test job accepted", observed).
const pmTestToken = "00000000-0000-4000-8000-000000000001"

func (r *rig) postmark(method, path, body string) reply {
	r.t.Helper()
	return r.do("postmark", method, path, body, pmTok, pmTestToken)
}

func header(m outbox.Message, name string) string {
	for _, h := range m.Headers {
		if h.Name == name {
			return h.Value
		}
	}
	return ""
}

// pmMake makes standard templates with these aliases: a template send must
// name a made template, as on Postmark.
func (r *rig) pmMake(aliases ...string) {
	r.t.Helper()
	for _, a := range aliases {
		r.must(r.postmark("POST", "/templates", `{"Name":"`+a+`","Alias":"`+a+`","Subject":"Template `+a+`","TextBody":"{{name}} {{link}}"}`), 200)
	}
}

func pmCode(t *testing.T, p reply, status, code int) {
	t.Helper()
	if p.Code != status || p.JSON["ErrorCode"] != float64(code) {
		t.Fatalf("status %d ErrorCode %v, want %d / %d: %s", p.Code, p.JSON["ErrorCode"], status, code, p.Raw)
	}
}

// With no template made, any alias is accepted and the send is captured with
// its alias and model, which is how an app that keeps its templates in
// Postmark is tested.
func TestPostmarkTemplateSendCapturesAliasAndModel(t *testing.T) {
	r := newFreeRig(t, "postmark")
	r.pmMake("invitation")
	ok := r.must(r.postmark("POST", "/email/withTemplate",
		`{"From":"a@example.com","To":"ada@example.com","Cc":"c@example.com","ReplyTo":"help@example.com","Tag":"invite","MessageStream":"outbound","InlineCss":true,
		  "TemplateAlias":"invitation","TemplateModel":{"name":"Ada","link":"https://x.test/i/1"},"Metadata":{"bifrost-event-id":"7"}}`), 200)
	if ok["ErrorCode"] != float64(0) || ok["Message"] != "OK" || ok["To"] != "ada@example.com" || str(ok["MessageID"]) == "" || str(ok["SubmittedAt"]) == "" {
		t.Fatalf("send answer is not Postmark's shape: %v", ok)
	}
	if len(r.mail) != 1 {
		t.Fatalf("want one captured message, got %d", len(r.mail))
	}
	m := r.mail[0]
	if got := header(m, pmTemplateHeader); got != "invitation" {
		t.Fatalf("template header %q, want invitation", got)
	}
	var model map[string]any
	if err := json.Unmarshal([]byte(header(m, pmModelHeader)), &model); err != nil || model["name"] != "Ada" || model["link"] != "https://x.test/i/1" {
		t.Fatalf("model header %q does not carry the TemplateModel", header(m, pmModelHeader))
	}
	if m.Subject != "Template invitation" || m.Text != "Ada https://x.test/i/1" || m.MessageID != str(ok["MessageID"]) {
		t.Fatalf("captured message: subject %q text %q", m.Subject, m.Text)
	}
	if len(m.Cc) != 1 || m.ReplyTo != "help@example.com" {
		t.Fatalf("cc/reply-to not captured: %+v", m)
	}
}

func TestPostmarkTemplateSendErrors(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmMake("welcome")
	base := `"From":"a@example.com","To":"ada@example.com"`
	cases := []struct {
		name, body string
		code       int
	}{
		{"neither id nor alias", `{` + base + `,"TemplateModel":{}}`, 1101},
		{"unknown id", `{` + base + `,"TemplateId":999,"TemplateModel":{}}`, 1101},
		{"no model", `{` + base + `,"TemplateAlias":"welcome"}`, 1120},
		{"null model", `{` + base + `,"TemplateAlias":"welcome","TemplateModel":null}`, 1120},
		{"model not an object", `{` + base + `,"TemplateAlias":"welcome","TemplateModel":"hi"}`, 1122},
		{"subject with a template", `{` + base + `,"TemplateAlias":"welcome","TemplateModel":{},"Subject":"s"}`, 1123},
		{"body with a template", `{` + base + `,"TemplateAlias":"welcome","TemplateModel":{},"HtmlBody":"<p>"}`, 1123},
		{"invalid To", `{"From":"a@example.com","To":"not-an-address","TemplateAlias":"welcome","TemplateModel":{}}`, 300},
		{"invalid From", `{"From":"nobody","To":"ada@example.com","TemplateAlias":"welcome","TemplateModel":{}}`, 300},
		{"no recipients", `{"From":"a@example.com","TemplateAlias":"welcome","TemplateModel":{}}`, 300},
		{"InlineCss not a bool", `{` + base + `,"TemplateAlias":"welcome","TemplateModel":{},"InlineCss":"yes"}`, 300},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			before := len(r.mail)
			pmCode(t, r.postmark("POST", "/email/withTemplate", c.body), 422, c.code)
			if len(r.mail) != before {
				t.Fatal("a refused send was captured")
			}
		})
	}
}

// Once a template is made the mock answers like Postmark: it renders the made
// template, and an alias that names none is 1101.
func TestPostmarkMadeTemplatesRenderAndUnknownAliasesFail(t *testing.T) {
	r := newFreeRig(t, "postmark")
	lay := r.must(r.postmark("POST", "/templates", `{"Name":"Base","Alias":"base","TemplateType":"Layout","HtmlBody":"<main>{{{ @content }}}</main>","TextBody":"-- {{{@content}}} --"}`), 200)
	if lay["TemplateType"] != "Layout" || lay["Active"] != true {
		t.Fatalf("layout create answer: %v", lay)
	}
	tpl := r.must(r.postmark("POST", "/templates", `{"Name":"Welcome","Alias":"welcome","Subject":"Hi {{name}}","HtmlBody":"<p>{{ name }} {{{raw}}} {{user.city}}</p>","TextBody":"Hi {{name}}","LayoutTemplate":"base"}`), 200)
	id := str(tpl["TemplateId"])
	if id == "" || tpl["Alias"] != "welcome" || tpl["LayoutTemplate"] != "base" {
		t.Fatalf("create answer: %v", tpl)
	}

	r.must(r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"ada@example.com","TemplateId":`+id+`,"TemplateModel":{"name":"<Ada>","raw":"<b>x</b>","user":{"city":"Oslo"}}}`), 200)
	m := r.mail[len(r.mail)-1]
	if m.Subject != "Hi <Ada>" || m.HTML != "<html><head></head><body><main><p>&lt;Ada&gt; <b>x</b> Oslo</p></main></body></html>" || m.Text != "-- Hi <Ada> --" {
		t.Fatalf("rendered subject %q html %q text %q", m.Subject, m.HTML, m.Text)
	}
	if header(m, pmTemplateHeader) != "welcome" {
		t.Fatalf("template header %q", header(m, pmTemplateHeader))
	}

	pmCode(t, r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"ada@example.com","TemplateAlias":"nope","TemplateModel":{}}`), 422, 1101)
	pmCode(t, r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"ada@example.com","TemplateAlias":"base","TemplateModel":{}}`), 422, 1101)

	got := r.must(r.postmark("GET", "/templates/welcome", ""), 200)
	if got["Subject"] != "Hi {{name}}" || str(got["TemplateId"]) != id {
		t.Fatalf("get: %v", got)
	}
	r.must(r.postmark("PUT", "/templates/"+id, `{"Subject":"Hello {{name}}"}`), 200)
	r.must(r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"ada@example.com","TemplateAlias":"welcome","TemplateModel":{"name":"Bo"}}`), 200)
	if s := r.mail[len(r.mail)-1].Subject; s != "Hello Bo" {
		t.Fatalf("edited subject not used: %q", s)
	}

	list := r.must(r.postmark("GET", "/templates?Count=10&Offset=0&TemplateType=Standard", ""), 200)
	if list["TotalCount"] != float64(1) || len(asList(list["Templates"])) != 1 {
		t.Fatalf("list: %v", list)
	}
	pmCode(t, r.postmark("GET", "/templates", ""), 422, 1100)
	pmCode(t, r.postmark("DELETE", "/templates/base", ""), 422, 1130)
	r.must(r.postmark("DELETE", "/templates/welcome", ""), 200)
	pmCode(t, r.postmark("GET", "/templates/welcome", ""), 422, 1101)
}

func TestPostmarkTemplateCreateRefusals(t *testing.T) {
	r := newFreeRig(t, "postmark")
	r.must(r.postmark("POST", "/templates", `{"Name":"A","Alias":"taken","Subject":"s","TextBody":"t"}`), 200)
	for _, c := range []struct {
		name, body string
		code       int
	}{
		{"no name", `{"Subject":"s","TextBody":"t"}`, 1120},
		{"no body", `{"Name":"n","Subject":"s"}`, 1120},
		{"no subject", `{"Name":"n","TextBody":"t"}`, 1120},
		{"bad alias", `{"Name":"n","Alias":"1abc","Subject":"s","TextBody":"t"}`, 1122},
		{"alias in use", `{"Name":"n","Alias":"taken","Subject":"s","TextBody":"t"}`, 1122},
		{"bad type", `{"Name":"n","TemplateType":"Fancy","Subject":"s","TextBody":"t"}`, 1122},
		{"layout with subject", `{"Name":"n","TemplateType":"Layout","Subject":"s","TextBody":"{{{@content}}}"}`, 1123},
		{"missing layout", `{"Name":"n","Subject":"s","TextBody":"t","LayoutTemplate":"nolayout"}`, 1101},
	} {
		t.Run(c.name, func(t *testing.T) { pmCode(t, r.postmark("POST", "/templates", c.body), 422, c.code) })
	}
}

func TestPostmarkBatchWithTemplates(t *testing.T) {
	r := newFreeRig(t, "postmark")
	r.pmMake("w", "welcome", "reset")
	p := r.postmark("POST", "/email/batchWithTemplates", `{"Messages":[
		{"From":"a@example.com","To":"ada@example.com","TemplateAlias":"welcome","TemplateModel":{"n":1}},
		{"From":"a@example.com","To":"bo@example.com","TemplateAlias":"welcome"},
		{"From":"a@example.com","To":"cy@example.com","TemplateAlias":"reset","TemplateModel":{"n":3}}]}`)
	if p.Code != 200 {
		t.Fatalf("batch status %d: %s", p.Code, p.Raw)
	}
	var out []map[string]any
	if err := json.Unmarshal([]byte(p.Raw), &out); err != nil || len(out) != 3 {
		t.Fatalf("batch answer is not one result per message: %s", p.Raw)
	}
	if out[0]["ErrorCode"] != float64(0) || out[1]["ErrorCode"] != float64(1120) || out[2]["ErrorCode"] != float64(0) {
		t.Fatalf("per-message results: %s", p.Raw)
	}
	if len(r.mail) != 2 || header(r.mail[1], pmTemplateHeader) != "reset" {
		t.Fatalf("want the two good messages captured, got %d", len(r.mail))
	}
	pmCode(t, r.postmark("POST", "/email/batchWithTemplates", `{"Messages":"x"}`), 422, 300)
	many := `{"Messages":[` + strings.TrimSuffix(strings.Repeat(`{"From":"a@example.com","To":"b@example.com","TemplateAlias":"w","TemplateModel":{}},`, 501), ",") + `]}`
	pmCode(t, r.postmark("POST", "/email/batchWithTemplates", many), 422, 410)
}

// A playbook bounce makes the address inactive, as on Postmark, so the next
// send to it, plain or templated, is 406. The published test address never
// becomes inactive.
func TestPostmarkInactiveRecipient(t *testing.T) {
	r := newRig(t, "postmark")
	r.pmMake("w", "welcome", "reset")
	senderOf(r.set.servers["postmark"].prov).bounces = []string{"gone@example.com"}
	r.must(r.postmark("POST", "/email", `{"From":"a@example.com","To":"gone@example.com","Subject":"s","TextBody":"t"}`), 200)
	pmCode(t, r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"Gone <gone@example.com>","TemplateAlias":"w","TemplateModel":{}}`), 422, 406)
	pmCode(t, r.postmark("POST", "/email", `{"From":"a@example.com","To":"gone@example.com","Subject":"s","TextBody":"t"}`), 422, 406)

	// Observed: Postmark's hard-bounce test address becomes inactive too.
	r.must(r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"`+pmBounceAddr+`","TemplateAlias":"w","TemplateModel":{}}`), 200)
	pmCode(t, r.postmark("POST", "/email/withTemplate", `{"From":"a@example.com","To":"`+pmBounceAddr+`","TemplateAlias":"w","TemplateModel":{}}`), 422, 406)
}

// A bad server token was accepted, so an app's 401 handling could not be
// exercised. Postmark server tokens are GUIDs: anything else is refused.
func TestPostmarkRefusesABadToken(t *testing.T) {
	r := newFreeRig(t, "postmark")
	body := `{"From":"a@example.com","To":"b@example.com","Subject":"s","TextBody":"t"}`
	for _, tok := range []string{"x", "token", "POSTMARK_API_TEST ", "0b1f3b1e-6c9a-4d2e-9a43-1d5f0e7c2a8"} {
		pmCode(t, r.do("postmark", "POST", "/email", body, pmTok, tok), 401, 10)
	}
	// With no token declared the mock cannot know which GUID is this server's.
	for _, tok := range []string{"POSTMARK_API_TEST", "0b1f3b1e-6c9a-4d2e-9a43-1d5f0e7c2a8f"} {
		pmCode(t, r.do("postmark", "POST", "/email", body, pmTok, tok), 200, 0)
	}
}

// With the server's token declared, a wrong token that happens to be shaped
// like one is wrong like any other: 401, ErrorCode 10.
func TestPostmarkRefusesAWrongGUIDWhenItKnowsTheRightOne(t *testing.T) {
	const right = "0b1f3b1e-6c9a-4d2e-9a43-1d5f0e7c2a8f"
	set, err := Open(Options{ProjectDir: t.TempDir(), Seed: 1, NoListen: true,
		Warn:     func(n, m string) { t.Errorf("%s: %s", n, m) },
		Services: []ServiceConfig{{Name: "postmark", Token: right}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	body := `{"From":"a@example.com","To":"b@example.com","Subject":"s","TextBody":"t"}`
	for _, tok := range []string{"1c2e4c2f-7dab-5e3f-ab54-2e6f1f8d3b9a", "x", right + " "} {
		pmCode(t, r.do("postmark", "POST", "/email", body, pmTok, tok), 401, 10)
	}
	for _, tok := range []string{right, "POSTMARK_API_TEST"} {
		pmCode(t, r.do("postmark", "POST", "/email", body, pmTok, tok), 200, 0)
	}
}

// A token on a mock that checks none is reported, not silently ignored.
func TestATokenOnAMockThatChecksNoneIsReported(t *testing.T) {
	var warned []string
	set, err := Open(Options{ProjectDir: t.TempDir(), Seed: 1, NoListen: true,
		Warn:     func(n, m string) { warned = append(warned, n+": "+m) },
		Services: []ServiceConfig{{Name: "stripe", Token: "sk_test_x"}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	if len(warned) != 1 || !strings.Contains(warned[0], "token") {
		t.Fatalf("warnings %q, want one about the token", warned)
	}
}
