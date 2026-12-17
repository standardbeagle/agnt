package mocks

import (
	"encoding/base64"
	"fmt"
	"mime"
	"net/mail"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	crand "crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/hex"
	"strconv"

	"github.com/standardbeagle/agnt/internal/outbox"
)

// Sent is one email or text message a provider accepted, as playbooks and the
// outbox see it.
type Sent struct {
	ID, Service, Kind string
	From, Subject     string
	To                []string
	Key               string // idempotency key, when the provider has one
	Bounced           bool
	// Links are the http(s) links in the message as the recipient sees them
	// (after any click-tracking wrapper), in order. Playbooks open them; the
	// outbox shows the message itself.
	Links    []string
	LinksCut bool // the message had more links than maxLinks
}

// maxMessages is how many messages a mock keeps for lookups and playbooks.
var maxMessages = 2000

// sender is what every message provider shares: what was sent, and which
// addresses bounce.
type sender struct {
	srv  *Server
	sent []*Sent
	byID map[string]object
	// bounces are addresses a playbook made undeliverable.
	bounces []string
}

func (b *sender) Reset() { b.sent, b.byID, b.bounces = nil, map[string]object{}, nil }

func (b *sender) Idempotency() *Idempotency { return nil }

// deliver records a message and shows it in the outbox.
func (b *sender) deliver(q *Req, id, kind string, m outbox.Message) *Sent {
	m.Kind, m.Source = kind, outbox.SourceHook
	links, cut := allLinks(m.HTML, m.Text)
	m.From, m.Subject, m.HTML, m.Text = redact(m.From), redact(m.Subject), redact(m.HTML), redact(m.Text)
	m.MessageID = id
	m.ReceivedAt = time.Now()
	m.Size = len(m.HTML) + len(m.Text)
	s := &Sent{ID: id, Service: b.srv.cfg.Name, Kind: kind, From: m.From, Subject: m.Subject, To: slices.Concat(m.To, m.Cc, m.Bcc), Key: q.Header.Get("Idempotency-Key"), Links: links, LinksCut: cut}
	if len(b.sent) >= maxMessages {
		old := b.sent[0]
		b.sent = slices.Delete(b.sent, 0, 1)
		delete(b.byID, old.ID)
		q.Note("the mock keeps the newest %d messages; the oldest, %s, can no longer be looked up", maxMessages, old.ID)
	}
	b.sent = append(b.sent, s)
	if f := b.srv.set.opts.Sent; f != nil {
		f(m)
	}
	return s
}

// bounced reports whether an address is undeliverable: the provider's own
// documented test address, or one a playbook chose.
func (b *sender) bounced(addr string, test ...string) bool {
	a := strings.ToLower(bare(addr))
	local, domain, _ := strings.Cut(a, "@")
	local, _, _ = strings.Cut(local, "+")
	local = strings.ReplaceAll(local, "_", "") // Postmark takes hard_bounce too
	return slices.Contains(test, local+"@"+domain) || slices.Contains(b.bounces, a)
}

// gateFailAddr refuses, on the free tier, a send to a provider's published
// failure test address. The plain mail/SMS catcher stays free, but a simulated
// bounce is a Pro failure mock, so it must never be captured as an ordinary
// success — an app must not pass a bounce test it never really ran.
func (b *sender) gateFailAddr(q *Req, test string, to ...string) *Reply {
	if b.srv.advanced() {
		return nil
	}
	for _, a := range to {
		if b.bounced(a, test) {
			r := b.srv.proRefused(q, "the simulated-bounce test address "+test)
			return &r
		}
	}
	return nil
}

func bare(addr string) string {
	if a, err := mail.ParseAddress(addr); err == nil {
		return a.Address
	}
	return strings.TrimSpace(addr)
}

func validAddr(s string) bool {
	a, err := mail.ParseAddress(s)
	return err == nil && strings.Contains(a.Address, "@")
}

