package mocks

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"net/mail"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Postmark's Messages API (search, details, dump) and Bounce API, built from
// what the mock captured. Field names, order, time formats, matching rules and
// error texts are as observed on a Postmark sandbox server
// (docs/mocks/postmark-observed.md, fixtures in testdata/postmark/).

// pmMessage is one captured send as the Messages API reports it.
type pmMessage struct {
	id   string
	at   time.Time
	view object // OutboundMessageDetail
	text string
	html string
	meta any // the Metadata as sent, for metadata_ search; view holds it redacted
	// The fields searches match, as sent: view holds them cut and redacted.
	from, subject, tag, stream string
	to, cc                     []string
	recipients                 []string // lower-cased bare addresses
	delivered                  []string // the recipients that were not inactive
	trackOpens                 bool
	trackLinks                 string
	events                     []object
	opens, clicks              []object
	size                       int // bytes counted toward pmOutboundBytes
	// htmlLinks and textLinks are the links of each part as sent, kept
	// when the bodies are dropped, so a click can only name a link the
	// message had.
	htmlLinks, textLinks []string
	linksCut             bool // more than maxLinks in a part
}

// pmBounce is one bounce as the Bounce API reports it.
type pmBounce struct {
	id    int64
	at    time.Time
	email string // lower-cased bare address
	info  object // BounceInfoResponse, without Content
}

// pmPairs lists a To, Cc or Bcc field as Postmark does: each address with its
// display name, "" when it has none (observed).
func pmPairs(v any) []any {
	out := []any{}
	for _, x := range asList(v) {
		s := str(x)
		l, err := mail.ParseAddressList(s)
		if err != nil {
			if s != "" {
				out = append(out, object{"Email": strings.TrimSpace(s), "Name": ""})
			}
			continue
		}
		for _, a := range l {
			out = append(out, object{"Email": a.Address, "Name": redact(clip(a.Name, 200))})
		}
	}
	return out
}

// pmFromView is From as search shows it: "<address>" when there is no display
// name (observed), "Name <address>" when there is one.
func pmFromView(from string) string {
	a, err := mail.ParseAddress(from)
	if err != nil {
		return redact(clip(from, 1000))
	}
	if a.Name == "" {
		return "<" + a.Address + ">"
	}
	return redact(clip(a.Name, 200)) + " <" + a.Address + ">"
}

// pmOutboundBytes caps the text and HTML the outbound log holds in all. Past
// it the oldest messages lose their bodies, each replaced by a marker; the
// message itself stays, so search and details still find it. A variable so
// tests can lower it.
var pmOutboundBytes = 64 << 20

const (
	// pmBodyDropped replaces a body dropped to stay under pmOutboundBytes.
	pmBodyDropped = "[agnt mock: this body was dropped to keep the mock under 64 MB of message bodies; the message itself is kept]"
)

// pmMaxOutbound is how many messages the outbound log holds. A send past it is
// refused loudly (pmLogFull): dropping an old message would make a search miss
// a send the mock accepted. A variable so tests can lower it.
var pmMaxOutbound = 10000

// pmOtherLimit caps what a kept message holds besides its bodies (From,
// Subject, Metadata, its links), which are never dropped: past it a send is
// refused loudly, like pmMaxOutbound.
var pmOtherLimit = 32 << 20

// pmOtherBytes is what a message keeps besides its bodies.
func pmOtherBytes(m object) int {
	meta, _ := json.Marshal(m["Metadata"])
	n := len(str(m["From"])) + len(str(m["Subject"])) + len(str(m["Tag"])) + len(meta)
	for _, l := range slices.Concat(messageLinksOf(str(m["HtmlBody"]), ""), messageLinksOf("", str(m["TextBody"]))) {
		n += len(l)
	}
	return n
}

// pmBytesFull refuses a send when what kept messages hold besides their
// bodies (pmOtherLimit) is used up.
func pmBytesFull() (object, bool) {
	return pmFail(300, fmt.Sprintf("agnt mock: the Postmark mock's kept messages hold %d MB of senders, subjects, metadata and links, its limit, so this send was refused rather than forgetting older ones. Reset the mocks to go on.", pmOtherLimit>>20))
}

