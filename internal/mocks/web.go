package mocks

import (
	_ "embed"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

// The browser half: agnt's own stand-ins for Stripe.js and the PayPal SDK.
// Each is served by its mock at the path below, and by the dev proxy under
// WebPrefix, where the proxy also points a page's script tags.

//go:embed web/stripe.js
var stripeWebJS string

//go:embed web/paypal.js
var paypalWebJS string

// WebPrefix is where the dev proxy serves the mocks to the page.
const WebPrefix = "/__devtool_mocks/"

var webScripts = map[string]struct {
	path, js string
	tag      *regexp.Regexp // a script tag up to and including the real address
}{
	"stripe": {"/stripe.js", stripeWebJS, regexp.MustCompile(`(?i)(<script\b[^>]*?\bsrc\s*=\s*["']?)(?:https:)?//js\.stripe\.com/[^"'\s>]*`)},
	"paypal": {"/sdk/js", paypalWebJS, regexp.MustCompile(`(?i)(<script\b[^>]*?\bsrc\s*=\s*["']?)(?:https:)?//www\.(?:sandbox\.)?paypal\.com/sdk/js`)},
}

// serveScript answers for the stand-in's file. It is not an API call, so it is
// not in the log.
func (srv *Server) serveScript(w http.ResponseWriter, r *http.Request) bool {
	ws, ok := webScripts[srv.cfg.Name]
	if !ok || srv.cfg.File != "" || r.Method != http.MethodGet || r.URL.Path != ws.path {
		return false
	}
	w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	fmt.Fprint(w, ws.js)
	return true
}

// RewriteHTML points a page's Stripe.js and PayPal SDK tags at the stand-ins.
func (s *Set) RewriteHTML(body []byte) []byte {
	for n, ws := range webScripts {
		if srv := s.servers[n]; srv != nil && srv.cfg.File == "" {
			body = ws.tag.ReplaceAll(body, []byte("${1}"+strings.TrimSuffix(WebPrefix, "/")+"/"+n+ws.path))
		}
	}
	return body
}

// HeadJS defines window.Stripe before the app's own scripts ask for it: the
// @stripe/stripe-js loader uses one that is already there.
func (s *Set) HeadJS() string {
	if srv := s.servers["stripe"]; srv != nil && srv.cfg.File == "" {
		return stripeWebJS
	}
	return ""
}

// ServeWeb answers a request under WebPrefix from a caller the proxy trusts.
func (s *Set) ServeWeb(w http.ResponseWriter, r *http.Request) {
	name, rest, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, WebPrefix), "/")
	srv := s.servers[name]
	if srv == nil {
		http.Error(w, "agnt mock: "+name+" is not in the mocks block of .agnt.kdl", http.StatusNotFound)
		return
	}
	q := r.Clone(r.Context())
	q.URL.Path, q.URL.RawPath = "/"+rest, ""
	q.RequestURI = ""
	srv.Serve(w, q)
}

// PanelState is the tab's short form.
func (s *Set) PanelState() any { return s.State() }

// Panel answers the panel's requests.
func (s *Set) Panel(action string, params map[string]any) (any, error) {
	switch action {
	case "list":
		return map[string]any{"services": s.Status(), "calls": s.Calls("", false, 100), "deliveries": s.hooks.Deliveries("", 100), "report": s.LastReport(0), "playbooks": Playbooks()}, nil
	case "get":
		c, ok := s.CallByID(str(params["id"]))
		if !ok {
			return nil, fmt.Errorf("that call is no longer held: the log keeps the newest %d", maxCalls)
		}
		return c, nil
	case "reset":
		if s.State().Running != "" {
			return nil, fmt.Errorf("a playbook is running")
		}
		if err := s.Reset(0); err != nil {
			return nil, err
		}
		return map[string]bool{"reset": true}, nil
	}
	return nil, fmt.Errorf("unknown mocks action %q (want list, get or reset)", action)
}

// Deliveries returns the newest webhook attempts first.
func (s *Set) Deliveries(service string, limit int) []Delivery {
	return s.hooks.Deliveries(service, limit)
}

// Trigger makes something happen at a provider that no API call of the app
// causes: the customer's bank, the clock, or a delivery sent again.
func (s *Set) Trigger(service, event string, params map[string]any) (any, error) {
	return s.trigger("", service, event, params)
}

// LeasedTrigger requires a current crawl lease, even when the set is idle.
func (s *Set) LeasedTrigger(owner, service, event string, params map[string]any) (any, error) {
	if owner == "" {
		return nil, errMissingOwner
	}
	return s.trigger(owner, service, event, params)
}

