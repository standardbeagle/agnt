package replaytest

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/url"
	"regexp"
	"sort"
	"strings"
)

// Redaction runs on a scenario before it is written (stop, edit). It is
// deterministic code, never a model. The built-in rules cover credentials;
// a project adds its own field names and patterns in .agnt.kdl
// (replaytest.redact), for personal data such as emails.
//
// What replay matches on is never changed: method, origin, templated path,
// query-key names and request-body signature (see recKey). A stored request
// body and the stored query values are redacted like a response body; replay
// matches a redacted field or query value against any value
// (requestBodyMatches, queryDiff), because the page posts back what it was
// served, and that was redacted the same way. Request headers are not
// stored in a scenario at all; response headers,
// response bodies, navigation URLs, typed input values and assertion text are,
// and those are what the rules rewrite.

// Placeholders. A JWT keeps its three-part shape, and decodes to
// {"alg":"none","typ":"JWT"} / {"redacted":"agnt"}, so a page that splits or
// decodes a token does not throw on it.
const (
	RedactedJWT    = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJyZWRhY3RlZCI6ImFnbnQifQ.redacted"
	redactedField  = "[redacted:field]"
	redactedHeader = "[redacted:header]"
	redactedQuery  = "[redacted:query]"
	redactedToken  = "[redacted:token]"
	// redactedURLToken replaces a value the long-token rule (urlTokenValue)
	// redacted, so the placeholder names the kind it is counted as.
	redactedURLToken = "[redacted:url_token]"
)

// Redaction kinds, the keys of RedactionStats.
const (
	RedactHeader      = "header"
	RedactQuery       = "url_query"
	RedactJWT         = "jwt"
	RedactBearer      = "bearer_token"
	RedactField       = "secret_field"
	RedactCustomField = "custom_field"
	// RedactURLToken counts long token-shaped URL query values redacted
	// whatever their parameter's name (urlTokenValue).
	RedactURLToken = "url_token"
	// RedactRepeat counts other occurrences of a value a field or query
	// rule redacted (repeatedValues).
	RedactRepeat     = "repeated_value"
	redactPatternPfx = "pattern:"
)

// RedactionStats counts redacted values by kind. It never holds a value.
type RedactionStats map[string]int

// Total is the number of values redacted.
func (s RedactionStats) Total() int {
	n := 0
	for _, v := range s {
		n += v
	}
	return n
}

// String lists the counts by kind, sorted: "jwt 2, secret_field 1".
func (s RedactionStats) String() string {
	keys := make([]string, 0, len(s))
	for k := range s {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, k+" "+itoa(s[k]))
	}
	return strings.Join(parts, ", ")
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

// RedactPattern is a project pattern: every match becomes [redacted:<Name>].
type RedactPattern struct {
	Name string
	Re   *regexp.Regexp
}

// RedactRules are the rules one redaction pass applies.
type RedactRules struct {
	// DefaultsOff disables the built-in credential rules. Only an explicit
	// project setting sets it, and callers report it on every write.
	DefaultsOff bool
	// Fields are extra field names (case-insensitive) to redact in bodies.
	Fields []string
	// Patterns are extra regular expressions applied to every stored string.
	Patterns []RedactPattern
	// KeepQuery are URL query parameter names (case-insensitive) whose
	// values the long-token rule (urlTokenValue) leaves alone: a build hash
	// or a content id the page needs as it was. A parameter with a secret
	// name (secretQueryKeys) is redacted all the same.
	KeepQuery []string
}

// keptQueryParams are parameters the long-token rule never touches: asset
// versions and cache busters, which are content hashes, not credentials.
var keptQueryParams = map[string]bool{"v": true, "ver": true, "version": true, "rev": true, "cb": true, "_": true}

// minURLTokenLen is the shortest query value the long-token rule redacts.
const minURLTokenLen = 32

