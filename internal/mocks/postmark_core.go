package mocks

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Postmark's recipient state, streams, server and dumps. Every behaviour here
// is backed by docs/mocks/postmark-observed.md: an observation on a Postmark
// sandbox server (fixtures in testdata/postmark/) or a sentence in Postmark's
// developer docs.

// pmKind is one bounce type: its Bounce API Type, TypeCode, Name and
// Description as observed on sandbox (testdata/postmark/Q3_bounce_list.json),
// and SpamComplaint and InboundError from the Bounce API's type table.
type pmKind struct {
	Type        string
	Code        int
	Name, Desc  string
	CanActivate bool
}

var pmKinds = []pmKind{
	{"HardBounce", 1, "Hard bounce", "The server was unable to deliver your message (ex: unknown user, mailbox not found).", true},
	{"Transient", 2, "Message delayed", "The server could not temporarily deliver your message (ex: Message is delayed due to network troubles).", true},
	{"Unsubscribe", 16, "Unsubscribe request", "Unsubscribe or Remove request.", true},
	{"Subscribe", 32, "Subscribe request", "Subscribe request from someone wanting to get added to the mailing list.", true},
	{"AutoResponder", 64, "Auto responder", "Automatic email responder (ex: \"Out of Office\" or \"On Vacation\").", true},
	{"AddressChange", 128, "Address change", "The recipient has requested an address change.", true},
	{"DnsError", 256, "DNS error", "A temporary DNS error.", true},
	{"SpamNotification", 512, "Spam notification", "The message was delivered, but was either blocked by the user, or classified as spam, bulk mail, or had rejected content.", true},
	{"OpenRelayTest", 1024, "Open relay test", "The NDR is actually a test email message to see if the mail server is an open relay.", true},
	{"Unknown", 2048, "Unknown", "Unable to classify the NDR.", true},
	{"SoftBounce", 4096, "Soft bounce", "Unable to temporarily deliver message (i.e. mailbox full, account disabled, exceeds quota, out of disk space).", true},
	{"VirusNotification", 8192, "Virus notification", "The bounce is actually a virus notification warning about a virus/code infected message.", true},
	{"ChallengeVerification", 16384, "Spam challenge verification", "The bounce is a challenge asking for verification you actually sent the email. Typcial challenges are made by Spam Arrest, or MailFrontier Matador.", true},
	{"BadEmailAddress", 100000, "Invalid email address", "The address is not a valid email address.", true},
	{"SpamComplaint", 100001, "Spam complaint", "The subscriber explicitly marked this message as spam.", false},
	{"ManuallyDeactivated", 100002, "Manually deactivated", "The email was manually deactivated.", true},
	{"Unconfirmed", 100003, "Registration not confirmed", "The subscriber has not clicked on the confirmation link upon registration or import.", true},
	{"Blocked", 100006, "ISP block", "Blocked from this ISP due to content or blacklisting.", true},
	{"SMTPApiError", 100007, "SMTP API error", "An error occurred while accepting an email through the SMTP API.", false},
	{"InboundError", 100008, "Processing failed", "Unable to deliver inbound message to destination inbound hook.", true},
	{"DMARCPolicy", 100009, "DMARC Policy", "Email rejected due DMARC Policy.", true},
	{"TemplateRenderingFailed", 100010, "Template rendering failed", "An error occurred while attempting to render your template.", true},
}

func pmKindOf(typ string) *pmKind {
	for i := range pmKinds {
		if strings.EqualFold(pmKinds[i].Type, typ) {
			return &pmKinds[i]
		}
	}
	return nil
}

// pmBounceDomain is Postmark's documented black-hole domain for fake bounces.
const pmBounceDomain = "bounce-testing.postmarkapp.com"

// pmTestBounce is the bounce a send to addr produces, or nil.
//
//   - <type>@bounce-testing.postmarkapp.com, any case, underscores ignored,
//     bounces with that type (observed for every type but InboundError, which
//     produced no bounce, and SpamComplaint, which produced a HardBounce: Postmark
//     documents that fake SpamComplaints are not generated).
//   - any other address there with the X-PM-Bounce-Type header bounces with
//     the header's type (observed with SoftBounce).
//   - @inactive.agnt.test is agnt's own alias for a hard bounce.
func pmTestBounce(addr string, headers any) *pmKind {
	a := strings.ToLower(bare(addr))
	local, domain, _ := strings.Cut(a, "@")
	switch domain {
	case pmInactiveDomain:
		return pmKindOf("HardBounce")
	case pmBounceDomain:
	default:
		return nil
	}
	local = strings.ReplaceAll(local, "_", "")
	if local == "spamcomplaint" {
		return pmKindOf("HardBounce")
	}
	if k := pmKindOf(local); k != nil {
		if k.Type == "InboundError" {
			return nil
		}
		return k
	}
	for _, h := range asList(headers) {
		if strings.EqualFold(str(asMap(h)["Name"]), "X-PM-Bounce-Type") {
			if k := pmKindOf(str(asMap(h)["Value"])); k != nil && k.Type != "SpamComplaint" && k.Type != "InboundError" {
				return k
			}
		}
	}
	return nil
}