func pmLogFull() (object, bool) {
	return pmFail(300, fmt.Sprintf("agnt mock: the Postmark mock has recorded %d messages, its limit, so this send was refused rather than forgetting older ones (a lost-response check must be able to find every send). Reset the mocks to go on.", pmMaxOutbound))
}

// record keeps a captured send for the Messages API. The caller has checked
// there is room (pmMaxOutbound).
func (p *postmark) record(id string, m object, at time.Time, to, cc, bcc []string) *pmMessage {
	var recipients []any
	var lower []string
	for _, a := range slices.Concat(to, cc, bcc) {
		recipients = append(recipients, bare(a))
		lower = append(lower, strings.ToLower(bare(a)))
	}
	meta := m["Metadata"]
	if meta == nil {
		meta = object{}
	}
	trackLinks := orDefault(str(m["TrackLinks"]), "None")
	at = at.Truncate(time.Second) // Postmark's ReceivedAt has whole seconds (observed)
	msg := &pmMessage{id: id, at: at, meta: meta, from: str(m["From"]), subject: str(m["Subject"]), tag: str(m["Tag"]), stream: orDefault(str(m["MessageStream"]), "outbound"),
		to: to, cc: cc, recipients: lower, trackOpens: m["TrackOpens"] == true, trackLinks: trackLinks,
		text: redact(str(m["TextBody"])), html: redact(str(m["HtmlBody"])),
		view: object{"Tag": clip(str(m["Tag"]), 1000), "MessageID": id, "MessageStream": orDefault(str(m["MessageStream"]), "outbound"),
			"To": pmPairs(m["To"]), "Cc": pmPairs(m["Cc"]), "Bcc": pmPairs(m["Bcc"]), "Recipients": recipients,
			"ReceivedAt": pmTime(at), "From": pmFromView(str(m["From"])), "Subject": redact(clip(str(m["Subject"]), 2000)),
			"Attachments": pmAttachments(m["Attachments"]), "Status": "Sent", "TrackOpens": m["TrackOpens"] == true, "TrackLinks": trackLinks,
			"Metadata": pmRedactMeta(meta), "Sandboxed": false}}
	msg.size = len(msg.text) + len(msg.html)
	var cutH, cutT bool
	msg.htmlLinks, cutH = allLinks(str(m["HtmlBody"]), "")
	msg.textLinks, cutT = allLinks("", str(m["TextBody"]))
	msg.linksCut = cutH || cutT
	p.outboundOther += pmOtherBytes(m)
	p.outbound = append(p.outbound, msg)
	p.outboundBytes += msg.size
	// Over the byte budget: drop the oldest bodies, never the messages.
	for i := 0; p.outboundBytes > pmOutboundBytes && i < len(p.outbound)-1; i++ {
		o := p.outbound[i]
		if o.size == 0 {
			continue
		}
		p.outboundBytes -= o.size
		o.size = 0
		if o.text != "" {
			o.text = pmBodyDropped
		}
		if o.html != "" {
			o.html = pmBodyDropped
		}
	}
	return msg
}

func (p *postmark) message(id string) *pmMessage {
	for _, m := range p.outbound {
		if m.id == id {
			return m
		}
	}
	return nil
}

// pmAttachments lists a send's attachment names, as message details do.
func pmAttachments(v any) []any {
	out := []any{}
	for _, a := range asList(v) {
		if n := str(asMap(a)["Name"]); n != "" {
			out = append(out, redact(clip(n, 200)))
		}
	}
	return out
}