var (
	// urlTokenRe finds a query parameter inside text: a URL in an HTML
	// attribute (&amp; included), a JSON string, a header.
	urlTokenRe = regexp.MustCompile(`([?&;]|\\u0026)([A-Za-z0-9_.\[\]-]{1,64})=([A-Za-z0-9_~+/=%.-]{32,})`)
	// urlTokenAlphabet is base64, base64url and hex: no '.', ':' or '%'
	// once decoded, so a URL, a host name or a dotted path is not one.
	urlTokenAlphabet = regexp.MustCompile(`^[A-Za-z0-9_+/=-]+$`)
	hexRe            = regexp.MustCompile(`^(?:[0-9a-f]+|[0-9A-F]+)$`)

	// uuidRe is a UUID of any version or variant, hyphenated, optionally in
	// braces. uuidCompactRe is one without hyphens: 32 hex digits are also
	// how a random key or a digest is written, so only an RFC 9562 layout
	// (version 1-8, variant 10xx) counts, which one random hex string in
	// eight has by chance.
	uuidRe        = regexp.MustCompile(`^\{?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}?$`)
	uuidCompactRe = regexp.MustCompile(`^[0-9a-fA-F]{12}[1-8][0-9a-fA-F]{3}[89abAB][0-9a-fA-F]{15}$`)
	// ulidRe is a ULID: 26 Crockford base32 characters, the first at most 7.
	ulidRe = regexp.MustCompile(`^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$`)
	// cuidRe is a cuid (c and 24 lower-case base36 characters); cuid2Re a
	// cuid2 of its default length, 24 (a lower-case letter, then base36). A
	// cuid2 configured longer cannot be told from a random base36 token.
	cuidRe   = regexp.MustCompile(`^c[a-z0-9]{24}$`)
	cuid2Re  = regexp.MustCompile(`^[a-z][a-z0-9]{23}$`)
	digitsRe = regexp.MustCompile(`^[0-9]+$`)
)

// structuredID reports whether v is a generated identifier, not a
// credential: a UUID, a ULID, a cuid or cuid2, or a plain number. An id in a
// link (?item=<uuid>) is usually also in the page's route data, and a page
// that routes by it breaks when it is replaced. Named secret fields are
// redacted whatever their value; only the long-token rule, which goes by
// shape alone, leaves these.
func structuredID(v string) bool {
	if u, err := url.QueryUnescape(v); err == nil {
		v = u
	}
	return uuidRe.MatchString(v) || uuidCompactRe.MatchString(v) || ulidRe.MatchString(v) ||
		cuidRe.MatchString(v) || cuid2Re.MatchString(v) || digitsRe.MatchString(v)
}

// urlTokenValue reports whether a URL query value, whatever its parameter's
// name, is a long random token: minURLTokenLen or more characters of the
// base64/hex alphabet (after query-unescaping), not a path, with a letter
// and a digit, and either hex or random-looking: read without its
// separators ('-', '_', '+', '/', '='), it switches between lower case,
// upper case and digits at least a quarter of the way along. A random
// base64url token switches about 62% of the time, a lower-case base36 one
// about 40%; a slug with numbers in it ("an-article-title-from-2024-part-1")
// under 20%. A device or session token handed out in a link
// (?device=<150 characters>) is one; a redirect URL is not, and neither is
// a generated id (structuredID).
func urlTokenValue(v string) bool {
	if u, err := url.QueryUnescape(v); err == nil {
		v = u
	}
	if len(v) < minURLTokenLen || v[0] == '/' || !urlTokenAlphabet.MatchString(v) || structuredID(v) {
		return false
	}
	if hexRe.MatchString(v) {
		return strings.ContainsAny(v, "0123456789") && strings.ContainsAny(strings.ToLower(v), "abcdef")
	}
	var letter, digit bool
	changes, n, prev := 0, 0, -1
	for i := 0; i < len(v); i++ {
		c := v[i]
		cls := -1
		switch {
		case c >= 'a' && c <= 'z':
			cls, letter = 0, true
		case c >= 'A' && c <= 'Z':
			cls, letter = 1, true
		case c >= '0' && c <= '9':
			cls, digit = 2, true
		default:
			continue // a separator
		}
		if prev >= 0 && cls != prev {
			changes++
		}
		prev = cls
		n++
	}
	return letter && digit && n > 1 && float64(changes) >= 0.25*float64(n-1)
}

// keepQuery reports whether the long-token rule leaves parameter k alone.
func (r *redactor) keepQuery(k string) bool {
	k = strings.ToLower(k)
	return keptQueryParams[k] || r.keep[k]
}

// urlToken redacts value v of query parameter k when it is a long token
// (urlTokenValue), and reports whether it did. The rule goes by shape, not
// by a secret name, and a generated id (structuredID) never matches it, so
// no id is chased elsewhere as a secret; a token's other occurrences are
// (repeatedValues), when it is shaped like a credential (remember).
func (r *redactor) urlToken(k, v string) (string, bool) {
	if r.rules.DefaultsOff || r.keepQuery(k) || isRedactedValue(v) || !urlTokenValue(v) {
		return v, false
	}
	r.count(RedactURLToken)
	if u, err := url.QueryUnescape(v); err == nil {
		r.remember(u, redactedURLToken)
	}
	r.remember(v, redactedURLToken)
	return redactedURLToken, true
}

// secretHeaders are response headers whose values are credentials.
var secretHeaders = map[string]bool{
	"authorization": true, "proxy-authorization": true, "cookie": true, "set-cookie": true,
	"x-api-key": true, "api-key": true, "apikey": true, "x-auth-token": true, "x-access-token": true,
	"x-csrf-token": true, "x-xsrf-token": true, "x-amz-security-token": true,
}