// addrs reads a list, or one string with commas.
func addrs(v any) []string {
	var out []string
	for _, x := range asList(v) {
		s := str(x)
		if l, err := mail.ParseAddressList(s); err == nil && len(l) > 1 {
			for _, a := range l {
				out = append(out, a.Address)
			}
			continue
		}
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

func (b *sender) emit(id, typ, ctype string, body []byte, sign func([]byte, time.Time) map[string]string) {
	b.srv.set.hooks.Emit(&Event{ID: id, Service: b.srv.cfg.Name, Type: typ, URL: b.srv.cfg.Webhook, Body: body, CType: ctype, Sign: sign})
}

func bearer(q *Req) string {
	t, ok := strings.CutPrefix(q.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return ""
	}
	return strings.TrimSpace(t)
}

const keyNote = "this provider's keys do not say whether they are live. Nothing is sent either way, but keep live keys out of dev settings"

func init() {
	builders["sendgrid"] = func(s *Server) Provider { p := &sendgrid{sender: sender{srv: s}}; p.Reset(); return p }
	builders["resend"] = func(s *Server) Provider {
		sum := sha256.Sum256([]byte(stableSecret(s, "")))
		p := &resend{sender: sender{srv: s}, secret: base64.StdEncoding.EncodeToString(sum[:24])}
		p.Reset()
		return p
	}
	builders["postmark"] = func(s *Server) Provider {
		p := &postmark{sender: sender{srv: s}, bounceAfter: pmBounceAfter}
		p.Reset()
		return p
	}
	builders["mailgun"] = func(s *Server) Provider {
		p := &mailgun{sender: sender{srv: s}, secret: stableSecret(s, "")}
		p.Reset()
		return p
	}
	builders["ses"] = func(s *Server) Provider { p := &ses{sender: sender{srv: s}}; p.Reset(); return p }
	builders["twilio"] = func(s *Server) Provider { p := &twilio{sender: sender{srv: s}}; p.Reset(); return p }
}

// --- SendGrid ---------------------------------------------------------

type sendgrid struct {
	sender
	once sync.Once
	key  *ecdsa.PrivateKey
}

// signer makes the key the first time anything needs it: a delivery can come
// before any script asked for the public key, and both can happen at once.
func (p *sendgrid) signer() *ecdsa.PrivateKey {
	p.once.Do(func() { p.key, _ = ecdsa.GenerateKey(elliptic.P256(), crand.Reader) })
	return p.key
}

func (p *sendgrid) Info() Info {
	return Info{Name: "sendgrid", Title: "SendGrid", Kind: "email",
		Override: []string{"@sendgrid/mail: sgMail.client.setDefaultRequest('baseUrl', url)", "sendgrid-python: SendGridAPIClient(key, host=url)", "sendgrid-go: sendgrid.GetRequest(key, \"/v3/mail/send\", url)"},
		Webhooks: "Event Webhook: ECDSA over SHA-256 of timestamp+body, in X-Twilio-Email-Event-Webhook-Signature; public key in AGNT_MOCK_SENDGRID_WEBHOOK_PUBLIC_KEY",
		Limits:   []string{"Dynamic templates are not rendered: the template id is recorded", "Events sent: processed, delivered, bounce"}}
}

func (p *sendgrid) Env() [][2]string {
	der, _ := x509.MarshalPKIXPublicKey(&p.signer().PublicKey)
	return [][2]string{{envName(p.srv.cfg.Name) + "_WEBHOOK_PUBLIC_KEY", base64.StdEncoding.EncodeToString(der)}}
}

func (p *sendgrid) Ops() []Op {
	return []Op{{Method: "POST", Path: "/v3/mail/send", Do: p.send, Note: "Templates are not rendered."}}
}

func sgErr(status int, msg, field string) Reply {
	e := object{"message": msg, "field": orNil(field), "help": nil}
	return Reply{Status: status, Body: object{"errors": []any{e}}}
}

func (p *sendgrid) Fail(q *Req, why Failure, status int, msg string) Reply {
	if why == FailFault && status == 429 {
		msg = "too many requests"
	}
	r := sgErr(status, msg, "")
	if status == 429 {
		r.Header = map[string]string{"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": strconv.FormatInt(time.Now().Unix()+1, 10)}
	}
	return r
}

func (p *sendgrid) Before(q *Req) *Reply {
	if bearer(q) == "" {
		r := sgErr(401, "The provided authorization grant is invalid, expired, or revoked", "")
		return &r
	}
	q.Note(keyNote)
	return nil
}

func (p *sendgrid) send(q *Req) Reply {
	people := asList(q.Form["personalizations"])
	if len(people) == 0 {
		return sgErr(400, "The personalizations field is required and must have at least one personalization.", "personalizations")
	}
	from := str(dig(q.Form["from"], "email"))
	if from == "" {
		return sgErr(400, "The from object must be provided for every email send. It is an object that requires the email parameter, but may also contain a name parameter.  e.g. {\"email\" : \"example@example.com\"}  or {\"email\" : \"example@example.com\", \"name\" : \"Example Recipient\"}.", "from.email")
	}
	tmpl := str(q.Form["template_id"])
	var text, html string
	content := asList(q.Form["content"])
	if len(content) == 0 && tmpl == "" {
		return sgErr(400, "Unless a valid template_id is provided, the content parameter is required. There must be at least one defined content block. We typically suggest both text/plain and text/html blocks are included, but only one block is required.", "content")
	}
	for _, c := range content {
		switch str(dig(c, "type")) {
		case "text/plain":
			text = str(dig(c, "value"))
		case "text/html":
			html = str(dig(c, "value"))
		}
	}
	if tmpl != "" {
		q.Note("template %s is not rendered", tmpl)
		text += "[SendGrid template " + tmpl + "; agnt does not render it]"
	}
	seen := map[string]bool{}
	for i, pe := range people {
		at := "personalizations." + strconv.Itoa(i)
		to := asList(dig(pe, "to"))
		if len(to) == 0 {
			return sgErr(400, "The to array is required for all personalization objects, and must have at least one email object with a valid email address.", at+".to")
		}
		if str(dig(pe, "subject")) == "" && str(q.Form["subject"]) == "" && tmpl == "" {
			return sgErr(400, "The subject is required. You can get around this requirement if you use a template with a subject defined or if every personalization has a subject defined.", "subject")
		}
		for _, k := range []string{"to", "cc", "bcc"} {
			for j, a := range asList(dig(pe, k)) {
				e := str(dig(a, "email"))
				where := at + "." + k + "." + strconv.Itoa(j) + ".email"
				if !validAddr(e) {
					return sgErr(400, "Does not contain a valid address.", where)
				}
				id := strconv.Itoa(i) + strings.ToLower(e)
				if seen[id] {
					return sgErr(400, "Each email address in the personalization block should be unique between to, cc, and bcc. We found the first duplicate instance of ["+e+"] in the "+at+"."+k+" field.", at)
				}
				seen[id] = true
			}
		}
	}
	if dig(q.Form, "mail_settings", "sandbox_mode", "enable") == true {
		return Reply{Status: 200, Raw: []byte{}}
	}
	id := p.srv.set.ids.str(alnum, 22)
	var events []any
	for _, pe := range people {
		emails := func(k string) (out []string) {
			for _, a := range asList(dig(pe, k)) {
				out = append(out, str(dig(a, "email")))
			}
			return
		}
		m := outbox.Message{From: from, To: emails("to"), Cc: emails("cc"), Bcc: emails("bcc"), Subject: orDefault(str(dig(pe, "subject")), str(q.Form["subject"])), Text: text, HTML: html, ReplyTo: str(dig(q.Form["reply_to"], "email"))}
		s := p.deliver(q, id, outbox.KindEmail, m)
		for _, a := range s.To {
			for _, typ := range []string{"processed", "delivered"} {
				e := object{"email": a, "timestamp": p.srv.set.Now().Unix(), "event": typ, "sg_event_id": p.srv.set.ids.str(alnum, 22), "sg_message_id": id + ".agntmock", "smtp-id": "<" + id + "@agnt.mock>"}
				for k, v := range asMap(orAny(dig(pe, "custom_args"), q.Form["custom_args"])) {
					e[k] = v
				}
				if typ == "delivered" {
					e["response"] = "250 OK"
					if p.bounced(a) {
						s.Bounced = true
						delete(e, "response")
						e["event"], e["type"], e["reason"], e["status"] = "bounce", "bounce", "550 5.1.1 The email account does not exist (agnt mock)", "5.1.1"
					}
				}
				events = append(events, e)
			}
		}
	}
	for _, e := range events {
		body := append(jsonBytes([]any{e}), '\n')
		p.emit(str(dig(e, "sg_event_id")), str(dig(e, "event")), "application/json", body, p.sign)
	}
	return Reply{Status: 202, Raw: []byte{}, Header: map[string]string{"X-Message-Id": id}}
}

func orAny(a, b any) any {
	if a != nil {
		return a
	}
	return b
}

func (p *sendgrid) sign(body []byte, at time.Time) map[string]string {
	t := strconv.FormatInt(at.Unix(), 10)
	sum := sha256.Sum256(append([]byte(t), body...))
	sig, _ := ecdsa.SignASN1(crand.Reader, p.signer(), sum[:])
	return map[string]string{"X-Twilio-Email-Event-Webhook-Signature": base64.StdEncoding.EncodeToString(sig), "X-Twilio-Email-Event-Webhook-Timestamp": t}
}

// --- Resend -----------------------------------------------------------

type resend struct {
	sender
	secret string // base64, without whsec_
}

func (p *resend) Info() Info {
	return Info{Name: "resend", Title: "Resend", Kind: "email",
		Override: []string{"resend (Node): set RESEND_BASE_URL, which agnt does for scripts it starts", "resend (Python): set RESEND_API_URL, which agnt does for scripts it starts"},
		Webhooks: "Svix headers: svix-signature v1,<base64 HMAC-SHA256 of \"id.timestamp.body\">, secret in AGNT_MOCK_RESEND_WEBHOOK_SECRET",
		Limits:   []string{"Any from domain is accepted; Resend requires a verified one", "React, template and scheduled sends are not supported"}}
}

func (p *resend) Env() [][2]string {
	return [][2]string{{envName(p.srv.cfg.Name) + "_WEBHOOK_SECRET", "whsec_" + p.secret}, {"RESEND_BASE_URL", p.srv.URL()}, {"RESEND_API_URL", p.srv.URL()}}
}

func (p *resend) Idempotency() *Idempotency {
	return &Idempotency{Header: "Idempotency-Key", Methods: "POST", Compare: true, Save: func(s int) bool { return s < 300 }}
}

func (p *resend) Ops() []Op {
	return []Op{
		{Method: "POST", Path: "/emails", Do: p.send, Note: "No templates or scheduling."},
		{Method: "POST", Path: "/emails/batch", Do: p.batch},
		{Method: "GET", Path: "/emails/{email_id}", Do: p.get},
	}
}

func rsErr(status int, name, msg string) Reply {
	return Reply{Status: status, Body: object{"statusCode": status, "name": name, "message": msg}}
}

func (p *resend) Fail(q *Req, why Failure, status int, msg string) Reply {
	switch why {
	case FailInFlight:
		return rsErr(409, "concurrent_idempotent_requests", "There is another request in progress with the same idempotency key.")
	case FailKeyReuse:
		return rsErr(409, "invalid_idempotent_request", "This idempotency key has been used with this HTTP method and endpoint within the last 24 hours, but the request body was modified and doesn't match the original request.")
	case FailFault:
		if status == 429 {
			r := rsErr(429, "rate_limit_exceeded", "Too many requests. Please limit the number of requests per second. Or contact support to increase rate limit.")
			r.Header = map[string]string{"Retry-After": "1"}
			return r
		}
		return rsErr(status, "application_error", msg)
	case FailUnsupported:
		return rsErr(501, "not_implemented", msg)
	}
	return rsErr(status, "validation_error", msg)
}

func (p *resend) Before(q *Req) *Reply {
	k := bearer(q)
	if k == "" {
		r := rsErr(401, "missing_api_key", "Missing API Key")
		return &r
	}
	if !strings.HasPrefix(k, "re_") {
		r := rsErr(401, "validation_error", "API key is invalid")
		return &r
	}
	q.Note(keyNote)
	return nil
}

func (p *resend) check(m object) *Reply {
	for _, k := range []string{"from", "to", "subject"} {
		if len(asList(m[k])) == 0 || str(asList(m[k])[0]) == "" {
			r := rsErr(422, "missing_required_field", "Missing `"+k+"` field.")
			return &r
		}
	}
	for _, k := range []string{"react", "template", "scheduled_at"} {
		if m[k] != nil {
			r := rsErr(501, "not_implemented", "agnt mock: "+k+" is not supported")
			return &r
		}
	}
	if str(m["html"]) == "" && str(m["text"]) == "" {
		r := rsErr(422, "validation_error", "Missing `html` or `text` field.")
		return &r
	}
	if len(addrs(m["to"])) > 50 {
		r := rsErr(422, "validation_error", "The `to` field must have at most 50 recipients.")
		return &r
	}
	for _, k := range []string{"from", "to", "cc", "bcc"} {
		for _, a := range addrs(m[k]) {
			if !validAddr(a) {
				r := rsErr(422, "validation_error", "Invalid `"+k+"` field. The email address needs to follow the `email@example.com` or `Name <email@example.com>` format.")
				return &r
			}
		}
	}
	return nil
}

func (p *resend) accept(q *Req, m object) string {
	id := p.srv.set.ids.uuid()
	s := p.deliver(q, id, outbox.KindEmail, outbox.Message{From: str(m["from"]), To: addrs(m["to"]), Cc: addrs(m["cc"]), Bcc: addrs(m["bcc"]), Subject: str(m["subject"]), HTML: str(m["html"]), Text: str(m["text"]), ReplyTo: strings.Join(addrs(m["reply_to"]), ", ")})
	now := p.srv.set.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	last := "delivered"
	for _, a := range s.To {
		if p.bounced(a, "bounced@resend.dev") {
			last, s.Bounced = "bounced", true
		}
	}
	p.byID[id] = object{"object": "email", "id": id, "to": addrs(m["to"]), "from": m["from"], "created_at": now, "subject": m["subject"], "html": m["html"], "text": m["text"],
		"bcc": addrs(m["bcc"]), "cc": addrs(m["cc"]), "reply_to": addrs(m["reply_to"]), "last_event": last, "scheduled_at": nil}
	for _, typ := range []string{"email.sent", "email." + last} {
		data := object{"created_at": now, "email_id": id, "message_id": "<" + id + "@agnt.mock>", "from": m["from"], "to": addrs(m["to"]), "subject": m["subject"]}
		if tags := asList(m["tags"]); tags != nil {
			t := object{}
			for _, x := range tags {
				t[str(dig(x, "name"))] = dig(x, "value")
			}
			data["tags"] = t
		}
		if typ == "email.bounced" {
			data["bounce"] = object{"message": "The recipient's mail server rejected this address (agnt mock).", "subType": "General", "type": "Permanent"}
		}
		ev := "msg_" + p.srv.set.ids.str(alnum, 24)
		p.emit(ev, typ, "application/json", jsonBytes(object{"type": typ, "created_at": now, "data": data}), func(b []byte, at time.Time) map[string]string { return p.sign(ev, b, at) })
	}
	return id
}

func (p *resend) sign(id string, body []byte, at time.Time) map[string]string {
	key, _ := base64.StdEncoding.DecodeString(p.secret)
	t := strconv.FormatInt(at.Unix(), 10)
	h := hmac.New(sha256.New, key)
	h.Write([]byte(id + "." + t + "."))
	h.Write(body)
	return map[string]string{"svix-id": id, "svix-timestamp": t, "svix-signature": "v1," + base64.StdEncoding.EncodeToString(h.Sum(nil))}
}

func (p *resend) send(q *Req) Reply {
	if bad := p.check(q.Form); bad != nil {
		return *bad
	}
	if bad := p.gateFailAddr(q, "bounced@resend.dev", resendTo(q.Form)...); bad != nil {
		return *bad
	}
	return Reply{Status: 200, Body: object{"id": p.accept(q, q.Form)}}
}

// resendTo is every recipient of a Resend message.
func resendTo(m object) []string {
	return append(append(addrs(m["to"]), addrs(m["cc"])...), addrs(m["bcc"])...)
}

func (p *resend) batch(q *Req) Reply {
	if len(q.List) == 0 || len(q.List) > 100 {
		return rsErr(422, "validation_error", "A batch must have between 1 and 100 emails.")
	}
	for _, m := range q.List {
		if bad := p.check(asMap(m)); bad != nil {
			return *bad
		}
	}
	for _, m := range q.List {
		if bad := p.gateFailAddr(q, "bounced@resend.dev", resendTo(asMap(m))...); bad != nil {
			return *bad
		}
	}
	data := []any{}
	for _, m := range q.List {
		data = append(data, object{"id": p.accept(q, asMap(m))})
	}
	return Reply{Status: 200, Body: object{"data": data}}
}

func (p *resend) get(q *Req) Reply {
	if m := p.byID[q.Path["email_id"]]; m != nil {
		return Reply{Status: 200, Body: m}
	}
	return rsErr(404, "not_found", "Email not found")
}

// --- Postmark ---------------------------------------------------------

type postmark struct {
	sender
	templates    []*pmTemplate
	nextTemplate int
	// supp is each message stream's suppressions: hard bounces, spam
	// complaints, unsubscribes and the app's own. A suppressed recipient is
	// "inactive" on that stream.
	supp map[string]map[string]pmSupp
	// outbound and bounceLog back the Messages and Bounce APIs, oldest first.
	outbound      []*pmMessage
	bounceLog     []*pmBounce
	nextBounce    int64
	outboundBytes int
	outboundOther int // pmOtherBytes of the kept messages
	// tracked maps a click-tracking path the mock wrote into a message
	// (TrackLinks) to the link it replaced (postmark_tracking.go).
	tracked map[string]pmTracked
	// bounceAfter is how long after the send a bounce is reported
	// (pmBounceAfter; tests that do not test the wait set 0).
	bounceAfter time.Duration
}

// size counts what the mock keeps without a cap of its own, so a long run
// meets maxObjects and is refused loudly instead of growing without bound.
func (p *postmark) size() int { return p.suppressionCount() + len(p.templates) + len(p.bounceLog) }

func (p *postmark) Reset() {
	p.sender.Reset()
	p.templates, p.nextTemplate, p.supp = nil, 0, nil
	p.outbound, p.bounceLog, p.outboundBytes, p.nextBounce = nil, nil, 0, 0
	p.tracked, p.outboundOther = nil, 0
}

func (p *postmark) Info() Info {
	return Info{Name: "postmark", Title: "Postmark", Kind: "email",
		Override: []string{"postmark.js: new ServerClient(token, {requestHost: '127.0.0.1:<port>', useHttps: false})", "postmarker (Python) and the Ruby gem take a host setting; check the one you use"},
		Webhooks: "Bounce, Delivery, SpamComplaint, SubscriptionChange, Open and Click webhooks, shaped like Postmark's documented examples. Postmark does not sign webhooks, so neither does the mock. A 5xx, 408 or 429 answer or a network failure is retried (any other 4xx is dropped, as documented) on Postmark's documented schedule (1, 5, 10, 10, 10, 15 minutes) compressed to seconds, with X-PM-Retries-Remaining and a stable X-PM-Webhook-Trace-Id",
		Limits: []string{
			"Evidence for every behaviour is in docs/mocks/postmark-observed.md: observed on a Postmark sandbox server, or documented",
			"Any From address is accepted unless mocks.services.postmark.senders lists the confirmed ones; then any other From is 422 ErrorCode 400, as Postmark answers an unconfirmed sender",
			"A server token is accepted when it is POSTMARK_API_TEST or the service's declared token (mocks.services.postmark.token); any other is 401 with ErrorCode 10. With no token declared the mock cannot know which token is right, so it accepts any shaped like a Postmark token (a GUID)",
			"A bounce is reported 3 seconds after the send (Postmark took about a minute, observed); until then the message is Sent and the address still takes mail. A delivered message can bounce later with the bounce mocks event. Hold and release the webhooks (webhooks_hold, webhooks_release) for a longer wait",
			"With TrackLinks on, links are wrapped in tracking redirects through the mock's own address (Postmark uses click.pstmrk.it). The redirect always works; recording the visit as a Click for the message's first recipient is Pro. One message keeps at most 1000 opens and 1000 clicks; past that a visit still redirects and records nothing, and an open or click event is refused",
			"A bounce-testing message has no Transient entries in MessageEvents before its bounce; Postmark showed several (observed, Q2_details_transient)",
			"A suppression made through the API takes effect at once; Postmark took up to a minute (observed, R7)",
			"An unknown status value in a message search is refused with 422 ErrorCode 700; Postmark ignored it and returned every message (observed, Q1)",
			"A bounce comes 3 seconds after the send, so to receive it late or out of order, hold the webhooks, send, wait until the Bounce is held (the status shows the held webhooks), then release them",
			"inboundError@bounce-testing.postmarkapp.com produces no bounce and spamcomplaint@ produces a HardBounce, as observed on sandbox; a real SpamComplaint comes from the spam_complaint mocks event",
			"Sending to an archived message stream could not be observed (Postmark refused to archive a test stream); the mock has no archived streams",
			"A template send must name a template made with POST /templates (as on Postmark, an unknown alias or id is 1101); an app whose templates live in Postmark's dashboard makes them through the API in its test setup",
			"A captured template send carries the template and its TemplateModel (JSON) in the outbox headers " + pmTemplateHeader + " and " + pmModelHeader,
			"InlineCss is accepted and does nothing",
			"The rate-limit (429) body is not documented by Postmark; an injected 429 carries ErrorCode 0 and the fault's message",
			"On the search endpoints (messages, bounces, opens, clicks, suppressions), a query parameter the endpoint does not take, or one given twice, is refused with 501; Postmark ignores the first and matches nothing for the second. Endpoints that take no query parameters ignore them, as Postmark does",
			"Message bodies past 64 MB in all lose their text (a marker says so); the messages stay findable, with their links. What kept messages hold besides bodies (senders, subjects, metadata, links) is capped at 32 MB, past which a send is refused. Past 10,000 messages (all a search can page through) a send is refused until a reset, rather than forgetting old sends",
		}}
}
func (p *postmark) Env() [][2]string { return nil }
func (p *postmark) checksToken()     {}

// bodyLimit is Postmark's documented size limit: 10 MB for a message, 50 MB
// for a batch (API overview, 413).
func (p *postmark) bodyLimit(path string) int {
	if strings.HasPrefix(path, "/email/batch") {
		return 50 << 20
	}
	return 10 << 20
}

func (p *postmark) Ops() []Op {
	return []Op{{Method: "POST", Path: "/email", Do: p.send}, {Method: "POST", Path: "/email/batch", Do: p.batch},
		{Method: "POST", Path: "/email/withTemplate", Do: p.sendTemplate},
		{Method: "POST", Path: "/email/batchWithTemplates", Do: p.batchTemplates},
		{Method: "POST", Path: "/templates", Do: p.createTemplate},
		{Method: "POST", Path: "/templates/validate", Do: p.validateTemplate},
		{Method: "GET", Path: "/templates", Do: p.listTemplates},
		{Method: "GET", Path: "/templates/{templateIdOrAlias}", Do: p.getTemplate},
		{Method: "PUT", Path: "/templates/{templateIdOrAlias}", Do: p.editTemplate},
		{Method: "DELETE", Path: "/templates/{templateIdOrAlias}", Do: p.deleteTemplate},
		{Method: "GET", Path: "/messages/outbound", Do: p.searchOutbound, Note: "Newest first. Filters: recipient, fromemail, tag, status, subject, messagestream, metadata_<key>, fromdate, todate"},
		{Method: "GET", Path: "/messages/outbound/opens", Do: p.searchOpens},
		{Method: "GET", Path: "/messages/outbound/opens/{messageid}", Do: p.messageOpens},
		{Method: "GET", Path: "/messages/outbound/clicks", Do: p.searchClicks},
		{Method: "GET", Path: "/messages/outbound/clicks/{messageid}", Do: p.messageClicks},
		{Method: "GET", Path: "/messages/outbound/{messageid}/details", Do: p.outboundDetails},
		{Method: "GET", Path: "/messages/outbound/{messageid}/dump", Do: p.outboundDump, Note: "Built from the captured message"},
		{Method: "GET", Path: "/bounces", Do: p.searchBounces, Note: "Newest first. Filters: type, inactive, emailFilter, messageID, tag, messagestream, fromdate, todate"},
		{Method: "GET", Path: "/bounces/{bounceid}", Do: p.getBounce},
		{Method: "GET", Path: "/bounces/{bounceid}/dump", Do: p.bounceDump},
		{Method: "PUT", Path: "/bounces/{bounceid}/activate", Do: p.activateBounce},
		{Method: "GET", Path: "/deliverystats", Do: p.deliveryStats},
		{Method: "GET", Path: "/message-streams", Do: p.listStreams},
		{Method: "GET", Path: "/message-streams/{stream}", Do: p.getStream},
		{Method: "GET", Path: "/message-streams/{stream}/suppressions/dump", Do: p.suppressionDump},
		{Method: "POST", Path: "/message-streams/{stream}/suppressions", Do: p.suppressionCreate},
		{Method: "POST", Path: "/message-streams/{stream}/suppressions/delete", Do: p.suppressionDelete},
		{Method: "GET", Path: "/server", Do: p.getServer}}
}

func pmErr(status, code int, msg string) Reply {
	return Reply{Status: status, Body: object{"ErrorCode": code, "Message": msg}}
}

func (p *postmark) Fail(q *Req, why Failure, status int, msg string) Reply {
	code := 0
	switch {
	case why == FailBadBody && status == 413:
		// Postmark's own 413 (payload too large) carries no ErrorCode.
	case why == FailBadBody:
		// Observed: a body that is not JSON is 422, ErrorCode 402, "Invalid JSON".
		status, code, msg = 422, 402, "Invalid JSON"
	case status == 401:
		// Observed: Postmark's text for a token it does not accept.
		code, msg = 10, "Request does not contain a valid Server token."
	case status == 503:
		code = 100
	case status >= 500 && why == FailFault:
		code = 101
	}
	return pmErr(status, code, msg)
}

func (p *postmark) Before(q *Req) *Reply {
	if mt, _, _ := mime.ParseMediaType(q.Header.Get("Content-Type")); len(q.Raw) > 0 && mt != "application/json" {
		// Observed: Postmark answers 415 to a body without a JSON Content-Type.
		r := pmErr(415, 0, "agnt mock: Postmark's API takes a JSON body (Content-Type: application/json); Postmark answers 415 Unsupported Media Type.")
		return &r
	}
	// Observed: a missing, malformed or unknown token all get the same 401.
	const badToken = "Request does not contain a valid Server token."
	switch tok, want := q.Header.Get("X-Postmark-Server-Token"), p.srv.cfg.Token; {
	case tok == "":
		r := pmErr(401, 10, badToken)
		return &r
	case tok == "POSTMARK_API_TEST":
	case want != "":
		if subtle.ConstantTimeCompare([]byte(tok), []byte(want)) != 1 {
			r := pmErr(401, 10, badToken+" (agnt mock: the token is neither POSTMARK_API_TEST nor this server's token, mocks.services.postmark.token)")
			return &r
		}
		q.Note(keyNote)
	case pmTokenShape.MatchString(tok):
		q.Note(keyNote)
	default:
		r := pmErr(401, 10, badToken+" (agnt mock: a server token is a GUID or POSTMARK_API_TEST)")
		return &r
	}
	return nil
}

// pmTokenShape is a Postmark server token: a GUID.
var pmTokenShape = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func (p *postmark) one(q *Req, m object) (object, bool) { return p.capture(q, m, true, nil) }

// capture checks a message and records it. A template send has no body of its
// own to check (needBody false); hdrs go to the outbox. Codes and texts are as
// observed on sandbox (docs/mocks/postmark-observed.md).
func (p *postmark) capture(q *Req, m object, needBody bool, hdrs []outbox.Header) (object, bool) {
	fail := pmFail
	if str(m["From"]) == "" {
		return fail(300, "Invalid 'From' value.")
	}
	if !validAddr(str(m["From"])) {
		return fail(300, "Invalid 'From' value: '"+clip(redact(str(m["From"])), 100)+"'.")
	}
	for _, k := range []string{"To", "Cc", "Bcc", "ReplyTo", "Subject", "Tag", "TextBody", "HtmlBody", "MessageStream", "TrackLinks"} {
		if v, ok := m[k]; ok && v != nil {
			if _, isStr := v.(string); !isStr {
				return fail(403, "Invalid request field(s): Request."+k+" (agnt mock: Postmark takes a string here; several addresses are comma-separated)")
			}
		}
	}
	for _, k := range []string{"TrackOpens", "InlineCss"} {
		if v, ok := m[k]; ok && v != nil {
			if _, isBool := v.(bool); !isBool {
				return fail(403, "Invalid request field(s): Request."+k)
			}
		}
	}
	to, cc, bcc := addrs(m["To"]), addrs(m["Cc"]), addrs(m["Bcc"])
	all := slices.Concat(to, cc, bcc)
	if len(all) == 0 {
		return fail(300, "Zero recipients specified.")
	}
	if len(all) > 50 {
		return fail(300, "Maximum of 50 recipients allowed per email message.")
	}
	for _, field := range []string{"To", "Cc", "Bcc"} {
		for _, a := range addrs(m[field]) {
			if !validAddr(a) {
				return fail(300, "Error parsing '"+field+"': Illegal email address '"+clip(redact(a), 100)+"'. It must contain the '@' symbol.")
			}
		}
	}
	if code, bad := pmCheckFields(m); bad != "" {
		return fail(code, bad)
	}
	if needBody && str(m["HtmlBody"]) == "" && str(m["TextBody"]) == "" {
		return fail(300, "Provide either 'TextBody' or 'HtmlBody' (or both).")
	}
	stream, bad := p.sendStream(m)
	if bad != nil {
		return bad, false
	}
	if senders := p.srv.cfg.Senders; len(senders) > 0 && !pmConfirmedSender(senders, str(m["From"])) {
		return fail(400, "The 'From' address you supplied ("+clip(redact(bare(str(m["From"]))), 200)+") is not a Sender Signature on your account. Please add and confirm this address in order to be able to use it in the 'From' field of your messages.")
	}
	var inactive, active []string
	for _, a := range all {
		if _, ok := p.suppressedOn(stream, a); ok {
			inactive = append(inactive, bare(a))
		} else {
			active = append(active, a)
		}
	}
	if len(active) == 0 {
		return fail(406, "You tried to send to recipient(s) that have been marked as inactive. Found inactive addresses: "+redact(strings.Join(inactive, ", "))+". Inactive recipients are ones that have generated a hard bounce, a spam complaint, or a manual suppression.")
	}
	if len(p.outbound) >= pmMaxOutbound {
		return pmLogFull()
	}
	if p.outboundOther+pmOtherBytes(m) > pmOtherLimit {
		return pmBytesFull()
	}
	if orDefault(str(m["TrackLinks"]), "None") != "None" && len(p.tracked) >= pmMaxTracked {
		return fail(300, fmt.Sprintf("agnt mock: the Postmark mock holds %d tracking links, its limit, so this send was refused. Reset the mocks to go on.", pmMaxTracked))
	}
	if p.size() >= maxObjects {
		return fail(300, fmt.Sprintf("agnt mock: the Postmark mock holds %d bounces, suppressions and templates, its limit, so this send was refused. Reset the mocks to go on.", maxObjects))
	}
	id := p.srv.set.ids.uuid()
	at := p.srv.set.Now()
	activeOf := func(l []string) []string {
		return slices.DeleteFunc(slices.Clone(l), func(a string) bool { return !slices.Contains(active, a) })
	}
	// The recipient sees links replaced by tracking links (TrackLinks); the
	// message the APIs report keeps the original.
	seenHTML, seenText := p.trackLinks(id, orDefault(str(m["TrackLinks"]), "None"), str(m["HtmlBody"]), str(m["TextBody"]))
	s := p.deliver(q, id, outbox.KindEmail, outbox.Message{From: str(m["From"]), To: activeOf(to), Cc: activeOf(cc), Bcc: activeOf(bcc), Subject: str(m["Subject"]), HTML: seenHTML, Text: seenText, ReplyTo: str(m["ReplyTo"]), Headers: hdrs})
	meta := m["Metadata"]
	if meta == nil {
		meta = object{}
	}
	msg := p.record(id, m, at, to, cc, bcc)
	for i, a := range active {
		kind := pmTestBounce(a, m["Headers"])
		if kind == nil && p.bounced(a) {
			kind = pmKindOf("HardBounce") // a playbook's chosen bounce
		}
		// One webhook per recipient, each with its own event id, so a
		// redeliver names one of them.
		eventID := id
		if i > 0 {
			eventID = id + "-" + strconv.Itoa(i+1)
		}
		if kind != nil {
			// Postmark reports a bounce when the receiving server gives up,
			// after the send was accepted (observed: about a minute for its
			// bounce-testing addresses). Until then the message is Sent and
			// the address still takes mail.
			s.Bounced = true
			raw := object{"Tag": m["Tag"], "From": m["From"], "Subject": m["Subject"]}
			p.bounceLater(func() { p.bounce(kind, raw, msg, a, stream, eventID, meta) })
			continue
		}
		msg.delivered = append(msg.delivered, strings.ToLower(bare(a)))
		ev := object{"Recipient": bare(a), "Type": "Delivered", "ReceivedAt": pmTime(at), "Details": object{"DeliveryMessage": "smtp;250 2.0.0 OK (agnt mock)", "DestinationServer": "", "DestinationIP": ""}}
		e := object{"RecordType": "Delivery", "MessageStream": stream, "ServerID": 1, "MessageID": id, "Recipient": bare(a), "Tag": str(m["Tag"]), "DeliveredAt": pmSubmitted(at), "Details": "smtp;250 2.0.0 OK (agnt mock)", "Metadata": pmRedactMeta(meta)}
		msg.events = append(msg.events, ev)
		p.emitPM(eventID, "Delivery", e)
	}
	out := object{"ErrorCode": 0, "Message": "OK", "MessageID": id, "SubmittedAt": pmSubmitted(at)}
	if q.Header.Get("X-Postmark-Server-Token") == "POSTMARK_API_TEST" {
		out["Message"] = "Test job accepted"
	}
	if len(inactive) > 0 {
		out["Message"] = "Message OK, but will not deliver to these inactive addresses: " + redact(strings.Join(inactive, ", "))
	}
	if v, ok := m["To"]; ok && v != nil && str(v) != "" {
		out["To"] = v // as sent, display names included (observed)
	}
	return out, true
}

// pmConfirmedSender reports whether from is one of the declared confirmed
// senders: an address, or "@domain" for a whole domain.
func pmConfirmedSender(senders []string, from string) bool {
	a := strings.ToLower(bare(from))
	_, domain, _ := strings.Cut(a, "@")
	for _, s := range senders {
		s = strings.ToLower(strings.TrimSpace(s))
		if s == a || strings.TrimPrefix(s, "@") == domain && strings.HasPrefix(s, "@") {
			return true
		}
	}
	return false
}

func (p *postmark) send(q *Req) Reply {
	if q.Form == nil {
		return pmErr(422, 402, "Invalid JSON")
	}
	if bad := p.gate(q, pmTo(q.Form)...); bad != nil {
		return *bad
	}
	r, ok := p.one(q, q.Form)
	if !ok {
		return Reply{Status: 422, Body: r}
	}
	return Reply{Status: 200, Body: r}
}

// pmTo is every recipient of a Postmark message.
func pmTo(m object) []string {
	return append(append(addrs(m["To"]), addrs(m["Cc"])...), addrs(m["Bcc"])...)
}

func (p *postmark) batch(q *Req) Reply {
	if q.List == nil {
		// Observed: an object or null instead of an array is "Invalid JSON".
		return pmErr(422, 402, "Invalid JSON")
	}
	if len(q.List) > 500 {
		return pmErr(422, 410, "You may only send up to 500 messages in a single batched request.")
	}
	for _, m := range q.List {
		if bad := p.gate(q, pmTo(asMap(m))...); bad != nil {
			return *bad
		}
	}
	// Observed: each message gets its own result, in order, and the batch
	// answers 200 whatever they are.
	out := []any{}
	for _, m := range q.List {
		mm := asMap(m)
		if mm == nil {
			out = append(out, object{"ErrorCode": 402, "Message": "Invalid JSON"})
			continue
		}
		if len(jsonBytes(mm)) > 10<<20 {
			// Postmark's documented limit is 10 MB per message, in a batch too.
			out = append(out, object{"ErrorCode": 300, "Message": "agnt mock: this message is over 10 MB, Postmark's limit per message."})
			continue
		}
		r, _ := p.one(q, mm)
		out = append(out, r)
	}
	return Reply{Status: 200, Body: out}
}

// --- Mailgun ----------------------------------------------------------

type mailgun struct {
	sender
	secret string
}

func (p *mailgun) Info() Info {
	return Info{Name: "mailgun", Title: "Mailgun", Kind: "email",
		Override: []string{"mailgun.js: mailgun.client({username: 'api', key, url})", "mailgun-go: mg.SetAPIBase(url)"},
		Webhooks: "The JSON body carries signature: {timestamp, token, signature}, HMAC-SHA256 of timestamp+token with the key in AGNT_MOCK_MAILGUN_WEBHOOK_SECRET",
		Limits:   []string{"Any domain is accepted", "MIME sends and templates are not supported"}}
}
func (p *mailgun) Env() [][2]string {
	return [][2]string{{envName(p.srv.cfg.Name) + "_WEBHOOK_SECRET", p.secret}}
}
func (p *mailgun) Ops() []Op {
	return []Op{{Method: "POST", Path: "/v3/{domain_name}/messages", Do: p.send}}
}
func (p *mailgun) Fail(q *Req, why Failure, status int, msg string) Reply {
	return Reply{Status: status, Body: object{"message": msg}}
}
func (p *mailgun) Before(q *Req) *Reply {
	if u, pw, ok := q.BasicAuth(); !ok || u != "api" || pw == "" {
		return &Reply{Status: 401, Raw: []byte("Forbidden"), Type: "text/plain"}
	}
	q.Note(keyNote)
	return nil
}

func (p *mailgun) send(q *Req) Reply {
	bad := func(m string) Reply { return Reply{Status: 400, Body: object{"message": m}} }
	if str(q.Form["template"]) != "" {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: Mailgun templates are not supported")
	}
	to := addrs(q.Form["to"])
	if str(q.Form["from"]) == "" {
		return bad("from parameter is missing")
	}
	if len(to) == 0 {
		return bad("to parameter is missing")
	}
	if !validAddr(str(q.Form["from"])) {
		return bad("from parameter is not a valid address. please check documentation")
	}
	for _, a := range to {
		if !validAddr(a) {
			return bad("to parameter is not a valid address. please check documentation")
		}
	}
	if str(q.Form["text"]) == "" && str(q.Form["html"]) == "" {
		return bad("Need at least one of 'text', 'html', 'amp-html' or 'template' parameters specified")
	}
	id := p.srv.set.Now().UTC().Format("20060102150405") + "." + p.srv.set.ids.str(hexes, 16) + "@" + q.Path["domain_name"]
	s := p.deliver(q, id, outbox.KindEmail, outbox.Message{From: str(q.Form["from"]), To: to, Cc: addrs(q.Form["cc"]), Bcc: addrs(q.Form["bcc"]), Subject: str(q.Form["subject"]), HTML: str(q.Form["html"]), Text: str(q.Form["text"]), ReplyTo: str(q.Form["h:Reply-To"])})
	vars := object{}
	for k, v := range q.Form {
		if n, ok := strings.CutPrefix(k, "v:"); ok {
			vars[n] = v
		}
	}
	for _, a := range s.To {
		at := p.srv.set.Now()
		data := object{"event": "delivered", "id": p.srv.set.ids.str(alnum, 22), "timestamp": float64(at.UnixMilli()) / 1000, "recipient": a, "log-level": "info", "user-variables": vars, "message": object{"headers": object{"message-id": id, "from": q.Form["from"], "to": strings.Join(to, ", "), "subject": q.Form["subject"]}}, "delivery-status": object{"code": 250, "message": "OK"}}
		if p.bounced(a) {
			s.Bounced = true
			data["event"], data["severity"], data["reason"], data["log-level"], data["delivery-status"] = "failed", "permanent", "bounce", "error", object{"code": 550, "message": "No such user (agnt mock)"}
		}
		t, tok := strconv.FormatInt(at.Unix(), 10), p.srv.set.ids.str(hexes, 50)
		h := hmac.New(sha256.New, []byte(p.secret))
		h.Write([]byte(t + tok))
		p.emit(str(data["id"]), str(data["event"]), "application/json", jsonBytes(object{"signature": object{"timestamp": t, "token": tok, "signature": hex.EncodeToString(h.Sum(nil))}, "event-data": data}), nil)
	}
	return Reply{Status: 200, Body: object{"id": "<" + id + ">", "message": "Queued. Thank you."}}
}

// --- Amazon SES v2 ----------------------------------------------------

type ses struct{ sender }

func (p *ses) Info() Info {
	return Info{Name: "ses", Title: "Amazon SES (API v2)", Kind: "email",
		Override: []string{"AWS SDKs and the CLI read AWS_ENDPOINT_URL_SESV2, which agnt sets for scripts it starts"},
		Limits:   []string{"Request signatures are not checked", "Bounce notifications go through SNS on AWS, so the mock sends no webhook. The bounce shows in the log", "SES API v1 and templates are not supported"}}
}
func (p *ses) Env() [][2]string { return [][2]string{{"AWS_ENDPOINT_URL_SESV2", p.srv.URL()}} }
func (p *ses) Ops() []Op {
	return []Op{{Method: "POST", Path: "/v2/email/outbound-emails", Do: p.send, Note: "Simple and Raw content; no templates."}}
}

func sesErr(status int, typ, msg string) Reply {
	return Reply{Status: status, Body: object{"message": msg}, Header: map[string]string{"x-amzn-ErrorType": typ}}
}

func (p *ses) Fail(q *Req, why Failure, status int, msg string) Reply {
	typ := "BadRequestException"
	switch {
	case status == 429:
		typ = "TooManyRequestsException"
		if why == FailFault {
			msg = "Maximum sending rate exceeded."
		}
	case status == 501:
		typ = "NotImplementedException"
	case status >= 500:
		typ = "InternalServiceErrorException"
	case status == 401:
		typ = "UnrecognizedClientException"
	}
	return sesErr(status, typ, msg)
}

func (p *ses) Before(q *Req) *Reply {
	if !strings.HasPrefix(q.Header.Get("Authorization"), "AWS4-HMAC-SHA256 ") {
		r := sesErr(403, "MissingAuthenticationTokenException", "Missing Authentication Token")
		return &r
	}
	return nil
}

func (p *ses) send(q *Req) Reply {
	dest := asMap(q.Form["Destination"])
	m := outbox.Message{From: str(q.Form["FromEmailAddress"]), To: addrs(dest["ToAddresses"]), Cc: addrs(dest["CcAddresses"]), Bcc: addrs(dest["BccAddresses"]), ReplyTo: strings.Join(addrs(q.Form["ReplyToAddresses"]), ", ")}
	content := asMap(q.Form["Content"])
	if raw := str(dig(content, "Raw", "Data")); raw != "" {
		b, err := base64.StdEncoding.DecodeString(raw)
		if err != nil {
			return sesErr(400, "BadRequestException", "Raw message data is not base64")
		}
		m = outbox.ParseEmail(b, m.From, slices.Concat(m.To, m.Cc, m.Bcc))
	} else if sm := asMap(content["Simple"]); sm != nil {
		m.Subject, m.Text, m.HTML = str(dig(sm, "Subject", "Data")), str(dig(sm, "Body", "Text", "Data")), str(dig(sm, "Body", "Html", "Data"))
		if m.Text == "" && m.HTML == "" {
			return sesErr(400, "BadRequestException", "Message body is required.")
		}
	} else if content["Template"] != nil {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: SES templates are not supported")
	} else {
		return sesErr(400, "BadRequestException", "Content is required.")
	}
	if len(m.To)+len(m.Cc)+len(m.Bcc) == 0 {
		return sesErr(400, "BadRequestException", "Missing required destination.")
	}
	if !validAddr(m.From) {
		return sesErr(400, "BadRequestException", "Missing or illegal From address.")
	}
	if bad := p.gateFailAddr(q, "bounce@simulator.amazonses.com", append(append(append([]string{}, m.To...), m.Cc...), m.Bcc...)...); bad != nil {
		return *bad
	}
	id := p.srv.set.ids.str(hexes, 16) + "-" + p.srv.set.ids.uuid() + "-000000"
	s := p.deliver(q, id, outbox.KindEmail, m)
	for _, a := range s.To {
		if p.bounced(a, "bounce@simulator.amazonses.com") {
			s.Bounced = true
			q.Note("%s bounces. On AWS the app hears of it through SNS, which is not simulated", a)
		}
	}
	return Reply{Status: 200, Body: object{"MessageId": id}}
}

// --- Twilio -----------------------------------------------------------

type twilio struct {
	sender
	// token signs callbacks: Twilio signs with the account's auth token, which
	// the app sends on every call.
	token string
}

func (p *twilio) Info() Info {
	return Info{Name: "twilio", Title: "Twilio SMS", Kind: "sms",
		Override: []string{"Calls you write yourself: use the mock's URL in place of https://api.twilio.com", "Twilio's libraries have no base URL setting. Each takes a custom HTTP client (httpClient in Node, http_client in Python), which can send the request to the mock's host"},
		Webhooks: "StatusCallback: X-Twilio-Signature, base64 HMAC-SHA1 of the URL and sorted parameters with your auth token",
		Limits:   []string{"Messages only. No calls, Verify or Messaging Services", "A StatusCallback is sent only to the app or webhook URL in .agnt.kdl"}}
}
func (p *twilio) Env() [][2]string { return nil }
func (p *twilio) Ops() []Op {
	return []Op{
		{Method: "POST", Path: "/2010-04-01/Accounts/{AccountSid}/Messages.json", Do: p.send, Note: "No media or Messaging Services."},
		{Method: "GET", Path: "/2010-04-01/Accounts/{AccountSid}/Messages/{Sid}.json", Do: p.get},
	}
}

func twErr(status, code int, msg string) Reply {
	return Reply{Status: status, Body: object{"code": code, "message": msg, "more_info": "https://www.twilio.com/docs/errors/" + strconv.Itoa(code), "status": status}}
}

func (p *twilio) Fail(q *Req, why Failure, status int, msg string) Reply {
	code := 20000 + status
	switch status {
	case 401:
		code = 20003
	case 404:
		code = 20404
	case 429:
		code = 20429
	}
	return twErr(status, code, msg)
}

func (p *twilio) Before(q *Req) *Reply {
	u, t, ok := q.BasicAuth()
	if !ok || t == "" || q.Path["AccountSid"] != "" && !strings.HasPrefix(u, "SK") && u != q.Path["AccountSid"] {
		r := twErr(401, 20003, "Authenticate")
		return &r
	}
	p.token = t
	q.Note(keyNote)
	return nil
}

// twMagic are Twilio's documented test numbers.
var twMagic = map[string]map[string]Reply{
	"From": {
		"+15005550001": twErr(400, 21212, "Invalid From Number (caller ID): +15005550001"),
		"+15005550007": twErr(400, 21606, "The 'From' phone number provided (+15005550007) is not a valid message-capable Twilio phone number for this destination."),
		"+15005550008": twErr(429, 21611, "SMS queue is full."),
	},
	"To": {
		"+15005550001": twErr(400, 21211, "Invalid 'To' Phone Number: +15005550001"),
		"+15005550002": twErr(400, 21612, "The 'To' phone number: +15005550002, is not currently reachable using the 'From' phone number"),
		"+15005550003": twErr(400, 21408, "Permission to send an SMS has not been enabled for the region indicated by the 'To' number: +15005550003."),
		"+15005550004": twErr(400, 21610, "Attempt to send to unsubscribed recipient"),
		"+15005550009": twErr(400, 21614, "'To' number is not a valid mobile number: +15005550009"),
	},
}

func (p *twilio) send(q *Req) Reply {
	to, from, body := str(q.Form["To"]), str(q.Form["From"]), str(q.Form["Body"])
	if q.Form["MessagingServiceSid"] != nil || q.Form["MediaUrl"] != nil || q.Form["ContentSid"] != nil {
		return p.Fail(q, FailUnsupported, 501, "agnt mock: MessagingServiceSid, MediaUrl and ContentSid are not supported")
	}
	if to == "" {
		return twErr(400, 21604, "A 'To' phone number is required.")
	}
	if from == "" {
		return twErr(400, 21603, "A 'From' phone number is required.")
	}
	if body == "" {
		return twErr(400, 21602, "Message body is required.")
	}
	if len([]rune(body)) > 1600 {
		return twErr(400, 21617, "The concatenated message body exceeds the 1600 character limit.")
	}
	for field, v := range map[string]string{"From": from, "To": to} {
		if r, ok := twMagic[field][v]; ok {
			if !p.srv.advanced() {
				return p.srv.proRefused(q, "the Twilio magic failure numbers")
			}
			return r
		}
	}
	if !strings.HasPrefix(to, "+") || len(onlyDigits(to)) < 8 || len(onlyDigits(to)) > 15 {
		return twErr(400, 21211, "Invalid 'To' Phone Number: "+clip(redact(to), 40))
	}
	sid := "SM" + p.srv.set.ids.str(hexes, 32)
	s := p.deliver(q, sid, outbox.KindSMS, outbox.Message{From: from, To: []string{to}, Text: body, Subject: clip(body, 80)})
	now := p.srv.set.Now().UTC().Format(time.RFC1123Z)
	acct := q.Path["AccountSid"]
	segs := (len([]rune(body)) + 152) / 153
	if len([]rune(body)) <= 160 {
		segs = 1
	}
	m := object{"sid": sid, "account_sid": acct, "api_version": "2010-04-01", "body": body, "date_created": now, "date_sent": nil, "date_updated": now, "direction": "outbound-api",
		"error_code": nil, "error_message": nil, "from": from, "messaging_service_sid": nil, "num_media": "0", "num_segments": strconv.Itoa(segs), "price": nil, "price_unit": "USD", "status": "queued",
		"subresource_uris": object{"media": "/2010-04-01/Accounts/" + acct + "/Messages/" + sid + "/Media.json"}, "to": to, "uri": "/2010-04-01/Accounts/" + acct + "/Messages/" + sid + ".json"}
	answer := clone(m)
	last := "delivered"
	if p.bounced(to) {
		last, s.Bounced = "undelivered", true
		m["error_code"], m["error_message"] = 30003, "Unreachable destination handset"
	}
	m["status"], m["date_sent"] = last, now
	p.byID[sid] = m
	cb := str(q.Form["StatusCallback"])
	if cb == "" {
		cb = p.srv.cfg.Webhook
	}
	if cb != "" && cb != p.srv.cfg.Webhook && !(p.srv.set.opts.App != "" && sameOrigin(cb, p.srv.set.opts.App)) {
		q.Note("StatusCallback was not called: %s is not the app or webhook URL in .agnt.kdl", clip(cb, 120))
		cb = ""
	}
	for _, st := range []string{"sent", last} {
		v := url.Values{"MessageSid": {sid}, "SmsSid": {sid}, "AccountSid": {acct}, "From": {from}, "To": {to}, "MessageStatus": {st}, "SmsStatus": {st}, "ApiVersion": {"2010-04-01"}}
		if st == "undelivered" {
			v.Set("ErrorCode", "30003")
		}
		tok, target := p.token, cb
		p.srv.set.hooks.Emit(&Event{ID: sid, Service: p.srv.cfg.Name, Type: "message." + st, URL: cb, Body: []byte(v.Encode()), CType: "application/x-www-form-urlencoded",
			Sign: func([]byte, time.Time) map[string]string {
				return map[string]string{"X-Twilio-Signature": twilioSign(tok, target, v)}
			}})
	}
	return Reply{Status: 201, Body: answer}
}

func twilioSign(token, target string, v url.Values) string {
	h := hmac.New(sha1.New, []byte(token))
	h.Write([]byte(target))
	keys := make([]string, 0, len(v))
	for k := range v {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	for _, k := range keys {
		h.Write([]byte(k + v.Get(k)))
	}
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

func (p *twilio) get(q *Req) Reply {
	if m := p.byID[q.Path["Sid"]]; m != nil {
		return Reply{Status: 200, Body: m}
	}
	return twErr(404, 20404, "The requested resource "+clip(redact(q.URL.Path), 120)+" was not found")
}
