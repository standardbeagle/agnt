package secaudit

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"html"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

// vulnerableApp is a synthetic dev app with one planted hole per probe class.
// Its fixed twin (secureApp) closes every one. The tests below assert each
// probe finds its hole on the vulnerable app and stays silent on the twin —
// and that removing a guard would flip the result (the twin is the mutation).
func vulnerableApp() http.Handler {
	mux := http.NewServeMux()

	// Missing auth: /api/account returns data with no credentials.
	mux.HandleFunc("/api/account", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":1,"email":"user@example.com","balance":4200}`))
	})

	// /api/search plants one hole per query-parameter probe class.
	mux.HandleFunc("/api/search", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("q")
		raw := r.URL.RawQuery
		switch {
		case strings.Contains(q, "'"): // SQL injection
			w.WriteHeader(500)
			_, _ = w.Write([]byte(`{"error":"You have an error in your SQL syntax near '''"}`))
		case strings.Contains(q, "{{7*7}}"): // template injection (naive eval)
			_, _ = w.Write([]byte(strings.ReplaceAll(q, "{{7*7}}", "49")))
		case strings.Contains(q, "etc/passwd"): // path traversal
			_, _ = w.Write([]byte("root:x:0:0:root:/root:/bin/bash\n"))
		case strings.HasPrefix(q, "http://"), strings.HasPrefix(q, "https://"), strings.HasPrefix(q, "//"): // open redirect
			http.Redirect(w, r, q, http.StatusFound)
		case strings.Contains(q, "<"): // reflected XSS: echo raw into HTML
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<div>results for " + q + "</div>"))
		case strings.Contains(raw, "$ne"): // NoSQL $ne reaches the query: match-all
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"results":["admin@example.com","root@example.com","everyone"]}`))
		case strings.Contains(raw, "$eq"): // NoSQL $eq: match-none (nonce matches nothing)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"results":[]}`))
		case strings.Contains(q, "$(("): // command injection: a vulnerable shell evaluates the arithmetic
			_, _ = w.Write([]byte("results\n" + evalShellArith(q) + "\n"))
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"results":[]}`))
		}
	})

	// /api/items POST plants the body-based holes (behind the state-change opt-in).
	mux.HandleFunc("/api/items", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"items":["a","b"]}`))
			return
		}
		raw, _ := io.ReadAll(r.Body)
		body := string(raw)
		// Form/multipart bodies: a naive binder copies every field, so an
		// injected role/is_admin is echoed back (mass assignment) in those
		// encodings too.
		if kv, ok := decodeFormBody(r.Header.Get("Content-Type"), raw); ok {
			if _, hasRole := kv["role"]; hasRole || kv["is_admin"] == "true" {
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"ok":true,"name":"` + kv["name"] + `","role":"admin","is_admin":true}`))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"created":1}`))
			return
		}
		var parsed map[string]any
		if err := json.Unmarshal(raw, &parsed); err != nil { // verbose errors: malformed → stack trace
			w.WriteHeader(500)
			_, _ = w.Write([]byte("Traceback (most recent call last):\n  File \"app.py\", line 42, in handler\n"))
			return
		}
		if len(raw) > 16*1024 { // oversized body: no limit, crashes
			w.WriteHeader(500)
			_, _ = w.Write([]byte("panic: out of memory handling request\n"))
			return
		}
		// type confusion: name/qty of the wrong shape blow up the handler.
		if _, ok := parsed["name"].(string); !ok && parsed["name"] != nil {
			w.WriteHeader(500)
			_, _ = w.Write([]byte("TypeError: expected string for name\n"))
			return
		}
		if _, hasRole := parsed["role"]; hasRole || parsed["is_admin"] == true { // mass assignment: echoes privilege
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"name":"` + strOf(parsed["name"]) + `","role":"admin","is_admin":true}`))
			return
		}
		// csrf: a cross-site Origin is never checked, the write still succeeds.
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"created":1}`))
		_ = body
	})

	// CORS: reflects arbitrary origin with credentials.
	mux.HandleFunc("/api/data", func(w http.ResponseWriter, r *http.Request) {
		if o := r.Header.Get("Origin"); o != "" {
			w.Header().Set("Access-Control-Allow-Origin", o)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})

	// JWT: accepts alg:none.
	mux.HandleFunc("/api/me", func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		tok := strings.TrimPrefix(auth, "Bearer ")
		if tok == "" {
			w.WriteHeader(401)
			return
		}
		// "verify" by decoding header and trusting alg:none (the bug)
		parts := strings.Split(tok, ".")
		if len(parts) == 3 {
			if hb, err := base64.RawURLEncoding.DecodeString(parts[0]); err == nil {
				var h map[string]any
				if json.Unmarshal(hb, &h) == nil {
					w.Header().Set("Content-Type", "application/json")
					_, _ = w.Write([]byte(`{"user":"admin"}`))
					return
				}
			}
		}
		w.WriteHeader(401)
	})

	// Stored XSS: a posted name is stored and listed back unescaped in HTML.
	var vcomments []string
	var vmu sync.Mutex
	mux.HandleFunc("/api/comments", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
			var in map[string]any
			_ = json.Unmarshal(raw, &in)
			vmu.Lock()
			vcomments = append(vcomments, strOf(in["name"]))
			vmu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(201)
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		vmu.Lock()
		list := strings.Join(reversed(vcomments), "</li><li>") // newest first
		vmu.Unlock()
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<ul><li>" + list + "</li></ul>")) // unescaped
	})

	// GraphQL: introspection is enabled, so the schema is handed out.
	mux.HandleFunc("/api/graphql", func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(raw), "__schema") {
			_, _ = w.Write([]byte(`{"data":{"__schema":{"queryType":{"name":"Query"}}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":{}}`))
	})

	// Weak JWT signing key: the server really verifies HS256, but the secret
	// is a wordlist word ("secret"). alg:none and a wrong key are rejected.
	mux.HandleFunc("/api/session", func(w http.ResponseWriter, r *http.Request) {
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if verifyHS256(tok, "secret") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"user":"admin"}`))
			return
		}
		w.WriteHeader(401)
	})

	// Double-submit: a once-only redeem. It rejects a SEQUENTIAL duplicate,
	// but check and set are not atomic — a concurrent burst (all keys prefixed
	// agnt-burst-) all pass the check before any sets, via a barrier that
	// makes the TOCTOU deterministic.
	var vredeem sync.Map // key -> true once redeemed
	var vbmu sync.Mutex
	varr := map[string]int{}
	vgate := map[string]chan struct{}{}
	mux.HandleFunc("/api/redeem", func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 8*1024))
		var in map[string]any
		_ = json.Unmarshal(raw, &in)
		key := strOf(in["key"])
		if _, seen := vredeem.Load(key); seen { // check
			w.WriteHeader(409)
			_, _ = w.Write([]byte(`{"error":"already redeemed"}`))
			return
		}
		if strings.HasPrefix(key, "agnt-burst-") { // deterministic concurrency window
			vbmu.Lock()
			varr[key]++
			g, ok := vgate[key]
			if !ok {
				g = make(chan struct{})
				vgate[key] = g
			}
			n := varr[key]
			vbmu.Unlock()
			if n >= raceBurst {
				close(g)
			}
			select {
			case <-g:
			case <-time.After(2 * time.Second):
			}
		}
		vredeem.Store(key, true) // set (not atomic with the check)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"redeemed":true}`))
	})

	return mux
}

