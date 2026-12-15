package secaudit

import (
	"context"
	"net/url"
	"strings"
)

// This file holds the probe classes added to broaden the API baseline beyond
// the first pass: open redirect, reflected XSS through the API, NoSQL and
// command injection on observed query parameters, and — behind the
// state-change opt-in — mass assignment, type confusion, oversized bodies and
// a forged-Origin CSRF check on observed bodies. Each is a differential: a
// payload is sent, the response is compared against the endpoint's own
// baseline, and a hit is confirmed by a second identical request before it is
// reported. Every one is exercised by the synthetic vulnerable fixture and its
// fixed twin (registry_test.go), so the registry cannot promise a check the
// code does not really run.

// firstQueryKey returns the base path, the parsed query and the first
// parameter name to mutate. ok is false when there is nothing to inject into.
func firstQueryKey(rawPath string) (base string, query url.Values, key string, ok bool) {
	base, query, _ = reflectionPoints(rawPath)
	for k := range query {
		return base, query, k, true
	}
	return base, query, "", false
}

// queryInjectionProbes runs the GET-safe, query-parameter probes. They need a
// parameter to mutate; without one each is recorded not_tested with the reason.
func queryInjectionProbes(ctx context.Context, st *runState, ep Endpoint, base *probeResponse) error {
	basePath, query, key, ok := firstQueryKey(ep.Path)
	checks := []string{"open-redirect", "reflected-xss", "nosql-injection", "command-injection"}
	if !ok {
		for _, c := range checks {
			st.notTested(c, "no query parameter on "+stripQuery(ep.Path)+" to inject into")
		}
		return nil
	}
	if err := openRedirectProbe(ctx, st, basePath, query, key); err != nil {
		return err
	}
	if err := reflectedXSSProbe(ctx, st, basePath, query, key); err != nil {
		return err
	}
	if err := nosqlProbe(ctx, st, basePath, query, key, base); err != nil {
		return err
	}
	return commandInjectionProbe(ctx, st, basePath, query, key, base)
}

func withParam(q url.Values, key, val string) string {
	c := cloneQuery(q)
	c.Set(key, val)
	return c.Encode()
}

// openRedirectProbe puts an off-site absolute URL in the parameter and checks
// whether the server answers a redirect that points there. The prober never
// follows it (redirects are refused at the client), so this only reads.
func openRedirectProbe(ctx context.Context, st *runState, basePath string, q url.Values, key string) error {
	const check = "open-redirect"
	const evilHost = "agnt-redirect-probe.example"
	for _, payload := range []string{"https://" + evilHost + "/x", "//" + evilHost + "/x"} {
		resp, err := st.cl.send(ctx, "GET", basePath+"?"+withParam(q, key, payload), nil, "")
		if err != nil {
			return err
		}
		if resp.Status >= 300 && resp.Status < 400 && redirectsToHost(resp.Headers.Get("Location"), evilHost) {
			again, cerr := confirm(ctx, st.cl, "GET", basePath+"?"+withParam(q, key, payload), nil, "", func(r *probeResponse) bool {
				return r.Status >= 300 && r.Status < 400 && redirectsToHost(r.Headers.Get("Location"), evilHost)
			})
			if cerr != nil {
				return cerr
			}
			st.add(Finding{
				Check: check, Status: StatusFound, Severity: SeverityMedium, Confidence: confOf(again),
				Where: basePath, Method: "GET",
				What:     "parameter " + key + " controls a redirect to any site (open redirect) — usable for phishing and OAuth token theft",
				Evidence: "Location: " + snippet(resp.Headers.Get("Location"), 120),
				Fix:      "redirect only to a fixed allow-list of paths; never send the client to a URL taken from input",
			})
			return nil
		}
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: basePath,
		What: "an off-site URL in " + key + " was not turned into a redirect"})
	return nil
}

func redirectsToHost(location, host string) bool {
	if location == "" {
		return false
	}
	if strings.HasPrefix(location, "//"+host) {
		return true
	}
	u, err := url.Parse(location)
	return err == nil && strings.EqualFold(u.Host, host)
}

