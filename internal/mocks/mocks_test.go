package mocks

import (
	"bufio"
	"crypto"
	"crypto/ecdsa"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/outbox"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/testutil/bubble"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// rig runs services without listeners and records the webhooks they send.
type rig struct {
	t    *testing.T
	set  *Set
	got  chan *http.Request
	body chan []byte
	mail []outbox.Message
	adv  bool // the advanced_testing capability; read live by Options.Advanced
}

// newRig grants advanced_testing, so a test exercises the full Pro surface.
// Free-tier gate tests use newFreeRig.
func newRig(t *testing.T, names ...string) *rig { return newRigWith(t, true, names...) }

// newFreeRig starts the mocks on the free tier (no advanced_testing).
func newFreeRig(t *testing.T, names ...string) *rig { return newRigWith(t, false, names...) }

func newRigWith(t *testing.T, advanced bool, names ...string) *rig {
	t.Helper()
	r := &rig{t: t, got: make(chan *http.Request, 100), body: make(chan []byte, 100), adv: advanced}
	web := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		b, _ := io.ReadAll(q.Body)
		r.got <- q
		r.body <- b
	}))
	o := Options{listen: bubble.Listen(t), dial: bubble.Dial(t), ProjectDir: t.TempDir(), App: web.URL, Seed: 1, Sent: func(m outbox.Message) { r.mail = append(r.mail, m) }, Warn: func(n, m string) { t.Errorf("%s: %s", n, m) }, Advanced: func() bool { return r.adv }}
	for _, n := range names {
		o.Services = append(o.Services, ServiceConfig{Name: n, Webhook: web.URL + "/hook"})
	}
	set, err := Open(o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	r.set = set
	// Postmark reports a bounce seconds after the send, as it does in real
	// life; tests that are not about that wait see it at once.
	if srv := set.Server("postmark"); srv != nil {
		srv.mu.Lock()
		srv.prov.(*postmark).bounceAfter = 0
		srv.mu.Unlock()
	}
	return r
}

type reply struct {
	Code   int
	JSON   map[string]any
	Raw    string
	Header http.Header
}

