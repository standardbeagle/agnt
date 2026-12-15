package outbox

import (
	"bufio"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/smtp"
	"strings"
	"testing"
	"time"
)

func startSMTP(t *testing.T, box *Box) *SMTPServer {
	t.Helper()
	s, err := ListenSMTP(box, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

// onlyMessage returns the box's one message.
func onlyMessage(t *testing.T, box *Box) *Message {
	t.Helper()
	list := box.List("", 0)
	if len(list) != 1 {
		t.Fatalf("messages = %d, want 1", len(list))
	}
	m, _ := box.Get(list[0].ID)
	return m
}

const orderMail = "From: =?UTF-8?Q?Caf=C3=A9_Shop?= <shop@example.test>\r\n" +
	"To: Ada <ada@example.test>\r\n" +
	"Subject: =?iso-8859-1?Q?Your_order_=A35?=\r\n" +
	"Message-ID: <one@example.test>\r\n" +
	"MIME-Version: 1.0\r\n" +
	"Content-Type: multipart/mixed; boundary=outer\r\n\r\n" +
	"--outer\r\nContent-Type: multipart/related; boundary=rel\r\n\r\n" +
	"--rel\r\nContent-Type: multipart/alternative; boundary=alt\r\n\r\n" +
	"--alt\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nTotal =E2=82=AC5 and a long=\r\n line\r\n" +
	"--alt\r\nContent-Type: text/html; charset=windows-1252\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
	"PHA+VG90YWwggDU8L3A+PGltZyBzcmM9ImNpZDps\r\nb2dvQHgiPg==\r\n" +
	"--alt--\r\n" +
	"--rel\r\nContent-Type: image/png\r\nContent-ID: <logo@x>\r\nContent-Transfer-Encoding: base64\r\n\r\naGVsbG8=\r\n--rel--\r\n" +
	"--outer\r\nContent-Type: application/pdf; name=invoice.pdf\r\nContent-Disposition: attachment; filename=invoice.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\naGVsbG8gd29ybGQ=\r\n--outer--\r\n"

// Go's own SMTP client, with credentials, delivers a multipart message: it is
// decoded whole, and the credentials are nowhere in the box.
func TestSMTP_CatchesMultipartMailFromARealClient(t *testing.T) {
	box := New(nil)
	s := startSMTP(t, box)
	auth := smtp.PlainAuth("", "smtp-user", "smtp-hunter2", "127.0.0.1")
	if err := smtp.SendMail(s.Addr(), auth, "bounce@example.test", []string{"ada@example.test", "hidden@example.test"}, []byte(orderMail)); err != nil {
		t.Fatalf("SendMail: %v", err)
	}
	m := onlyMessage(t, box)
	if m.From != "Café Shop <shop@example.test>" || m.Subject != "Your order £5" || m.MessageID != "<one@example.test>" {
		t.Errorf("from %q subject %q id %q", m.From, m.Subject, m.MessageID)
	}
	if fmt.Sprint(m.To) != "[Ada <ada@example.test>]" || fmt.Sprint(m.Bcc) != "[hidden@example.test]" {
		t.Errorf("to %v bcc %v", m.To, m.Bcc)
	}
	if strings.TrimSpace(m.Text) != "Total €5 and a long line" {
		t.Errorf("text %q", m.Text)
	}
	if m.HTML != `<p>Total €5</p><img src="data:image/png;base64,aGVsbG8=">` {
		t.Errorf("html %q", m.HTML)
	}
	if len(m.Attachments) != 2 || m.Attachments[0].Inline != true || m.Attachments[1] != (Attachment{Name: "invoice.pdf", Type: "application/pdf", Size: 11}) {
		t.Errorf("attachments %+v", m.Attachments)
	}
	if len(m.Warnings) != 0 {
		t.Errorf("warnings %v", m.Warnings)
	}
	for _, secret := range []string{"smtp-user", "smtp-hunter2", base64.StdEncoding.EncodeToString([]byte("\x00smtp-user\x00smtp-hunter2"))} {
		if strings.Contains(fmt.Sprintf("%+v %+v", *m, box.State()), secret) {
			t.Errorf("credential %q was stored", secret)
		}
	}
}

// dial opens a raw session and returns a command function.
func dial(t *testing.T, addr string) (net.Conn, *bufio.Reader, func(string) string) {
	t.Helper()
	c, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(20 * time.Second))
	r := bufio.NewReader(c)
	if _, err := r.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	return c, r, func(cmd string) string {
		t.Helper()
		if _, err := io.WriteString(c, cmd+"\r\n"); err != nil {
			t.Fatalf("%s: %v", cmd, err)
		}
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				t.Fatalf("%s: %v", cmd, err)
			}
			if len(line) > 3 && line[3] == ' ' {
				return strings.TrimSpace(line)
			}
		}
	}
}

