package mocks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// stripeVersion is the API version whose object shapes the mock uses. It is
// the version of the published description the coverage table comes from.
const stripeVersion = "2026-09-30.endive"

type object = map[string]any

func init() { builders["stripe"] = newStripe }

type stripe struct {
	srv    *Server
	spec   *Spec
	objs   map[string]object
	order  []string // creation order
	events []string
	gone   map[string]object // deleted coupons that discounts still name
	secret string
	// used collects the parameters the running operation acts on.
	used map[string]bool
	// at is a test clock's frozen time while its objects are worked on
	// (stripe_clock.go); 0 means the shared mock clock.
	at int64
	// retry is the account's retry schedule for failed renewals.
	retry retrySettings
	// During trial_end=now, snapshot payment events until the trial's
	// single status transition is known. Operations hold the server lock.
	trialEvents []object
}

func newStripe(srv *Server) Provider {
	s := &stripe{srv: srv, spec: loadSpec("stripe"), secret: stableSecret(srv, "whsec_")}
	s.Reset()
	return s
}

// stableSecret derives a webhook secret from the project, so an app that
// keeps it in a file still works after a restart. It protects nothing: it
// only signs this mock's own webhooks to localhost.
func stableSecret(srv *Server, prefix string) string {
	dir := srv.set.opts.ProjectDir
	sum := sha256.Sum256([]byte("agnt mock webhook secret\x00" + srv.cfg.Name + "\x00" + dir))
	return prefix + hex.EncodeToString(sum[:])[:32]
}

func (s *stripe) Info() Info {
	return Info{
		Name: "stripe", Title: "Stripe", Kind: "payments",
		Override: []string{
			"stripe-node: new Stripe(key, {host: '127.0.0.1', port: <port>, protocol: 'http'})",
			"stripe-python: StripeClient(key, base_addresses={'api': url}); older code: stripe.api_base = url",
			"stripe-go: stripe.SetBackend(stripe.APIBackend, stripe.GetBackendWithConfig(stripe.APIBackend, &stripe.BackendConfig{URL: &url}))",
			"stripe-ruby: Stripe.api_base = url; stripe-php: new StripeClient(['api_key' => key, 'api_base' => url])",
			"No Stripe library reads a base URL from the environment, so the app has to pass it",
		},
		Webhooks: "Stripe-Signature: t=<unix time>,v1=<HMAC-SHA256 of \"t.body\">, secret in STRIPE_WEBHOOK_SECRET",
		Limits: []string{
			"Objects have the shape of API version " + stripeVersion,
			"Cards, SEPA Direct Debit, iDEAL and ACH Direct Debit (us_bank_account), and only Stripe's published test cards, German test IBANs and US test account numbers. No wallets, taxes, Connect, metered or tiered prices",
			"A bank debit settles after 2 seconds (3 minutes for the numbers Stripe documents as delayed)",
			"Manually created drafts stay drafts until finalized. Scheduled renewal invoices finalize exactly one hour after the period end. Scheduled trial-end charges have the same draft window. Unpaid subscriptions produce drafts without automatic collection. Scheduled work runs on test clock advances, advance_time and playbook steps that run the schedule",
			"The mock expires incomplete subscriptions 23 hours after creation even with zero attempts, voids the open invoice, cancels the unpaid intent and sends customer.subscription.updated",
			"The mock sends no customer.subscription.trial_will_end for trials of three days or less. For trial_end=now it reports one subscription update with the immediate payment outcome before the payment events",
			"The mock tracks microdeposit failures separately for amounts and descriptor codes over the lifetime of each intent, including reconfirmations. Verification expires after ten days on the customer timeline. SM44DD and 40/41 trigger the timeout after the mock bank delay",
			"For automatic charges requiring authentication the mock sends invoice.payment_action_required immediately after invoice.payment_failed",
			"The mock spaces 8 Smart Retries evenly over 2 weeks. Use retry_settings to choose a custom schedule or outcome. A missed Smart Retry after a settings change moves one interval ahead. Custom retries are at least one day apart. Following the Invoice attempt_count reference, retries after a hard decline count without charging until the payment method changes. Each skipped retry sends invoice.updated",
			"Test clocks require positive frozen_time. When a customer joins, overdue jobs run in deadline order at frozen_time on the next advance. All subscriptions count toward the three per customer, including canceled subscriptions and Checkout subscriptions",
			"Clock events use frozen_time. The clock object uses shared mock time for created and sets deletes_after to created plus 30 days",
			"Advancing takes about 1.5 seconds. The mock allows two intervals of the shortest subscription, or two years with none. Deleting a clock sends no events for its customers",
			"Radar, fees, payouts and the balance are not simulated",
			"Checkout subscriptions require recurring prices on a single interval. Mixing one-time and recurring prices returns 501",
			"Checkout offers card, plus sepa_debit and ideal in euros and us_bank_account in USD on request through allowed_payment_method_types. The hosted page accepts only test cards and returns 501 for bank-only sessions. A debit completes unpaid until settlement. A trial with nothing due completes with no_payment_required",
			"A Checkout Session takes one discount (payment mode only; subscription mode refuses it with 501), redeemed when the session is paid; a discount that brings the total to 0, and allow_promotion_codes, are refused with 501. Stripe does not document how a percentage discount's fraction of a minor unit is rounded; the mock rounds half away from zero on the total and gives the remainder to the last line",
			"The renew event renews a subscription at once; with retries_exhausted it ends dunning as cancel, unpaid or past_due, the three settings Stripe offers",
		},
	}
}

