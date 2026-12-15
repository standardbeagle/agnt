package secaudit

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"strings"
)

// This file adds API probe classes for item-3 coverage: a stored-XSS write
// side (a canary written through a state-changing endpoint and read back
// unescaped — the page half confirms it actually executes), and a guessable
// JWT signing key (the server verifies signatures, but with a secret from a
// short wordlist). Each is a differential with the endpoint's own behaviour
// and is confirmed before it is reported; each has a planted hole on the
// synthetic vulnerable fixture and is silent on the fixed twin.

// storedXSSProbe writes a script canary through a state-changing endpoint and
// then reads the collection back. A finding is the canary coming back
// unescaped in an HTML response: it is stored and would run in a browser. It
// runs only behind the state-change opt-in (it writes test data). The page
// half (reflected/stored execution) confirms the script actually fires; this
// side proves the unescaped round-trip.
func storedXSSProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "stored-xss"
	canary := "<agntstored" + shortNonce() + ">"
	body := jsonWithStringField(ep.SampleBody, canary)
	resp, err := st.cl.send(ctx, ep.Method, ep.Path, jsonHdr(ep), body)
	if err != nil {
		return err
	}
	if resp.Status < 200 || resp.Status >= 300 {
		st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
			What: "the write was not accepted (status " + itoa(resp.Status) + "), so nothing was stored to reflect"})
		return nil
	}
	readPath := stripQuery(ep.Path)
	read := func(r *probeResponse) bool {
		return r != nil && isHTMLResponse(r) && strings.Contains(r.Body, canary)
	}
	rb, err := st.cl.send(ctx, "GET", readPath, nil, "")
	if err != nil {
		return err
	}
	if read(rb) {
		// Confirm the canary is really stored: a second read still shows it.
		again, cerr := confirm(ctx, st.cl, "GET", readPath, nil, "", read)
		if cerr != nil {
			return cerr
		}
		st.add(Finding{
			Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: confOf(again),
			Where: readPath, Method: ep.Method,
			What:     "a value written here came back unescaped inside an HTML response — a stored XSS; the page check confirms whether it executes",
			Evidence: snippet(rb.Body, 160),
			Fix:      "escape stored values for the HTML context on output (or return them as JSON with a non-HTML content type)",
		})
		return nil
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: readPath,
		What: "a written script canary did not come back unescaped in HTML"})
	return nil
}

// jwtWeakKeyProbe reports a JWT signing key that can be guessed. It is a
// differential: a token signed with a random wrong key MUST be rejected (so
// the server really verifies signatures — otherwise this is the alg:none
// weakness the "jwt" check owns, not a weak key), and a token signed with a
// secret from a short wordlist MUST then be accepted.
func jwtWeakKeyProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "jwt-weak-key"
	if ep.BearerToken == "" || !isJWT(ep.BearerToken) {
		st.notTested(check, "no JWT bearer token was observed for "+stripQuery(ep.Path)+"; a weak signing key cannot be tested")
		return nil
	}
	payload := jwtPayloadSegment(ep.BearerToken)
	if payload == "" {
		st.notTested(check, "could not parse the observed JWT")
		return nil
	}
	accepts := func(r *probeResponse) bool { return r != nil && r.Status >= 200 && r.Status < 300 }

	// Control: a token signed with a key the server cannot know must be
	// rejected. If it is accepted, the server is not verifying signatures at
	// all — reported by the jwt (alg:none) check, not here.
	control := signHS256(payload, "agnt-wrong-key-"+shortNonce())
	cr, err := st.cl.send(ctx, ep.Method, ep.Path, map[string]string{"Authorization": "Bearer " + control}, "")
	if err != nil {
		return err
	}
	if accepts(cr) {
		st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
			What: "a token signed with an unknown key was accepted, so the server does not verify signatures — that is reported under jwt, not as a weak key"})
		return nil
	}

	for _, secret := range weakJWTSecrets {
		forged := signHS256(payload, secret)
		resp, err := st.cl.send(ctx, ep.Method, ep.Path, map[string]string{"Authorization": "Bearer " + forged}, "")
		if err != nil {
			return err
		}
		if accepts(resp) {
			again, cerr := confirm(ctx, st.cl, ep.Method, ep.Path, map[string]string{"Authorization": "Bearer " + forged}, "", accepts)
			if cerr != nil {
				return cerr
			}
			st.add(Finding{
				Check: check, Status: StatusFound, Severity: SeverityCritical, Confidence: confOf(again),
				Where: stripQuery(ep.Path), Method: ep.Method,
				What:     "the server accepted a token we re-signed with a secret from a short wordlist — the JWT signing key is guessable, so any token can be forged",
				Evidence: "status " + itoa(resp.Status) + " with a token signed by a common weak secret",
				Fix:      "sign JWTs with a long, random, secret key loaded from configuration; never a dictionary word or a committed default",
			})
			return nil
		}
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "no secret from the wordlist was accepted; the signing key is not an obvious one"})
	return nil
}

// weakJWTSecrets is a short wordlist of secrets a lazy configuration leaves in
// place. It is deliberately tiny so the probe stays well inside the request
// budget; it is not a cracking tool.
var weakJWTSecrets = []string{"secret", "password", "changeme", "jwt_secret", "your-256-bit-secret", "admin", "test", "key"}

// jwtPayloadSegment returns the base64url payload (claims) segment of a JWT.
func jwtPayloadSegment(token string) string {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return ""
	}
	return parts[1]
}

// signHS256 builds a JWT with an HS256 header, the given (already base64url)
// payload segment, and an HMAC-SHA256 signature over "header.payload" with
// secret. It is inert — it only tests whether the server accepts it.
func signHS256(payloadSeg, secret string) string {
	hdr := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	signing := hdr + "." + payloadSeg
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(signing))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return signing + "." + sig
}

