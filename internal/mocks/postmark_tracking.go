package mocks

import (
	"fmt"
	"html"
	"maps"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Link tracking. With TrackLinks on, Postmark replaces the links in the
// tracked body parts with links through its own servers; a click records the
// browser and the part it was clicked from, then redirects to the original
// (documented: "Tracking links", Link Tracking Options; the tracking domain is
// click.pstmrk.it). The mock does the same through its own address, so an app
// whose link only works on its own host, or that breaks on a redirect, is
// found the way it would be in production. Every visit counts as a click,
// a mail scanner's too, as on Postmark.

// trackPrefix starts the path of a tracking link the mock writes.
const trackPrefix = "/__agnt/click/"

type pmTracked struct {
	msg, link, where string
}

// trackLinks replaces the links of the parts TrackLinks tracks.
func (p *postmark) trackLinks(msgID, mode, htmlBody, text string) (string, string) {
	if mode == "None" {
		return htmlBody, text
	}
	if p.tracked == nil {
		p.tracked = map[string]pmTracked{}
	}
	n := 0
	wrap := func(link, where string) string {
		n++
		path := fmt.Sprintf("%s%s/%d", trackPrefix, msgID, n)
		p.tracked[path] = pmTracked{msg: msgID, link: link, where: where}
		return p.srv.URL() + path
	}
	if mode == "HtmlAndText" || mode == "HtmlOnly" {
		htmlBody = hrefRe.ReplaceAllStringFunc(htmlBody, func(attr string) string {
			m := hrefRe.FindStringSubmatch(attr)
			link := html.UnescapeString(m[1] + m[2])
			if !strings.HasPrefix(link, "http://") && !strings.HasPrefix(link, "https://") {
				return attr
			}
			return `href="` + html.EscapeString(wrap(link, "HTML")) + `"`
		})
	}
	if mode == "HtmlAndText" || mode == "TextOnly" {
		text = urlRe.ReplaceAllStringFunc(text, func(u string) string {
			link := strings.TrimRight(u, ".,;:!?)]}")
			return wrap(link, "Text") + u[len(link):]
		})
	}
	return htmlBody, text
}

// clickTarget resolves a tracking link this mock wrote to the link it
// replaced. The caller holds srv.mu.
func (p *postmark) clickTarget(raw string) (string, bool) {
	u, err := url.Parse(raw)
	if err != nil || !strings.HasPrefix(u.Path, trackPrefix) || "http://"+u.Host != p.srv.URL() {
		return "", false
	}
	t, ok := p.tracked[u.Path]
	return t.link, ok
}

// serveTracked answers a tracking link: it records the click and redirects
// to the original link. It reports whether the request was one.
func (srv *Server) serveTracked(w http.ResponseWriter, r *http.Request) bool {
	p, ok := srv.prov.(*postmark)
	if !ok || !strings.HasPrefix(r.URL.Path, trackPrefix) {
		return false
	}
	srv.mu.Lock()
	t, found := p.tracked[r.URL.Path]
	// The redirect always works, as the link in a real email does; recording
	// the click (a simulated event, with its webhook) is Pro.
	if found && r.Method == http.MethodGet && srv.advanced() {
		if m := p.message(t.msg); m != nil && len(m.delivered) > 0 && len(m.clicks) < pmMaxTracking {
			p.recordClick(m, m.delivered[0], t.link, t.where, srv.set.Now())
		}
	}
	srv.mu.Unlock()
	if !found {
		http.Error(w, "agnt mock: no Postmark tracking link has this address (the mocks were reset, or it was never sent)", http.StatusNotFound)
		return true
	}
	http.Redirect(w, r, t.link, http.StatusFound)
	return true
}

// pmMaxTracking caps the opens, and the clicks, kept for one message. A
// mocks event past it is refused; a visit to a tracking link past it still
// redirects but records no click (Info().Limits says so).
const pmMaxTracking = 1000

// pmMaxTracked caps the tracking links the mock keeps across messages; past
// it a send with TrackLinks on is refused.
const pmMaxTracked = 200000

// pmBounceAfter is how long after the send the mock reports a bounce.
// Postmark took about a minute for its bounce-testing addresses (observed,
// docs/mocks/postmark-observed.md R1); the mock compresses that to seconds.
const pmBounceAfter = 3 * time.Second

// bounceLater runs a bounce once the wait has passed, unless the mocks were
// reset or closed meanwhile. The caller holds srv.mu.
func (p *postmark) bounceLater(f func()) {
	if p.bounceAfter <= 0 {
		f()
		return
	}
	srv, gen := p.srv, p.srv.gen
	time.AfterFunc(p.bounceAfter, func() {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		if !srv.shut && srv.gen == gen {
			f()
		}
	})
}

// bounce applies a bounce of recipient a of message msg: the Bounce API's
// record, the message's Bounced event, the Bounce webhook and, for a hard
// bounce, the suppression and its SubscriptionChange. The caller holds
// srv.mu.
func (p *postmark) bounce(kind *pmKind, raw object, msg *pmMessage, a, stream, eventID string, meta any) object {
	at := p.srv.set.Now()
	deactivates := kind.Type == "HardBounce"
	changed := deactivates && p.suppress(stream, a, "HardBounce", "Recipient", at)
	b := p.recordBounce(kind, raw, msg.id, a, stream, at, deactivates)
	e := object{}
	maps.Copy(e, b.info)
	e["BouncedAt"], e["Metadata"], e["Content"] = pmSubmitted(at), pmRedactMeta(meta), pmBounceDump(b)
	msg.events = append(msg.events, object{"Recipient": bare(a), "Type": "Bounced", "ReceivedAt": pmTime(at), "Details": object{"Summary": kind.Desc, "BounceID": pmBounceIDText(b.id)}})
	p.emitPM(eventID, "Bounce", e)
	if changed {
		// Documented: a hard bounce is also a SubscriptionChange (the
		// documented example is one, Origin Recipient). An address already
		// suppressed (a second bounce, or a complaint first) changes
		// nothing, so no SubscriptionChange contradicts the dump.
		p.subscriptionChange(stream, a, msg.id, true, "HardBounce", "Recipient")
	}
	return e
}