func (r *rig) do(service, method, path, body string, hdr ...string) reply {
	r.t.Helper()
	q := httptest.NewRequest(method, "http://127.0.0.1"+path, strings.NewReader(body))
	if strings.HasPrefix(body, "{") || strings.HasPrefix(body, "[") {
		q.Header.Set("Content-Type", "application/json")
	} else if body != "" {
		q.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		q.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	r.set.Server(service).ServeHTTP(w, q)
	out := reply{Code: w.Code, Raw: w.Body.String(), Header: w.Header()}
	json.Unmarshal(w.Body.Bytes(), &out.JSON)
	return out
}

const sk = "Bearer sk_test_abc"

func (r *rig) stripe(method, path, form string, hdr ...string) reply {
	r.t.Helper()
	return r.do("stripe", method, path, form, append([]string{"Authorization", sk}, hdr...)...)
}

func (r *rig) must(p reply, code int) map[string]any {
	r.t.Helper()
	if p.Code != code {
		r.t.Fatalf("status %d, want %d: %s", p.Code, code, p.Raw)
	}
	return p.JSON
}

func (r *rig) hook() (*http.Request, []byte) {
	r.t.Helper()
	select {
	case q := <-r.got:
		return q, <-r.body
	case <-time.After(5 * time.Second):
		r.t.Fatal("no webhook")
		return nil, nil
	}
}

// The coverage table is the claim. Each supported row must be an operation
// the provider publishes, and each published operation must be in the table.
func TestCoverageIsTrue(t *testing.T) {
	for _, n := range Names() {
		c, err := CoverageOf(n)
		if err != nil {
			t.Fatal(err)
		}
		spec := loadSpec(n)
		if spec == nil || len(spec.Operations) == 0 {
			t.Errorf("%s has no published list", n)
			continue
		}
		have := map[string]bool{}
		for _, o := range spec.Operations {
			have[opKey(o)] = true
		}
		rows := map[string]bool{}
		for _, r := range c.Rows {
			rows[opKey(r.Operation)] = true
			if r.Supported && !have[opKey(r.Operation)] && !(n == "paypal" && strings.HasPrefix(r.Operation, "POST /v1/")) {
				t.Errorf("%s claims %s, which the provider does not publish", n, r.Operation)
			}
		}
		for o := range have {
			if !rows[o] {
				t.Errorf("%s leaves out %s", n, o)
			}
		}
		if c.Supported == 0 || c.Supported > c.Total {
			t.Errorf("%s: %d of %d", n, c.Supported, c.Total)
		}
	}
}

// An operation the mock does not have fails, in the provider's shape, for
// every unsupported row there is.
func TestUnsupportedNeverSucceeds(t *testing.T) {
	r := newRig(t, Names()...)
	for _, n := range Names() {
		c, _ := CoverageOf(n)
		for _, row := range c.Rows {
			if row.Supported {
				continue
			}
			m, p, _ := strings.Cut(row.Operation, " ")
			var out reply
			if m == "query" || m == "mutation" { // a GraphQL field: ask for it at the one endpoint
				out = r.do(n, "POST", "/graphql", `{"query":"`+m+` { `+p+` }"}`, "Authorization", btAuth, "Braintree-Version", "2019-01-01")
			} else {
				out = r.do(n, m, paramRe.ReplaceAllString(p, "x1"), "", "Authorization", sk)
			}
			if out.Code != 501 {
				t.Errorf("%s %s: %d %s", n, row.Operation, out.Code, out.Raw)
			}
		}
	}
	if len(r.set.Calls("", true, 10)) == 0 || r.set.State().Unsupported == 0 {
		t.Error("unsupported calls are not in the log")
	}
}

// --- Stripe objects against Stripe's published schema ------------------

type schemaProp struct {
	Null  int
	Type  string
	Enum  []string
	Ref   []string
	Str   int
	Obj   *schemaObj
	Items *schemaProp
}
type schemaObj struct {
	Required []string
	Props    map[string]*schemaProp
}

func conforms(t *testing.T, schema map[string]*schemaObj, at string, v any, o *schemaObj) {
	m, ok := v.(map[string]any)
	if !ok {
		t.Errorf("%s is %T, not an object", at, v)
		return
	}
	for _, k := range o.Required {
		if _, ok := m[k]; !ok {
			t.Errorf("%s.%s is required and missing", at, k)
		}
	}
	for k, c := range m {
		p := o.Props[k]
		if p == nil {
			t.Errorf("%s.%s is not in the published schema", at, k)
			continue
		}
		propConforms(t, schema, at+"."+k, c, p)
	}
}

func propConforms(t *testing.T, schema map[string]*schemaObj, at string, v any, p *schemaProp) {
	if v == nil {
		if p.Null == 0 && at != "event.request.id" {
			t.Errorf("%s is null, and may not be", at)
		}
		return
	}
	switch x := v.(type) {
	case string:
		if p.Type != "string" && p.Str == 0 {
			t.Errorf("%s is a string, schema says %q %v", at, p.Type, p.Ref)
		}
		if len(p.Enum) > 0 && !slices.Contains(p.Enum, x) {
			t.Errorf("%s = %q is not one of %v", at, x, p.Enum)
		}
	case bool:
		if p.Type != "boolean" {
			t.Errorf("%s is a boolean, schema says %q", at, p.Type)
		}
	case float64:
		if p.Type != "integer" && p.Type != "number" {
			t.Errorf("%s is a number, schema says %q", at, p.Type)
		}
	case []any:
		if p.Type != "array" {
			t.Errorf("%s is a list, schema says %q", at, p.Type)
		} else if p.Items != nil {
			for i, c := range x {
				propConforms(t, schema, fmt.Sprintf("%s[%d]", at, i), c, p.Items)
			}
		}
	case map[string]any:
		if p.Obj != nil {
			conforms(t, schema, at, v, p.Obj)
		} else if len(p.Ref) > 0 {
			if o := schema[fmt.Sprint(x["object"])]; o != nil {
				conforms(t, schema, at, v, o)
			}
		} else if p.Type != "object" {
			t.Errorf("%s is an object, schema says %q", at, p.Type)
		}
	}
}

func TestStripeObjectsMatchTheSchema(t *testing.T) {
	b, err := os.ReadFile("testdata/stripe_schema.json")
	if err != nil {
		t.Fatal(err)
	}
	var schema map[string]*schemaObj
	if err := json.Unmarshal(b, &schema); err != nil {
		t.Fatal(err)
	}
	r := newRig(t, "stripe")
	// Everything the mock can make.
	r.must(r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_createDispute&return_url=http://localhost/"), 200)
	r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa_chargeDeclined")
	r.must(r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_authenticationRequired&return_url=http://localhost/"), 200)
	ok := r.must(r.stripe("POST", "/v1/payment_intents", "amount=2000&currency=usd&confirm=true&payment_method=pm_card_visa"), 200)
	r.must(r.stripe("POST", "/v1/refunds", "amount=500&payment_intent="+str(ok["id"])), 200)
	cus := r.must(r.stripe("POST", "/v1/customers", "email=a@example.com&payment_method=pm_card_visa"), 200)
	price := r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=900&recurring[interval]=month&product_data[name]=Plan"), 200)
	sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+str(cus["id"])+"&items[0][price]="+str(price["id"])+"&payment_behavior=default_incomplete"), 200)
	cs := r.must(r.stripe("POST", "/v1/checkout/sessions", "mode=payment&success_url=http://localhost/ok&line_items[0][quantity]=2&line_items[0][price_data][currency]=usd&line_items[0][price_data][unit_amount]=100&line_items[0][price_data][product_data][name]=Mug"), 200)
	r.must(r.do("stripe", "POST", "/pay/"+str(cs["id"]), "do=pay&card=4242424242424242&email=b@example.com"), 303)
	_ = sub

	s := r.set.Server("stripe").prov.(*stripe)
	seen := map[string]int{}
	for id, o := range s.objs {
		var v any
		json.Unmarshal(jsonBytes(s.out(o, nil)), &v)
		kind := str(o["object"])
		sc := schema[kind]
		if sc == nil {
			t.Errorf("no schema for %s", kind)
			continue
		}
		seen[kind]++
		if kind == "event" {
			inner := v.(map[string]any)["data"].(map[string]any)["object"]
			conforms(t, schema, "event.data.object("+id+")", inner, schema[str(dig(inner, "object"))])
			continue
		}
		conforms(t, schema, kind, v, sc)
	}
	for _, k := range []string{"payment_intent", "charge", "customer", "refund", "checkout.session", "subscription", "invoice", "dispute", "event", "product", "price", "payment_method"} {
		if seen[k] == 0 {
			t.Errorf("no %s was made", k)
		}
	}
	for _, li := range asMap(s.objs[str(cs["id"])]["_line_items"])["data"].([]any) {
		var v any
		json.Unmarshal(jsonBytes(li), &v)
		conforms(t, schema, "item", v, schema["item"])
	}
}

func TestStripeRefusals(t *testing.T) {
	r := newRig(t, "stripe")
	cases := []struct {
		name, method, path, form string
		hdr                      []string
		code                     int
		want                     string
	}{
		{"no key", "POST", "/v1/customers", "", []string{"Authorization", ""}, 401, "did not provide an API key"},
		{"live key", "POST", "/v1/customers", "", []string{"Authorization", "Bearer sk_live_abcdefgh"}, 401, "never accept live keys"},
		{"live key in the body", "POST", "/v1/customers", "description=rk_live_abcdefgh", nil, 401, "never accept live keys"},
		{"live key as basic auth", "POST", "/v1/customers", "", []string{"Authorization", "Basic " + base64.StdEncoding.EncodeToString([]byte("sk_live_abcdefgh:"))}, 401, "never accept live keys"},
		{"unknown parameter", "POST", "/v1/payment_intents", "amount=1&currency=usd&colour=red", nil, 400, "Received unknown parameter: colour"},
		{"missing amount", "POST", "/v1/payment_intents", "currency=usd", nil, 400, "parameter_missing"},
		{"bad amount", "POST", "/v1/payment_intents", "amount=9.99&currency=usd", nil, 400, "parameter_invalid_integer"},
		{"no such", "GET", "/v1/payment_intents/pi_none", "", nil, 404, "resource_missing"},
		{"publishable key", "POST", "/v1/customers", "", []string{"Authorization", "Bearer pk_test_x"}, 401, "secret_key_required"},
		{"secret key from a page", "POST", "/v1/customers", "", []string{"Origin", "http://localhost:3000"}, 401, "sent from a web page"},
		{"another site", "GET", "/v1/events", "", []string{"Origin", "https://evil.example"}, 403, "refused a request"},
		{"a loopback origin that is not a web page", "GET", "/v1/events", "", []string{"Origin", "file://localhost"}, 403, "refused a request"},
		{"a real card", "POST", "/v1/payment_methods", "type=card&card[number]=4111111111111111&card[exp_month]=1&card[exp_year]=2040", nil, 402, "test_mode_live_card"},
		{"a card that is not reproduced", "POST", "/v1/payment_methods", "type=card&card[number]=4100000000000019", nil, 501, "not reproduced"},
		{"declined", "POST", "/v1/payment_intents", "amount=1&currency=usd&confirm=true&payment_method=pm_card_visa_chargeDeclinedInsufficientFunds", nil, 402, "insufficient_funds"},
		{"connect", "POST", "/v1/customers", "", []string{"Stripe-Account", "acct_1"}, 501, "Connect"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			out := r.stripe(c.method, c.path, c.form, c.hdr...)
			if out.Code != c.code || !strings.Contains(out.Raw, c.want) {
				t.Errorf("%d %s", out.Code, out.Raw)
			}
		})
	}
	// Nothing sensitive is in the log, in any field.
	for _, c := range r.set.Calls("", false, maxCalls) {
		full, _ := r.set.CallByID(c.ID)
		all := string(jsonBytes(full))
		for _, bad := range []string{"4111111111111111", "live_abcdefgh", "sk_test_abc"} {
			if strings.Contains(all, bad) {
				t.Errorf("the log holds %s: %s", bad, all)
			}
		}
	}
}