func isSecretHeader(name string) bool {
	n := strings.ToLower(name)
	if secretHeaders[n] {
		return true
	}
	return strings.Contains(n, "api-key") || strings.Contains(n, "apikey") || strings.HasSuffix(n, "-token") || strings.Contains(n, "secret") ||
		strings.Contains(n, "nonce") // X-WP-Nonce
}

// secretQueryKeys are URL query parameters whose values are credentials.
var secretQueryKeys = map[string]bool{
	"access_token": true, "id_token": true, "refresh_token": true, "code": true, "client_secret": true,
	"api_key": true, "apikey": true, "token": true, "sig": true, "signature": true,
	"password": true, "secret": true, "session": true, "sessionid": true, "session_id": true, "auth": true,
	"x-amz-signature": true, "x-amz-credential": true, "x-amz-security-token": true, "jwt": true, "assertion": true,
	"samlresponse": true, "samlrequest": true, "ticket": true,
}

// secretFieldNames are body field names (normalized: lower case, no '_' or
// '-') whose values are credentials.
var secretFieldNames = map[string]bool{
	"password": true, "passwd": true, "pwd": true, "secret": true, "clientsecret": true, "token": true,
	"accesstoken": true, "refreshtoken": true, "idtoken": true, "apikey": true, "apisecret": true,
	"authorization": true, "auth": true, "session": true, "sessionid": true, "sessiontoken": true,
	"sessionkey": true, "cookie": true, "privatekey": true, "secretkey": true, "csrftoken": true, "xsrftoken": true,
	"otp": true, "pin": true, "ssn": true, "cardnumber": true, "cvv": true, "cvc": true,
}

func normField(name string) string {
	return strings.NewReplacer("_", "", "-", "").Replace(strings.ToLower(name))
}

func isSecretField(name string) bool {
	n := normField(name)
	if secretFieldNames[n] {
		return true
	}
	// "nonce": WordPress's _wpnonce, _ajax_nonce, the heartbeat's _nonce,
	// rest_nonce and heartbeat_nonce, wpApiSettings' nonce. A nonce is a
	// per-session credential, and the page sends back what it was served.
	for _, suf := range []string{"password", "secret", "token", "apikey", "privatekey", "nonce"} {
		if strings.HasSuffix(n, suf) {
			return true
		}
	}
	return false
}

var (
	jwtRe = regexp.MustCompile(`eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*`)
	// bearerRe finds a scheme and a credential. The match is redacted only
	// when it is a credential (credentials): after an Authorization
	// header name, or shaped like one. "basic security requirements" and
	// "bearer authentication" are prose.
	bearerRe = regexp.MustCompile(`(?i)\b(bearer|basic)\s+([A-Za-z0-9._~+/=-]{8,})`)
	// authContextRe ends where an Authorization header's value begins:
	// "Authorization: ", "\"authorization\": \"", "authorization=".
	authContextRe = regexp.MustCompile(`(?i)(proxy-)?authorization["']?\s*[:=]\s*["']?$`)
	base64Cred    = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)
	digitRe       = regexp.MustCompile(`[0-9]`)
	// htmlInputRe finds an <input> tag; htmlAttrRe its name and value.
	htmlInputRe = regexp.MustCompile(`(?is)<input\b[^>]*>`)
	htmlAttrRe  = regexp.MustCompile(`(?is)\b(name|value)\s*=\s*(?:"([^"]*)"|'([^']*)')`)
	// urlNonceRe finds a nonce in a URL inside text (an action link,
	// ?_wpnonce=…, &amp;_ajax_nonce=…).
	urlNonceRe = regexp.MustCompile(`(?i)([?&;][A-Za-z0-9_-]*nonce=)([^&"'\s<>#\\]+)`)
	// nonceCallRe finds the nonce WordPress hands its API client in an
	// inline script: createNonceMiddleware( "…" ).
	nonceCallRe = regexp.MustCompile(`(createNonceMiddleware\(\s*["'])([^"']+)(["'])`)
	// jsonPairRe finds "key": "value" pairs in a body that is not valid JSON
	// (a truncated one), so its secret fields are still caught.
	jsonPairRe = regexp.MustCompile(`"([^"\\]{1,64})"\s*:\s*"((?:[^"\\]|\\.)*)"`)
)

type redactor struct {
	rules  RedactRules
	fields map[string]bool
	// keep is RedactRules.KeepQuery, lower-cased.
	keep  map[string]bool
	stats RedactionStats
	// redacted maps each value a field or query rule replaced (at least
	// minRepeatLen long) to its placeholder, for repeatedValues.
	redacted map[string]string
}

// minRepeatLen is the shortest redacted value whose other occurrences are
// replaced too: a shorter one ("1", "yes") would hit unrelated text.
const minRepeatLen = 8

