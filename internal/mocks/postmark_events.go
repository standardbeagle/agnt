package mocks

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"
)

// Postmark webhooks, and the edge cases a mocks event triggers: a spam
// complaint, an unsubscribe, an open and a click. Payloads follow Postmark's
// documented example JSON for each webhook type (testdata/postmark/W1_*.json).

// pmRetry is Postmark's documented webhook retry schedule (webhooks overview,
// "Retry attempts"): 1, 5, 10, 10, 10 and 15 minutes, compressed here to
// seconds so a test does not wait an hour.
var pmRetry = []time.Duration{1 * time.Second, 5 * time.Second, 10 * time.Second, 10 * time.Second, 10 * time.Second, 15 * time.Second}

// pmRetryOn is which answers Postmark retries: 5xx, 408 and 429. Any other
// 4xx drops the event.
func pmRetryOn(status int) bool { return status >= 500 || status == 408 || status == 429 }

// emitPM sends one Postmark webhook, with the documented retry schedule and
// headers: X-PM-Retries-Remaining, and X-PM-Webhook-Trace-Id, which stays the
// same across retries of the event.
func (p *postmark) emitPM(eventID, typ string, payload object) {
	trace := p.srv.set.ids.uuid()
	p.srv.set.hooks.Emit(&Event{ID: eventID, Service: p.srv.cfg.Name, Type: typ, URL: p.srv.cfg.Webhook, Body: jsonBytes(payload), CType: "application/json",
		Retry: pmRetry, RetryOn: pmRetryOn,
		Headers: func(remaining int) map[string]string {
			return map[string]string{"X-PM-Retries-Remaining": fmt.Sprint(max(remaining, 0)), "X-PM-Webhook-Trace-Id": trace}
		}})
}

// subscriptionChange sends a SubscriptionChange webhook. As documented,
// SuppressionReason and Tag are null and Metadata empty on a reactivation, and
// MessageID is null for a change the customer made.
func (p *postmark) subscriptionChange(stream, email, msgID string, suppress bool, reason, origin string) {
	e := object{"RecordType": "SubscriptionChange", "MessageID": nullable(msgID), "ServerID": 1, "MessageStream": stream, "ChangedAt": pmSubmitted(p.srv.set.Now()),
		"Recipient": bare(email), "Origin": origin, "SuppressSending": suppress, "SuppressionReason": nullable(reason), "Tag": nil, "Metadata": object{}}
	if m := p.message(msgID); m != nil && suppress {
		e["Tag"], e["Metadata"] = nullable(m.tag), pmRedactMeta(m.meta)
	}
	p.emitPM(p.srv.set.ids.uuid(), "SubscriptionChange", e)
}

// pmClient is the client an open or click is reported from: the documented
// example's values, so an app parses the same shape.
func pmClient() object {
	return object{"Client": object{"Name": "Chrome 140.0.7339.80", "Company": "Google", "Family": "Chrome"},
		"OS":        object{"Name": "macOS 26 Tahoe", "Company": "Apple Computer, Inc.", "Family": "macOS"},
		"UserAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.7339.80 Safari/537.36",
		"Geo":       object{"CountryISOCode": "US", "Country": "United States", "RegionISOCode": "TX", "Region": "Texas", "City": "Houston", "Zip": "77058", "Coords": "29.5502,-95.0973", "IP": "203.0.113.42"}}
}

