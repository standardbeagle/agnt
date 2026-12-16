package secaudit

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

// confirm re-sends a request and reports whether a check function still finds
// the signal. A finding confirmed twice is reported ConfidenceHigh; a single
// signal is ConfidenceMedium. A dev server error on the re-send propagates.
func confirm(ctx context.Context, cl *client, method, path string, headers map[string]string, body string, found func(*probeResponse) bool) (bool, error) {
	resp, err := cl.send(ctx, method, path, headers, body)
	if err != nil {
		return false, err
	}
	return found(resp), nil
}

// ── Response security headers ────────────────────────────────────────────────

func securityHeaderProbe(st *runState, ep Endpoint, base *probeResponse) error {
	const check = "security-headers"
	if base == nil {
		st.notTested(check, "no baseline response")
		return nil
	}
	h := base.Headers
	missing := []string{}
	if h.Get("X-Content-Type-Options") == "" {
		missing = append(missing, "X-Content-Type-Options: nosniff")
	}
	// Server/X-Powered-By version disclosure.
	var named []string
	for _, k := range []string{"Server", "X-Powered-By", "X-AspNet-Version", "X-AspNetMvc-Version"} {
		if v := h.Get(k); v != "" {
			named = append(named, k+": "+v)
		}
	}
	disclosed := strings.Join(named, "; ")

	if len(missing) == 0 && disclosed == "" {
		st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: stripQuery(ep.Path),
			What: "response carries the baseline security headers"})
		return nil
	}
	what := "response is missing security headers"
	sev := SeverityLow
	if len(missing) > 0 {
		st.add(Finding{
			Check: check, Side: "api", Status: StatusFound, Severity: sev, Confidence: ConfidenceHigh,
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     what + ": " + strings.Join(missing, ", "),
			Evidence: snippet(headerList(h), 200),
			Fix:      "send X-Content-Type-Options: nosniff on every API response",
		})
	}
	if disclosed != "" {
		st.add(Finding{
			Check: check, Side: "api", Status: StatusFound, Severity: SeverityInfo, Confidence: ConfidenceHigh,
			Where: stripQuery(ep.Path), What: "response discloses the server stack", Evidence: snippet(disclosed, 120),
			Fix: "remove or blank the Server and X-Powered-By headers (for example Kestrel's AddServerHeader=false, Express's app.disable('x-powered-by')) so the stack and version are not advertised",
		})
	}
	return nil
}

func headerList(h http.Header) string {
	var b strings.Builder
	for k := range h {
		if b.Len() > 0 {
			b.WriteString(", ")
		}
		b.WriteString(k)
	}
	return b.String()
}

// ── CORS / Origin reflection ─────────────────────────────────────────────────

func corsProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "cors"
	const evil = "https://agnt-security-probe.example"
	resp, err := st.cl.send(ctx, "OPTIONS", stripQuery(ep.Path), map[string]string{
		"Origin":                        evil,
		"Access-Control-Request-Method": "GET",
	}, "")
	if err != nil {
		return err
	}
	acao := resp.Headers.Get("Access-Control-Allow-Origin")
	acac := strings.EqualFold(resp.Headers.Get("Access-Control-Allow-Credentials"), "true")

	reflects := acao == evil || acao == "*"
	if !reflects {
		st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: stripQuery(ep.Path),
			What: "CORS did not reflect an arbitrary origin"})
		return nil
	}

	// Confirm: a reflected arbitrary origin should reflect again.
	again, cerr := confirm(ctx, st.cl, "OPTIONS", stripQuery(ep.Path),
		map[string]string{"Origin": evil, "Access-Control-Request-Method": "GET"}, "",
		func(r *probeResponse) bool {
			a := r.Headers.Get("Access-Control-Allow-Origin")
			return a == evil || a == "*"
		})
	if cerr != nil {
		return cerr
	}
	conf := ConfidenceMedium
	if again {
		conf = ConfidenceHigh
	}

	sev := SeverityMedium
	what := "server reflects an arbitrary Origin in Access-Control-Allow-Origin"
	if acac && acao == evil {
		sev = SeverityHigh
		what = "server reflects an arbitrary Origin AND allows credentials — any website could read this API as the logged-in user"
	} else if acao == "*" && acac {
		// Browsers reject * with credentials, so this is misconfig, not exploit.
		sev = SeverityLow
	}
	st.add(Finding{
		Check: check, Side: "api", Status: StatusFound, Severity: sev, Confidence: conf,
		Where: stripQuery(ep.Path), Method: "OPTIONS",
		What:     what,
		Evidence: snippet("Access-Control-Allow-Origin: "+acao+"; Allow-Credentials: "+resp.Headers.Get("Access-Control-Allow-Credentials"), 200),
		Fix:      "allow-list the exact origins you trust; never reflect the request Origin, and never pair a reflected origin with Allow-Credentials: true",
	})
	return nil
}