// recordBounce keeps a bounce for the Bounce API and returns its record.
func (p *postmark) recordBounce(k *pmKind, m object, msgID, email, stream string, at time.Time, inactive bool) *pmBounce {
	p.nextBounce++
	id := p.nextBounce
	info := object{"RecordType": "Bounce", "ID": id, "Type": k.Type, "TypeCode": k.Code, "Name": k.Name, "Tag": clip(str(m["Tag"]), 1000), "MessageID": msgID, "ServerID": 1,
		"MessageStream": stream, "Description": k.Desc, "Details": "agnt mock: simulated " + k.Name, "Email": bare(email), "From": redact(clip(bare(str(m["From"])), 1000)),
		"BouncedAt": at.UTC().Truncate(time.Second).Format(time.RFC3339), "DumpAvailable": true, "Inactive": inactive, "CanActivate": k.CanActivate,
		"Subject": redact(clip(str(m["Subject"]), 2000))}
	b := &pmBounce{id: id, at: at.Truncate(time.Second), email: strings.ToLower(bare(email)), info: info}
	p.bounceLog = append(p.bounceLog, b)
	return b
}

// pmInactiveDomain is agnt's own address for a recipient that hard-bounces
// and becomes inactive, like hardbounce@bounce-testing.postmarkapp.com.
const pmInactiveDomain = "inactive.agnt.test"

// gate refuses, on the free tier, a send that simulates a bounce: an address
// at the bounce-testing domain or the inactive domain. A playbook's chosen
// bounces are gated by the playbook itself.
func (p *postmark) gate(q *Req, to ...string) *Reply {
	if p.srv.advanced() {
		return nil
	}
	for _, a := range to {
		if pmIsTestAddress(a) {
			r := p.srv.proRefused(q, "the simulated-bounce address "+redact(bare(a)))
			return &r
		}
	}
	return nil
}

// pmZone is the time zone Postmark's API uses for dates in queries and
// answers: US Eastern. Without the zone database (Windows without Go's
// embedded tzdata), fixed UTC-5 is used and daylight saving is ignored.
var pmZone = sync.OnceValue(func() *time.Location {
	if z, err := time.LoadLocation("America/New_York"); err == nil {
		return z
	}
	return time.FixedZone("EST", -5*3600)
})

// pmRedactMeta is Metadata as the API shows it: each string value redacted.
func pmRedactMeta(v any) any {
	m, ok := v.(map[string]any)
	if !ok {
		return v
	}
	out := map[string]any{}
	for k, x := range m {
		if s, ok := x.(string); ok {
			x = redact(s)
		}
		out[k] = x
	}
	return out
}

// pmTime is a ReceivedAt as search shows it: Eastern, with its offset and
// seven fractional digits, all zero (observed).
func pmTime(t time.Time) string {
	return t.Truncate(time.Second).In(pmZone()).Format("2006-01-02T15:04:05.0000000Z07:00")
}