// maxShortRepeats is how many other occurrences a redacted value shorter
// than 16 characters may have and still be chased (repeatedValues). A
// credential a field rule found is repeated a handful of times outside the
// rules that already caught it (a link, a header, a later query): the
// remaining places are few, because each field, query, form and <input>
// occurrence is redacted by its own rule first. A short value that is in
// clear more than 32 times is part of the page's structure (a framework
// constant, a shared class name, an enum), and rewriting every copy breaks
// the page: a Next.js page carries "$undefined" in its flight data once per
// component, 147 times in one recorded page. 16 characters or more of mixed
// classes is never structural by coincidence, so a longer value is always
// chased.
const maxShortRepeats = 32

// tokenCharsRe is the URL-safe, base64 and hex alphabet a token is written in.
var tokenCharsRe = regexp.MustCompile(`^[A-Za-z0-9_.~+/=%-]+$`)

// sentinelValues are values frameworks put in a field that would otherwise
// hold a secret, meaning "none": React Server Components' flight data writes
// an absent nonce as "$undefined". They are not secrets, and the page needs
// them back byte for byte (a mangled one fails hydration).
var sentinelValues = map[string]bool{
	"$undefined": true, "$nan": true, "$infinity": true, "$-infinity": true, "$-0": true,
	"undefined": true, "null": true, "nil": true, "none": true, "true": true, "false": true, "nan": true,
}

// isSentinelValue reports whether v is a framework's "no value" marker.
func isSentinelValue(v string) bool {
	return sentinelValues[strings.ToLower(strings.TrimSpace(v))]
}

// plausibleSecret reports whether v, which a field or query rule redacted, is
// shaped like a credential, so its other occurrences are worth chasing: at
// least minRepeatLen characters of the token alphabet, not a framework
// sentinel or reference ("$undefined", "$L5"), and either a letter and a
// digit, or 16 characters or more mixing at least two of upper case, lower
// case and digits. A plain word ("anonymous", "application/json") is not.
func plausibleSecret(v string) bool {
	if len(v) < minRepeatLen || v[0] == '$' || isSentinelValue(v) || !tokenCharsRe.MatchString(v) {
		return false
	}
	var lower, upper, digit bool
	for i := 0; i < len(v); i++ {
		switch c := v[i]; {
		case c >= 'a' && c <= 'z':
			lower = true
		case c >= 'A' && c <= 'Z':
			upper = true
		case c >= '0' && c <= '9':
			digit = true
		}
	}
	if digit && (lower || upper) {
		return true
	}
	return len(v) >= 16 && lower && upper
}

// remember notes that v was replaced by placeholder ph, for repeatedValues,
// when v is shaped like a credential.
func (r *redactor) remember(v, ph string) {
	if !isRedactedValue(v) && plausibleSecret(v) {
		r.redacted[v] = ph
	}
}

// Redact applies rules to sc in place and returns what it redacted, by kind.
// Running it again on its own output redacts nothing more.
func Redact(sc *Scenario, rules RedactRules) RedactionStats {
	r := &redactor{rules: rules, fields: map[string]bool{}, keep: map[string]bool{}, stats: RedactionStats{}, redacted: map[string]string{}}
	for _, f := range rules.Fields {
		r.fields[normField(f)] = true
	}
	for _, k := range rules.KeepQuery {
		r.keep[strings.ToLower(k)] = true
	}
	for i := range sc.Recordings {
		rec := &sc.Recordings[i]
		for k, v := range rec.Headers {
			if !rules.DefaultsOff && isSecretHeader(k) {
				if v != redactedHeader {
					rec.Headers[k] = redactedHeader
					r.count(RedactHeader)
				}
				continue
			}
			switch strings.ToLower(k) {
			case "refresh":
				if i := strings.IndexByte(v, '='); i >= 0 {
					v = v[:i+1] + r.url(strings.Trim(v[i+1:], ` "'`))
				}
				rec.Headers[k] = r.text(v)
			case "location", "content-location", "referer":
				rec.Headers[k] = r.text(r.url(v))
			default:
				rec.Headers[k] = r.text(v)
			}
		}
		if !rules.DefaultsOff {
			// A token in a path segment: the worker templates the same
			// segment the same way, so matching is unchanged.
			if p := TemplatePath(rec.Match.Path); p != rec.Match.Path && strings.Contains(p, ":jwt") && !strings.Contains(rec.Match.Path, ":jwt") {
				r.count(RedactJWT)
				rec.Match.Path = p
			}
		}
	}
	// A base64 body is binary: rewriting its text would corrupt it, and
	// redaction rules are about text.
	binary := map[string]bool{}
	for i := range sc.Recordings {
		rec := &sc.Recordings[i]
		if rec.BodyEncoding == "base64" {
			binary[rec.BodyRef] = true
		}
		// The request body is stored for matching; the same rules apply,
		// and a field they rewrite matches any value at replay.
		rec.RequestBody = r.body(rec.RequestBody)
		// So are the query values: a redacted one matches any value.
		r.query(rec.Match.Query)
	}
	for ref, body := range sc.Blobs {
		if binary[ref] {
			continue
		}
		sc.Blobs[ref] = r.body(body)
	}
	for i := range sc.Steps {
		st := &sc.Steps[i]
		if st.Navigation != nil {
			st.Navigation.Path = r.url(st.Navigation.Path)
		}
		if !rules.DefaultsOff {
			// The requests a step expects name their recordings' paths,
			// templated the same way.
			for j := range st.Expects {
				e := &st.Expects[j]
				if p := TemplatePath(e.Path); p != e.Path && strings.Contains(p, ":jwt") && !strings.Contains(e.Path, ":jwt") {
					e.Path = p
				}
			}
		}
		if st.Kind == StepNavigate {
			st.Selector = r.url(st.Selector)
		} else if st.Value != "" {
			if !rules.DefaultsOff && looksLikeSecretInput(st.Selector) {
				if st.Value != redactedField {
					st.Value = redactedField
					r.count(RedactField)
				}
			} else {
				st.Value = r.text(st.Value)
			}
		}
		for j := range st.Assertions {
			st.Assertions[j].Expect = r.text(st.Assertions[j].Expect)
		}
	}
	r.repeatedValues(sc, binary)
	return r.stats
}