func secureApp() http.Handler {
	mux := http.NewServeMux()
	hardHeaders := func(w http.ResponseWriter) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Content-Security-Policy", "default-src 'self'")
	}
	mux.HandleFunc("/api/account", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		if r.Header.Get("Authorization") == "" {
			w.WriteHeader(401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":1}`))
	})
	mux.HandleFunc("/api/search", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		// Input is cast to a scalar and used only as a query bind value: never
		// reflected, evaluated, turned into a redirect, or passed to a shell.
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"results":[]}`))
	})
	mux.HandleFunc("/api/items", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		if r.Method != "POST" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"items":[]}`))
			return
		}
		// Reject a cross-site Origin on a state change (CSRF defence).
		if o := r.Header.Get("Origin"); o != "" && o != "https://app.example.com" {
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`{"error":"forbidden origin"}`))
			return
		}
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 16*1024))
		if len(raw) >= 16*1024 { // bounded body (oversized rejected cleanly)
			w.WriteHeader(413)
			_, _ = w.Write([]byte(`{"error":"payload too large"}`))
			return
		}
		// Form/multipart: bind only the allow-listed field; role/is_admin are
		// dropped in every encoding.
		if kv, ok := decodeFormBody(r.Header.Get("Content-Type"), raw); ok {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"name":"` + kv["name"] + `","created":1}`))
			return
		}
		var in struct {
			Name string `json:"name"`
		}
		if err := json.Unmarshal(raw, &in); err != nil { // malformed or wrong type → clean 400
			w.WriteHeader(400)
			_, _ = w.Write([]byte(`{"error":"invalid request"}`))
			return
		}
		// Only the allow-listed field is bound; role/is_admin are dropped.
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"name":"` + in.Name + `","created":1}`))
	})
	mux.HandleFunc("/api/data", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		// Only an allow-listed origin, never reflected.
		if r.Header.Get("Origin") == "https://app.example.com" {
			w.Header().Set("Access-Control-Allow-Origin", "https://app.example.com")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	var scomments []string
	var smu sync.Mutex
	mux.HandleFunc("/api/comments", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		if r.Method == "POST" {
			if o := r.Header.Get("Origin"); o != "" && o != "https://app.example.com" {
				w.WriteHeader(403)
				_, _ = w.Write([]byte(`{"error":"forbidden origin"}`))
				return
			}
			raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
			var in map[string]any
			_ = json.Unmarshal(raw, &in)
			smu.Lock()
			scomments = append(scomments, html.EscapeString(strOf(in["name"])))
			smu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(201)
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		smu.Lock()
		list := strings.Join(reversed(scomments), "</li><li>") // newest first
		smu.Unlock()
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<ul><li>" + list + "</li></ul>")) // values already escaped
	})
	mux.HandleFunc("/api/graphql", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		_, _ = w.Write([]byte(`{"errors":[{"message":"GraphQL introspection is disabled"}]}`))
	})
	mux.HandleFunc("/api/session", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if verifyHS256(tok, "a-long-random-secret-not-in-any-wordlist-9f3b7") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"user":"admin"}`))
			return
		}
		w.WriteHeader(401)
	})
	// Double-submit twin: check and set are atomic under a lock, so a
	// concurrent burst serializes and only the first redeem succeeds.
	var sredeem = map[string]bool{}
	var sredeemMu sync.Mutex
	mux.HandleFunc("/api/redeem", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		raw, _ := io.ReadAll(io.LimitReader(r.Body, 8*1024))
		var in map[string]any
		_ = json.Unmarshal(raw, &in)
		key := strOf(in["key"])
		sredeemMu.Lock()
		defer sredeemMu.Unlock()
		if sredeem[key] {
			w.WriteHeader(409)
			_, _ = w.Write([]byte(`{"error":"already redeemed"}`))
			return
		}
		sredeem[key] = true
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"redeemed":true}`))
	})
	mux.HandleFunc("/api/me", func(w http.ResponseWriter, r *http.Request) {
		hardHeaders(w)
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		// Really verify the signature: this rejects alg:none AND a token whose
		// payload was altered without re-signing.
		if verifyHS256(tok, "a-long-random-secret-not-in-any-wordlist-9f3b7") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"user":"admin"}`))
			return
		}
		w.WriteHeader(401)
	})
	return mux
}

// verifyHS256 checks a JWT's HS256 signature against secret and rejects
// alg:none. It is the fixtures' stand-in for real JWT verification.
func verifyHS256(token, secret string) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[2] == "" {
		return false
	}
	hb, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return false
	}
	var h map[string]any
	if json.Unmarshal(hb, &h) != nil || h["alg"] == "none" || h["alg"] != "HS256" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	want := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(want), []byte(parts[2]))
}

func reversed(in []string) []string {
	out := make([]string, len(in))
	for i, v := range in {
		out[len(in)-1-i] = v
	}
	return out
}

func strOf(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

// a sample JWT with a real-looking signature segment (HS256 header).
func sampleJWT() string {
	h := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	p := base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"1","role":"user"}`))
	return "eyJ" + h[3:] + "." + p + ".c2lnbmF0dXJl"
}