func TestSMTP_AuthLoginKeepsTheDialogueInStep(t *testing.T) {
	s := startSMTP(t, New(nil))
	_, _, cmd := dial(t, s.Addr())
	cmd("EHLO app")
	for _, step := range [][2]string{{"AUTH LOGIN", "334"}, {"dXNlcg==", "334"}, {"cGFzcw==", "235"}, {"NOOP", "250"}, {"STARTTLS", "454"}, {"AUTH CRAM-MD5", "504"}} {
		if got := cmd(step[0]); !strings.HasPrefix(got, step[1]) {
			t.Errorf("%s -> %q, want %s", step[0], got, step[1])
		}
	}
}

// A page can make the developer's browser POST to the port, with SMTP
// commands as the body. The session must end at the request line.
func TestSMTP_BrowserPostCannotPlantMail(t *testing.T) {
	box := New(nil)
	s := startSMTP(t, box)
	body := "EHLO x\r\nMAIL FROM:<a@b>\r\nRCPT TO:<c@d>\r\nDATA\r\nSubject: planted\r\n\r\nhi\r\n.\r\n"
	c, err := net.Dial("tcp", s.Addr())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(10 * time.Second))
	fmt.Fprintf(c, "POST / HTTP/1.1\r\nHost: %s\r\nContent-Type: text/plain\r\nContent-Length: %d\r\n\r\n%s", s.Addr(), len(body), body)
	reply, _ := io.ReadAll(c)
	if !strings.Contains(string(reply), "421 5.5.1 expected EHLO") {
		t.Errorf("reply %q does not name the refusal", reply)
	}
	if n := len(box.List("", 0)); n != 0 {
		t.Fatalf("%d message(s) planted through an HTTP request", n)
	}
	// Premise: the same commands without the HTTP preamble do deliver.
	_, _, cmd := dial(t, s.Addr())
	for _, l := range []string{"EHLO x", "MAIL FROM:<a@b>", "RCPT TO:<c@d>", "DATA", "Subject: real\r\n\r\nhi\r\n."} {
		cmd(l)
	}
	if n := len(box.List("", 0)); n != 1 {
		t.Fatalf("premise broken: %d messages from a plain session", n)
	}
}

// An oversize message is refused, counted, and the session stays usable.
func TestSMTP_OversizeMessageIsRefusedAndReported(t *testing.T) {
	box := New(nil)
	s := startSMTP(t, box)
	c, _, cmd := dial(t, s.Addr())
	cmd("EHLO x")
	if got := cmd("MAIL FROM:<a@b> SIZE=99999999"); !strings.HasPrefix(got, "552") {
		t.Errorf("declared size -> %q", got)
	}
	cmd("MAIL FROM:<a@b>")
	cmd("RCPT TO:<c@d>")
	cmd("DATA")
	chunk := strings.Repeat(strings.Repeat("x", 998)+"\r\n", 1024)
	for sent := 0; sent <= 10<<20; sent += len(chunk) {
		if _, err := io.WriteString(c, chunk); err != nil {
			t.Fatal(err)
		}
	}
	if got := cmd("."); !strings.HasPrefix(got, "552") {
		t.Errorf("oversize DATA -> %q", got)
	}
	if got := cmd("NOOP"); !strings.HasPrefix(got, "250") {
		t.Errorf("session after oversize -> %q", got)
	}
	if st := box.State(); st.Count != 0 || st.Refused != 2 || !strings.Contains(st.LastRefusal, "10 MB") {
		t.Errorf("state %+v", st)
	}
}

func TestSMTP_ConnectionCap(t *testing.T) {
	s := startSMTP(t, New(nil))
	for range 20 {
		dial(t, s.Addr())
	}
	c, err := net.Dial("tcp", s.Addr())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(10 * time.Second))
	if b, _ := io.ReadAll(c); !strings.HasPrefix(string(b), "421 4.3.2") {
		t.Errorf("21st connection got %q", b)
	}
}