// pmIsTestAddress reports whether a send to addr simulates a bounce: a Pro
// failure mode.
func pmIsTestAddress(addr string) bool {
	_, domain, _ := strings.Cut(strings.ToLower(bare(addr)), "@")
	return domain == pmBounceDomain || domain == pmInactiveDomain
}

// pmSupp is one suppression on one message stream.
type pmSupp struct {
	Reason, Origin string
	At             time.Time
	// under is the weaker suppression this one replaced (an unsubscribe a
	// hard bounce came on top of). Reactivating the bounce brings it back.
	under *pmSupp
}

func (p *postmark) suppressedOn(stream, email string) (pmSupp, bool) {
	s, ok := p.supp[stream][strings.ToLower(bare(email))]
	return s, ok
}

// pmSuppRank orders suppression reasons: a weaker one never replaces a
// stronger one, so an unsubscribe after a spam complaint keeps the complaint
// (which can never be lifted).
var pmSuppRank = map[string]int{"ManualSuppression": 1, "HardBounce": 2, "SpamComplaint": 3}

func (p *postmark) suppress(stream, email, reason, origin string, at time.Time) (changed bool) {
	if have, ok := p.suppressedOn(stream, email); ok && pmSuppRank[have.Reason] >= pmSuppRank[reason] {
		return false
	}
	if p.supp == nil {
		p.supp = map[string]map[string]pmSupp{}
	}
	if p.supp[stream] == nil {
		p.supp[stream] = map[string]pmSupp{}
	}
	next := pmSupp{Reason: reason, Origin: origin, At: at}
	if have, ok := p.suppressedOn(stream, email); ok {
		next.under = &have
	}
	p.supp[stream][strings.ToLower(bare(email))] = next
	return true
}

// unsuppress lifts a suppression and marks the address's bounces on that
// stream active again: "Deleting a HardBounce suppression is the equivalent of
// reactivating the associated Bounce" (Suppressions API).
//
// It reports whether the address is now free to receive mail: reactivating a
// hard bounce lifts the bounce, not an unsubscribe that was there before it,
// which comes back, so the address stays suppressed for that.
func (p *postmark) unsuppress(stream, email string) (free bool) {
	e := strings.ToLower(bare(email))
	free = true
	if s, ok := p.supp[stream][e]; ok && s.under != nil && s.Reason == "HardBounce" {
		p.supp[stream][e] = *s.under
		free = false
	} else {
		delete(p.supp[stream], e)
	}
	// The hard bounces themselves are reactivated either way.
	for _, b := range p.bounceLog {
		if b.email == e && str(b.info["MessageStream"]) == stream && (free || b.info["Type"] == "HardBounce") {
			b.info["Inactive"] = false
		}
	}
	return free
}

func (p *postmark) suppressionCount() int {
	n := 0
	for _, m := range p.supp {
		n += len(m)
	}
	return n
}

// --- message streams ---

type pmStream struct{ ID, Name, Desc, Type string }

// streams are the server's message streams: Postmark's three defaults and any
// declared in .agnt.kdl (mocks.services.postmark.streams), which are
// transactional.
func (p *postmark) streams() []pmStream {
	out := []pmStream{
		{"inbound", "Default Inbound Stream", "Default stream used for receiving inbound messages", "Inbound"},
		{"outbound", "Default Transactional Stream", "Default stream used for sending transactional messages", "Transactional"},
		{"broadcast", "Default Broadcast Stream", "Default stream used for sending broadcast messages", "Broadcasts"},
	}
	for _, id := range p.srv.cfg.Streams {
		if !slices.ContainsFunc(out, func(s pmStream) bool { return s.ID == id }) {
			out = append(out, pmStream{id, id, "", "Transactional"})
		}
	}
	return out
}

func (p *postmark) stream(id string) *pmStream {
	for _, s := range p.streams() {
		if s.ID == id {
			return &s
		}
	}
	return nil
}

// sendStream checks a send's MessageStream: 1235 when it does not exist, 1236
// for the inbound stream (both observed).
func (p *postmark) sendStream(m object) (string, object) {
	id := orDefault(str(m["MessageStream"]), "outbound")
	s := p.stream(id)
	if s == nil {
		return id, object{"ErrorCode": 1235, "Message": "The stream provided: '" + clip(redact(id), 100) + "' does not exist on this server."}
	}
	if s.Type == "Inbound" {
		return id, object{"ErrorCode": 1236, "Message": "Sending is not supported for stream type: 'Inbound'."}
	}
	return id, nil
}