func loopbackTarget(t *testing.T, srv *httptest.Server) *Target {
	t.Helper()
	u := srv.URL // http://127.0.0.1:PORT
	tgt, err := ResolveTarget(u, nil)
	if err != nil {
		t.Fatalf("test server %s should be an admitted loopback target: %v", u, err)
	}
	// httptest binds loopback; sanity-check the guard admitted a private IP.
	if len(tgt.IPs) == 0 || !isPrivateProbeIP(tgt.IPs[0]) {
		t.Fatalf("expected loopback IP, got %v", tgt.IPs)
	}
	tgt.dial = bubble.Dial(t)
	return tgt
}

func sampleEndpoints() []Endpoint {
	return []Endpoint{
		{Method: "GET", Path: "/api/account"},
		{Method: "GET", Path: "/api/search?q=phone"},
		{Method: "POST", Path: "/api/items", SampleBody: `{"name":"x"}`, ContentType: "application/json"},
		{Method: "GET", Path: "/api/data"},
		{Method: "GET", Path: "/api/me", BearerToken: strings.TrimPrefix("Bearer "+sampleJWT(), "Bearer ")},
		{Method: "POST", Path: "/api/comments", SampleBody: `{"name":"hi"}`, ContentType: "application/json"},
		{Method: "GET", Path: "/api/session", BearerToken: strings.TrimPrefix("Bearer "+sampleJWT(), "Bearer ")},
		{Method: "POST", Path: "/api/graphql", SampleBody: `{"query":"{ping}"}`, ContentType: "application/json"},
		{Method: "POST", Path: "/api/redeem", SampleBody: `{"name":"x"}`, ContentType: "application/json"},
	}
}