func TestRedact(t *testing.T) {
	for in, want := range map[string]string{
		"card 4111 1111 1111 1111 ok":      "card [card number removed] ok",
		"4111-1111-1111-1111":              "[card number removed]",
		"4242424242424242":                 "4242424242424242",
		"order 1234567890123":              "order 1234567890123",
		`{"cvc":"123"}`:                    `{"cvc":"***"}`,
		"key sk_test_abcdef and SG.abcdef": "key sk_test_… and SG.…",
		"whsec_abcdefgh":                   "whsec_…",
	} {
		if got := redact(in); got != want {
			t.Errorf("redact(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestDNSRebinding(t *testing.T) {
	r := newRig(t, "stripe")
	q := httptest.NewRequest("GET", "http://evil.example/v1/events", nil)
	w := httptest.NewRecorder()
	r.set.Server("stripe").ServeHTTP(w, q)
	if w.Code != http.StatusMisdirectedRequest {
		t.Errorf("a foreign Host got %d", w.Code)
	}
}

func TestStripeIdempotency(t *testing.T) {
	r := newRig(t, "stripe")
	k := []string{"Idempotency-Key", "k1"}
	a := r.must(r.stripe("POST", "/v1/payment_intents", "amount=100&currency=usd", k...), 200)
	again := r.stripe("POST", "/v1/payment_intents", "amount=100&currency=usd", k...)
	if r.must(again, 200)["id"] != a["id"] || again.Header.Get("Idempotent-Replayed") != "true" {
		t.Error("the retry made a second intent, or is not marked as a replay")
	}
	if out := r.stripe("POST", "/v1/payment_intents", "amount=200&currency=usd", k...); out.Code != 400 || dig(out.JSON, "error", "type") != "idempotency_error" {
		t.Errorf("the same key with other parameters: %d %s", out.Code, out.Raw)
	}
	// A request that fails validation is not kept.
	r.must(r.stripe("POST", "/v1/payment_intents", "currency=usd", "Idempotency-Key", "k2"), 400)
	r.must(r.stripe("POST", "/v1/payment_intents", "amount=5&currency=usd", "Idempotency-Key", "k2"), 200)
	// A decline is.
	decl := "amount=5&currency=usd&confirm=true&payment_method=pm_card_visa_chargeDeclined"
	one := r.stripe("POST", "/v1/payment_intents", decl, "Idempotency-Key", "k3")
	two := r.stripe("POST", "/v1/payment_intents", decl, "Idempotency-Key", "k3")
	if one.Code != 402 || one.Raw != two.Raw {
		t.Error("a decline was not replayed")
	}
	// The answer is the first one even after the object has changed.
	r.must(r.stripe("POST", "/v1/payment_intents/"+str(a["id"])+"/cancel", ""), 200)
	if r.must(r.stripe("POST", "/v1/payment_intents", "amount=100&currency=usd", k...), 200)["status"] != "requires_payment_method" {
		t.Error("the replay shows later state")
	}
}

// hangUp is a response whose connection says when it is closed.
type hangUp struct {
	*httptest.ResponseRecorder
	net.Conn
	closed func()
}

func (h hangUp) Hijack() (net.Conn, *bufio.ReadWriter, error) { return h, nil, nil }
func (h hangUp) Close() error                                 { h.closed(); return nil }
func (h hangUp) Write(b []byte) (int, error)                  { return h.ResponseRecorder.Write(b) }

// A lost call is in the log before its caller can know the answer is lost: a
// playbook reads the log in order to tell a retry from the call it repeats.
func TestLostCallIsLoggedBeforeTheHangUp(t *testing.T) {
	r := newRig(t, "stripe")
	srv := r.set.Server("stripe")
	if err := srv.faults.SetConfig(&proxy.ChaosConfig{Enabled: true, Rules: []*proxy.ChaosRule{{ID: "lost", Type: proxy.ChaosLostResponse, Enabled: true, MaxHits: 1}}}); err != nil {
		t.Fatal(err)
	}
	q := httptest.NewRequest("POST", "/v1/payment_intents", strings.NewReader("amount=100&currency=usd"))
	q.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	q.Header.Set("Authorization", sk)
	logged := -1
	srv.Serve(hangUp{ResponseRecorder: httptest.NewRecorder(), closed: func() { logged = len(r.set.Calls("stripe", false, 0)) }}, q)
	if logged != 1 {
		t.Errorf("%d calls in the log when the connection closed, want 1 (-1: it never closed)", logged)
	}
}

// The provider does the work, the caller gets no answer, and a retry with the
// same key gets the first result.
func TestLostResponse(t *testing.T) {
	r := newRig(t, "stripe")
	srv := r.set.Server("stripe")
	if err := srv.faults.SetConfig(&proxy.ChaosConfig{Enabled: true, Rules: []*proxy.ChaosRule{{ID: "lost", Type: proxy.ChaosLostResponse, Enabled: true, MaxHits: 1}}}); err != nil {
		t.Fatal(err)
	}
	send := func() (*http.Response, error) {
		q, _ := http.NewRequest("POST", srv.URL()+"/v1/payment_intents", strings.NewReader("amount=100&currency=usd"))
		q.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		q.Header.Set("Authorization", sk)
		q.Header.Set("Idempotency-Key", "x")
		q.GetBody = nil
		return (&http.Client{Transport: &http.Transport{DisableKeepAlives: true}}).Do(q)
	}
	if resp, err := send(); err == nil {
		t.Fatalf("an answer arrived: %s", resp.Status)
	}
	resp, err := send()
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.Header.Get("Idempotent-Replayed") != "true" {
		t.Error("the first request was not processed")
	}
	if l := r.must(r.stripe("GET", "/v1/payment_intents", ""), 200); len(l["data"].([]any)) != 1 {
		t.Error("not exactly one intent")
	}
}

func TestStripeFlows(t *testing.T) {
	r := newRig(t, "stripe")
	t.Run("3-D Secure", func(t *testing.T) {
		pi := r.must(r.stripe("POST", "/v1/payment_intents", "amount=100&currency=usd&confirm=true&payment_method=pm_card_threeDSecure2Required&return_url=http://localhost:1/back"), 200)
		if pi["status"] != "requires_action" {
			t.Fatal(pi["status"])
		}
		u, _ := url.Parse(str(dig(pi, "next_action", "redirect_to_url", "url")))
		if pg := r.do("stripe", "GET", u.Path, ""); !strings.Contains(pg.Raw, "agnt mock") || !strings.Contains(pg.Raw, "No money moves") {
			t.Error("the page is not labelled as a mock")
		}
		back := r.do("stripe", "POST", u.Path, "do=approve")
		if back.Code != 303 || !strings.Contains(back.Header.Get("Location"), "redirect_status=succeeded") {
			t.Errorf("%d %s", back.Code, back.Header.Get("Location"))
		}
		if r.must(r.stripe("GET", "/v1/payment_intents/"+str(pi["id"]), ""), 200)["status"] != "succeeded" {
			t.Error("not paid after approval")
		}
	})
	t.Run("off session needs authentication", func(t *testing.T) {
		out := r.stripe("POST", "/v1/payment_intents", "amount=100&currency=usd&confirm=true&off_session=true&payment_method=pm_card_authenticationRequired")
		if out.Code != 402 || dig(out.JSON, "error", "code") != "authentication_required" {
			t.Error(out.Raw)
		}
	})
	t.Run("manual capture and refunds", func(t *testing.T) {
		pi := r.must(r.stripe("POST", "/v1/payment_intents", "amount=1000&currency=usd&confirm=true&capture_method=manual&payment_method=pm_card_visa&expand[]=latest_charge"), 200)
		if pi["status"] != "requires_capture" || dig(pi, "latest_charge", "captured") != false {
			t.Fatal(pi)
		}
		id := str(pi["id"])
		r.must(r.stripe("POST", "/v1/payment_intents/"+id+"/capture", ""), 200)
		r.must(r.stripe("POST", "/v1/refunds", "amount=400&payment_intent="+id), 200)
		r.must(r.stripe("POST", "/v1/refunds", "amount=700&payment_intent="+id), 400)
		r.must(r.stripe("POST", "/v1/refunds", "payment_intent="+id), 200)
		if out := r.stripe("POST", "/v1/refunds", "payment_intent="+id); dig(out.JSON, "error", "code") != "charge_already_refunded" {
			t.Error(out.Raw)
		}
	})
	t.Run("subscription through an incomplete invoice", func(t *testing.T) {
		cus := str(r.must(r.stripe("POST", "/v1/customers", "email=a@example.com"), 200)["id"])
		price := str(r.must(r.stripe("POST", "/v1/prices", "currency=usd&unit_amount=900&recurring[interval]=month&product_data[name]=Plan"), 200)["id"])
		sub := r.must(r.stripe("POST", "/v1/subscriptions", "customer="+cus+"&items[0][price]="+price+"&payment_behavior=default_incomplete&expand[]=latest_invoice.confirmation_secret"), 200)
		secret := str(dig(sub, "latest_invoice", "confirmation_secret", "client_secret"))
		pi, _, _ := strings.Cut(secret, "_secret_")
		if sub["status"] != "incomplete" || pi == "" {
			t.Fatal(sub)
		}
		// The browser confirms with the publishable key and the client secret.
		r.must(r.do("stripe", "POST", "/v1/payment_intents/"+pi+"/confirm", "key=pk_test_x&client_secret=wrong&payment_method=pm_card_visa", "Origin", "http://localhost:3000"), 400)
		r.must(r.do("stripe", "POST", "/v1/payment_intents/"+pi+"/confirm", "key=pk_test_x&client_secret="+url.QueryEscape(secret)+"&payment_method=pm_card_visa", "Origin", "http://localhost:3000"), 200)
		if st := r.must(r.stripe("GET", "/v1/subscriptions/"+str(sub["id"]), ""), 200)["status"]; st != "active" {
			t.Error(st)
		}
		if r.must(r.stripe("DELETE", "/v1/subscriptions/"+str(sub["id"]), ""), 200)["status"] != "canceled" {
			t.Error("not canceled")
		}
	})
	t.Run("pagination", func(t *testing.T) {
		for range 3 {
			r.must(r.stripe("POST", "/v1/products", "name=p"), 200)
		}
		a := r.must(r.stripe("GET", "/v1/products?limit=2", ""), 200)
		d := a["data"].([]any)
		if a["has_more"] != true || len(d) != 2 {
			t.Fatal(a)
		}
		b := r.must(r.stripe("GET", "/v1/products?limit=100&starting_after="+str(dig(d[1], "id")), ""), 200)
		if b["has_more"] != false || dig(b["data"].([]any)[0], "id") == dig(d[1], "id") {
			t.Error("the second page is wrong")
		}
	})
}

func TestMonthEnds(t *testing.T) {
	at := time.Date(2027, 1, 31, 0, 0, 0, 0, time.UTC).Unix()
	if got := time.Unix(addPeriod(at, newRecurring("month", 1)), 0).UTC().Format("2006-01-02"); got != "2027-02-28" {
		t.Error(got)
	}
}

func TestWebhookSignatures(t *testing.T) {
	r := newRig(t, "stripe", "paypal", "sendgrid", "resend", "mailgun", "twilio")
	env := map[string]string{}
	for _, kv := range r.set.Env() {
		env[kv[0]] = kv[1]
	}
	t.Run("stripe", func(t *testing.T) {
		r.must(r.stripe("POST", "/v1/customers", ""), 200)
		q, b := r.hook()
		s := &shop{secret: env["STRIPE_WEBHOOK_SECRET"]}
		if !s.signed(q.Header.Get("Stripe-Signature"), b) {
			t.Error("signature")
		}
	})
	t.Run("paypal", func(t *testing.T) {
		tok := str(r.must(r.do("paypal", "POST", "/v1/oauth2/token", "grant_type=client_credentials", "Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("a:b"))), 200)["access_token"])
		auth := []string{"Authorization", "Bearer " + tok}
		o := r.must(r.do("paypal", "POST", "/v2/checkout/orders", `{"intent":"CAPTURE","purchase_units":[{"amount":{"currency_code":"USD","value":"10.00"}}]}`, auth...), 201)
		id := str(o["id"])
		if out := r.do("paypal", "POST", "/v2/checkout/orders/"+id+"/capture", "{}", auth...); out.Code != 422 || !strings.Contains(out.Raw, "ORDER_NOT_APPROVED") {
			t.Error(out.Raw)
		}
		r.do("paypal", "POST", "/checkoutnow?token="+id, "do=approve")
		q, b := r.hook()
		crt := r.do("paypal", "GET", "/v1/notifications/certs/CERT-agnt-mock", "")
		blk, _ := pem.Decode([]byte(crt.Raw))
		c, err := x509.ParseCertificate(blk.Bytes)
		if err != nil {
			t.Fatal(err)
		}
		p := r.set.Server("paypal").prov.(*paypal)
		sig, _ := base64.StdEncoding.DecodeString(q.Header.Get("Paypal-Transmission-Sig"))
		sum := p.digest(q.Header.Get("Paypal-Transmission-Id"), q.Header.Get("Paypal-Transmission-Time"), env["AGNT_MOCK_PAYPAL_WEBHOOK_ID"], b)
		if rsa.VerifyPKCS1v15(c.PublicKey.(*rsa.PublicKey), crypto.SHA256, sum, sig) != nil {
			t.Error("signature")
		}
		ask := func(event string) any {
			return r.must(r.do("paypal", "POST", "/v1/notifications/verify-webhook-signature", fmt.Sprintf(`{"auth_algo":"SHA256withRSA","cert_url":"x","transmission_id":%q,"transmission_sig":%q,"transmission_time":%q,"webhook_id":%q,"webhook_event":%s}`,
				q.Header.Get("Paypal-Transmission-Id"), q.Header.Get("Paypal-Transmission-Sig"), q.Header.Get("Paypal-Transmission-Time"), env["AGNT_MOCK_PAYPAL_WEBHOOK_ID"], event), auth...), 200)["verification_status"]
		}
		if got := ask(string(b)); got != "SUCCESS" {
			t.Error(got)
		}
		if got := ask(`{"id":"forged"}`); got != "FAILURE" {
			t.Error(got)
		}
		c1 := r.must(r.do("paypal", "POST", "/v2/checkout/orders/"+id+"/capture", "{}", append(auth, "PayPal-Request-Id", "c")...), 201)
		c2 := r.must(r.do("paypal", "POST", "/v2/checkout/orders/"+id+"/capture", "{}", append(auth, "PayPal-Request-Id", "c")...), 201)
		if fmt.Sprint(c1) != fmt.Sprint(c2) {
			t.Error("the retried capture is not the same capture")
		}
		r.hook()
		r.must(r.do("paypal", "POST", "/v2/checkout/orders/"+id+"/capture", "{}", auth...), 422)
	})
	t.Run("sendgrid", func(t *testing.T) {
		out := r.do("sendgrid", "POST", "/v3/mail/send", `{"personalizations":[{"to":[{"email":"a@example.com"}]}],"from":{"email":"s@example.com"},"subject":"Hi","content":[{"type":"text/plain","value":"x"}]}`, "Authorization", "Bearer SG.x")
		if out.Code != 202 || out.Header.Get("X-Message-Id") == "" {
			t.Fatal(out)
		}
		q, b := r.hook()
		r.hook()
		der, _ := base64.StdEncoding.DecodeString(env["AGNT_MOCK_SENDGRID_WEBHOOK_PUBLIC_KEY"])
		k, err := x509.ParsePKIXPublicKey(der)
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(append([]byte(q.Header.Get("X-Twilio-Email-Event-Webhook-Timestamp")), b...))
		sig, _ := base64.StdEncoding.DecodeString(q.Header.Get("X-Twilio-Email-Event-Webhook-Signature"))
		if !ecdsa.VerifyASN1(k.(*ecdsa.PublicKey), sum[:], sig) {
			t.Error("signature")
		}
	})
	t.Run("twilio's published example", func(t *testing.T) {
		// https://www.twilio.com/docs/usage/security, "Validating signatures".
		v := url.Values{"CallSid": {"CA1234567890ABCDE"}, "Caller": {"+14158675310"}, "Digits": {"1234"}, "From": {"+14158675310"}, "To": {"+18005551212"}}
		if got := twilioSign("12345", "https://example.com/myapp.php?foo=1&bar=2", v); got != "L/OH5YylLD5NRKLltdqwSvS0BnU=" {
			t.Errorf("got %s", got)
		}
	})
	t.Run("twilio", func(t *testing.T) {
		basic := "Basic " + base64.StdEncoding.EncodeToString([]byte("AC1:tok"))
		m := r.must(r.do("twilio", "POST", "/2010-04-01/Accounts/AC1/Messages.json", "To=%2B15551234567&From=%2B15005550006&Body=hi", "Authorization", basic), 201)
		if m["status"] != "queued" {
			t.Error(m)
		}
		q, b := r.hook()
		r.hook()
		v, _ := url.ParseQuery(string(b))
		if q.Header.Get("X-Twilio-Signature") != twilioSign("tok", r.set.opts.App+"/hook", v) {
			t.Error("signature")
		}
		if out := r.do("twilio", "POST", "/2010-04-01/Accounts/AC1/Messages.json", "To=%2B15005550001&From=%2B15005550006&Body=hi", "Authorization", basic); dig(out.JSON, "code") != 21211.0 {
			t.Error(out.Raw)
		}
		// A callback to somewhere else is not called.
		r.must(r.do("twilio", "POST", "/2010-04-01/Accounts/AC1/Messages.json", "To=%2B15551234567&From=%2B15005550006&Body=hi&StatusCallback=http://127.0.0.1:1/x", "Authorization", basic), 201)
		// The first message's webhooks are logged after the app has them.
		wait.Until(t, "the log to say that the callback has no URL", func() bool {
			return slices.ContainsFunc(r.set.hooks.Deliveries("twilio", 10), func(d Delivery) bool { return d.State == "no_url" })
		})
	})
}

func TestEmailProviders(t *testing.T) {
	r := newRig(t, "sendgrid", "resend", "postmark", "mailgun", "ses")
	cases := []struct {
		name, service, path, body string
		hdr                       []string
		code                      int
		want                      string
	}{
		{"resend ok", "resend", "/emails", `{"from":"A <a@example.com>","to":["b@example.com"],"subject":"s","html":"<p>h</p>"}`, []string{"Authorization", "Bearer re_1"}, 200, `"id"`},
		{"resend batch", "resend", "/emails/batch", `[{"from":"a@example.com","to":"b@example.com","subject":"s","text":"t"}]`, []string{"Authorization", "Bearer re_1"}, 200, `"data"`},
		{"resend no key", "resend", "/emails", `{}`, nil, 401, "missing_api_key"},
		{"resend missing", "resend", "/emails", `{"from":"a@example.com"}`, []string{"Authorization", "Bearer re_1"}, 422, "missing_required_field"},
		{"resend react", "resend", "/emails", `{"from":"a@example.com","to":"b@example.com","subject":"s","scheduled_at":"x"}`, []string{"Authorization", "Bearer re_1"}, 501, "not supported"},
		{"sendgrid no content", "sendgrid", "/v3/mail/send", `{"personalizations":[{"to":[{"email":"b@example.com"}]}],"from":{"email":"a@example.com"},"subject":"s"}`, []string{"Authorization", "Bearer SG.1"}, 400, "content parameter is required"},
		{"sendgrid duplicate", "sendgrid", "/v3/mail/send", `{"personalizations":[{"to":[{"email":"b@example.com"},{"email":"B@example.com"}]}],"from":{"email":"a@example.com"},"subject":"s","content":[{"type":"text/plain","value":"x"}]}`, []string{"Authorization", "Bearer SG.1"}, 400, "should be unique"},
		{"postmark ok", "postmark", "/email", `{"From":"a@example.com","To":"b@example.com, c@example.com","Subject":"s","TextBody":"t"}`, []string{"X-Postmark-Server-Token", "POSTMARK_API_TEST"}, 200, `"ErrorCode":0`},
		{"postmark bad", "postmark", "/email", `{"From":"a@example.com","Subject":"s","TextBody":"t"}`, []string{"X-Postmark-Server-Token", "POSTMARK_API_TEST"}, 422, `"ErrorCode":300`},
		{"mailgun ok", "mailgun", "/v3/mg.example.com/messages", "from=a@example.com&to=b@example.com&subject=s&text=t", []string{"Authorization", "Basic " + base64.StdEncoding.EncodeToString([]byte("api:key-1"))}, 200, "Queued. Thank you."},
		{"mailgun no auth", "mailgun", "/v3/mg.example.com/messages", "from=a@example.com", nil, 401, "Forbidden"},
		{"ses ok", "ses", "/v2/email/outbound-emails", `{"FromEmailAddress":"a@example.com","Destination":{"ToAddresses":["b@example.com"]},"Content":{"Simple":{"Subject":{"Data":"s"},"Body":{"Text":{"Data":"t"}}}}}`, []string{"Authorization", "AWS4-HMAC-SHA256 x"}, 200, "MessageId"},
		{"ses raw", "ses", "/v2/email/outbound-emails", `{"Content":{"Raw":{"Data":"` + base64.StdEncoding.EncodeToString([]byte("From: a@example.com\r\nTo: b@example.com\r\nSubject: raw\r\n\r\nhi")) + `"}}}`, []string{"Authorization", "AWS4-HMAC-SHA256 x"}, 200, "MessageId"},
	}
	sent := 0
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			before := len(r.mail)
			out := r.do(c.service, "POST", c.path, c.body, c.hdr...)
			if out.Code != c.code || !strings.Contains(out.Raw, c.want) {
				t.Errorf("%d %s", out.Code, out.Raw)
			}
			if got := len(r.mail) > before; got != (c.code == 200) {
				t.Errorf("in the outbox: %v", got)
			}
		})
	}
	sent = len(r.mail)
	if sent != 6 {
		t.Errorf("%d messages in the outbox", sent)
	}
	if m := r.mail[len(r.mail)-1]; m.Subject != "raw" || m.Kind != outbox.KindEmail {
		t.Errorf("%+v", m)
	}
}

func TestCustomMock(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, ".agnt/mocks/stock.json", `{"title":"Stock service","auth":{"header":"X-Key"},
	 "collections":{"items":{"path":"/items","id_prefix":"it_","required":["sku"],"seed":[{"id":"it_1","sku":"mug","qty":3}]}},
	 "routes":[{"path":"/stock/:sku","when":{"query":{"fast":"1"}},"body":{"sku":"{{path.sku}}","n":"{{seq}}"}},
	  {"path":"/stock/:sku","responses":[{"status":503},{"status":200,"body":{"ok":true}}]},
	  {"method":"POST","path":"/hold","status":202,"body":{"qty":"{{body.qty}}","note":"for {{body.who.name}}"},"webhook":{"type":"held","body":{"qty":"{{body.qty}}"}}}]}`)
	var warned []string
	set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "stock", File: ".agnt/mocks/stock.json"}}, Warn: func(n, m string) { warned = append(warned, m) }})
	if err != nil || len(warned) > 0 {
		t.Fatal(err, warned)
	}
	t.Cleanup(set.Close)
	r := &rig{t: t, set: set}
	k := []string{"X-Key", "1"}
	r.must(r.do("stock", "GET", "/items", ""), 401)
	if out := r.do("stock", "GET", "/stock/mug?fast=1", "", k...); out.Raw != `{"n":1,"sku":"mug"}` {
		t.Error(out.Raw)
	}
	r.must(r.do("stock", "GET", "/stock/mug", "", k...), 503)
	r.must(r.do("stock", "GET", "/stock/mug", "", k...), 200)
	r.must(r.do("stock", "GET", "/stock/mug", "", k...), 200)
	if out := r.do("stock", "POST", "/hold", `{"qty":2,"who":{"name":"Al"}}`, k...); out.Code != 202 || out.Raw != `{"note":"for Al","qty":2}` {
		t.Error(out.Raw)
	}
	r.must(r.do("stock", "POST", "/items", `{"qty":1}`, k...), 400)
	id := str(r.must(r.do("stock", "POST", "/items", `{"sku":"cup"}`, k...), 201)["id"])
	r.must(r.do("stock", "PATCH", "/items/"+id, `{"qty":9}`, k...), 200)
	if got := r.must(r.do("stock", "GET", "/items/"+id, "", k...), 200); got["qty"] != 9.0 || got["sku"] != "cup" {
		t.Error(got)
	}
	r.must(r.do("stock", "DELETE", "/items/"+id, "", k...), 204)
	r.must(r.do("stock", "GET", "/items/"+id, "", k...), 404)
	r.must(r.do("stock", "GET", "/nowhere", "", k...), 501)
	set.Reset(0)
	r.must(r.do("stock", "GET", "/stock/mug", "", k...), 503)

	// An edit is picked up; a broken one is reported and the old one stays.
	write(t, dir, ".agnt/mocks/stock.json", `{"routes":[{"path":"/new","body":"hello"}]}`)
	if out := r.do("stock", "GET", "/new", ""); out.Raw != "hello" {
		t.Error("the edited file was not read:", out.Raw)
	}
	write(t, dir, ".agnt/mocks/stock.json", `{"routes":[{"path":"/new","bdoy":"typo!"}]}`)
	if out := r.do("stock", "GET", "/new", ""); out.Raw != "hello" || len(warned) != 1 || !strings.Contains(warned[0], "bdoy") {
		t.Error(out.Raw, warned)
	}
}