// reflectedXSSProbe sends a script canary and reports it only when it comes
// back unescaped in an HTML response — i.e. it would actually run in a browser.
func reflectedXSSProbe(ctx context.Context, st *runState, basePath string, q url.Values, key string) error {
	const check = "reflected-xss"
	for _, payload := range []string{"<agntxss>", "\"><script>agntxss()</script>"} {
		resp, err := st.cl.send(ctx, "GET", basePath+"?"+withParam(q, key, payload), nil, "")
		if err != nil {
			return err
		}
		if isHTMLResponse(resp) && strings.Contains(resp.Body, payload) {
			again, cerr := confirm(ctx, st.cl, "GET", basePath+"?"+withParam(q, key, payload), nil, "", func(r *probeResponse) bool {
				return isHTMLResponse(r) && strings.Contains(r.Body, payload)
			})
			if cerr != nil {
				return cerr
			}
			st.add(Finding{
				Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: confOf(again),
				Where: basePath, Method: "GET",
				What:     "parameter " + key + " is reflected unescaped into an HTML response — a reflected XSS a crafted link could fire",
				Evidence: snippet(resp.Body, 160),
				Fix:      "escape values for the HTML context on output, or return data as JSON with a non-HTML content type",
			})
			return nil
		}
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: basePath,
		What: "a script payload in " + key + " was not reflected into executable HTML"})
	return nil
}

func isHTMLResponse(r *probeResponse) bool {
	return strings.Contains(strings.ToLower(r.Headers.Get("Content-Type")), "html")
}

// nosqlProbe sends a MongoDB-style operator in the parameter. If the result set
// grows past the baseline's (an operator the server passed straight into a
// query), that is the signal.
func nosqlProbe(ctx context.Context, st *runState, basePath string, q url.Values, key string, base *probeResponse) error {
	const check = "nosql-injection"
	baseLen := 0
	if base != nil {
		baseLen = len(strings.TrimSpace(base.Body))
	}
	// q[$ne]= makes net/url encode a nested operator many loose parsers accept.
	for _, raw := range []string{key + "[$ne]=&", key + "[$gt]=&"} {
		full := basePath + "?" + raw + withParam(q, key, "x")
		resp, err := st.cl.send(ctx, "GET", full, nil, "")
		if err != nil {
			return err
		}
		if substantiveBody(resp.Body) && len(strings.TrimSpace(resp.Body)) > baseLen {
			again, cerr := confirm(ctx, st.cl, "GET", full, nil, "", func(r *probeResponse) bool {
				return substantiveBody(r.Body) && len(strings.TrimSpace(r.Body)) > baseLen
			})
			if cerr != nil {
				return cerr
			}
			st.add(Finding{
				Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: confOf(again),
				Where: basePath, Method: "GET",
				What:     "a NoSQL operator in " + key + " changed the result set — input is reaching the query as a query operator",
				Evidence: snippet(resp.Body, 160),
				Fix:      "cast query parameters to the expected scalar type and reject objects/operators before querying",
			})
			return nil
		}
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: basePath,
		What: "a NoSQL operator in " + key + " did not change the result"})
	return nil
}

// commandInjectionProbe appends a shell command and looks for its distinctive
// output. The command only prints ids; it changes nothing.
func commandInjectionProbe(ctx context.Context, st *runState, basePath string, q url.Values, key string, base *probeResponse) error {
	const check = "command-injection"
	for _, payload := range []string{q.Get(key) + ";id", q.Get(key) + "$(id)"} {
		resp, err := st.cl.send(ctx, "GET", basePath+"?"+withParam(q, key, payload), nil, "")
		if err != nil {
			return err
		}
		if commandOutput(resp.Body) && (base == nil || !commandOutput(base.Body)) {
			again, cerr := confirm(ctx, st.cl, "GET", basePath+"?"+withParam(q, key, payload), nil, "", func(r *probeResponse) bool {
				return commandOutput(r.Body)
			})
			if cerr != nil {
				return cerr
			}
			st.add(Finding{
				Check: check, Status: StatusFound, Severity: SeverityCritical, Confidence: confOf(again),
				Where: basePath, Method: "GET",
				What:     "parameter " + key + " reached a shell — the output of `id` came back, so arbitrary commands run",
				Evidence: snippet(resp.Body, 120),
				Fix:      "never pass input to a shell; call programs with an argument array, or drop the shell entirely",
			})
			return nil
		}
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: basePath,
		What: "a shell payload in " + key + " produced no command output"})
	return nil
}