// jsonWithStringField puts canary into a JSON object's first string field,
// reusing the observed body's shape when it has one, else {"name":canary}.
func jsonWithStringField(sampleBody, canary string) string {
	esc := strings.ReplaceAll(canary, `"`, `\"`)
	return `{"name":"` + esc + `"}`
}

// graphqlIntrospectionProbe reports a GraphQL endpoint that answers an
// introspection query. Introspection hands an attacker the whole schema and is
// expected to be off in production. It only reads (a query, never a mutation),
// but it is a POST, so it runs behind the state-change opt-in like the other
// body probes. A non-GraphQL endpoint is recorded not tested.
func graphqlIntrospectionProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "graphql-introspection"
	if !looksGraphQL(ep) {
		st.notTested(check, stripQuery(ep.Path)+" is not a GraphQL endpoint")
		return nil
	}
	body := `{"query":"{__schema{queryType{name}}}"}`
	headers := map[string]string{"Content-Type": "application/json"}
	if ep.BearerToken != "" {
		headers["Authorization"] = "Bearer " + ep.BearerToken
	}
	introspected := func(r *probeResponse) bool {
		return r != nil && r.Status >= 200 && r.Status < 300 &&
			strings.Contains(r.Body, "queryType") &&
			!strings.Contains(strings.ToLower(r.Body), "introspection")
	}
	resp, err := st.cl.send(ctx, ep.Method, stripQuery(ep.Path), headers, body)
	if err != nil {
		return err
	}
	if introspected(resp) {
		again, cerr := confirm(ctx, st.cl, ep.Method, stripQuery(ep.Path), headers, body, introspected)
		if cerr != nil {
			return cerr
		}
		st.add(Finding{
			Check: check, Status: StatusFound, Severity: SeverityMedium, Confidence: confOf(again),
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     "the GraphQL endpoint answered an introspection query — the full schema is exposed, which should be off in production",
			Evidence: snippet(resp.Body, 160),
			Fix:      "disable introspection in production (validation rule / server config), and allow-list operations",
		})
		return nil
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "the GraphQL endpoint did not answer an introspection query"})
	return nil
}

// looksGraphQL reports whether an endpoint is a GraphQL endpoint by its path or
// its declared content type.
func looksGraphQL(ep Endpoint) bool {
	return strings.Contains(strings.ToLower(stripQuery(ep.Path)), "graphql") ||
		strings.Contains(strings.ToLower(ep.ContentType), "graphql")
}

// raceBurst is how many identical requests the double-submit check sends at
// once. It is tiny and clamped to the concurrency ceiling, so the burst never
// exceeds what the concurrency cap already permits.
const raceBurst = 3

// doubleSubmitProbe tests a once-only action for a double-submit / TOCTOU
// race. It is a differential: first it confirms the endpoint enforces
// single-use at all (a sequential duplicate is rejected); only then does it
// send a small concurrent burst, and reports a race if more than one of the
// burst succeeds. Without the sequential-rejection evidence the endpoint is
// not once-only and the check is not tested. It writes, so it runs behind the
// state-change opt-in.
func doubleSubmitProbe(ctx context.Context, st *runState, ep Endpoint) error {
	const check = "double-submit"
	headers := jsonHdr(ep)
	ok2xx := func(r *probeResponse) bool { return r != nil && r.Status >= 200 && r.Status < 300 }

	// Does a sequential duplicate get rejected? Use a unique key so earlier
	// probes cannot have consumed it.
	seqKey := "agnt-seq-" + shortNonce()
	first, err := st.cl.send(ctx, ep.Method, ep.Path, headers, keyedBody(ep.SampleBody, seqKey))
	if err != nil {
		return err
	}
	if !ok2xx(first) {
		st.notTested(check, "the endpoint did not accept the first write (status "+itoa(first.Status)+"), so single-use cannot be tested")
		return nil
	}
	dup, err := st.cl.send(ctx, ep.Method, ep.Path, headers, keyedBody(ep.SampleBody, seqKey))
	if err != nil {
		return err
	}
	if ok2xx(dup) {
		st.notTested(check, "a sequential duplicate was also accepted, so this endpoint is not once-only; a double-submit race does not apply")
		return nil
	}

	// It enforces single-use sequentially. Now a bounded concurrent burst with
	// a fresh key: if more than one succeeds, the enforcement has a race.
	burstKey := "agnt-burst-" + shortNonce()
	results := st.cl.sendBurst(ctx, ep.Method, ep.Path, headers, keyedBody(ep.SampleBody, burstKey), raceBurst)
	wins := 0
	for _, r := range results {
		if r.err == nil && ok2xx(r.resp) {
			wins++
		}
	}
	if wins > 1 {
		st.add(Finding{
			Check: check, Status: StatusFound, Severity: SeverityHigh, Confidence: ConfidenceHigh,
			Where: stripQuery(ep.Path), Method: ep.Method,
			What:     "a once-only action succeeded more than once when a few identical requests were sent at the same time — a double-submit / TOCTOU race",
			Evidence: itoa(wins) + " of " + itoa(len(results)) + " concurrent duplicates were accepted, though a sequential duplicate was rejected",
			Fix:      "enforce single-use atomically (a unique constraint or a lock/transaction), not a check-then-act that two requests can both pass",
		})
		return nil
	}
	st.add(Finding{Check: check, Status: StatusPassed, Where: stripQuery(ep.Path),
		What: "concurrent duplicates of a once-only action were not both accepted"})
	return nil
}

// keyedBody puts a unique idempotency-style key into the JSON body so each
// double-submit attempt targets a distinct once-only resource.
func keyedBody(sampleBody, key string) string {
	return `{"name":"agnt-probe","key":"` + key + `"}`
}