// pmSubmitted is a send reply's SubmittedAt: UTC, seven fractional digits
// (observed), as are the documented webhook timestamps.
func pmSubmitted(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.0000000Z") }

// pmForbidden are the attachment extensions the Email API refuses (Email API
// docs, "Forbidden File Types").
var pmForbidden = []string{"vbs", "exe", "bin", "bat", "chm", "com", "cpl", "crt", "hlp", "hta", "inf", "ins", "isp", "jse", "lnk", "mdb", "pcd", "pif", "reg", "scr", "sct", "shs", "vbe", "vba", "wsf", "wsh", "wsl", "msc", "msi", "msp", "mst"}

// pmCheckFields applies the Email API's limits a correct app can still hit at
// run time, with the observed codes and texts: Tag length, Metadata limits,
// attachment rules, TrackLinks values and body sizes. Malformed shapes are
// refused loudly with ErrorCode 403, as observed for a Metadata or Headers of
// the wrong type.
func pmCheckFields(m object) (int, string) {
	if v, ok := m["TrackLinks"]; ok && v != nil {
		if !slices.Contains([]string{"None", "HtmlAndText", "HtmlOnly", "TextOnly"}, str(v)) {
			return 300, "The value for 'TrackLinks' is not valid. Valid options are: null, 'None', 'HtmlAndText', 'HtmlOnly', 'TextOnly'"
		}
	}
	if utf8.RuneCountInString(str(m["Tag"])) > 1000 {
		return 300, "Invalid 'Tag' value. It should be up to 1000 characters in length."
	}
	for _, k := range []string{"TextBody", "HtmlBody"} {
		if len(str(m[k])) > 5<<20 {
			return 300, "The '" + k + "' is over 5 MB, Postmark's limit for it."
		}
	}
	for _, k := range []string{"Metadata", "Headers", "Attachments"} {
		v, ok := m[k]
		if !ok || v == nil {
			continue
		}
		_, isObj := v.(map[string]any)
		_, isList := v.([]any)
		if k == "Metadata" && !isObj || k != "Metadata" && !isList {
			return 403, "Invalid request field(s): Request." + k
		}
	}
	if mm, ok := m["Metadata"].(map[string]any); ok {
		if len(mm) > 10 {
			return 300, "Maximum of 10 metadata fields allowed per email message."
		}
		for _, k := range slices.Sorted(maps.Keys(mm)) {
			if s, isStr := mm[k].(string); utf8.RuneCountInString(k) > 20 || isStr && utf8.RuneCountInString(s) > 80 {
				return 300, "Invalid metadata content. Field names are limited to 20 characters and field values are limited to 80 characters in length. The '" + clip(redact(k), 40) + "' field in your metadata content exceeds these limits."
			}
		}
	}
	for _, h := range asList(m["Headers"]) {
		hm, ok := h.(map[string]any)
		if !ok {
			return 403, "Invalid request field(s): Request.Headers (agnt mock: each header is an object with Name and Value)"
		}
		if _, ok := hm["Name"].(string); !ok || str(hm["Name"]) == "" {
			return 403, "Invalid request field(s): Request.Headers (agnt mock: a header needs a Name)"
		}
		if v, ok := hm["Value"]; ok && v != nil {
			if _, isStr := v.(string); !isStr {
				return 403, "Invalid request field(s): Request.Headers (agnt mock: a header's Value is a string)"
			}
		}
	}
	for _, a := range asList(m["Attachments"]) {
		at := asMap(a)
		name := str(at["Name"])
		switch {
		case name == "":
			return 300, "Empty attachment name not allowed."
		case str(at["ContentType"]) == "":
			return 300, "You must provide attachment ContentType values."
		case slices.Contains(pmForbidden, strings.TrimPrefix(strings.ToLower(path.Ext(name)), ".")):
			return 411, "Attachment file type not allowed: '" + clip(redact(name), 100) + "'."
		}
		if _, err := base64.StdEncoding.DecodeString(str(at["Content"])); err != nil {
			return 300, "Invalid attachment content - illegal base64 string."
		}
	}
	return 0, ""
}

// pmQuery reads the query case-insensitively, as Postmark does. A parameter
// the mock does not know is refused (Postmark ignores it, which an app never
// relies on; a typo'd filter would otherwise match everything). A known name
// ending in "_" is a prefix (metadata_): the parameter keeps what follows as
// written. A value given twice is refused.
func (p *postmark) pmQuery(q *Req, known ...string) (map[string]string, *Reply) {
	out := map[string]string{}
	refuse := func(msg string) (map[string]string, *Reply) {
		q.unsupported = true
		r := p.srv.prov.Fail(q, FailUnsupported, 501, msg)
		return nil, &r
	}
	if _, err := url.ParseQuery(q.URL.RawQuery); err != nil {
		return refuse("agnt mock: the query string is malformed (" + clip(err.Error(), 80) + "), so nothing was searched")
	}
	for _, k := range slices.Sorted(maps.Keys(q.Query)) {
		v := q.Query[k]
		name := ""
		for _, n := range known {
			if strings.HasSuffix(n, "_") {
				if len(k) > len(n) && strings.EqualFold(k[:len(n)], n) {
					name = n + k[len(n):]
				}
			} else if strings.EqualFold(k, n) {
				name = n
			}
		}
		if name == "" {
			return refuse(fmt.Sprintf("agnt mock: the %s parameter is not one this endpoint takes, so nothing was searched (Postmark ignores an unknown parameter, which would make the search match everything). It takes: %s", clip(redact(k), 60), strings.Join(known, ", ")))
		}
		if _, dup := out[name]; dup || len(v) > 1 {
			return refuse(fmt.Sprintf("agnt mock: %s is given more than once, so nothing was searched", clip(redact(k), 60)))
		}
		if len(v) > 0 {
			out[name] = v[0]
		}
	}
	return out, nil
}

// pmPage reads count and offset with the observed rules and texts. what is
// "messages" or "bounces".
func pmPage(f map[string]string, code int, what string) (count, offset int, bad *Reply) {
	fail := func(msg string) (int, int, *Reply) { r := pmErr(422, code, msg); return 0, 0, &r }
	count, err1 := strconv.Atoi(f["count"])
	if f["count"] == "" || err1 != nil || count < 1 {
		return fail("Parameter 'count' is required but has been left out")
	}
	offset, err2 := strconv.Atoi(f["offset"])
	if f["offset"] == "" || err2 != nil || offset < 0 {
		return fail("Parameter 'offset' is required but has been left out")
	}
	if count > 500 {
		return fail("You may only request up to 500 " + what + " per call.")
	}
	if offset > 10000-count {
		if what == "bounces" {
			return fail("Count + Offset cannot exceed 10000 messages.")
		}
		return fail("The combination of count and offset is too large.")
	}
	return count, offset, nil
}

// pmDates reads fromdate and todate as US Eastern wall-clock time, ignoring
// any offset written on them (observed: a trailing Z did not make them UTC).
// A date-only todate runs to the end of that day. bad words the refusal.
func pmDates(f map[string]string, code int, bad ...func(param, value string) string) (from, to time.Time, refusal *Reply) {
	parse := func(s string, end bool) (time.Time, bool) {
		if s == "" {
			return time.Time{}, true
		}
		for _, layout := range []string{"2006-01-02T15:04:05Z07:00", "2006-01-02T15:04:05", "2006-01-02"} {
			if t, err := time.Parse(layout, s); err == nil {
				t = time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), pmZone())
				if layout == "2006-01-02" && end {
					t = t.AddDate(0, 0, 1).Add(-time.Nanosecond)
				}
				return t, true
			}
		}
		return time.Time{}, false
	}
	msg := func(param, value string) string { return "Parameter '" + param + "' should be date/time value" }
	if len(bad) > 0 {
		msg = bad[0]
	}
	var ok bool
	if from, ok = parse(f["fromdate"], false); !ok {
		r := pmErr(422, code, msg("fromdate", f["fromdate"]))
		return from, to, &r
	}
	if to, ok = parse(f["todate"], true); !ok {
		r := pmErr(422, code, msg("todate", f["todate"]))
		return from, to, &r
	}
	return from, to, nil
}