// ── Method tampering / TRACE (XST) ───────────────────────────────────────────

func methodTamperProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "method-tampering"
	// TRACE should be disabled (cross-site tracing). It counts as a non-GET
	// request: a catch-all route handler would run for it like any other.
	resp, err := st.cl.send(ctx, "TRACE", stripQuery(ep.Path), nil, "")
	var withheld *PolicyError
	if errors.As(err, &withheld) {
		st.notTested(check, withheld.Reason)
		return nil
	}
	if err != nil {
		return err
	}
	if resp.Status == 200 && strings.Contains(strings.ToUpper(resp.Body), "TRACE ") {
		st.add(Finding{
			Check: check, Side: "api", Status: StatusFound, Severity: SeverityLow, Confidence: ConfidenceHigh,
			Where: stripQuery(ep.Path), Method: "TRACE",
			What:     "the server answers TRACE and echoes the request (cross-site tracing)",
			Evidence: snippet(resp.Body, 160),
			Fix:      "disable the TRACE method at the server or proxy",
		})
		return nil
	}
	st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "TRACE is not answered with an echo"})
	return nil
}

// ── Missing authentication ───────────────────────────────────────────────────

func missingAuthProbe(ctx context.Context, st *runState, ep Endpoint, base *probeResponse) error {
	const check = "missing-auth"
	path := stripQuery(ep.Path)
	if !looksProtected(path) {
		st.notTested(check, "endpoint "+path+" does not look like a protected resource; unauthenticated access is not necessarily a flaw")
		return nil
	}
	if base == nil {
		st.notTested(check, "no baseline response for "+path)
		return nil
	}
	// base is an UNauthenticated request (the prober carries no session — see
	// the design note on why it never attaches one). A missing-auth finding is
	// a true comparison: a request with a plainly invalid credential and a
	// request with none must BOTH return the same substantive data. If the
	// garbage credential is rejected, auth is doing something and this is not a
	// finding; if it is ignored, the endpoint serves anyone.
	leaks := func(r *probeResponse) bool {
		return r != nil && r.Status >= 200 && r.Status < 300 && substantiveBody(r.Body)
	}
	// True comparison with a real session when the page sender is available:
	// the same request signed in (page, same-origin cookies) and with no
	// session (direct, base). Both returning the same data means
	// authentication is not enforced. This is more faithful than the
	// invalid-credential heuristic below, so it takes over when a page is
	// attached.
	if st.cl.hasPage() {
		with, werr := st.cl.sendPage(ctx, "GET", ep.Path, nil, "")
		if werr == nil {
			switch {
			case !leaks(with):
				st.add(Finding{Check: check, Status: StatusPassed, ExercisedAs: ExercisedPageSession, Where: path,
					What: "even with your session the endpoint returned no data (status " + itoa(with.Status) + "), so missing-auth is not shown"})
			case leaks(base):
				again, cerr := confirm(ctx, st.cl, "GET", ep.Path, nil, "", leaks)
				if cerr != nil {
					return cerr
				}
				st.add(Finding{
					Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: confOf(again),
					ExercisedAs: ExercisedPageSession, Where: path, Method: ep.Method,
					What:     "the endpoint returned the same data signed in and with no session at all — authentication is not enforced",
					Evidence: "status " + itoa(base.Status) + " with no session; body " + snippet(base.Body, 160),
					Fix:      "require and verify an authenticated session on this endpoint before returning data",
				})
			default:
				st.add(Finding{Check: check, Status: StatusPassed, ExercisedAs: ExercisedPageSession, Where: path,
					What: "the endpoint returned data with your session and refused the no-session request (status " + itoa(base.Status) + ")"})
			}
			return nil
		}
		// werr: the page could not send (ErrPageUnavailable or refused) — fall
		// through to the unauthenticated-only heuristic below.
	}
	// With a supplied session, base carried it: compare with the same
	// request sent without it.
	if st.cl.hasSession() {
		without, err := st.cl.sendNoSession(ctx, "GET", ep.Path, nil, "")
		if err != nil {
			return err
		}
		switch {
		case !leaks(base):
			st.add(Finding{Check: check, Status: StatusPassed, Where: path,
				What: "even with the supplied session the endpoint returned no data (status " + itoa(base.Status) + "), so missing-auth is not shown"})
		case leaks(without):
			re, cerr := st.cl.sendNoSession(ctx, "GET", ep.Path, nil, "")
			if cerr != nil {
				return cerr
			}
			again := leaks(re)
			st.add(Finding{
				Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: confOf(again),
				Where: path, Method: ep.Method,
				What:     "the endpoint returned the same data with the supplied session and with no session at all — authentication is not enforced",
				Evidence: "status " + itoa(without.Status) + " with no session; body " + snippet(without.Body, 160),
				Fix:      "require and verify an authenticated session on this endpoint before returning data",
			})
		default:
			st.add(Finding{Check: check, Status: StatusPassed, Where: path,
				What: "the endpoint returned data with the supplied session and refused the no-session request (status " + itoa(without.Status) + ")"})
		}
		return nil
	}
	if leaks(base) {
		withGarbage, err := st.cl.send(ctx, ep.Method, ep.Path,
			map[string]string{"Authorization": "Bearer agnt-invalid-credential"}, "")
		if err != nil {
			return err
		}
		if !leaks(withGarbage) {
			st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: path,
				What: "the endpoint served the no-credential request, but an invalid credential was rejected (status " + itoa(withGarbage.Status) + "), so it is not open"})
			return nil
		}
		// Both the no-credential and bad-credential requests returned data:
		// confirm the no-credential one once more.
		again, err := confirm(ctx, st.cl, ep.Method, ep.Path, nil, "", leaks)
		if err != nil {
			return err
		}
		conf := ConfidenceMedium
		if again {
			conf = ConfidenceHigh
		}
		st.add(Finding{
			Check: check, Side: "api", Status: StatusFound, Severity: SeverityHigh, Confidence: conf,
			Where: path, Method: ep.Method,
			What:     "a protected-looking endpoint returned the same data with no credentials and with an invalid one — authentication is not enforced",
			Evidence: "status " + itoa(base.Status) + "; body " + snippet(base.Body, 160),
			Fix:      "require and verify authentication on this endpoint before returning data",
		})
		return nil
	}
	st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: path,
		What: "endpoint did not return data without credentials (status " + itoa(base.Status) + ")"})
	return nil
}