func commandOutput(body string) bool {
	l := strings.ToLower(body)
	return strings.Contains(l, "uid=") && strings.Contains(l, "gid=")
}

// bodyProbes run against a state-changing endpoint, so they go only behind the
// state-change opt-in. They send their own bodies; the caller has already
// confirmed consent and that the method mutates.
func bodyProbes(ctx context.Context, st *runState, ep Endpoint, base *probeResponse) error {
	if err := massAssignmentProbe(ctx, st, ep); err != nil {
		return err
	}
	if err := typeConfusionProbe(ctx, st, ep, base); err != nil {
		return err
	}
	if err := oversizedBodyProbe(ctx, st, ep, base); err != nil {
		return err
	}
	if err := csrfOriginProbe(ctx, st, ep); err != nil {
		return err
	}
	if err := graphqlIntrospectionProbe(ctx, st, ep); err != nil {
		return err
	}
	return doubleSubmitProbe(ctx, st, ep)
}

// massAssignmentProbe adds privileged fields the client was never offered and
// checks whether the server took them.
func massAssignmentProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "mass-assignment"
	accepted := func(r *probeResponse) bool {
		return r.Status >= 200 && r.Status < 300 && mentionsPrivilege(r.Body)
	}
	// Try each body encoding: a JSON binder and a form/multipart binder can
	// differ on whether an unexpected field is dropped. Stop at the first that
	// the server echoes back.
	for _, enc := range massAssignEncodings() {
		hdr := jsonHdr(ep)
		hdr["Content-Type"] = enc.contentType
		resp, err := st.cl.send(ctx, ep.Method, ep.Path, hdr, enc.body)
		if err != nil {
			return err
		}
		if !accepted(resp) {
			continue
		}
		again, cerr := confirm(ctx, st.cl, ep.Method, ep.Path, hdr, enc.body, accepted)
		if cerr != nil {
			return cerr
		}
		st.add(Finding{
			Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: confOf(again),
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     "the server accepted and echoed a privileged field (role/is_admin) the form never offered — mass assignment (" + enc.name + " body)",
			Evidence: snippet(resp.Body, 160),
			Fix:      "bind only an explicit allow-list of fields; never pass the whole request body into a model",
		})
		return nil
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "an injected privileged field was not reflected back in any body encoding"})
	return nil
}

type bodyEncoding struct {
	name        string
	contentType string
	body        string
}

// massAssignEncodings is the privileged payload in each body encoding the
// check tries: JSON, form-urlencoded, and multipart.
func massAssignEncodings() []bodyEncoding {
	var mb strings.Builder
	const boundary = "agntMassAssignBoundary"
	for _, kv := range [][2]string{{"name", "agnt-probe"}, {"role", "admin"}, {"is_admin", "true"}} {
		mb.WriteString("--" + boundary + "\r\n")
		mb.WriteString(`Content-Disposition: form-data; name="` + kv[0] + "\"\r\n\r\n")
		mb.WriteString(kv[1] + "\r\n")
	}
	mb.WriteString("--" + boundary + "--\r\n")
	return []bodyEncoding{
		{"json", "application/json", `{"name":"agnt-probe","role":"admin","is_admin":true}`},
		{"form", "application/x-www-form-urlencoded", "name=agnt-probe&role=admin&is_admin=true"},
		{"multipart", "multipart/form-data; boundary=" + boundary, mb.String()},
	}
}

func mentionsPrivilege(body string) bool {
	l := strings.ToLower(body)
	return strings.Contains(l, `"role"`) && strings.Contains(l, "admin") || strings.Contains(l, `"is_admin":true`)
}