// repeatedValues replaces every other occurrence of a value a field or query
// rule redacted: a token in a JSON field is often also in a URL in the same
// body (?t=<token>), a header, or the query of a later request. Plain,
// query-escaped and JSON-escaped ("\/") spellings are replaced, in every
// text body, request body, response header, query value, navigation URL,
// typed value and assertion of the scenario, so a value redacted once is
// nowhere in clear. Replay still matches: a recorded value that carries a
// placeholder matches any value (isRedactedValue).
func (r *redactor) repeatedValues(sc *Scenario, binary map[string]bool) {
	if len(r.redacted) == 0 {
		return
	}
	vals := make([]string, 0, len(r.redacted))
	for v := range r.redacted {
		vals = append(vals, v)
	}
	// Longest first, so a value that contains another is replaced whole.
	sort.Slice(vals, func(i, j int) bool {
		if len(vals[i]) != len(vals[j]) {
			return len(vals[i]) > len(vals[j])
		}
		return vals[i] < vals[j]
	})
	type pair struct{ from, to string }
	spellings := func(v, ph string) []pair {
		ps := []pair{{v, ph}}
		if q := url.QueryEscape(v); q != v {
			ps = append(ps, pair{q, url.QueryEscape(ph)})
		}
		if e := strings.ReplaceAll(v, "/", `\/`); e != v {
			ps = append(ps, pair{e, ph})
		}
		return ps
	}
	// A short value in clear more often than maxShortRepeats is structure,
	// not a credential: leave it.
	var short []string
	for _, v := range vals {
		if len(v) < 16 {
			short = append(short, v)
		}
	}
	if len(short) > 0 {
		counts := map[string]int{}
		eachText(sc, binary, func(s string) string {
			for _, v := range short {
				for _, p := range spellings(v, "") {
					counts[v] += strings.Count(s, p.from)
				}
			}
			return s
		})
		kept := vals[:0]
		for _, v := range vals {
			if counts[v] <= maxShortRepeats {
				kept = append(kept, v)
			}
		}
		vals = kept
	}
	var pairs []pair
	for _, v := range vals {
		pairs = append(pairs, spellings(v, r.redacted[v])...)
	}
	if len(pairs) == 0 {
		return
	}
	eachText(sc, binary, func(s string) string {
		if s == "" {
			return s
		}
		for _, p := range pairs {
			if n := strings.Count(s, p.from); n > 0 {
				s = strings.ReplaceAll(s, p.from, p.to)
				r.stats[RedactRepeat] += n
			}
		}
		return s
	})
}

// eachText rewrites every stored text of sc with f: response headers,
// request bodies, query values, text bodies (not the binary ones),
// navigation URLs, typed values and assertions.
func eachText(sc *Scenario, binary map[string]bool, replace func(string) string) {
	for i := range sc.Recordings {
		rec := &sc.Recordings[i]
		for k, v := range rec.Headers {
			rec.Headers[k] = replace(v)
		}
		rec.RequestBody = replace(rec.RequestBody)
		for _, vs := range rec.Match.Query {
			for j := range vs {
				vs[j] = replace(vs[j])
			}
		}
	}
	for ref, body := range sc.Blobs {
		if !binary[ref] {
			sc.Blobs[ref] = replace(body)
		}
	}
	for i := range sc.Steps {
		st := &sc.Steps[i]
		if st.Navigation != nil {
			st.Navigation.Path = replace(st.Navigation.Path)
		}
		if st.Kind == StepNavigate {
			st.Selector = replace(st.Selector)
		}
		st.Value = replace(st.Value)
		for j := range st.Assertions {
			st.Assertions[j].Expect = replace(st.Assertions[j].Expect)
		}
	}
}