func inRange(t, from, to time.Time) bool {
	return (from.IsZero() || !t.Before(from)) && (to.IsZero() || !t.After(to))
}

// pmMetadataMatches applies every metadata_<key>=<value> filter, all of which
// must hold: key and value exact, case-sensitive (observed).
func pmMetadataMatches(f map[string]string, meta any) bool {
	for k, want := range f {
		key, ok := strings.CutPrefix(k, "metadata_")
		if !ok || want == "" {
			continue
		}
		got, present := asMap(meta)[key]
		if !present || str(got) != want {
			return false
		}
	}
	return true
}

// pmAddrParam reads recipient or fromemail: a whole address, or 422 700
// "Bad email address value" (observed for a partial one). Empty is no filter.
func pmAddrParam(f map[string]string, name string) (string, *Reply) {
	v := f[name]
	if v == "" {
		return "", nil
	}
	if !validAddr(v) {
		r := pmErr(422, 700, "Bad email address value for parameter '"+name+"'.")
		return "", &r
	}
	return strings.ToLower(bare(v)), nil
}

func (p *postmark) searchOutbound(q *Req) Reply {
	f, bad := p.pmQuery(q, "count", "offset", "recipient", "fromemail", "tag", "status", "fromdate", "todate", "subject", "messagestream", "metadata_")
	if bad != nil {
		return *bad
	}
	count, offset, bad := pmPage(f, 700, "messages")
	if bad != nil {
		return *bad
	}
	from, to, bad := pmDates(f, 700, func(param, v string) string {
		return "The value '" + clip(redact(v), 60) + "' is not valid for " + map[string]string{"fromdate": "FromDate", "todate": "ToDate"}[param] + "."
	})
	if bad != nil {
		return *bad
	}
	recipient, bad := pmAddrParam(f, "recipient")
	if bad != nil {
		return *bad
	}
	fromEmail, bad := pmAddrParam(f, "fromemail")
	if bad != nil {
		return *bad
	}
	st := strings.ToLower(f["status"])
	if st != "" && st != "sent" && st != "processed" && st != "queued" {
		return pmErr(422, 700, "agnt mock: status is queued, sent or processed (Postmark ignores another value and returns every message).")
	}
	stream := orDefault(f["messagestream"], "outbound")
	match := []any{}
	for _, m := range slices.Backward(p.outbound) {
		switch {
		case !inRange(m.at, from, to),
			f["tag"] != "" && f["tag"] != m.tag,
			st == "queued", // the mock sends at once
			fromEmail != "" && fromEmail != strings.ToLower(bare(m.from)),
			recipient != "" && !slices.Contains(m.recipients, recipient),
			f["subject"] != "" && !strings.EqualFold(f["subject"], m.subject),
			stream != m.stream,
			!pmMetadataMatches(f, m.meta):
			continue
		}
		match = append(match, m.view)
	}
	total := len(match)
	return Reply{Status: 200, Body: object{"TotalCount": total, "Messages": match[min(offset, total):min(offset+count, total)]}}
}