func TestSMTP_ListensOnLoopbackOnlyAndReleasesThePort(t *testing.T) {
	s, err := ListenSMTP(New(nil), 0)
	if err != nil {
		t.Fatal(err)
	}
	if host, _, _ := net.SplitHostPort(s.Addr()); host != "127.0.0.1" {
		t.Errorf("bound %s", s.Addr())
	}
	dial(t, s.Addr()) // an idle connection must not hold Close
	port := s.Port()
	s.Close()
	again, err := ListenSMTP(New(nil), port)
	if err != nil {
		t.Fatalf("port not released: %v", err)
	}
	again.Close()
}

func TestParseEmail_DamagedInputIsShownWithAWarning(t *testing.T) {
	for name, tc := range map[string]struct{ raw, wantText, wantWarn string }{
		"no headers":       {"just words\r\nmore", "just words", "headers could not be read"},
		"unknown charset":  {"Subject: x\r\nContent-Type: text/plain; charset=big5\r\n\r\nabc \xa4\xa4", "abc", `charset "big5"`},
		"no boundary":      {"Subject: x\r\nContent-Type: multipart/mixed\r\n\r\nabc", "", "no boundary"},
		"truncated base64": {"Subject: x\r\nContent-Transfer-Encoding: base64\r\n\r\naGVsbG8gd29ybGQ", "hello wor", "not valid base64"},
		"missing cid":      {"Subject: x\r\nContent-Type: text/html\r\n\r\n<img src=\"cid:gone\">", "", "cid:gone"},
	} {
		t.Run(name, func(t *testing.T) {
			m := ParseEmail([]byte(tc.raw), "a@b", []string{"c@d"})
			if !strings.Contains(m.Text, tc.wantText) || !strings.Contains(strings.Join(m.Warnings, "|"), tc.wantWarn) {
				t.Errorf("text %q warnings %q", m.Text, m.Warnings)
			}
			if tc.wantWarn != "headers could not be read" && fmt.Sprint(m.To) != "[c@d]" {
				t.Errorf("to %v: the envelope recipient stands in for a missing To", m.To)
			}
		})
	}
}

// One image referenced many times must not multiply in memory.
func TestParseEmail_RepeatedInlineImageIsBounded(t *testing.T) {
	img := base64.StdEncoding.EncodeToString(make([]byte, 3<<20))
	raw := "Subject: x\r\nContent-Type: multipart/related; boundary=b\r\n\r\n--b\r\nContent-Type: text/html\r\n\r\n" +
		strings.Repeat(`<img src="cid:i">`, 500) +
		"\r\n--b\r\nContent-Type: image/png\r\nContent-ID: <i>\r\nContent-Transfer-Encoding: base64\r\n\r\n" + img + "\r\n--b--\r\n"
	m := ParseEmail([]byte(raw), "a@b", []string{"c@d"})
	if len(m.HTML) > 16<<20 {
		t.Fatalf("html grew to %d bytes", len(m.HTML))
	}
	if !strings.Contains(m.HTML, "data:image/png") || !strings.Contains(strings.Join(m.Warnings, "|"), "too large to show") {
		t.Errorf("want some images and a warning, got %q", m.Warnings)
	}
}

func TestBox_RingIsBoundedByCountAndBytes(t *testing.T) {
	box := New(nil)
	for i := range 205 {
		box.Add(Message{Kind: KindEmail, Subject: fmt.Sprint("s", i)})
	}
	if st := box.State(); st.Count != 200 || st.Unread != 200 || st.Latest != "m205" {
		t.Errorf("state %+v", st)
	}
	if _, ok := box.Get("m5"); ok {
		t.Error("the oldest messages should be gone")
	}
	big := New(nil)
	for range 10 {
		big.Add(Message{Kind: KindEmail, HTML: strings.Repeat("x", 10<<20)})
	}
	if n := big.State().Count; n != 6 {
		t.Errorf("held %d messages of 10 MB, want 6 (64 MB)", n)
	}
}

func TestBox_UnreadClearAndChangeNotices(t *testing.T) {
	calls := 0
	box := New(func() { calls++ })
	id := box.Add(Message{Kind: KindSMS, Text: "hi"})
	box.MarkRead(id)
	box.MarkRead(id)
	if st := box.State(); st.Unread != 0 || calls != 2 {
		t.Errorf("unread %d, %d notices (want 0 and 2: a second read changes nothing)", st.Unread, calls)
	}
	if box.Clear() != 1 || box.State().Count != 0 {
		t.Error("clear")
	}
}