func (s *stripe) Env() [][2]string {
	return [][2]string{{envName(s.srv.cfg.Name) + "_WEBHOOK_SECRET", s.secret}, {"STRIPE_WEBHOOK_SECRET", s.secret}}
}

func (s *stripe) Reset() {
	s.objs, s.order, s.events, s.gone = map[string]object{}, nil, nil, map[string]object{}
	s.at, s.retry = 0, retrySettings{outcome: "cancel"}
	s.seed()
}

func (s *stripe) Idempotency() *Idempotency {
	return &Idempotency{Header: "Idempotency-Key", Replay: "Idempotent-Replayed", Methods: "POST", Compare: true,
		// Kept once an operation has run: a decline is kept, a request that
		// failed validation is not.
		Save: func(status int) bool { return status == 200 || status == 402 || status >= 500 }}
}

var testKeyRe = regexp.MustCompile(`^(sk|rk|pk)_test_.`)

// browserOps are what a publishable key may do, with the client secret.
var browserOps = map[string]bool{
	"GET /v1/payment_intents/{intent}": true, "POST /v1/payment_intents/{intent}/confirm": true, "POST /v1/payment_methods": true,
	"GET /v1/setup_intents/{intent}": true, "POST /v1/setup_intents/{intent}/confirm": true,
}

func (s *stripe) size() int { return len(s.order) + len(s.events) }

func (s *stripe) Before(q *Req) *Reply {
	s.used = map[string]bool{"expand": true}
	key := strings.TrimPrefix(q.Header.Get("Authorization"), "Bearer ")
	if u, _, ok := q.BasicAuth(); ok {
		key = u
	}
	if key == "" {
		key = str(q.Form["key"])
	}
	if key == "" {
		key = q.Query.Get("key")
	}
	delete(q.Form, "key")
	q.Query.Del("key")
	if key == "" {
		r := s.err(401, "invalid_request_error", "", "", "You did not provide an API key. You need to provide your API key in the Authorization header, using Bearer auth (e.g. 'Authorization: Bearer YOUR_SECRET_KEY').")
		return &r
	}
	if !testKeyRe.MatchString(key) {
		r := s.err(401, "invalid_request_error", "", "", "Invalid API Key provided. agnt mock: any key starting with sk_test_ or rk_test_ works")
		return &r
	}
	// Stripe expands at most four levels (docs.stripe.com/expand). The path
	// is request input and objects refer to each other, so a longer one would
	// otherwise recurse and clone as deep as the body is long.
	for _, path := range s.expands(q) {
		if strings.Count(path, ".") >= 4 {
			r := s.err(400, "invalid_request_error", "", "expand", "You cannot expand more than 4 levels of a property. Property: "+clip(path, 200))
			return &r
		}
	}
	_, op := s.op(q)
	if strings.HasPrefix(key, "pk_") {
		if !browserOps[op] {
			r := s.err(401, "invalid_request_error", "secret_key_required", "", "This API call cannot be made with a publishable API key. Please use a secret API key. You can find a list of your API keys at https://dashboard.stripe.com/account/apikeys.")
			return &r
		}
		if pi := s.objs[q.Path["intent"]]; pi != nil {
			got := str(q.Form["client_secret"]) + q.Query.Get("client_secret")
			if got != pi["client_secret"] {
				r := s.err(400, "invalid_request_error", str(pi["object"])+"_invalid_parameter", "client_secret", "The client_secret provided does not match the client_secret associated with this intent.")
				return &r
			}
		}
	} else if q.Header.Get("Origin") != "" {
		r := s.err(401, "invalid_request_error", "", "", "agnt mock: a secret key was sent from a web page. A secret key belongs on the server; a live one sent this way would be stolen")
		return &r
	}
	if v := q.Header.Get("Stripe-Version"); v != "" && v != stripeVersion {
		q.Note("the app pins API version %s; this mock answers in the shape of %s", v, stripeVersion)
	}
	if a := q.Header.Get("Stripe-Account"); a != "" {
		r := s.Fail(q, FailUnsupported, 501, "agnt mock: Connect (the Stripe-Account header) is not supported")
		return &r
	}
	if spec, ok := s.spec.Params[op]; ok {
		q.Query.Del("client_secret")
		for _, k := range append(keysOf(q.Form), keysOfQuery(q.Query)...) {
			if k == "expand" || k == "client_secret" {
				continue
			}
			// createSub explicitly refuses this update-only option as a mock limitation.
			if op == "POST /v1/subscriptions" && k == "pause_collection" {
				continue
			}
			if !slices.Contains(spec, k) {
				r := s.err(400, "invalid_request_error", "parameter_unknown", k, "Received unknown parameter: "+k)
				return &r
			}
		}
	}
	return nil
}

