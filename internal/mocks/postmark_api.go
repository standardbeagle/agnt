package mocks

import (
	"encoding/base64"
	"fmt"
	"maps"
	"net/mail"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Postmark's Messages API (outbound search and details) and Bounce API, built
// from what the mock captured. Shapes follow Postmark's published server API
// (https://postmarkapp.com/swagger/server.yml): OutboundSearchResponse,
// OutboundMessageDetailsResponse, BounceSearchResponse, BounceInfoResponse,
// BounceActivationResponse and DeliveryStatsResponse. Error codes are from
// Postmark's published API error-code list
// (https://postmarkapp.com/developer/api/overview#error-codes): 700 message
// query validation, 701 message not found, 1000 bounce query validation, 1001
// bounce not found. Filters and the Eastern time zone are from the Messages and
// Bounce API pages.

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
	events                     []object
	size                       int // bytes counted toward pmOutboundBytes
}

// pmBounce is one bounce as the Bounce API reports it.
type pmBounce struct {
	id    int64
	at    time.Time
	email string // lower-cased bare address
	info  object // BounceInfoResponse
}

// pmPairs lists a To, Cc or Bcc field as Postmark does: each address with its
// display name, or null.
func pmPairs(v any) []any {
	out := []any{}
	for _, x := range asList(v) {
		s := str(x)
		l, err := mail.ParseAddressList(s)
		if err != nil {
			if s != "" {
				out = append(out, object{"Name": nil, "Email": strings.TrimSpace(s)})
			}
			continue
		}
		for _, a := range l {
			var name any
			if a.Name != "" {
				name = redact(clip(a.Name, 200))
			}
			out = append(out, object{"Name": name, "Email": a.Address})
		}
	}
	return out
}

const (
	// pmBodyKeep is how much of a message's text and of its HTML the
	// Messages API keeps; the rest is cut with a marker.
	pmBodyKeep = 256 << 10
	// pmOutboundBytes caps the text and HTML the outbound log holds in all;
	// the oldest messages go first.
	pmOutboundBytes = 32 << 20
)

func pmKeep(s string) string {
	if len(s) <= pmBodyKeep {
		return s
	}
	return s[:pmBodyKeep] + "\n[agnt mock: cut at 256 KB]"
}