// looksProtected matches only clearly account- or admin-scoped paths. A bare
// /api/ prefix is deliberately NOT enough: plenty of /api/ endpoints are public
// by design (search, catalogue, health), and flagging those is the exact false
// positive the baseline must avoid.
// The probe sends no session, so access control that depends on who is signed
// in is out of its reach and is reported as not covered.
func looksProtected(path string) bool {
	l := strings.ToLower(path)
	for _, p := range []string{"/admin", "/me", "/account", "/profile", "/settings", "/private", "/internal", "/billing", "/orders", "/wallet"} {
		if strings.Contains(l, p) {
			return true
		}
	}
	return false
}

func substantiveBody(b string) bool {
	t := strings.TrimSpace(b)
	if len(t) < 2 {
		return false
	}
	// An empty array/object is not "data".
	if t == "[]" || t == "{}" || t == "null" {
		return false
	}
	return true
}

// ── Injection canaries (differential) ────────────────────────────────────────

func injectionProbe(ctx context.Context, st *runState, ep Endpoint, base *probeResponse) error {
	const sqlCheck = "sql-injection"
	const travCheck = "path-traversal"
	const tmplCheck = "template-injection"

	basePath, query, _ := reflectionPoints(ep.Path)
	// Only probe where there is an input to mutate (a query value). Without a
	// parameter we cannot form a meaningful differential and say so.
	if len(query) == 0 {
		st.notTested(sqlCheck, "no query parameter on "+basePath+" to inject into")
		st.notTested(travCheck, "no query parameter on "+basePath+" to inject into")
		st.notTested(tmplCheck, "no query parameter on "+basePath+" to inject into")
		return nil
	}

	// Pick the first parameter as the injection point.
	var key string
	for k := range query {
		key = k
		break
	}

	// SQLi error-based: a single quote should not 500 or surface a SQL error.
	sqlErrProbe := cloneQuery(query)
	sqlErrProbe.Set(key, query.Get(key)+"'")
	resp, err := st.cl.send(ctx, "GET", basePath+"?"+sqlErrProbe.Encode(), nil, "")
	if err != nil {
		return err
	}
	if containsSQLError(resp.Body) || (resp.Status >= 500 && base != nil && base.Status < 500) {
		again, cerr := confirm(ctx, st.cl, "GET", basePath+"?"+sqlErrProbe.Encode(), nil, "", func(r *probeResponse) bool {
			return containsSQLError(r.Body) || r.Status >= 500
		})
		if cerr != nil {
			return cerr
		}
		conf := ConfidenceMedium
		if again {
			conf = ConfidenceHigh
		}
		st.add(Finding{
			Check: sqlCheck, Side: "api", Status: StatusFound, Severity: SeverityHigh, Confidence: conf,
			Where: basePath, Method: "GET",
			What:     "a single quote in parameter " + key + " produced a database error or 500 — a sign of SQL injection",
			Evidence: "status " + itoa(resp.Status) + "; " + snippet(resp.Body, 160),
			Fix:      "use parameterised queries / prepared statements; never build SQL by string concatenation",
		})
	} else {
		st.add(Finding{Check: sqlCheck, Side: "api", Status: StatusPassed, Where: basePath,
			What: "a quote in " + key + " did not surface a SQL error"})
	}

	// Path traversal.
	st.cl.resetWindow()
	travProbe := cloneQuery(query)
	travProbe.Set(key, "../../../../etc/passwd")
	tr, err := st.cl.send(ctx, "GET", basePath+"?"+travProbe.Encode(), nil, "")
	if err != nil {
		return err
	}
	if strings.Contains(tr.Body, "root:x:") || strings.Contains(tr.Body, "root:*:") {
		st.add(Finding{
			Check: travCheck, Side: "api", Status: StatusFound, Severity: SeverityCritical, Confidence: ConfidenceHigh,
			Where: basePath, Method: "GET",
			What:     "parameter " + key + " reads arbitrary files (path traversal): /etc/passwd was returned",
			Evidence: snippet(tr.Body, 120),
			Fix:      "never pass user input to a filesystem path; resolve against a fixed base and reject '..'",
		})
	} else {
		st.add(Finding{Check: travCheck, Side: "api", Status: StatusPassed, Where: basePath,
			What: "a traversal payload in " + key + " did not return a system file"})
	}

	// Template injection (reflected arithmetic).
	st.cl.resetWindow()
	tmplProbe := cloneQuery(query)
	marker := "{{7*7}}" // if evaluated → 49
	tmplProbe.Set(key, marker)
	tm, err := st.cl.send(ctx, "GET", basePath+"?"+tmplProbe.Encode(), nil, "")
	if err != nil {
		return err
	}
	if strings.Contains(tm.Body, "49") && !strings.Contains(tm.Body, marker) {
		again, cerr := confirm(ctx, st.cl, "GET", basePath+"?"+tmplProbe.Encode(), nil, "", func(r *probeResponse) bool {
			return strings.Contains(r.Body, "49") && !strings.Contains(r.Body, marker)
		})
		if cerr != nil {
			return cerr
		}
		conf := ConfidenceMedium
		if again {
			conf = ConfidenceHigh
		}
		st.add(Finding{
			Check: tmplCheck, Side: "api", Status: StatusFound, Severity: SeverityHigh, Confidence: conf,
			Where: basePath, Method: "GET",
			What:     "parameter " + key + " evaluated a template expression ({{7*7}} became 49) — server-side template injection",
			Evidence: snippet(tm.Body, 120),
			Fix:      "never render user input as a template; treat it as data, and escape on output",
		})
	} else {
		st.add(Finding{Check: tmplCheck, Side: "api", Status: StatusPassed, Where: basePath,
			What: "a template payload in " + key + " was not evaluated"})
	}
	return nil
}