func TestBox_PreviousVersionOfTheSameTemplate(t *testing.T) {
	box := New(nil)
	add := func(subject, to string) string {
		return box.Add(Message{Kind: KindEmail, From: "shop@x.test", To: []string{to}, Subject: subject})
	}
	a := add("Your order #1041", "ada@x.test")
	add("Your order #1042", "bob@x.test") // another recipient
	add("Reset your password", "ada@x.test")
	b := add("Your order #1043", "ada@x.test")
	c := add("Thanks for order #1044", "ada@x.test") // reworded: a new group
	prev := map[string]string{}
	for _, s := range box.List("", 0) {
		prev[s.ID] = s.PreviousID
	}
	if prev[b] != a || prev[a] != "" || prev[c] != "" {
		t.Errorf("previous: %v", prev)
	}
}

func TestHook_AcceptsAServersMessageAndRefusesTheRest(t *testing.T) {
	box := New(nil)
	h, err := ListenHook(box)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	post := func(url, body string, header ...string) (int, string) {
		req, _ := http.NewRequest("POST", url, strings.NewReader(body))
		if len(header) == 2 {
			req.Header.Set(header[0], header[1])
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	const sms = `{"kind":"sms","to":"+15550100","body":"Your code is 1234"}`
	base := h.URL()[:strings.LastIndex(h.URL(), "/")]
	for _, tc := range []struct {
		name, url, body string
		header          []string
		status          int
		says            string
	}{
		{"no token", base + "/", sms, nil, 403, "no valid token"},
		{"wrong token", base + "/" + strings.Repeat("0", 32), sms, nil, 403, "no valid token"},
		{"a page with the token", h.URL(), sms, []string{"Origin", "http://evil.test"}, 403, "not from a page"},
		{"unknown field", h.URL(), `{"kind":"sms","mesage":"x"}`, nil, 400, "mesage"},
		{"unknown kind", h.URL(), `{"kind":"fax","body":"x"}`, nil, 400, "unknown kind"},
		{"empty", h.URL(), `{"kind":"sms"}`, nil, 400, "empty"},
		{"too big", h.URL(), `{"kind":"sms","body":"` + strings.Repeat("x", 1<<20) + `"}`, nil, 413, "over 1024 KB"},
	} {
		if code, body := post(tc.url, tc.body, tc.header...); code != tc.status || !strings.Contains(body, tc.says) {
			t.Errorf("%s: %d %q", tc.name, code, body)
		}
	}
	if n := box.State().Count; n != 0 {
		t.Fatalf("%d refused message(s) were stored", n)
	}
	if code, body := post(h.URL(), sms); code != 200 || !strings.Contains(body, `"id":"m1"`) {
		t.Fatalf("%d %s", code, body)
	}
	m := onlyMessage(t, box)
	if m.Kind != "sms" || m.Source != "hook" || m.Text != "Your code is 1234" || fmt.Sprint(m.To) != "[+15550100]" {
		t.Errorf("%+v", m)
	}
}

func TestBox_RateCapIsReported(t *testing.T) {
	box := New(nil)
	box.limiter.burst, box.limiter.tokens, box.limiter.perSec = 2, 2, 0
	for i := range 3 {
		_, status, err := box.AddJSON(strings.NewReader(`{"title":"x"}`), SourceBrowser)
		if want := i < 2; (err == nil) != want {
			t.Errorf("message %d: %v", i, err)
		} else if !want && status != 429 {
			t.Errorf("status %d", status)
		}
	}
	if st := box.State(); st.Count != 2 || st.Refused != 1 || !strings.Contains(st.LastRefusal, "600 a minute") {
		t.Errorf("%+v", st)
	}
}

// A message from the page is always a notification: the page cannot pass
// itself off as another kind, or send HTML.
func TestAddJSON_PageMessageIsANotification(t *testing.T) {
	box := New(nil)
	if _, _, err := box.AddJSON(strings.NewReader(`{"kind":"email","title":"Hi","html":"<b>x</b>","permission":"denied"}`), SourceBrowser); err != nil {
		t.Fatal(err)
	}
	m := onlyMessage(t, box)
	if m.Kind != "notification" || m.HTML != "" || len(m.Warnings) != 1 || !strings.Contains(m.Warnings[0], "permission is denied") {
		t.Errorf("%+v", m)
	}
}

func TestRenderView_HostileMailIsInert(t *testing.T) {
	m := &Message{ID: "m1", Kind: KindEmail, HTML: `<html><head><base href="http://evil.test/"><meta http-equiv="refresh" content="0;url=http://evil.test">` +
		`<link rel="dns-prefetch" href="//leak.evil.test"><style>.t{color:red}</style></head><body style="color:blue" onload="x()">` +
		`<script>alert(1)</script><a href="http://shop.test/reset?t=1" ping="http://evil.test" target="_top" onclick="x()">Reset</a>` +
		`<form action="http://evil.test"><button formaction="http://evil.test">Go</button></form><iframe src="http://evil.test"></iframe>` +
		`<svg><a xlink:href="http://evil.test"><text>s</text></a></svg>` +
		`<img src="http://localhost:3000/logo.png"><img src="https://track.evil.test/p.gif"><img src="/logo.png"><p class="t">Total</p></body></html>`}
	doc, notes := RenderView(m, RenderOptions{AppOrigins: []string{"http://localhost:3000"}})
	s := string(doc)
	for _, bad := range []string{"<script", "onload", "onclick", "<base", "http-equiv", "dns-prefetch", "<iframe", "href=", "ping=", "target=", "action="} {
		if strings.Contains(s, bad) {
			t.Errorf("view contains %q:\n%s", bad, s)
		}
	}
	for _, want := range []string{`<body style="color:blue">`, ".t{color:red}", `title="http://shop.test/reset?t=1"`, `name="agnt-outbox" content="m1"`, `<p class="t">Total</p>`} {
		if !strings.Contains(s, want) {
			t.Errorf("view lacks %q:\n%s", want, s)
		}
	}
	if notes != (ViewNotes{Blocked: 1, Relative: 1}) {
		t.Errorf("notes %+v", notes)
	}
}

func TestRenderView_TextAndNotificationAreEscaped(t *testing.T) {
	for _, m := range []*Message{
		{ID: "a", Kind: KindEmail, Text: "<img src=x>\nline two", HTML: "<p>html</p>"},
		{ID: "b", Kind: KindNotification, Subject: "<script>", Text: "<img src=x>\nline two"},
	} {
		doc, _ := RenderView(m, RenderOptions{Part: "text"})
		if s := string(doc); strings.Contains(s, "<img src=x>") || strings.Contains(s, "<script>") || !strings.Contains(s, `<div class="l">line two</div>`) {
			t.Errorf("%s: %s", m.ID, s)
		}
	}
}

// Nesting deep enough to exhaust a recursive walk must not take the daemon
// down.
func TestRenderView_DeepNesting(t *testing.T) {
	doc, _ := RenderView(&Message{ID: "m", Kind: KindEmail, Text: "plain part", HTML: strings.Repeat("<div>", 1<<20)}, RenderOptions{})
	if len(doc) == 0 {
		t.Fatal("no document")
	}
}

func directive(csp, name string) string {
	for _, d := range strings.Split(csp, ";") {
		if f := strings.Fields(d); len(f) > 0 && f[0] == name {
			return strings.Join(f[1:], " ")
		}
	}
	return "(absent)"
}

func TestViewCSP(t *testing.T) {
	csp := ViewCSP(RenderOptions{AppOrigins: []string{"http://localhost:3000", "http://bad host;script-src *", "javascript:x"}})
	for name, want := range map[string]string{
		"default-src": "'none'", "img-src": "data: http://localhost:3000", "form-action": "'none'", "base-uri": "'none'",
		"frame-ancestors": "'self'", "sandbox": "allow-same-origin", "script-src": "(absent)",
	} {
		if got := directive(csp, name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	if got := directive(ViewCSP(RenderOptions{Remote: true}), "img-src"); got != "data: http: https:" {
		t.Errorf("remote img-src = %q", got)
	}
}

func TestRenderView_ImageProxy(t *testing.T) {
	m := &Message{ID: "m1", Kind: KindEmail, HTML: `<img src="http://localhost:3000/logo.png"><img src="https://cdn.example/x.png">`}
	opts := RenderOptions{AppOrigins: []string{"http://localhost:3000"}, ImageProxy: "/img?u="}
	doc, notes := RenderView(m, opts)
	if !strings.Contains(string(doc), `src="/img?u=http%3A%2F%2Flocalhost%3A3000%2Flogo.png"`) || notes.Blocked != 1 {
		t.Errorf("%s %+v", doc, notes)
	}
	if got := directive(ViewCSP(opts), "img-src"); got != "data: 'self'" {
		t.Errorf("img-src = %q", got)
	}
}