// event runs a Postmark mocks event. Every one is Pro (checked by Trigger).
func (p *postmark) event(name string, params map[string]any) (any, error) {
	msgID := str(params["message_id"])
	m := p.message(msgID)
	recipient := func() (string, error) {
		if m == nil {
			return "", fmt.Errorf("there is no captured Postmark message %q", msgID)
		}
		r := strings.ToLower(bare(str(params["recipient"])))
		if r == "" && len(m.delivered) > 0 {
			r = m.delivered[0]
		}
		if !slices.Contains(m.delivered, r) {
			return "", fmt.Errorf("%q is not a recipient message %s was delivered to (an inactive recipient is skipped, so it cannot open, click or complain)", r, msgID)
		}
		return r, nil
	}
	now := p.srv.set.Now()
	switch name {
	case "spam_complaint":
		if p.size() >= maxObjects {
			return nil, fmt.Errorf("the Postmark mock holds %d bounces, suppressions and templates, its limit; reset the mocks", maxObjects)
		}
		// Documented: a SpamComplaint record and webhook, the address
		// deactivated with CanActivate false, and suppressed on the stream.
		r, err := recipient()
		if err != nil {
			return nil, err
		}
		b := p.recordBounce(pmKindOf("SpamComplaint"), object{"Tag": m.tag, "From": m.from, "Subject": m.subject}, m.id, r, m.stream, now, true)
		p.suppress(m.stream, r, "SpamComplaint", "Recipient", now)
		e := object{}
		maps.Copy(e, b.info)
		e["RecordType"], e["BouncedAt"], e["Metadata"], e["Content"], e["Details"] = "SpamComplaint", pmSubmitted(now), pmRedactMeta(m.meta), "agnt mock: abuse report", "agnt mock: spam complaint"
		p.emitPM(p.srv.set.ids.uuid(), "SpamComplaint", e)
		p.subscriptionChange(m.stream, r, m.id, true, "SpamComplaint", "Recipient")
		return object{"bounce": b.info}, nil
	case "unsubscribe":
		// Documented: an unsubscribe suppresses the address on that stream
		// only, with reason ManualSuppression, origin Recipient.
		email, stream := str(params["email"]), str(params["stream"])
		if m != nil {
			r, err := recipient()
			if err != nil {
				return nil, err
			}
			email, stream = r, orDefault(stream, m.stream)
		}
		stream = orDefault(stream, "outbound")
		if !validAddr(email) || p.stream(stream) == nil {
			return nil, fmt.Errorf("unsubscribe needs message_id (and optionally recipient), or email and a stream this server has")
		}
		if have, ok := p.suppressedOn(stream, email); ok {
			// Already suppressed for a stronger reason: nothing changes, and
			// the webhook would contradict the suppressions dump.
			return object{"suppressed": bare(email), "stream": stream, "note": "already suppressed (" + have.Reason + ")"}, nil
		}
		p.suppress(stream, email, "ManualSuppression", "Recipient", now)
		p.subscriptionChange(stream, email, msgID, true, "ManualSuppression", "Recipient")
		return object{"suppressed": bare(email), "stream": stream}, nil
	case "open":
		r, err := recipient()
		if err != nil {
			return nil, err
		}
		if len(m.opens) >= pmMaxTracking {
			return nil, fmt.Errorf("message %s already has %d opens, the mock's limit for one message; reset the mocks", msgID, pmMaxTracking)
		}
		if !m.trackOpens {
			return nil, fmt.Errorf("message %s was sent with TrackOpens off, so Postmark records no open for it", msgID)
		}
		if m.html == "" {
			return nil, fmt.Errorf("message %s has no HtmlBody: open tracking is a pixel in the HTML part, so Postmark records no open for a text-only message", msgID)
		}
		o := pmClient()
		maps.Copy(o, object{"RecordType": "Open", "MessageStream": m.stream, "FirstOpen": !slices.ContainsFunc(m.opens, func(o object) bool { return o["Recipient"] == r }), "Platform": "WebMail", "ReadSeconds": 5,
			"MessageID": m.id, "Metadata": pmRedactMeta(m.meta), "ReceivedAt": pmSubmitted(now), "Tag": m.tag, "Recipient": r})
		m.opens = append(m.opens, o)
		p.emitPM(p.srv.set.ids.uuid(), "Open", o)
		return o, nil
	case "bounce":
		// A message the receiving server accepted can still bounce later
		// (an asynchronous bounce): the Delivery webhook has gone, and the
		// Bounce follows for the same recipient.
		r, err := recipient()
		if err != nil {
			return nil, err
		}
		kind := pmKindOf(orDefault(str(params["type"]), "HardBounce"))
		switch {
		case kind == nil:
			return nil, fmt.Errorf("type %q is not a Postmark bounce type; see GET /bounces' Type values (HardBounce, SoftBounce, Transient, …)", str(params["type"]))
		case pmNotLaterBounce[kind.Type] != "":
			return nil, fmt.Errorf("type %s is not a bounce a delivered message comes back with: %s", kind.Type, pmNotLaterBounce[kind.Type])
		}
		if p.size() >= maxObjects {
			return nil, fmt.Errorf("the Postmark mock holds %d bounces, suppressions and templates, its limit; reset the mocks", maxObjects)
		}
		return p.bounce(kind, object{"Tag": m.tag, "From": m.from, "Subject": m.subject}, m, r, m.stream, p.srv.set.ids.uuid(), m.meta), nil
	case "click":
		r, err := recipient()
		if err != nil {
			return nil, err
		}
		link := str(params["link"])
		if m.trackLinks == "None" {
			return nil, fmt.Errorf("message %s was sent with TrackLinks None, so Postmark records no click for it", msgID)
		}
		if link == "" {
			return nil, fmt.Errorf("click needs link: the address that was clicked")
		}
		if len(m.clicks) >= pmMaxTracking {
			return nil, fmt.Errorf("message %s already has %d clicks, the mock's limit for one message; reset the mocks", msgID, pmMaxTracking)
		}
		where, err := m.clickLocation(link)
		if err != nil {
			return nil, err
		}
		c := p.recordClick(m, r, link, where, now)
		return c, nil
	}
	return nil, errNoEvent
}

// pmNotLaterBounce lists the Bounce API types that the bounce event refuses,
// and what to use instead: each has its own record and webhook, or is not
// about outbound mail.
var pmNotLaterBounce = map[string]string{
	"SpamComplaint":           "use the spam_complaint event, which deactivates the address and sends the SpamComplaint webhook",
	"Unsubscribe":             "use the unsubscribe event, which suppresses the address on its stream",
	"Subscribe":               "it is a list request, not a delivery failure",
	"ManuallyDeactivated":     "suppress the address through POST /message-streams/{stream}/suppressions",
	"InboundError":            "it is about inbound mail",
	"SMTPApiError":            "it happens while accepting a send, not after delivery",
	"TemplateRenderingFailed": "it happens while accepting a template send, not after delivery",
}