func containsSQLError(body string) bool {
	l := strings.ToLower(body)
	for _, s := range []string{
		"sql syntax", "syntax error at or near", "unclosed quotation mark",
		"sqlite3.", "sqlstate", "psql:", "pg::", "ora-0", "mysql_fetch",
		"you have an error in your sql", "unterminated quoted string",
		"sqlalchemy", "sequelize", "near \"'\": syntax error",
	} {
		if strings.Contains(l, s) {
			return true
		}
	}
	return false
}

// ── Verbose error disclosure ─────────────────────────────────────────────────

func verboseErrorProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "verbose-errors"
	// A malformed JSON body with a JSON content-type should produce a clean
	// 400, not a stack trace. This is a safe GET-side read: we send to the
	// observed path with a broken body.
	method := strings.ToUpper(ep.Method)
	if method != "GET" && method != "POST" {
		st.notTested(check, "verbose-error probe only sends GET/POST")
		return nil
	}
	resp, err := st.cl.send(ctx, method, ep.Path, map[string]string{"Content-Type": "application/json"}, "{ this is : not valid json ]")
	if err != nil {
		return err
	}
	if looksLikeStackTrace(resp.Body) {
		st.add(Finding{
			Check: check, Side: "api", Status: StatusFound, Severity: SeverityMedium, Confidence: ConfidenceHigh,
			Where: stripQuery(ep.Path), Method: method,
			What:     "a malformed request produced a stack trace or framework error page, leaking internal detail",
			Evidence: snippet(resp.Body, 200),
			Fix:      "return a generic error in production mode; never send stack traces, file paths or framework banners to clients",
		})
		return nil
	}
	st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "a malformed request did not leak a stack trace"})
	return nil
}