func (s *Set) trigger(owner, service, event string, params map[string]any) (any, error) {
	if event == "advance_time" && s.servers[service] != nil {
		return s.advanceTimeFor(owner, params)
	}
	if err := s.beginMutation(owner); err != nil {
		return nil, err
	}
	defer s.leaseMu.RUnlock()
	srv := s.servers[service]
	if srv == nil {
		return nil, fmt.Errorf("%q is not in the mocks block of .agnt.kdl. There are: %s", service, strings.Join(s.order, ", "))
	}
	if event == "redeliver" {
		if !s.advanced() {
			return nil, fmt.Errorf("redeliver (a webhook sent twice) %s", proGate)
		}
		e := s.hooks.find(service, str(params["event_id"]))
		if e == nil {
			return nil, fmt.Errorf("no event %q to send again: the mock keeps the newest %d", str(params["event_id"]), maxKept)
		}
		return s.hooks.attempt(e, 1), nil
	}
	if event == "webhooks_hold" || event == "webhooks_release" {
		return s.webhookControl(service, event, params)
	}

	if ev, ok := srv.prov.(eventer); ok {
		if !s.advanced() {
			return nil, fmt.Errorf("the %s event %s %s", service, event, proGate)
		}
		srv.mu.Lock()
		out, err := ev.event(event, params)
		srv.mu.Unlock()
		if err != errNoEvent {
			if err == nil {
				s.changed()
			}
			return out, err
		}
		return nil, fmt.Errorf("%s has no event %q. Every service has redeliver (event_id), webhooks_hold and webhooks_release (order: sent or reverse, delay_seconds), and advance_time (by: seconds or a duration such as 3d); postmark has %s", service, event, pmEvents)
	}
	st, _ := srv.prov.(*stripe)
	if st != nil && event == "retry_settings" {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		return st.retrySettingsEvent(params)
	}
	if st == nil || event != "dispute" && event != "renew" {
		return nil, fmt.Errorf("%s has no event %q. Every service has redeliver (event_id), webhooks_hold and webhooks_release (order: sent or reverse, delay_seconds), and advance_time (by: seconds or a duration such as 3d); stripe also has retry_settings (days: up to three retries, each some days after the last, or leave it out for Smart Retries; outcome: cancel, unpaid or past_due), dispute (charge, reason) and renew (subscription; retries_exhausted: true ends a past_due one's dunning with outcome cancel, unpaid or past_due, the three settings Stripe offers)", service, event)
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if event == "dispute" {
		id := str(params["charge"])
		ch := st.get(id, "charge")
		if ch == nil || ch["status"] != "succeeded" || ch["disputed"] == true {
			return nil, fmt.Errorf("%q is not a paid charge without a dispute", id)
		}
		return st.out(st.openDispute(ch, 0, orDefault(str(params["reason"]), "fraudulent")), nil), nil
	}
	sub := st.get(str(params["subscription"]), "subscription")
	if sub == nil {
		return nil, fmt.Errorf("there is no subscription %q", str(params["subscription"]))
	}
	if params["retries_exhausted"] == true {
		if sub["status"] != "past_due" {
			return nil, fmt.Errorf("retries_exhausted ends dunning, and the subscription %q is %v, not past_due. Renew it with a card that declines first", str(sub["id"]), sub["status"])
		}
		outcome := orDefault(str(params["outcome"]), "cancel")
		if outcome != "cancel" && outcome != "unpaid" && outcome != "past_due" {
			return nil, fmt.Errorf("outcome is what the account's settings do when the retries run out: cancel (the mock's default), unpaid or past_due, not %q", outcome)
		}
		st.giveUp(sub, outcome)
		return map[string]any{"subscription": st.out(sub, nil)}, nil
	}
	// The subscription's own period moves on; the mock's clock does not.
	defer st.planSub(sub)
	if bad := st.renew(sub); bad != nil {
		return map[string]any{"subscription": st.out(sub, nil), "declined": dig(bad.Body, "error", "message"), "at": time.Now().UTC()}, nil
	}
	return map[string]any{"subscription": st.out(sub, nil)}, nil
}

// eventer is a provider with mocks events of its own.
type eventer interface {
	event(name string, params map[string]any) (any, error)
}

// errNoEvent is an eventer's answer for an event it does not have.
var errNoEvent = errors.New("no such event")

// webhookControl holds the webhooks, or releases what is held: in the order
// they were sent or reversed, after a delay. That is how an app meets a webhook
// that arrives late, or after a newer one (Pro).
func (s *Set) webhookControl(service, event string, params map[string]any) (any, error) {
	if !s.advanced() {
		return nil, fmt.Errorf("%s %s", event, proGate)
	}
	if s.State().Running != "" {
		return nil, fmt.Errorf("a playbook is running and holds the webhooks itself")
	}
	if event == "webhooks_hold" {
		s.hooks.hold(true)
		return map[string]any{"holding": true, "note": "every service's webhooks are held until webhooks_release"}, nil
	}
	order := orDefault(str(params["order"]), "sent")
	if order != "sent" && order != "reverse" {
		return nil, fmt.Errorf("order is sent or reverse, not %q", order)
	}
	delay := 0.0
	if v, ok := params["delay_seconds"]; ok {
		d, ok := v.(float64)
		if !ok || d < 0 || d > 600 {
			return nil, fmt.Errorf("delay_seconds is a number from 0 to 600")
		}
		delay = d
	}
	s.hooks.hold(false)
	held := s.hooks.take()
	if order == "reverse" {
		slices.Reverse(held)
	}
	queued, dropped := s.hooks.release(held, time.Duration(delay*float64(time.Second)))
	out := map[string]any{"released": queued, "order": order, "delay_seconds": delay}
	if len(dropped) > 0 {
		out["dropped"] = dropped
		out["note"] = "the delivery queue was full; the dropped events were not sent (see the delivery log)"
	}
	return out, nil
}