func TestCustomMockRefusals(t *testing.T) {
	dir, outside := t.TempDir(), t.TempDir()
	write(t, outside, "x.json", `{"routes":[{"path":"/","body":"secret"}]}`)
	os.Symlink(outside+"/x.json", dir+"/link.json")
	for name, body := range map[string]string{
		"status.json": `{"routes":[{"path":"/","status":99}]}`, "path.json": `{"routes":[{"path":"x"}]}`, "tmpl.json": `{"routes":[{"path":"/","body":"{{env.HOME}}"}]}`,
		"delay.json": `{"routes":[{"path":"/","delay_ms":999999}]}`, "empty.json": `{}`, "junk.json": `{`, "both.json": `{"routes":[{"path":"/","body":1,"responses":[{"body":2}]}]}`,
	} {
		write(t, dir, name, body)
	}
	for _, f := range []string{"link.json", "../x.json", "/etc/hostname", "missing.json", "status.json", "path.json", "tmpl.json", "delay.json", "empty.json", "junk.json", "both.json"} {
		warned := ""
		set, err := Open(Options{ProjectDir: dir, Services: []ServiceConfig{{Name: "m", File: f}}, Warn: func(_, m string) { warned = m }})
		if err != nil {
			t.Fatal(err)
		}
		switch outsider := f == "../x.json" || f == "/etc/hostname"; {
		case warned == "":
			t.Errorf("%s was accepted", f)
		case outsider && set.Server("m") != nil:
			t.Errorf("%s, outside the project, was started", f)
		case !outsider:
			// It runs, refusing everything, so that fixing the file turns it on.
			r := &rig{t: t, set: set}
			if out := r.do("m", "GET", "/", ""); out.Code != 503 || !strings.Contains(out.Raw, "not usable") {
				t.Errorf("%s: %d %s", f, out.Code, out.Raw)
			}
		}
		set.Close()
	}
}