// clickLocation is the body part a click on link is recorded from, as
// Postmark tracks it: TrackLinks decides which parts' links are replaced
// (documented, "Link Tracking Options"), and a link in a part that is not
// tracked records no click.
func (m *pmMessage) clickLocation(link string) (string, error) {
	// The links as a mail client reads them: hrefs unescaped, trailing
	// punctuation off. A part of a link, or plain text, is not a link.
	inHTML := slices.Contains(m.htmlLinks, link)
	inText := slices.Contains(m.textLinks, link)
	switch {
	case m.trackLinks == "HtmlOnly" && inHTML, m.trackLinks == "HtmlAndText" && inHTML:
		return "HTML", nil
	case m.trackLinks == "TextOnly" && inText, m.trackLinks == "HtmlAndText" && inText:
		return "Text", nil
	case !inHTML && !inText && m.linksCut:
		return "", fmt.Errorf("%q is not among the first %d links of each part of message %s, all the mock keeps", link, maxLinks, m.id)
	case !inHTML && !inText:
		return "", fmt.Errorf("%q is not a link in message %s", link, m.id)
	}
	return "", fmt.Errorf("%q is only in the part of message %s that TrackLinks %s leaves untracked, so Postmark records no click for it", link, m.id, m.trackLinks)
}

// recordClick records a click and sends its webhook.
func (p *postmark) recordClick(m *pmMessage, recipient, link, where string, now time.Time) object {
	c := pmClient()
	maps.Copy(c, object{"RecordType": "Click", "MessageStream": m.stream, "ClickLocation": where, "Platform": "Desktop", "OriginalLink": link,
		"MessageID": m.id, "Metadata": pmRedactMeta(m.meta), "ReceivedAt": pmSubmitted(now), "Tag": m.tag, "Recipient": recipient})
	m.clicks = append(m.clicks, c)
	p.emitPM(p.srv.set.ids.uuid(), "Click", c)
	return c
}

// pmEvents names the Postmark events for error messages.
const pmEvents = "bounce (message_id, recipient, type: a delivered message bounces later), spam_complaint (message_id, recipient), unsubscribe (message_id or email and stream), open (message_id, recipient), click (message_id, link, recipient)"

// --- opens and clicks API ---

func (p *postmark) trackingSearch(q *Req, kind string, msgID string) Reply {
	f, bad := p.pmQuery(q, "count", "offset", "recipient", "tag", "messagestream")
	if bad != nil {
		return *bad
	}
	count, offset, bad := pmPage(f, 700, "messages")
	if bad != nil {
		return *bad
	}
	var single *pmMessage
	if msgID != "" {
		if single = p.message(msgID); single == nil {
			if kind == "Opens" {
				return pmErr(422, 701, "This message was not found.")
			}
			// Observed: clicks for an unknown message are an empty list.
			return Reply{Status: 200, Body: object{"TotalCount": 0, kind: []any{}}}
		}
	}
	recipient, bad := pmAddrParam(f, "recipient")
	if bad != nil {
		return *bad
	}
	stream := orDefault(f["messagestream"], "outbound")
	match := []any{}
	for _, m := range slices.Backward(p.outbound) {
		if single != nil && m != single || single == nil && m.stream != stream || f["tag"] != "" && f["tag"] != m.tag {
			continue
		}
		list := m.opens
		if kind == "Clicks" {
			list = m.clicks
		}
		for _, x := range slices.Backward(list) {
			if recipient == "" || strings.EqualFold(str(x["Recipient"]), recipient) {
				match = append(match, pmTrackingView(x, kind))
			}
		}
	}
	total := len(match)
	return Reply{Status: 200, Body: object{"TotalCount": total, kind: match[min(offset, total):min(offset+count, total)]}}
}

// pmTrackingView is an open or click as the opens and clicks API lists it:
// the documented example's fields, which leave out the webhook's FirstOpen,
// ReadSeconds and Metadata (Messages API, "Message opens" and "Message
// clicks").
func pmTrackingView(x object, kind string) object {
	keys := []string{"RecordType", "Client", "OS", "Platform", "UserAgent", "Geo", "MessageID", "MessageStream", "ReceivedAt", "Tag", "Recipient"}
	if kind == "Clicks" {
		keys = append(keys, "ClickLocation", "OriginalLink")
	}
	v := object{}
	for _, k := range keys {
		if val, ok := x[k]; ok {
			v[k] = val
		}
	}
	return v
}

func (p *postmark) searchOpens(q *Req) Reply  { return p.trackingSearch(q, "Opens", "") }
func (p *postmark) searchClicks(q *Req) Reply { return p.trackingSearch(q, "Clicks", "") }
func (p *postmark) messageOpens(q *Req) Reply {
	return p.trackingSearch(q, "Opens", q.Path["messageid"])
}
func (p *postmark) messageClicks(q *Req) Reply {
	return p.trackingSearch(q, "Clicks", q.Path["messageid"])
}