func (r *redactor) count(kind string) { r.stats[kind]++ }

// looksLikeSecretInput reports whether a typed-into element is a password,
// token or similar field, from its selector.
func looksLikeSecretInput(selector string) bool {
	s := strings.ToLower(selector)
	for _, w := range []string{"password", "passwd", "secret", "token", "otp", "pin", "cvv", "cvc", "card"} {
		if strings.Contains(s, w) {
			return true
		}
	}
	return false
}

// text redacts free text: JWTs, bearer credentials, project patterns.
func (r *redactor) text(s string) string {
	if s == "" {
		return s
	}
	if !r.rules.DefaultsOff {
		s = jwtRe.ReplaceAllStringFunc(s, func(m string) string {
			if m == RedactedJWT {
				return m
			}
			r.count(RedactJWT)
			return RedactedJWT
		})
		s = r.credentials(s)
		s = urlNonceRe.ReplaceAllStringFunc(s, func(m string) string {
			g := urlNonceRe.FindStringSubmatch(m)
			if isRedactedValue(g[2]) || strings.HasPrefix(g[2], "%5Bredacted") {
				return m
			}
			r.count(RedactField)
			return g[1] + url.QueryEscape(redactedField)
		})
		s = nonceCallRe.ReplaceAllStringFunc(s, func(m string) string {
			g := nonceCallRe.FindStringSubmatch(m)
			if g[2] == redactedField {
				return m
			}
			r.count(RedactField)
			return g[1] + redactedField + g[3]
		})
		s = urlTokenRe.ReplaceAllStringFunc(s, func(m string) string {
			g := urlTokenRe.FindStringSubmatch(m)
			if _, ok := r.urlToken(g[2], g[3]); !ok {
				return m
			}
			return g[1] + g[2] + "=" + url.QueryEscape(redactedURLToken)
		})
	}
	for _, p := range r.rules.Patterns {
		ph := "[redacted:" + p.Name + "]"
		s = p.Re.ReplaceAllStringFunc(s, func(m string) string {
			if m == ph {
				return m
			}
			r.count(redactPatternPfx + p.Name)
			return ph
		})
	}
	return s
}

// credentials redacts "Bearer …"/"Basic …" credentials in s: after an
// Authorization header name, any; elsewhere, only a value shaped like one
// (credentialShaped), so prose that says "basic security requirements" is
// left alone.
func (r *redactor) credentials(s string) string {
	locs := bearerRe.FindAllStringSubmatchIndex(s, -1)
	if locs == nil {
		return s
	}
	var b strings.Builder
	prev := 0
	for _, l := range locs {
		start, end := l[0], l[1]
		scheme, cred := s[l[2]:l[3]], s[l[4]:l[5]]
		b.WriteString(s[prev:start])
		prev = end
		ctx := s[max(0, start-40):start]
		if strings.HasSuffix(s[start:end], RedactedJWT) || !(authContextRe.MatchString(ctx) || credentialShaped(scheme, cred)) {
			b.WriteString(s[start:end])
			continue
		}
		r.count(RedactBearer)
		b.WriteString(scheme + " " + redactedToken)
	}
	b.WriteString(s[prev:])
	return b.String()
}

// credentialShaped reports whether cred, outside a header, looks like a
// credential rather than a word: a Basic credential is base64 (a length
// that is a multiple of 4, and a digit, '+', '/', '=', or a capital after
// the first letter: "dXNlcjpwYXNz"); a Bearer token has a digit or token
// punctuation, or is 24 characters or more.
func credentialShaped(scheme, cred string) bool {
	if strings.EqualFold(scheme, "basic") {
		if len(cred)%4 != 0 || !base64Cred.MatchString(cred) {
			return false
		}
		return digitRe.MatchString(cred) || strings.ContainsAny(cred, "+/=") || strings.ToLower(cred[1:]) != cred[1:]
	}
	return digitRe.MatchString(cred) || strings.ContainsAny(cred, "._~+/=") || len(cred) >= 24
}