func looksLikeStackTrace(body string) bool {
	l := strings.ToLower(body)
	for _, s := range []string{
		"traceback (most recent call last)", "at java.", "goroutine ", "panic:",
		".java:", ".py\", line", "node_modules", "stack trace", "nullpointerexception",
		"system.", "werkzeug", "django.core", "rails.root", "exception in thread",
		"\n    at ", // JS stack frame
	} {
		if strings.Contains(l, s) {
			return true
		}
	}
	return false
}

// ── JWT weaknesses ───────────────────────────────────────────────────────────

// noJWTReason is why the JWT checks did not run. The proxy redacts
// Authorization from the traffic agnt reads, so a token the app sent is never
// on hand: these checks can only run on a token the operator supplies.
const noJWTReason = "no bearer JWT to forge from: the proxy redacts Authorization from the traffic agnt reads, so the app's token is never seen; pass session_header \"Authorization: Bearer <a test account's JWT>\" to run it"

func jwtProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "jwt"
	if ep.BearerToken == "" || !isJWT(ep.BearerToken) {
		st.notTested(check, noJWTReason)
		return nil
	}
	// Forge an alg:none token keeping the original claims. If the server
	// accepts it, signature verification is broken.
	forged := forgeAlgNone(ep.BearerToken)
	if forged == "" {
		st.notTested(check, "could not parse the observed JWT")
		return nil
	}
	resp, err := st.cl.send(ctx, ep.Method, ep.Path, map[string]string{"Authorization": "Bearer " + forged}, "")
	if err != nil {
		return err
	}
	if resp.Status >= 200 && resp.Status < 300 {
		again, cerr := confirm(ctx, st.cl, ep.Method, ep.Path, map[string]string{"Authorization": "Bearer " + forged}, "", func(r *probeResponse) bool {
			return r.Status >= 200 && r.Status < 300
		})
		if cerr != nil {
			return cerr
		}
		conf := ConfidenceMedium
		if again {
			conf = ConfidenceHigh
		}
		st.add(Finding{
			Check: check, Side: "api", Status: StatusFound, Severity: SeverityCritical, Confidence: conf,
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     "the server accepted a JWT re-signed with alg:none — signature verification is not enforced, so any token can be forged",
			Evidence: "status " + itoa(resp.Status) + " with an unsigned token",
			Fix:      "reject tokens whose alg is 'none'; pin the expected algorithm and verify the signature with your key",
		})
		return nil
	}
	// Altered-claim leg (lower marginal value — it overlaps alg:none for a
	// server that verifies nothing, but it also catches a server that pins the
	// algorithm yet never checks the signature). Flip a byte in the payload,
	// keep the original header and signature, and send. Acceptance means the
	// claims are not covered by a verified signature.
	if tampered := tamperJWTPayload(ep.BearerToken); tampered != "" && tampered != ep.BearerToken {
		tr, terr := st.cl.send(ctx, ep.Method, ep.Path, map[string]string{"Authorization": "Bearer " + tampered}, "")
		if terr != nil {
			return terr
		}
		if tr.Status >= 200 && tr.Status < 300 {
			again, cerr := confirm(ctx, st.cl, ep.Method, ep.Path, map[string]string{"Authorization": "Bearer " + tampered}, "", func(r *probeResponse) bool {
				return r.Status >= 200 && r.Status < 300
			})
			if cerr != nil {
				return cerr
			}
			st.add(Finding{
				Check: check, Side: "api", Status: StatusFound, Severity: SeverityCritical, Confidence: confOf(again),
				Where: stripQuery(ep.Path), Method: ep.Method,
				What:     "the server accepted a JWT whose claims were altered without re-signing — the signature does not actually cover the payload, so claims (identity, role) can be forged",
				Evidence: "status " + itoa(tr.Status) + " with a tampered-payload token",
				Fix:      "verify the signature over the exact header and payload with your key on every request; reject any token that fails",
			})
			return nil
		}
	}
	st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "an alg:none token and a tampered-claim token were both rejected (status " + itoa(resp.Status) + ")"})
	return nil
}