func (p *postmark) outboundDetails(q *Req) Reply {
	m := p.message(q.Path["messageid"])
	if m == nil {
		return pmErr(422, 701, "This message was not found.")
	}
	d := object{}
	maps.Copy(d, m.view)
	// Observed: a part the message did not have is left out.
	if m.text != "" {
		d["TextBody"] = m.text
	}
	if m.html != "" {
		d["HtmlBody"] = m.html
	}
	d["Body"] = pmMIME(m)
	events := append([]object(nil), m.events...)
	// MessageEvents' times are Eastern with an offset, like the delivery
	// events, and the summaries are worded as in the documented example.
	eastern := func(v any) string {
		if t, err := time.Parse(time.RFC3339Nano, str(v)); err == nil {
			return pmTime(t)
		}
		return str(v)
	}
	for _, o := range m.opens {
		events = append(events, object{"Recipient": o["Recipient"], "Type": "Opened", "ReceivedAt": eastern(o["ReceivedAt"]), "Details": object{"Summary": "Email opened with " + str(o["UserAgent"])}})
	}
	for _, c := range m.clicks {
		part := map[string]string{"HTML": "HTMLBody", "Text": "TextBody"}[str(c["ClickLocation"])]
		events = append(events, object{"Recipient": c["Recipient"], "Type": "LinkClicked", "ReceivedAt": eastern(c["ReceivedAt"]), "Details": object{"Summary": "Tracked Link '" + str(c["OriginalLink"]) + "' was clicked from the " + part + ".", "Link": c["OriginalLink"], "ClickLocation": c["ClickLocation"]}})
	}
	if events == nil {
		events = []object{}
	}
	d["MessageEvents"] = events
	return Reply{Status: 200, Body: d}
}

func (p *postmark) bounceByID(q *Req) (*pmBounce, *Reply) {
	raw := q.Path["bounceid"]
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		r := pmErr(422, 1002, "'bounceID' parameter required.")
		return nil, &r
	}
	for _, b := range p.bounceLog {
		if b.id == id {
			return b, nil
		}
	}
	r := pmErr(422, 1001, "Bounce '"+clip(raw, 30)+"' was not found.")
	return nil, &r
}