// htmlInputs redacts the value of an <input> whose name is a secret field
// (a hidden _wpnonce, a CSRF token): the page posts it back, and the
// placeholder matches any value at replay.
func (r *redactor) htmlInputs(s string) string {
	if !strings.Contains(strings.ToLower(s), "<input") {
		return s
	}
	return htmlInputRe.ReplaceAllStringFunc(s, func(tag string) string {
		var name string
		var vLoc []int
		for _, m := range htmlAttrRe.FindAllStringSubmatchIndex(tag, -1) {
			val, lo, hi := "", m[4], m[5]
			if lo < 0 {
				lo, hi = m[6], m[7]
			}
			val = tag[lo:hi]
			if strings.EqualFold(tag[m[2]:m[3]], "name") {
				name = val
			} else {
				vLoc = []int{lo, hi}
			}
		}
		if name == "" || vLoc == nil {
			return tag
		}
		v := tag[vLoc[0]:vLoc[1]]
		nv := r.fieldValue(name, v)
		if nv == v {
			return tag
		}
		return tag[:vLoc[0]] + nv + tag[vLoc[1]:]
	})
}

// field reports the placeholder for a named field's value, or "" to leave it.
func (r *redactor) field(name string) (placeholder, kind string) {
	if !r.rules.DefaultsOff && isSecretField(name) {
		return redactedField, RedactField
	}
	if r.fields[normField(name)] {
		return redactedField, RedactCustomField
	}
	if i := strings.LastIndexByte(name, '['); i >= 0 && strings.HasSuffix(name, "]") {
		return r.field(name[i+1 : len(name)-1])
	}
	return "", ""
}

func (r *redactor) fieldValue(name, v string) string {
	ph, kind := r.field(name)
	if ph == "" {
		return r.text(v)
	}
	if v == ph || v == RedactedJWT || v == "" || isSentinelValue(v) {
		// A sentinel ("$undefined", "null") says the field is empty: there
		// is no secret, and the page needs it back as it was.
		return v
	}
	if !r.rules.DefaultsOff && jwtRe.MatchString(v) && jwtRe.FindString(v) == v {
		// Keep a token token-shaped.
		r.count(RedactJWT)
		r.remember(v, RedactedJWT)
		return RedactedJWT
	}
	r.count(kind)
	r.remember(v, ph)
	return ph
}

// query redacts stored query values in place, as url does a URL's.
func (r *redactor) query(q map[string][]string) {
	for k, vs := range q {
		for i, v := range vs {
			switch {
			case v == "":
			case !r.rules.DefaultsOff && secretQueryKeys[strings.ToLower(k)]:
				if v != redactedQuery {
					vs[i] = redactedQuery
					r.count(RedactQuery)
					r.remember(v, redactedQuery)
				}
			default:
				if nv, ok := r.urlToken(k, v); ok {
					vs[i] = nv
					continue
				}
				vs[i] = r.fieldValue(k, v)
			}
		}
	}
}

// url redacts a navigation URL or path: credential query values, tokens in
// the path, project patterns.
func (r *redactor) url(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return r.text(raw)
	}
	changed := false
	if u.RawQuery != "" {
		q := u.Query()
		qChanged := false
		for k, vs := range q {
			for i, v := range vs {
				nv := v
				if !r.rules.DefaultsOff && secretQueryKeys[strings.ToLower(k)] {
					if v != redactedQuery && v != "" {
						nv = redactedQuery
						r.count(RedactQuery)
						r.remember(v, redactedQuery)
					}
				} else if ph, kind := r.field(k); ph != "" && v != ph && v != "" && !isSentinelValue(v) {
					nv = ph
					r.count(kind)
					r.remember(v, ph)
				} else if tv, ok := r.urlToken(k, v); ok {
					nv = tv
				} else {
					nv = r.text(v)
				}
				if nv != v {
					vs[i], qChanged = nv, true
				}
			}
		}
		if qChanged {
			u.RawQuery = q.Encode()
			changed = true
		}
	}
	if p := r.text(u.Path); p != u.Path {
		u.Path, u.RawPath, changed = p, "", true
	}
	if f := r.text(u.Fragment); f != u.Fragment {
		u.Fragment, u.RawFragment, changed = f, "", true
	}
	if !changed {
		return raw // keep the bytes as recorded
	}
	return u.String()
}