func TestWebhookTargetsAreLoopback(t *testing.T) {
	for _, u := range []string{"http://example.com/hook", "http://10.0.0.5/hook", "ftp://localhost/", "http://user:pw@example.com/", "http://169.254.169.254/"} {
		warned := ""
		set, err := Open(Options{NoListen: true, Services: []ServiceConfig{{Name: "stripe", Webhook: u}}, Warn: func(_, m string) { warned = m }})
		if err != nil {
			t.Fatal(err)
		}
		if set.Server("stripe") != nil || warned == "" {
			t.Errorf("%s was accepted", u)
		}
		set.Close()
	}
	if _, err := Open(Options{App: "https://shop.example.com"}); err == nil {
		t.Error("an app on the internet was accepted")
	}
	if _, err := Open(Options{App: "http://user:pw@localhost:3000"}); err == nil {
		t.Error("an app URL with credentials was accepted")
	}
}

func TestResetWhileDelivering(t *testing.T) {
	r := newRig(t, "stripe")
	for range 5 {
		for range 10 {
			r.stripe("POST", "/v1/customers", "")
		}
		r.set.Reset(0)
	}
	if n := len(r.set.Calls("", false, 0)); n != 0 {
		t.Errorf("%d calls left", n)
	}
	r.must(r.stripe("POST", "/v1/customers", ""), 200)
}