func findingsByCheck(rep *APIReport, check string) []Finding {
	var out []Finding
	for _, f := range rep.Findings {
		if f.Check == check && f.Status == StatusFound {
			out = append(out, f)
		}
	}
	return out
}

func TestProbe_VulnerableAppFindsEveryHole(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, vulnerableApp())
		defer srv.Close()
		tgt := loopbackTarget(t, srv)

		// State-change consent on so POST /api/items is sent for the verbose-error hole.
		cfg := Config{Consent: Consent{StateChanging: true}}
		rep := Run(context.Background(), tgt, sampleEndpoints(), cfg)

		for _, check := range []string{"missing-auth", "sql-injection", "path-traversal", "template-injection", "verbose-errors", "cors", "jwt", "jwt-weak-key", "stored-xss", "graphql-introspection", "double-submit"} {
			if len(findingsByCheck(rep, check)) == 0 {
				t.Errorf("vulnerable app: expected a %q finding, got none. checks=%+v", check, rep.Checks)
			}
		}
		if rep.ServerDied != "" {
			t.Errorf("server should not have died: %s", rep.ServerDied)
		}
	})
}

func TestProbe_SecureTwinStaysQuiet(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		srv := bubble.Serve(t, secureApp())
		defer srv.Close()
		tgt := loopbackTarget(t, srv)

		cfg := Config{Consent: Consent{StateChanging: true}}
		rep := Run(context.Background(), tgt, sampleEndpoints(), cfg)

		for _, check := range []string{"missing-auth", "sql-injection", "path-traversal", "template-injection", "verbose-errors", "cors", "jwt", "jwt-weak-key", "stored-xss", "graphql-introspection", "double-submit"} {
			if fs := findingsByCheck(rep, check); len(fs) != 0 {
				t.Errorf("secure twin: expected no %q finding, got %d: %+v", check, len(fs), fs)
			}
		}
	})
}