func (p *postmark) searchBounces(q *Req) Reply {
	f, bad := p.pmQuery(q, "count", "offset", "type", "inactive", "emailFilter", "messageID", "tag", "fromdate", "todate", "messagestream")
	if bad != nil {
		return *bad
	}
	count, offset, bad := pmPage(f, 1000, "bounces")
	if bad != nil {
		return *bad
	}
	from, to, bad := pmDates(f, 1000)
	if bad != nil {
		return *bad
	}
	if v := f["inactive"]; v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return pmErr(422, 1000, "Bad boolean value '"+clip(redact(v), 40)+"'.")
		}
		f["inactive"] = strconv.FormatBool(b)
	}
	if t := f["type"]; t != "" && pmKindOf(t) == nil {
		return pmErr(422, 1000, "Illegal bounce type value '"+clip(redact(t), 60)+"'.")
	}
	stream := orDefault(f["messagestream"], "outbound")
	match := []any{}
	for _, b := range slices.Backward(p.bounceLog) {
		switch {
		case !inRange(b.at, from, to),
			f["type"] != "" && !strings.EqualFold(f["type"], str(b.info["Type"])),
			f["inactive"] != "" && f["inactive"] != strconv.FormatBool(b.info["Inactive"] == true),
			f["emailFilter"] != "" && !strings.Contains(b.email, strings.ToLower(f["emailFilter"])),
			f["messageID"] != "" && f["messageID"] != str(b.info["MessageID"]),
			f["tag"] != "" && f["tag"] != str(b.info["Tag"]),
			stream != str(b.info["MessageStream"]):
			continue
		}
		match = append(match, b.info)
	}
	total := len(match)
	return Reply{Status: 200, Body: object{"TotalCount": total, "Bounces": match[min(offset, total):min(offset+count, total)]}}
}

func (p *postmark) getBounce(q *Req) Reply {
	b, bad := p.bounceByID(q)
	if bad != nil {
		return *bad
	}
	out := object{}
	maps.Copy(out, b.info)
	out["Content"] = pmBounceDump(b)
	return Reply{Status: 200, Body: out}
}

// activateBounce reactivates the bounced address. As observed: the reply is
// 200 with the bounce as it was before (still Inactive), a later read shows
// Inactive false and CanActivate true, a second activation and the activation
// of a bounce that was never inactive are 200, and a bounce whose CanActivate
// is false is 1003.
func (p *postmark) activateBounce(q *Req) Reply {
	b, bad := p.bounceByID(q)
	if bad != nil {
		return *bad
	}
	if b.info["CanActivate"] != true {
		return pmErr(422, 1003, "Due to the type of bounce: "+str(b.info["Type"])+", this address cannot be reactivated.")
	}
	before := object{}
	maps.Copy(before, b.info)
	stream := str(b.info["MessageStream"])
	// Only the hard bounce's own suppression is lifted: an unsubscribe or a
	// complaint on the same address stays (documented: deleting a HardBounce
	// suppression is the equivalent of reactivating the bounce).
	if s, ok := p.suppressedOn(stream, b.email); ok && s.Reason == "HardBounce" && b.info["Type"] == "HardBounce" && b.info["Inactive"] == true {
		if p.unsuppress(stream, b.email) {
			// No SubscriptionChange when an unsubscribe still holds: the
			// address does not start receiving mail again.
			p.subscriptionChange(stream, b.email, "", false, "", "Customer")
		}
	}
	return Reply{Status: 200, Body: object{"Message": "OK", "Bounce": before}}
}

func (p *postmark) deliveryStats(q *Req) Reply {
	counts := map[string]int{}
	for _, b := range p.bounceLog {
		counts[str(b.info["Type"])]++
	}
	stats := []any{object{"Name": "All", "Count": len(p.bounceLog)}}
	for _, k := range pmKinds {
		if n := counts[k.Type]; n > 0 {
			stats = append(stats, object{"Type": k.Type, "Name": k.Name, "Count": n})
		}
	}
	inactive := map[string]bool{}
	for _, m := range p.supp {
		for e, s := range m {
			if s.Reason != "ManualSuppression" {
				inactive[e] = true
			}
		}
	}
	return Reply{Status: 200, Body: object{"InactiveMails": len(inactive), "Bounces": stats}}
}