// op returns the running operation, named as the published list names it.
func (s *stripe) op(q *Req) (*Op, string) {
	op, _ := s.srv.match(q.Method, q.URL.EscapedPath())
	if op == nil {
		return nil, ""
	}
	return op, op.Method + " " + op.Path
}

func keysOf(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func keysOfQuery(m map[string][]string) []string {
	seen := map[string]bool{}
	var out []string
	for k := range m {
		k, _, _ = strings.Cut(k, "[")
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	sort.Strings(out)
	return out
}

func (s *stripe) err(status int, typ, code, param, msg string) Reply {
	e := object{"type": typ, "message": msg, "request_log_url": nil}
	delete(e, "request_log_url")
	if code != "" {
		e["code"] = code
		e["doc_url"] = "https://docs.stripe.com/error-codes/" + strings.ReplaceAll(code, "_", "-")
	}
	if param != "" {
		e["param"] = param
	}
	return Reply{Status: status, Body: object{"error": e}, Header: map[string]string{"Request-Id": "req_" + s.srv.set.ids.str(alnum, 14)}}
}

func (s *stripe) Fail(q *Req, why Failure, status int, msg string) Reply {
	switch why {
	case FailInFlight:
		return s.err(409, "idempotency_error", "idempotency_key_in_use", "", "There is currently another in-progress request using this Idempotent Key (that probably means you submitted twice, and the other request is still going through). Please try again later.")
	case FailKeyReuse:
		return s.err(400, "idempotency_error", "", "", "Keys for idempotent requests can only be used with the same parameters they were first used with. Try using a key other than the one given if you meant to execute a different request.")
	case FailFault:
		if status == 429 {
			return s.err(429, "invalid_request_error", "rate_limit", "", msg)
		}
		return s.err(status, "api_error", "", "", msg)
	case FailUnsupported:
		r := s.err(501, "invalid_request_error", "", "", msg+". See the coverage table: mocks {action: \"coverage\", service: \"stripe\"}")
		// Without this the client libraries retry a 5xx.
		r.Header["Stripe-Should-Retry"] = "false"
		return r
	}
	return s.err(status, "invalid_request_error", "", "", msg)
}

// --- parameters -------------------------------------------------------

// arg reads a parameter and marks it as acted on.
func (s *stripe) arg(q *Req, name string) any {
	s.used[name] = true
	if v, ok := q.Form[name]; ok {
		return v
	}
	if v := q.Query.Get(name); v != "" {
		return v
	}
	return nil
}

func (s *stripe) text(q *Req, name string) string { return str(s.arg(q, name)) }

// whole reads an integer. ok is false when it is absent.
func (s *stripe) whole(q *Req, name string) (n int64, ok bool, bad *Reply) {
	v := s.text(q, name)
	if v == "" {
		return 0, false, nil
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		r := s.err(400, "invalid_request_error", "parameter_invalid_integer", name, "Invalid integer: "+clip(v, 60))
		return 0, false, &r
	}
	return n, true, nil
}

func (s *stripe) missing(name string) Reply {
	return s.err(400, "invalid_request_error", "parameter_missing", name, "Missing required param: "+name+".")
}

func (s *stripe) noSuch(kind, id, param string) Reply {
	status := 400
	if param == "" {
		status, param = 404, "id"
	}
	return s.err(status, "invalid_request_error", "resource_missing", param, "No such "+kind+": '"+clip(redact(id), 80)+"'")
}

// done finishes an operation: names the parameters that were accepted and had
// no effect, then expands and strips the object.
func (s *stripe) done(q *Req, o object) Reply {
	for _, k := range keysOf(q.Form) {
		if !s.used[k] {
			q.Note("%s was accepted and has no effect in this mock", k)
		}
	}
	return Reply{Status: 200, Body: s.out(o, s.expands(q)), Header: map[string]string{
		"Request-Id": "req_" + s.srv.set.ids.str(alnum, 14), "Stripe-Version": stripeVersion}}
}

func (s *stripe) expands(q *Req) []string {
	var out []string
	for _, v := range asList(q.Form["expand"]) {
		out = append(out, str(v))
	}
	for k, vs := range q.Query {
		if strings.HasPrefix(k, "expand") {
			out = append(out, vs...)
		}
	}
	sort.Strings(out)
	return out
}

// out copies an object for sending. Keys starting with "_" are the mock's own
// or are only sent when expanded ("_line_items").
func (s *stripe) out(o object, expand []string) object {
	c, _ := clone(o).(object)
	for _, path := range expand {
		s.expand(c, strings.Split(path, "."))
	}
	strip(c)
	return c
}

func strip(v any) {
	switch t := v.(type) {
	case object:
		for k, c := range t {
			if strings.HasPrefix(k, "_") {
				delete(t, k)
				continue
			}
			strip(c)
		}
	case []any:
		for _, c := range t {
			strip(c)
		}
	}
}

func (s *stripe) expand(v any, path []string) {
	if len(path) == 0 {
		return
	}
	if l, ok := v.([]any); ok {
		if path[0] == "" { // the list's own ids
			for i, c := range l {
				if o := s.objs[str(c)]; o != nil {
					l[i] = clone(o)
				}
			}
			path = path[1:]
		}
		for _, c := range l {
			s.expand(c, path)
		}
		return
	}
	m, ok := v.(object)
	if !ok {
		return
	}
	key := path[0]
	if hidden, ok := m["_"+key]; ok {
		m[key] = hidden
		delete(m, "_"+key)
	}
	if id, ok := m[key].(string); ok {
		if o := s.objs[id]; o != nil {
			m[key] = clone(o)
		}
	}
	if l, ok := m[key].([]any); ok && len(l) > 0 && str(l[0]) != "" {
		s.expand(m[key], append([]string{""}, path[1:]...)) // a list of ids
		return
	}
	s.expand(m[key], path[1:])
}

// --- objects ----------------------------------------------------------

func (s *stripe) id(prefix string) string { return prefix + s.srv.set.ids.str(alnum, 24) }

func (s *stripe) keep(o object) object {
	id := str(o["id"])
	s.objs[id] = o
	s.order = append(s.order, id)
	return o
}

func (s *stripe) get(id, kind string) object {
	if o := s.objs[id]; o != nil && o["object"] == kind {
		return o
	}
	return nil
}

func (s *stripe) meta(q *Req, o object) {
	m, _ := o["metadata"].(object)
	if m == nil {
		m = object{}
	}
	for k, v := range asMap(s.arg(q, "metadata")) {
		if str(v) == "" {
			delete(m, k)
		} else {
			m[k] = str(v)
		}
	}
	o["metadata"] = m
}

// list answers a list call with Stripe's cursor pagination. keep filters.
func (s *stripe) list(q *Req, kind, url string, want func(object) bool) Reply {
	var all []object
	ids := s.order
	if kind == "event" {
		ids = s.events
	}
	for i := len(ids) - 1; i >= 0; i-- {
		if o := s.get(ids[i], kind); o != nil && want(o) {
			all = append(all, o)
		}
	}
	limit := 10
	if n, ok, bad := s.whole(q, "limit"); bad != nil {
		return *bad
	} else if ok {
		if n < 1 || n > 100 {
			return s.err(400, "invalid_request_error", "parameter_invalid_integer", "limit", "This value must be between 1 and 100.")
		}
		limit = int(n)
	}
	at := func(id string) int {
		return slices.IndexFunc(all, func(o object) bool { return o["id"] == id })
	}
	more := false
	if after := s.text(q, "starting_after"); after != "" {
		i := at(after)
		if i < 0 {
			return s.noSuch(kind, after, "starting_after")
		}
		all = all[i+1:]
	}
	if before := s.text(q, "ending_before"); before != "" {
		i := at(before)
		if i < 0 {
			return s.noSuch(kind, before, "ending_before")
		}
		all = all[:i]
		if len(all) > limit {
			all, more = all[len(all)-limit:], true
		}
	} else if len(all) > limit {
		all, more = all[:limit], true
	}
	for _, k := range keysOfQuery(q.Query) {
		if !s.used[k] && k != "expand" {
			return s.Fail(q, FailUnsupported, 501, "agnt mock: filtering this list by "+k+" is not supported")
		}
	}
	data := make([]any, 0, len(all))
	for _, o := range all {
		data = append(data, o)
	}
	return Reply{Status: 200, Body: s.out(object{"object": "list", "url": url, "has_more": more, "data": data}, s.expands(q))}
}

// --- events -----------------------------------------------------------

// emit records an event and sends it. prev names what changed, for updates.
func (s *stripe) emit(typ string, o object, prev object) {
	data := object{"object": s.out(o, nil)}
	if prev != nil {
		data["previous_attributes"] = prev
	}
	pending := 0
	if s.srv.cfg.Webhook != "" {
		pending = 1
	}
	ev := object{"id": s.id("evt_"), "object": "event", "api_version": stripeVersion, "created": s.now(), "livemode": false,
		"pending_webhooks": pending, "type": typ, "data": data, "request": object{"id": nil, "idempotency_key": nil}}
	if s.trialEvents != nil {
		s.trialEvents = append(s.trialEvents, ev)
		return
	}
	s.publishEvent(ev)
}

func (s *stripe) publishEvent(ev object) {
	s.objs[str(ev["id"])] = ev
	s.events = append(s.events, str(ev["id"]))
	body, _ := json.MarshalIndent(ev, "", "  ")
	s.srv.set.hooks.Emit(&Event{ID: str(ev["id"]), Service: s.srv.cfg.Name, Type: str(ev["type"]), URL: s.srv.cfg.Webhook, Body: body,
		CType: "application/json; charset=utf-8", Sign: s.sign})
}

func (s *stripe) sign(body []byte, at time.Time) map[string]string {
	t := strconv.FormatInt(at.Unix(), 10)
	m := hmac.New(sha256.New, []byte(s.secret))
	m.Write([]byte(t + "."))
	m.Write(body)
	return map[string]string{"Stripe-Signature": "t=" + t + ",v1=" + hex.EncodeToString(m.Sum(nil))}
}

// --- seed -------------------------------------------------------------

// stripeSeed is .agnt/mocks/stripe.json: the prices and customers an app
// refers to by id.
type stripeSeed struct {
	Prices []struct {
		ID       string `json:"id"`
		Amount   int64  `json:"unit_amount"`
		Currency string `json:"currency"`
		Product  string `json:"product_name"`
		Interval string `json:"interval"`
	} `json:"prices"`
	Customers []struct {
		ID    string `json:"id"`
		Email string `json:"email"`
		Name  string `json:"name"`
	} `json:"customers"`
}

func (s *stripe) seed() {
	dir := s.srv.set.opts.ProjectDir
	if dir == "" {
		return
	}
	rel := filepath.Join(".agnt", "mocks", "stripe.json")
	b, err := readConfined(dir, rel)
	if os.IsNotExist(err) {
		return
	}
	var f stripeSeed
	if err == nil {
		err = strictJSON(b, &f)
	}
	if err != nil {
		s.srv.set.opts.Warn("stripe", rel+" was not used: "+err.Error())
		return
	}
	for _, p := range f.Prices {
		if p.ID == "" || p.Currency == "" {
			s.srv.set.opts.Warn("stripe", rel+": a price needs an id and a currency")
			continue
		}
		if p.Interval != "" && !slices.Contains(intervals, p.Interval) {
			s.srv.set.opts.Warn("stripe", fmt.Sprintf("%s: price %s has interval %q, not day, week, month or year", rel, p.ID, p.Interval))
			continue
		}
		name := p.Product
		if name == "" {
			name = p.ID
		}
		prod := s.newProduct(s.id("prod_"), name)
		var rec any
		if p.Interval != "" {
			rec = newRecurring(p.Interval, 1)
		}
		s.newPrice(p.ID, str(prod["id"]), p.Currency, p.Amount, rec)
	}
	for _, c := range f.Customers {
		if c.ID == "" {
			s.srv.set.opts.Warn("stripe", rel+": a customer needs an id")
			continue
		}
		o := s.newCustomer(c.ID)
		o["email"], o["name"] = orNil(c.Email), orNil(c.Name)
	}
}

func orNil(s string) any {
	if s == "" {
		return nil
	}
	return s
}