func TestCoveragePageIsCurrent(t *testing.T) {
	b, err := os.ReadFile("../../site/docs/features/mock-coverage.md")
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != CoverageMarkdown() {
		t.Error("site/docs/features/mock-coverage.md is out of date: run go generate ./internal/mocks")
	}
}

func TestTrigger(t *testing.T) {
	r := newRig(t, "stripe", "resend")
	pi := r.must(r.stripe("POST", "/v1/payment_intents", "amount=1000&currency=usd&confirm=true&payment_method=pm_card_visa"), 200)
	ch := str(pi["latest_charge"])
	if _, err := r.set.Trigger("stripe", "dispute", map[string]any{"charge": ch}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.set.Trigger("stripe", "dispute", map[string]any{"charge": ch}); err == nil {
		t.Error("one charge was disputed twice")
	}
	if l := r.must(r.stripe("GET", "/v1/disputes", ""), 200)["data"].([]any); len(l) != 1 {
		t.Error("no dispute")
	}
	_, first := r.hook()
	if _, err := r.set.Trigger("stripe", "redeliver", map[string]any{"event_id": dig(decoded(string(first)), "id")}); err != nil {
		t.Fatal(err)
	}
	for range 20 {
		if _, b := r.hook(); string(b) == string(first) {
			return
		}
	}
	t.Error("the event was not sent again")
}

// Closing the mocks ends a playbook that is waiting for the app.
func TestCloseStopsAPlaybook(t *testing.T) {
	set := openShop(t, false, "no_reconcile")
	write(t, set.opts.ProjectDir, AppFile, strings.Replace(shopAppJSON, `"wait_seconds": 1`, `"wait_seconds": 60`, 1))
	if _, err := set.Start("webhook-never", "", 3); err != nil {
		t.Fatal(err)
	}
	if _, err := set.Start("webhook-late", "", 3); err == nil {
		t.Error("two playbooks ran at once")
	}
	time.Sleep(200 * time.Millisecond)
	began := time.Now()
	set.Close()
	if d := time.Since(began); d > 20*time.Second {
		t.Errorf("close took %s", d)
	}
	if rep := set.LastReport(0); rep.Result != "stopped" {
		t.Errorf("a stopped run says %s", rep.Result)
	}
}