// body redacts a recorded response body: a JSON document field by field
// (key order kept), a form-encoded body by key, anything else as text.
func (r *redactor) body(b string) string {
	// Recordings don't carry request Content-Type. The first delimiter
	// supplies the boundary; never persist a partially parsed form.
	if line, _, ok := strings.Cut(b, "\r\n"); ok && strings.HasPrefix(line, "--") && strings.Contains(strings.ToLower(b), "content-disposition:") {
		reader := multipart.NewReader(strings.NewReader(b), line[2:])
		var out strings.Builder
		writer := multipart.NewWriter(&out)
		err := writer.SetBoundary(line[2:])
		before := r.stats.Total()
		for err == nil {
			part, err := reader.NextRawPart()
			if err == io.EOF {
				if r.stats.Total() == before {
					return b
				}
				if writer.Close() == nil {
					return out.String()
				}
				break
			}
			if err != nil {
				break
			}
			data, err := io.ReadAll(part)
			if err != nil {
				break
			}
			w, err := writer.CreatePart(part.Header)
			if err != nil {
				break
			}
			if _, err := io.WriteString(w, r.fieldValue(part.FormName(), string(data))); err != nil {
				break
			}
		}
		r.count(RedactField)
		return redactedField
	}
	trimmed := strings.TrimSpace(b)
	if trimmed == "" {
		return b
	}
	if (trimmed[0] == '{' || trimmed[0] == '[') && json.Valid([]byte(trimmed)) {
		before := r.stats.Total()
		out, err := r.json(trimmed)
		if err == nil {
			if r.stats.Total() == before {
				return b // nothing redacted: keep the bytes exactly
			}
			return out
		}
	}
	if isFormBody(trimmed) {
		if v, err := url.ParseQuery(trimmed); err == nil {
			before := r.stats.Total()
			for k, vs := range v {
				for i, s := range vs {
					if !r.rules.DefaultsOff && secretQueryKeys[strings.ToLower(k)] && s != redactedQuery && s != "" {
						vs[i] = redactedQuery
						r.count(RedactQuery)
						r.remember(s, redactedQuery)
						continue
					}
					vs[i] = r.fieldValue(k, s)
				}
			}
			if r.stats.Total() == before {
				return b
			}
			return v.Encode()
		}
	}
	// Not parseable (a truncated JSON body, text, an HTML document): redact
	// secret <input> values, "key": "value" pairs by name, then free text.
	b = r.htmlInputs(b)
	b = jsonPairRe.ReplaceAllStringFunc(b, func(m string) string {
		sub := jsonPairRe.FindStringSubmatch(m)
		nv := r.fieldValue(sub[1], sub[2])
		if nv == sub[2] {
			return m
		}
		return `"` + sub[1] + `": "` + nv + `"`
	})
	return r.text(b)
}

var formBodyRe = regexp.MustCompile(`^[A-Za-z0-9_.~%+\[\]-]+=[^\s&]*(&[A-Za-z0-9_.~%+\[\]-]+=[^\s&]*)*$`)

func isFormBody(s string) bool { return formBodyRe.MatchString(s) }

// json rewrites a JSON document token by token, so object key order (which
// the page's rendering may depend on) is kept.
func (r *redactor) json(doc string) (string, error) {
	dec := json.NewDecoder(strings.NewReader(doc))
	dec.UseNumber()
	var out bytes.Buffer
	type frame struct {
		obj    bool
		n      int
		key    string
		wanted bool // next token is a key
	}
	var stack []*frame
	write := func(raw []byte) {
		if len(stack) > 0 {
			f := stack[len(stack)-1]
			if f.obj {
				if f.wanted {
					if f.n > 0 {
						out.WriteByte(',')
					}
				} else {
					out.WriteByte(':')
				}
			} else if f.n > 0 {
				out.WriteByte(',')
			}
		}
		out.Write(raw)
	}
	after := func() {
		if len(stack) == 0 {
			return
		}
		f := stack[len(stack)-1]
		if f.obj {
			if f.wanted {
				f.wanted = false
			} else {
				f.wanted = true
				f.n++
				f.key = ""
			}
		} else {
			f.n++
		}
	}
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", err
		}
		switch v := tok.(type) {
		case json.Delim:
			switch v {
			case '{', '[':
				var parentKey string
				if len(stack) > 0 {
					parentKey = stack[len(stack)-1].key
				}
				write([]byte{byte(v)})
				stack = append(stack, &frame{obj: v == '{', wanted: v == '{', key: parentKey})
			case '}', ']':
				stack = stack[:len(stack)-1]
				out.WriteByte(byte(v))
				after()
			}
		case string:
			f := (*frame)(nil)
			if len(stack) > 0 {
				f = stack[len(stack)-1]
			}
			if f != nil && f.obj && f.wanted {
				write(jsonString(v))
				f.key = v
				after()
				continue
			}
			name := ""
			if f != nil {
				name = f.key // an array inherits the field it is the value of
			}
			nv := v
			if name != "" {
				nv = r.fieldValue(name, v)
			} else {
				nv = r.text(v)
			}
			write(jsonString(nv))
			after()
		default:
			raw, _ := json.Marshal(v)
			if len(stack) > 0 && v != nil {
				if ph, kind := r.field(stack[len(stack)-1].key); ph != "" {
					r.count(kind)
					r.remember(string(raw), ph)
					raw = jsonString(ph)
				}
			}
			write(raw)
			after()
		}
	}
	return out.String(), nil
}

// jsonString encodes s as a JSON string without escaping <, > and &, so an
// untouched string keeps its bytes.
func jsonString(s string) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return bytes.TrimRight(b.Bytes(), "\n")
}