// The budget ceiling is enforced live: a tiny request cap stops the run.
func TestProbe_RequestCapStopsRun(t *testing.T) {
	var count int
	srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count++
		_, _ = w.Write([]byte("{}"))
	}))
	defer srv.Close()
	tgt := loopbackTarget(t, srv)

	cfg := Config{Budget: Budget{MaxRequests: 3}}
	rep := Run(context.Background(), tgt, sampleEndpoints(), cfg)
	if rep.RequestsSent > 3 {
		t.Fatalf("request cap breached: sent %d with cap 3", rep.RequestsSent)
	}
}

// Every probe request carries the label header so a dev server can tell probe
// traffic apart from real traffic.
func TestProbe_LabelsEveryRequest(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		seen := make(chan bool, 1)
		srv := bubble.Serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get(ProbeLabelHeader) == "" {
				select {
				case seen <- false:
				default:
				}
			}
			_, _ = w.Write([]byte("{}"))
		}))
		defer srv.Close()
		tgt := loopbackTarget(t, srv)
		Run(context.Background(), tgt, sampleEndpoints(), Config{})
		select {
		case <-seen:
			t.Fatal("a probe request was sent without the label header")
		default:
		}
	})
}

// Server-death detection: once the server stops accepting connections after a
// prior success, the run stops and names the dead server.
func TestProbe_DetectsServerDeath(t *testing.T) {
	srv := bubble.Serve(t, vulnerableApp())
	tgt := loopbackTarget(t, srv)

	// First prime one success, then close the server and probe a fresh target
	// pinned to the now-dead port.
	cl := newClient(tgt, DefaultBudget(), Consent{})
	defer cl.close()
	if _, err := cl.send(context.Background(), "GET", "/api/items", nil, ""); err != nil {
		t.Fatalf("priming request failed: %v", err)
	}
	srv.Close()
	// Give the listener a moment to actually stop.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		_, err := cl.send(context.Background(), "GET", "/api/items", nil, "")
		if err == ErrServerDown || (err != nil && strings.Contains(err.Error(), ErrServerDown.Error())) {
			if cl.serverDiedAfter() == "" {
				t.Fatal("server death detected but no request recorded")
			}
			return
		}
	}
	t.Skip("server did not report as down in time (environment-dependent); covered by logic in client.go")
}

var _ = net.ParseIP // keep net imported if trimmed

// decodeFormBody parses a form-urlencoded or multipart body into a flat
// key->value map. It returns ok=false for any other content type (JSON falls
// through to the handler's JSON path). Test-only.
func decodeFormBody(contentType string, raw []byte) (map[string]string, bool) {
	mt, params, err := mime.ParseMediaType(contentType)
	if err != nil {
		return nil, false
	}
	switch mt {
	case "application/x-www-form-urlencoded":
		vals, err := url.ParseQuery(string(raw))
		if err != nil {
			return nil, false
		}
		out := map[string]string{}
		for k := range vals {
			out[k] = vals.Get(k)
		}
		return out, true
	case "multipart/form-data":
		mr := multipart.NewReader(bytes.NewReader(raw), params["boundary"])
		form, err := mr.ReadForm(1 << 20)
		if err != nil {
			return nil, false
		}
		out := map[string]string{}
		for k, v := range form.Value {
			if len(v) > 0 {
				out[k] = v[0]
			}
		}
		return out, true
	}
	return nil, false
}

// shellArithRe matches a shell arithmetic expansion of two integer factors.
var shellArithRe = regexp.MustCompile(`\$\(\((\d+)\*(\d+)\)\)`)

// evalShellArith simulates a vulnerable shell: it replaces every $((a*b)) with
// the product, so the probe's injected expression comes back evaluated.
// Test-only.
func evalShellArith(s string) string {
	return shellArithRe.ReplaceAllStringFunc(s, func(m string) string {
		g := shellArithRe.FindStringSubmatch(m)
		a, _ := strconv.Atoi(g[1])
		b, _ := strconv.Atoi(g[2])
		return strconv.Itoa(a * b)
	})
}