// record keeps a captured send for the Messages API.
func (p *postmark) record(id string, m object, at time.Time) *pmMessage {
	to, cc, bcc := addrs(m["To"]), addrs(m["Cc"]), addrs(m["Bcc"])
	var recipients []any
	for _, a := range slices.Concat(to, cc, bcc) {
		recipients = append(recipients, bare(a))
	}
	meta := m["Metadata"]
	if meta == nil {
		meta = object{}
	}
	trackLinks := orDefault(str(m["TrackLinks"]), "None")
	msg := &pmMessage{id: id, at: at.Truncate(pmTick), meta: meta, from: str(m["From"]), subject: str(m["Subject"]), tag: str(m["Tag"]), stream: orDefault(str(m["MessageStream"]), "outbound"), text: pmKeep(redact(str(m["TextBody"]))), html: pmKeep(redact(str(m["HtmlBody"]))),
		view: object{"Tag": clip(str(m["Tag"]), 1000), "MessageID": id, "MessageStream": clip(orDefault(str(m["MessageStream"]), "outbound"), 100),
			"To": pmPairs(m["To"]), "Cc": pmPairs(m["Cc"]), "Bcc": pmPairs(m["Bcc"]), "Recipients": recipients,
			"ReceivedAt": pmTime(at), "From": redact(clip(str(m["From"]), 1000)), "Subject": redact(clip(str(m["Subject"]), 2000)),
			"Attachments": pmAttachments(m["Attachments"]), "Status": "Sent", "TrackOpens": m["TrackOpens"] == true, "TrackLinks": trackLinks,
			"Metadata": pmRedactMeta(meta), "Sandboxed": false}}
	msg.size = len(msg.text) + len(msg.html) + len(jsonBytes(msg.view)) + len(jsonBytes(meta)) + len(msg.from) + len(msg.subject) + len(msg.tag) + len(msg.stream)
	p.outbound = append(p.outbound, msg)
	p.outboundBytes += msg.size
	for len(p.outbound) > maxMessages || (p.outboundBytes > pmOutboundBytes && len(p.outbound) > 1) {
		p.outboundBytes -= p.outbound[0].size
		p.outbound = slices.Delete(p.outbound, 0, 1)
	}
	return msg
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

func (p *postmark) recordBounce(e object, at time.Time, deactivated bool) {
	info := object{}
	for _, k := range []string{"ID", "Type", "TypeCode", "Name", "Tag", "MessageID", "ServerID", "MessageStream", "Description", "Details", "Email", "BouncedAt", "DumpAvailable"} {
		info[k] = e[k]
	}
	// Redacted and cut as the outbound log is: the API is read back into tool
	// output, and the bounce log has no byte cap of its own.
	info["From"], info["Subject"] = redact(clip(str(e["From"]), 1000)), redact(clip(str(e["Subject"]), 2000))
	info["Tag"] = clip(str(e["Tag"]), 1000)
	info["MessageStream"], info["Email"] = clip(str(e["MessageStream"]), 100), clip(str(e["Email"]), 320)
	info["Inactive"], info["CanActivate"] = deactivated, deactivated
	id, _ := e["ID"].(uint64)
	b := &pmBounce{id: int64(id), at: at.Truncate(pmTick), email: strings.ToLower(bare(str(e["Email"]))), info: info}
	p.bounceLog = append(p.bounceLog, b)
	if len(p.bounceLog) > maxMessages {
		p.evictBounce()
	}
}

// evictBounce drops the oldest bounce, except one that is the last record of
// an address still inactive: that bounce's ID is the only way to reactivate
// the address, so dropping it would leave the address refused until a reset.
func (p *postmark) evictBounce() {
	last := map[string]int{}
	for i, b := range p.bounceLog {
		last[b.email] = i
	}
	for i, b := range p.bounceLog {
		if !p.inactive[b.email] || last[b.email] != i {
			p.bounceLog = slices.Delete(p.bounceLog, i, i+1)
			return
		}
	}
	// Every bounce kept is an inactive address's only record. capture
	// refuses sends once maxMessages addresses are inactive, so this is not
	// reached.
	p.bounceLog = slices.Delete(p.bounceLog, 0, 1)
}

// pmInactiveDomain is agnt's documented address for a recipient that
// hard-bounces and becomes inactive, as a dead mailbox does, so an app's 406
// path can be reached without a playbook. Postmark's own test address bounces
// but never deactivates.
const pmInactiveDomain = "inactive.agnt.test"

// pmDeactivates reports whether an address is at the inactive domain.
func pmDeactivates(addr string) bool {
	_, domain, _ := strings.Cut(strings.ToLower(bare(addr)), "@")
	return domain == pmInactiveDomain
}

// gate is gateFailAddr for every simulated bounce the Postmark mock has: the
// published test address and the inactive domain are both Pro.
func (p *postmark) gate(q *Req, to ...string) *Reply {
	if bad := p.gateFailAddr(q, pmBounceAddr, to...); bad != nil {
		return bad
	}
	if p.srv.advanced() {
		return nil
	}
	for _, a := range to {
		if pmDeactivates(a) {
			r := p.srv.proRefused(q, "the simulated inactive-recipient address @"+pmInactiveDomain)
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

// pmTick is the precision Postmark's timestamps carry (seven fractional
// digits). Records are kept at it, so a ReceivedAt read back and used as an
// exact fromdate or todate finds its own message.
const pmTick = 100 * time.Nanosecond

// pmRedactMeta is Metadata as the API shows it: each string value redacted
// and cut, like the rest of the record.
func pmRedactMeta(v any) any {
	m, ok := v.(map[string]any)
	if !ok {
		return v
	}
	out := map[string]any{}
	for k, x := range m {
		if s, ok := x.(string); ok {
			x = redact(clip(s, 1000))
		}
		out[clip(k, 100)] = x
	}
	return out
}

func pmTime(t time.Time) string { return t.In(pmZone()).Format("2006-01-02T15:04:05.0000000Z07:00") }

// pmCheckFields applies the Email API's documented shapes to the fields the
// mock otherwise passes through: TrackLinks is one of four values, Metadata an
// object of strings, each attachment has a Name, Content and ContentType. The
// error code is Postmark's send validation (300).
func pmCheckFields(m object) string {
	if v, ok := m["TrackLinks"]; ok && v != nil {
		if !slices.Contains([]string{"None", "HtmlAndText", "HtmlOnly", "TextOnly"}, str(v)) {
			return "TrackLinks must be None, HtmlAndText, HtmlOnly or TextOnly."
		}
	}
	if v, ok := m["Metadata"]; ok && v != nil {
		mm, isObj := v.(map[string]any)
		if !isObj {
			return "Metadata must be an object of string values."
		}
		for k, x := range mm {
			if _, isStr := x.(string); !isStr || k == "" {
				return "Metadata must be an object of string values; '" + clip(redact(k), 40) + "' is not a string."
			}
		}
	}
	if v, ok := m["Attachments"]; ok && v != nil {
		list, isList := v.([]any)
		if !isList {
			return "Attachments must be a list."
		}
		for _, a := range list {
			at, _ := a.(map[string]any)
			if str(at["Name"]) == "" || str(at["Content"]) == "" || str(at["ContentType"]) == "" {
				return "Each attachment needs Name, Content (base64) and ContentType."
			}
			if _, err := base64.StdEncoding.DecodeString(str(at["Content"])); err != nil {
				return "Attachment '" + clip(redact(str(at["Name"])), 60) + "': Content is not base64."
			}
		}
	}
	return ""
}

// pmQuery reads the query case-insensitively, as Postmark does, and refuses a
// parameter the mock does not apply: a filter silently ignored would hand the
// app every record as if it matched. A known name ending in "_" is a prefix
// (metadata_): the parameter keeps what follows it as written.
func (p *postmark) pmQuery(q *Req, known ...string) (map[string]string, *Reply) {
	out := map[string]string{}
	refuse := func(msg string) (map[string]string, *Reply) {
		q.unsupported = true
		r := p.srv.prov.Fail(q, FailUnsupported, 501, msg)
		return nil, &r
	}
	// URL.Query drops a pair it cannot parse; a dropped filter would widen
	// the search, so a malformed query string is refused instead.
	if _, err := url.ParseQuery(q.URL.RawQuery); err != nil {
		return refuse("agnt mock: the query string is malformed (" + clip(err.Error(), 80) + "), so nothing was searched")
	}
	// Sorted, so the answer does not depend on map order.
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
			return refuse(fmt.Sprintf("agnt mock: the %s filter is not supported by the Postmark mock, so nothing was searched. It applies: %s", clip(redact(k), 60), strings.Join(known, ", ")))
		}
		if _, dup := out[name]; dup || len(v) > 1 {
			return refuse(fmt.Sprintf("agnt mock: %s is given more than once; the Postmark mock does not guess which one Postmark would use, so nothing was searched", clip(redact(k), 60)))
		}
		if len(v) > 0 {
			out[name] = v[0]
		}
	}
	return out, nil
}

// pmPage reads count and offset; Postmark requires both, count at most 500
// and count+offset at most 10,000. code is the API's query-validation code.
func pmPage(f map[string]string, code int) (count, offset int, bad *Reply) {
	count, err1 := strconv.Atoi(f["count"])
	offset, err2 := strconv.Atoi(f["offset"])
	if err1 != nil || err2 != nil || count < 1 || count > 500 || offset < 0 || offset > 10000-count {
		r := pmErr(422, code, "The 'count' and 'offset' query parameters are required; count is 1 to 500, and count + offset at most 10,000.")
		return 0, 0, &r
	}
	return count, offset, nil
}

// pmDates reads fromdate and todate (a date, or a date and time) in Postmark's
// time zone, US Eastern, unless one carries its own offset. A date-only todate
// runs to the end of that day. code is the API's query-validation code.
func pmDates(f map[string]string, code int) (from, to time.Time, bad *Reply) {
	parse := func(s string, end bool) (time.Time, bool) {
		if s == "" {
			return time.Time{}, true
		}
		for _, layout := range []string{"2006-01-02T15:04:05Z07:00", "2006-01-02T15:04:05", "2006-01-02"} {
			if t, err := time.ParseInLocation(layout, s, pmZone()); err == nil {
				if layout == "2006-01-02" && end {
					// The next midnight, not 24 hours on: a clock-change
					// day is 23 or 25 hours long.
					t = t.AddDate(0, 0, 1).Add(-time.Nanosecond)
				}
				return t, true
			}
		}
		return time.Time{}, false
	}
	var ok1, ok2 bool
	from, ok1 = parse(f["fromdate"], false)
	to, ok2 = parse(f["todate"], true)
	if !ok1 || !ok2 {
		r := pmErr(422, code, "fromdate and todate take a date such as 2014-02-01, or a date and time.")
		return from, to, &r
	}
	return from, to, nil
}

// pmMetadataMatches applies every metadata_<key>=<value> filter: the message's
// metadata must hold each key with exactly that value. This is how an app asks
// whether it already sent a message before sending it again.
func pmMetadataMatches(f map[string]string, meta any) bool {
	for k, want := range f {
		key, ok := strings.CutPrefix(k, "metadata_")
		if !ok {
			continue
		}
		got, present := asMap(meta)[key]
		if !present || str(got) != want {
			return false
		}
	}
	return true
}

func inRange(t, from, to time.Time) bool {
	return (from.IsZero() || !t.Before(from)) && (to.IsZero() || !t.After(to))
}

func (p *postmark) searchOutbound(q *Req) Reply {
	f, bad := p.pmQuery(q, "count", "offset", "recipient", "fromemail", "tag", "status", "fromdate", "todate", "subject", "messagestream", "metadata_")
	if bad != nil {
		return *bad
	}
	count, offset, bad := pmPage(f, 700)
	if bad != nil {
		return *bad
	}
	from, to, bad := pmDates(f, 700)
	if bad != nil {
		return *bad
	}
	if st := strings.ToLower(f["status"]); st != "" && st != "sent" && st != "processed" && st != "queued" {
		return pmErr(422, 700, "status is queued, or sent (processed is the same as sent).")
	}
	metas := 0
	for k := range f {
		if strings.HasPrefix(k, "metadata_") {
			metas++
		}
	}
	if metas > 1 {
		// Postmark searches one metadata field at a time.
		return pmErr(422, 700, "Only one metadata_ filter can be used in a search.")
	}
	stream := orDefault(f["messagestream"], "outbound")
	match := []any{}
	for _, m := range slices.Backward(p.outbound) {
		v := m.view
		switch {
		case !inRange(m.at, from, to),
			f["tag"] != "" && f["tag"] != m.tag,
			strings.EqualFold(f["status"], "queued"), // the mock sends at once
			f["fromemail"] != "" && !strings.EqualFold(bare(f["fromemail"]), bare(m.from)),
			f["recipient"] != "" && !slices.ContainsFunc(asList(v["Recipients"]), func(a any) bool { return strings.EqualFold(str(a), bare(f["recipient"])) }),
			f["subject"] != "" && !strings.Contains(strings.ToLower(m.subject), strings.ToLower(f["subject"])),
			stream != m.stream,
			!pmMetadataMatches(f, m.meta):
			continue
		}
		match = append(match, v)
	}
	total := len(match)
	return Reply{Status: 200, Body: object{"TotalCount": total, "Messages": match[min(offset, total):min(offset+count, total)]}}
}

func (p *postmark) outboundDetails(q *Req) Reply {
	for _, m := range p.outbound {
		if m.id == q.Path["messageid"] {
			d := object{}
			for k, v := range m.view {
				d[k] = v
			}
			d["TextBody"], d["HtmlBody"] = m.text, m.html
			events := append([]object(nil), m.events...)
			if events == nil {
				events = []object{}
			}
			d["MessageEvents"] = events
			return Reply{Status: 200, Body: d}
		}
	}
	return pmErr(422, 701, "This message was not found.")
}

func (p *postmark) bounceByID(q *Req) (*pmBounce, *Reply) {
	id, err := strconv.ParseInt(q.Path["bounceid"], 10, 64)
	if err == nil {
		for _, b := range p.bounceLog {
			if b.id == id {
				return b, nil
			}
		}
	}
	r := pmErr(422, 1001, "This bounce was not found.")
	return nil, &r
}

func (p *postmark) searchBounces(q *Req) Reply {
	f, bad := p.pmQuery(q, "count", "offset", "type", "inactive", "emailFilter", "messageID", "tag", "fromdate", "todate", "messagestream")
	if bad != nil {
		return *bad
	}
	count, offset, bad := pmPage(f, 1000)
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
			return pmErr(422, 1000, "inactive is true or false.")
		}
		f["inactive"] = strconv.FormatBool(b)
	}
	if t := f["type"]; t != "" && !slices.Contains(pmBounceTypes, t) {
		return pmErr(422, 1000, "type is not a bounce type: "+clip(redact(t), 60)+".")
	}
	stream := orDefault(f["messagestream"], "outbound")
	match := []any{}
	for _, b := range slices.Backward(p.bounceLog) {
		switch {
		case !inRange(b.at, from, to),
			f["type"] != "" && f["type"] != str(b.info["Type"]),
			f["inactive"] != "" && f["inactive"] != strconv.FormatBool(b.info["Inactive"] == true),
			f["emailFilter"] != "" && !strings.EqualFold(bare(f["emailFilter"]), b.email),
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

// pmBounceTypes are the bounce types the Bounce API's type filter takes.
var pmBounceTypes = []string{"HardBounce", "Transient", "Unsubscribe", "Subscribe", "AutoResponder", "AddressChange", "DnsError", "SpamNotification", "OpenRelayTest", "Unknown", "SoftBounce", "VirusNotification",
	"ChallengeVerification", "BadEmailAddress", "SpamComplaint", "ManuallyDeactivated", "Unconfirmed", "Blocked", "SMTPApiError", "InboundError", "DMARCPolicy", "TemplateRenderingFailed"}

func (p *postmark) getBounce(q *Req) Reply {
	b, bad := p.bounceByID(q)
	if bad != nil {
		return *bad
	}
	return Reply{Status: 200, Body: b.info}
}

// activateBounce reactivates the bounced address, so sends to it are accepted
// again. A bounce whose CanActivate is false (it did not deactivate its
// address, or the address is active again) is refused with Postmark's 1003, so
// recovery code that skips the CanActivate check is caught.
func (p *postmark) activateBounce(q *Req) Reply {
	b, bad := p.bounceByID(q)
	if bad != nil {
		return *bad
	}
	if b.info["CanActivate"] != true {
		return pmErr(422, 1003, "Due to the type of bounce, this address cannot be reactivated.")
	}
	if b.info["Inactive"] == true {
		delete(p.inactive, b.email)
		for _, o := range p.bounceLog {
			if o.email == b.email {
				o.info["Inactive"], o.info["CanActivate"] = false, false
			}
		}
	}
	return Reply{Status: 200, Body: object{"Message": "OK", "Bounce": b.info}}
}

func (p *postmark) deliveryStats(q *Req) Reply {
	hard := 0
	for _, b := range p.bounceLog {
		if b.info["Type"] == "HardBounce" {
			hard++
		}
	}
	stats := []any{object{"Name": "All", "Count": len(p.bounceLog)}}
	if hard > 0 {
		stats = append(stats, object{"Type": "HardBounce", "Name": "Hard bounce", "Count": hard})
	}
	return Reply{Status: 200, Body: object{"InactiveMails": len(p.inactive), "Bounces": stats}}
}