// tamperJWTPayload flips the last character of the base64url payload segment,
// keeping the original header and signature. A server that verifies the
// signature will reject it; one that does not will accept the altered claims.
func tamperJWTPayload(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[1] == "" {
		return ""
	}
	p := []byte(parts[1])
	last := p[len(p)-1]
	// Swap within the base64url alphabet so the segment stays decodable.
	if last == 'A' {
		p[len(p)-1] = 'B'
	} else {
		p[len(p)-1] = 'A'
	}
	return parts[0] + "." + string(p) + "." + parts[2]
}

func isJWT(t string) bool {
	parts := strings.Split(t, ".")
	return len(parts) == 3 && strings.HasPrefix(t, "eyJ")
}

// forgeAlgNone rebuilds a JWT with the header alg set to "none" and an empty
// signature, keeping the original payload. It is inert: it only tests whether
// the server verifies signatures.
func forgeAlgNone(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return ""
	}
	payload := parts[1]
	hdr := map[string]any{"alg": "none", "typ": "JWT"}
	b, _ := json.Marshal(hdr)
	newHdr := base64.RawURLEncoding.EncodeToString(b)
	return newHdr + "." + payload + "."
}

// ── Rate limiting (cross-endpoint, bounded burst) ────────────────────────────

func rateLimitProbe(ctx context.Context, st *runState, endpoints []Endpoint) {
	const check = "rate-limiting"
	// Pick a single safe GET endpoint for a small burst within the ceiling.
	var target string
	for _, ep := range endpoints {
		if strings.ToUpper(strings.TrimSpace(ep.Method)) == "GET" || ep.Method == "" {
			target = ep.Path
			break
		}
	}
	if target == "" {
		st.notTested(check, "no safe GET endpoint to burst")
		return
	}
	burst := MaxBurstCeiling
	limited := false
	sent := 0
	for i := 0; i < burst; i++ {
		resp, err := st.cl.send(ctx, "GET", target, nil, "")
		if err != nil {
			break // budget or server; stop the burst, report what we saw
		}
		sent++
		if resp.Status == 429 || resp.Headers.Get("Retry-After") != "" || resp.Headers.Get("RateLimit-Remaining") != "" || resp.Headers.Get("X-RateLimit-Remaining") != "" {
			limited = true
			break
		}
	}
	if sent == 0 {
		st.notTested(check, "could not send the burst")
		return
	}
	if limited {
		st.add(Finding{Check: check, Side: "api", Status: StatusPassed, Where: stripQuery(target),
			What: "the server rate-limited or advertised a rate limit during a short burst"})
		return
	}
	st.add(Finding{
		Check: check, Side: "api", Status: StatusFound, Severity: SeverityLow, Confidence: ConfidenceMedium,
		Where: stripQuery(target), Method: "GET",
		What:     "no rate limiting was observed over a short burst — common in development, worth adding before production",
		Evidence: itoa(sent) + " rapid requests, none throttled",
		Fix:      "add per-client rate limiting (and lockout on auth endpoints) before moving out of development",
	})
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