func (s pmStream) view() object {
	return object{"ID": s.ID, "ServerID": 1, "Name": s.Name, "Description": nullable(s.Desc), "MessageStreamType": s.Type, "CreatedAt": "2026-01-01T00:00:00-05:00",
		"UpdatedAt": nil, "ArchivedAt": nil, "ExpectedPurgeDate": nil, "SubscriptionManagementConfiguration": object{"UnsubscribeHandlingType": "None"}}
}

func (p *postmark) listStreams(q *Req) Reply {
	f, bad := p.pmQuery(q, "MessageStreamType", "IncludeArchivedStreams")
	if bad != nil {
		return *bad
	}
	typ := orDefault(f["MessageStreamType"], "All")
	out := []any{}
	for _, s := range p.streams() {
		if strings.EqualFold(typ, "All") || strings.EqualFold(typ, s.Type) {
			out = append(out, s.view())
		}
	}
	return Reply{Status: 200, Body: object{"MessageStreams": out, "TotalCount": len(out)}}
}

func (p *postmark) getStream(q *Req) Reply {
	s := p.stream(q.Path["stream"])
	if s == nil {
		return pmErr(422, 1226, "The message stream for the provided 'ID' was not found.")
	}
	return Reply{Status: 200, Body: s.view()}
}

// --- suppressions API ---

func (p *postmark) suppressionStream(q *Req) (string, *Reply) {
	id := q.Path["stream"]
	if p.stream(id) == nil {
		r := pmErr(422, 1226, "The message stream for the provided 'ID' was not found.")
		return "", &r
	}
	return id, nil
}

func (p *postmark) suppressionDump(q *Req) Reply {
	stream, bad := p.suppressionStream(q)
	if bad != nil {
		return *bad
	}
	f, bad := p.pmQuery(q, "SuppressionReason", "Origin", "fromdate", "todate", "EmailAddress")
	if bad != nil {
		return *bad
	}
	from, to, bad := pmDates(f, 0)
	if bad != nil {
		return *bad
	}
	type row struct {
		email string
		s     pmSupp
	}
	var rows []row
	for e, s := range p.supp[stream] {
		switch {
		case f["SuppressionReason"] != "" && !strings.EqualFold(f["SuppressionReason"], s.Reason),
			f["Origin"] != "" && !strings.EqualFold(f["Origin"], s.Origin),
			f["EmailAddress"] != "" && !strings.EqualFold(bare(f["EmailAddress"]), e),
			!inRange(s.At, from, to):
			continue
		}
		rows = append(rows, row{e, s})
	}
	slices.SortFunc(rows, func(a, b row) int { return a.s.At.Compare(b.s.At) })
	out := []any{}
	for _, r := range rows {
		out = append(out, object{"EmailAddress": r.email, "SuppressionReason": r.s.Reason, "Origin": r.s.Origin, "CreatedAt": r.s.At.In(pmZone()).Format("2006-01-02T15:04:05-07:00")})
	}
	return Reply{Status: 200, Body: object{"Suppressions": out}}
}

func (p *postmark) suppressionList(q *Req) ([]string, *Reply) {
	list, ok := q.Form["Suppressions"].([]any)
	if !ok {
		r := pmErr(422, 300, "The 'Suppressions' array is required.")
		return nil, &r
	}
	if len(list) > 50 {
		r := pmErr(422, 300, "At most 50 suppressions can be changed in one call.")
		return nil, &r
	}
	var out []string
	for _, x := range list {
		out = append(out, str(asMap(x)["EmailAddress"]))
	}
	return out, nil
}

func (p *postmark) suppressionCreate(q *Req) Reply {
	stream, bad := p.suppressionStream(q)
	if bad != nil {
		return *bad
	}
	list, bad := p.suppressionList(q)
	if bad != nil {
		return *bad
	}
	out := []any{}
	for _, e := range list {
		switch {
		case !validAddr(e):
			out = append(out, object{"EmailAddress": e, "Status": "Failed", "Message": "An invalid email address was provided."})
		case p.suppressionCount() >= maxObjects:
			out = append(out, object{"EmailAddress": e, "Status": "Failed", "Message": fmt.Sprintf("agnt mock: this mock holds at most %d suppressions; reset the mocks to go on.", maxObjects)})
		default:
			if _, already := p.suppressedOn(stream, e); !already {
				p.suppress(stream, e, "ManualSuppression", "Customer", p.srv.set.Now())
				p.subscriptionChange(stream, e, "", true, "ManualSuppression", "Customer")
			}
			out = append(out, object{"EmailAddress": e, "Status": "Suppressed", "Message": nil})
		}
	}
	return Reply{Status: 200, Body: object{"Suppressions": out}}
}