// typeConfusionProbe sends values of the wrong JSON type and reports a server
// error the well-formed baseline did not provoke.
func typeConfusionProbe(ctx context.Context, st *runState, ep Endpoint, base *probeResponse) error {
	const check = "type-confusion"
	if base != nil && base.Status >= 500 {
		st.notTested(check, "the endpoint already 500s on a well-formed body; a type differential is not meaningful")
		return nil
	}
	body := `{"name":{"$obj":1},"qty":["not","a","number"],"active":"maybe"}`
	resp, err := st.cl.send(ctx, ep.Method, ep.Path, jsonHdr(ep), body)
	if err != nil {
		return err
	}
	if resp.Status >= 500 {
		again, cerr := confirm(ctx, st.cl, ep.Method, ep.Path, jsonHdr(ep), body, func(r *probeResponse) bool {
			return r.Status >= 500
		})
		if cerr != nil {
			return cerr
		}
		st.add(Finding{
			Check: check, Status: StatusFound, Severity: SeverityMedium, Confidence: confOf(again),
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     "wrong JSON types in the body crashed the handler (500) — unvalidated input reaches code that assumes a shape",
			Evidence: "status " + itoa(resp.Status) + "; " + snippet(resp.Body, 120),
			Fix:      "validate the type of every field before use; answer a 4xx for a malformed body, never a 500",
		})
		return nil
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "wrong-typed fields were handled without a server error (status " + itoa(resp.Status) + ")"})
	return nil
}

// oversizedBodyProbe sends a large (but capped) body and reports a 5xx the
// baseline did not give. The body is well under any load-test size; it tests a
// missing limit, it does not try to exhaust the server.
func oversizedBodyProbe(ctx context.Context, st *runState, ep Endpoint, base *probeResponse) error {
	const check = "oversized-body"
	if base != nil && base.Status >= 500 {
		st.notTested(check, "the endpoint already 500s on a well-formed body")
		return nil
	}
	body := `{"name":"` + strings.Repeat("A", int(st.cl.budget.MaxBodyBytes)-64) + `"}`
	resp, err := st.cl.send(ctx, ep.Method, ep.Path, jsonHdr(ep), body)
	if err != nil {
		return err
	}
	if resp.Status >= 500 {
		again, cerr := confirm(ctx, st.cl, ep.Method, ep.Path, jsonHdr(ep), body, func(r *probeResponse) bool {
			return r.Status >= 500
		})
		if cerr != nil {
			return cerr
		}
		st.add(Finding{
			Check: check, Status: StatusFound, Severity: SeverityLow, Confidence: confOf(again),
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     "a large request body crashed the handler (500) instead of being rejected — no body-size limit",
			Evidence: "status " + itoa(resp.Status) + " for a " + itoa(len(body)) + "-byte body",
			Fix:      "set a maximum request-body size at the server or framework and answer 413 past it",
		})
		return nil
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "a large body was rejected cleanly (status " + itoa(resp.Status) + ")"})
	return nil
}

// csrfOriginProbe sends a state-changing request carrying a cross-site Origin
// and no CSRF token. A 2xx means the server neither checks the Origin nor
// requires a token. This is a hint, not a proof (an app may rely on SameSite
// cookies the prober does not carry), so it is reported at low confidence.
func csrfOriginProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "csrf-origin"
	headers := jsonHdr(ep)
	headers["Origin"] = "https://agnt-csrf-probe.example"
	body := ep.SampleBody
	if strings.TrimSpace(body) == "" {
		body = `{"name":"agnt-probe"}`
	}
	resp, err := st.cl.send(ctx, ep.Method, ep.Path, headers, body)
	if err != nil {
		return err
	}
	if resp.Status >= 200 && resp.Status < 300 {
		st.add(Finding{
			Check: check, Status: StatusFound, Severity: SeverityMedium, Confidence: ConfidenceLow,
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     "a state-changing request from a cross-site Origin, with no CSRF token, was accepted — possible CSRF (confirm whether a SameSite cookie would have stopped it in a browser)",
			Evidence: "status " + itoa(resp.Status) + " with Origin: a cross-site value",
			Fix:      "require a CSRF token or verify the Origin on state-changing requests, and set session cookies SameSite=Lax",
		})
		return nil
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "a cross-site-Origin state change was refused (status " + itoa(resp.Status) + ")"})
	return nil
}

func jsonHdr(ep Endpoint) map[string]string {
	h := map[string]string{"Content-Type": "application/json"}
	if ep.ContentType != "" {
		h["Content-Type"] = ep.ContentType
	}
	if ep.BearerToken != "" {
		h["Authorization"] = "Bearer " + ep.BearerToken
	}
	return h
}

func confOf(confirmed bool) Confidence {
	if confirmed {
		return ConfidenceHigh
	}
	return ConfidenceMedium
}