func (p *postmark) suppressionDelete(q *Req) Reply {
	stream, bad := p.suppressionStream(q)
	if bad != nil {
		return *bad
	}
	list, bad := p.suppressionList(q)
	if bad != nil {
		return *bad
	}
	out := []any{}
	for _, e := range list {
		s, ok := p.suppressedOn(stream, e)
		switch {
		case !validAddr(e):
			out = append(out, object{"EmailAddress": e, "Status": "Failed", "Message": "An invalid email address was provided."})
		case ok && s.Reason == "SpamComplaint":
			// "SpamComplaint suppressions cannot be deleted" (Suppressions API).
			out = append(out, object{"EmailAddress": e, "Status": "Failed", "Message": "You do not have the required authority to change this suppression."})
		default:
			// Deleting one that does not exist answers Deleted, as Postmark's
			// documented example does for not.suppressed@.
			if ok && p.unsuppress(stream, e) {
				p.subscriptionChange(stream, e, "", false, "", "Customer")
			}
			out = append(out, object{"EmailAddress": e, "Status": "Deleted", "Message": nil})
		}
	}
	return Reply{Status: 200, Body: object{"Suppressions": out}}
}

// --- server ---

func (p *postmark) getServer(q *Req) Reply {
	return Reply{Status: 200, Body: object{"ID": 1, "Name": "agnt mock", "ApiTokens": []any{"POSTMARK_API_TEST"}, "Color": "green", "SmtpApiActivated": true, "RawEmailEnabled": false,
		"DeliveryType": "Live", "ServerLink": "https://account.postmarkapp.com/servers/1/streams", "InboundAddress": "agntmock@inbound.postmarkapp.com", "InboundHookUrl": "",
		"BounceHookUrl": "", "OpenHookUrl": "", "DeliveryHookUrl": "", "PostFirstOpenOnly": false, "InboundDomain": "", "InboundHash": "agntmock", "InboundSpamThreshold": 0,
		"TrackOpens": false, "TrackLinks": "None", "IncludeBounceContentInHook": false, "ClickHookUrl": "", "EnableSmtpApiErrorHooks": false}}
}

// --- dumps ---

// pmMIME is a message's raw source as the details' Body and the dump show it:
// built from what was captured, with Postmark's X-PM headers.
func pmMIME(m *pmMessage) string {
	var b strings.Builder
	w := func(k, v string) {
		if v != "" {
			b.WriteString(k + ": " + strings.NewReplacer("\r", " ", "\n", " ").Replace(v) + "\r\n")
		}
	}
	w("From", m.from)
	w("Date", m.at.UTC().Format(time.RFC1123Z))
	w("Subject", m.subject)
	w("Message-Id", "<"+m.id+"@agnt.mock>")
	w("To", strings.Join(m.to, ", "))
	w("Cc", strings.Join(m.cc, ", "))
	w("X-PM-Message-Id", m.id)
	w("X-PM-Tag", m.tag)
	b.WriteString("MIME-Version: 1.0\r\n")
	switch {
	case m.text != "" && m.html != "":
		b.WriteString("Content-Type: multipart/alternative; boundary=\"agnt-mock\"\r\n\r\n--agnt-mock\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n" + m.text + "\r\n--agnt-mock\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n" + m.html + "\r\n--agnt-mock--\r\n")
	case m.html != "":
		b.WriteString("Content-Type: text/html; charset=UTF-8\r\n\r\n" + m.html + "\r\n")
	default:
		b.WriteString("Content-Type: text/plain; charset=UTF-8\r\n\r\n" + m.text + "\r\n")
	}
	return b.String()
}

func (p *postmark) outboundDump(q *Req) Reply {
	m := p.message(q.Path["messageid"])
	if m == nil {
		return pmErr(422, 701, "This message was not found.")
	}
	return Reply{Status: 200, Body: object{"Body": pmMIME(m)}}
}

// pmBounceDump is a bounce's raw delivery report, as GET /bounces/{id}
// (Content) and the dump (Body) show it.
func pmBounceDump(b *pmBounce) string {
	return "From: postmaster@agnt.mock\r\nSubject: Delivery report\r\nContent-Type: text/plain\r\n\r\nagnt mock: " + str(b.info["Type"]) + " for " + b.email + " (" + str(b.info["Details"]) + ")\r\n"
}

func (p *postmark) bounceDump(q *Req) Reply {
	b, bad := p.bounceByID(q)
	if bad != nil {
		return *bad
	}
	body := ""
	if b.info["DumpAvailable"] == true {
		body = pmBounceDump(b)
	}
	return Reply{Status: 200, Body: object{"Body": body}}
}

func pmBounceIDText(id int64) string { return strconv.FormatInt(id, 10) }
