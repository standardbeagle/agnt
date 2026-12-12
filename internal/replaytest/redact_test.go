package replaytest

import (
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRedactNavigation(t *testing.T) {
	sc := Scenario{Steps: []Step{{Navigation: &StepNavigation{Path: "/next?code=short"}}, {Navigation: &StepNavigation{Path: "/other?code=longSecret123"}}, {Navigation: &StepNavigation{Path: "/repeat/longSecret123"}}}}
	Redact(&sc, RedactRules{})
	assert.Equal(t, "/next?code=%5Bredacted%3Aquery%5D", sc.Steps[0].Navigation.Path)
	assert.NotContains(t, sc.Steps[2].Navigation.Path, "longSecret123")
}

func TestRedactCredentialForms(t *testing.T) {
	sc := Scenario{Recordings: []Recording{{Headers: map[string]string{"Location": "/cb?code=raw", "Refresh": "0; url=https://example.org/?code=raw"}}}, Blobs: map[string]string{
		"json": `{"password":123456,"count":3}`, "form": "user[password]=raw&count=3",
		"multipart": "--part\r\nContent-Disposition: form-data; name=\"password\"\r\n\r\nraw\r\n--part--\r\n",
	}}
	Redact(&sc, RedactRules{})
	assert.Equal(t, `{"password":"[redacted:field]","count":3}`, sc.Blobs["json"])
	assert.NotContains(t, sc.Blobs["form"], "raw")
	assert.Contains(t, sc.Blobs["form"], "count=3")
	assert.Contains(t, sc.Blobs["multipart"], "\r\n[redacted:field]\r\n--part--")
	for _, v := range sc.Recordings[0].Headers {
		assert.NotContains(t, v, "raw")
	}
}

// A real-shaped (unsigned) JWT; every planted secret carries "PLANTED" or is
// this token, so the byte scan below can look for them in the saved file.
const plantedJWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJQTEFOVEVEIiwibmFtZSI6ImFsaWNlIn0.c2lnbmF0dXJlUExBTlRFRA"

// plantedSecrets is every secret value plantedEntries carries.
var plantedSecrets = []string{
	plantedJWT,
	"PLANTED-cookie-value",
	"PLANTED-api-key",
	"PLANTED-query-token",
	"PLANTED-password",
	"PLANTED-refresh",
	"PLANTED-cross-origin-secret",
	"PLANTED-bearer-in-text",
	"alice.PLANTED@example.com",
}

// plantedEntries is a recording window with secrets in every place a
// scenario stores data: response headers, the navigation URL's query, a
// same-origin JSON body, a cross-origin body, free text, and an email for a
// project pattern.
func plantedEntries() []proxy.LogEntry {
	return []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method: "GET", URL: "http://app.test/dashboard?tab=orders&access_token=PLANTED-query-token",
			StatusCode: 200, ResponseHeaders: map[string]string{"Content-Type": "text/html"},
			ResponseBody: "<html></html>",
		}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method: "POST", URL: "http://app.test/api/session", RequestBody: `{"user":"alice","password":"PLANTED-password"}`,
			StatusCode: 200,
			ResponseHeaders: map[string]string{
				"Content-Type": "application/json",
				"Set-Cookie":   "sid=PLANTED-cookie-value; HttpOnly",
				"X-Api-Key":    "PLANTED-api-key",
			},
			ResponseBody: `{"user":{"name":"alice","email":"alice.PLANTED@example.com"},"access_token":"` + plantedJWT + `","refresh_token":"PLANTED-refresh","password":"PLANTED-password","items":[{"id":1,"label":"first"}]}`,
		}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method: "GET", URL: "http://app.test/api/notes", StatusCode: 200,
			ResponseHeaders: map[string]string{"Content-Type": "text/plain"},
			ResponseBody:    "call the api with Authorization: Bearer PLANTED-bearer-in-text please",
		}},
		{Type: proxy.LogTypeReplayCapture, ReplayCapture: &proxy.ReplayCaptureEntry{
			Method: "GET", URL: "https://auth.other-team.test/userinfo", Status: 200, ContentType: "application/json",
			Body: `{"sub":"alice","client_secret":"PLANTED-cross-origin-secret","id_token":"` + plantedJWT + `"}`,
		}},
	}
}

func emailRule() RedactPattern {
	return RedactPattern{Name: "email", Re: regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)}
}

// TestRedactPlantedSecretsNeverReachTheFile is the byte scan: no planted
// secret appears anywhere in the saved scenario file. Mutation check: make
// Redact return before touching sc and this test fails on every secret.
func TestRedactPlantedSecretsNeverReachTheFile(t *testing.T) {
	sc := AssembleScenario("planted", "http://app.test", plantedEntries())
	stats := Redact(sc, RedactRules{Patterns: []RedactPattern{emailRule()}})

	dir := t.TempDir()
	require.NoError(t, NewStore(dir).SaveScenario(sc))
	data, err := os.ReadFile(filepath.Join(dir, ".agnt", "replaytests", "planted.json"))
	require.NoError(t, err)
	for _, secret := range plantedSecrets {
		assert.NotContains(t, string(data), secret, "a planted secret reached the scenario file")
	}
	assert.NotContains(t, string(data), "PLANTED", "no planted marker survives")

	// Counts by kind, and never a value.
	assert.Equal(t, 2, stats[RedactHeader], "Set-Cookie and X-Api-Key")
	assert.Equal(t, 1, stats[RedactQuery])
	assert.Equal(t, 2, stats[RedactJWT], "access_token and the cross-origin id_token")
	assert.Equal(t, 4, stats[RedactField], "refresh_token, password in the response and in the stored request body, client_secret")
	assert.Equal(t, 1, stats[RedactBearer])
	assert.Equal(t, 1, stats["pattern:email"])
	for _, secret := range plantedSecrets {
		assert.NotContains(t, stats.String(), secret)
	}

	// What replay matches on is untouched, and the page still gets data it
	// can parse: the shape of the JSON and the JWT are kept.
	// The document is not a recording from the traffic log (only the
	// proxy's replay recording keeps documents); its URL is the first step.
	assert.Equal(t, []string{"POST /api/session #" + bodySig(`{"user":"alice","password":"PLANTED-password"}`), "GET /api/notes", "GET https://auth.other-team.test/userinfo"}, RecordingKeys(sc))
	assert.Equal(t, "/dashboard?access_token=%5Bredacted%3Aquery%5D&tab=orders", sc.Steps[0].Selector)
	assert.Equal(t, `{"user":"alice","password":"[redacted:field]"}`, sc.Recordings[0].RequestBody)
	session := sc.Blobs[sc.Recordings[0].BodyRef]
	assert.True(t, strings.HasPrefix(session, `{"user":{"name":"alice","email":"[redacted:email]"},"access_token":"`+RedactedJWT+`"`), session)
	assert.Contains(t, session, `"items":[{"id":1,"label":"first"}]`)
	assert.Equal(t, "application/json", sc.Recordings[0].Headers["Content-Type"])
}

// TestRedactIsIdempotent: a second pass over redacted output finds nothing,
// so edit can re-run redaction without double counting.
func TestRedactIsIdempotent(t *testing.T) {
	sc := AssembleScenario("planted", "http://app.test", plantedEntries())
	rules := RedactRules{Patterns: []RedactPattern{emailRule()}}
	require.NotZero(t, Redact(sc, rules).Total())
	before, _ := sc.MarshalJSON()
	assert.Zero(t, Redact(sc, rules).Total())
	after, _ := sc.MarshalJSON()
	assert.Equal(t, string(before), string(after))
}

// TestRedactLeavesCleanBodiesByteForByte: a body with nothing to redact is
// stored exactly as recorded (no reordering, no re-escaping).
func TestRedactLeavesCleanBodiesByteForByte(t *testing.T) {
	body := "{\"b\": 1, \"a\": \"<x>&amp;\",\n \"n\": 1.50}"
	sc := &Scenario{Name: "clean", Steps: []Step{{Kind: StepNavigate, Selector: "/p?x=%2F"}}, Blobs: map[string]string{"blob:0": body},
		Recordings: []Recording{{Match: MatchKey{Method: "GET", Path: "/api"}, Status: 200, BodyRef: "blob:0", Hits: 1}}}
	assert.Zero(t, Redact(sc, RedactRules{}).Total())
	assert.Equal(t, body, sc.Blobs["blob:0"])
	assert.Equal(t, "/p?x=%2F", sc.Steps[0].Selector)
}

// TestRedactJWTPathSegmentKeepsMatching: a token in a URL path is templated
// the same way by Go and by the worker, so the recording still matches.
func TestRedactJWTPathSegmentKeepsMatching(t *testing.T) {
	assert.Equal(t, "/api/invite/:jwt/accept", TemplatePath("/api/invite/"+plantedJWT+"/accept"))
	assert.Equal(t, "/api/orders/:id", TemplatePath("/api/orders/42"))
	assert.Contains(t, workerJS, `return ':jwt'`, "the worker templates JWT segments too")
}

// TestRedactCustomFieldsAndDefaultsOff: project fields are redacted; with the
// defaults off only the project's rules run.
func TestRedactCustomFieldsAndDefaultsOff(t *testing.T) {
	mk := func() *Scenario {
		return &Scenario{Name: "c", Steps: []Step{{Kind: StepNavigate, Selector: "/"}}, Blobs: map[string]string{
			"blob:0": `{"full_name":"Alice Example","token":"PLANTED-tok"}`,
		}, Recordings: []Recording{{Match: MatchKey{Method: "GET", Path: "/me"}, Status: 200, BodyRef: "blob:0", Hits: 1,
			Headers: map[string]string{"Set-Cookie": "sid=PLANTED"}}}}
	}
	sc := mk()
	st := Redact(sc, RedactRules{Fields: []string{"fullName"}})
	assert.Equal(t, `{"full_name":"[redacted:field]","token":"[redacted:field]"}`, sc.Blobs["blob:0"])
	assert.Equal(t, 1, st[RedactCustomField])

	off := mk()
	st = Redact(off, RedactRules{DefaultsOff: true, Fields: []string{"full_name"}})
	assert.Equal(t, `{"full_name":"[redacted:field]","token":"PLANTED-tok"}`, off.Blobs["blob:0"])
	assert.Equal(t, "sid=PLANTED", off.Recordings[0].Headers["Set-Cookie"])
	assert.Equal(t, 1, st.Total())
}

// TestRedactTruncatedJSONBody: a body cut at the capture limit is not valid
// JSON; its secret "key": "value" pairs are still caught.
func TestRedactTruncatedJSONBody(t *testing.T) {
	sc := &Scenario{Name: "t", Steps: []Step{{Kind: StepNavigate, Selector: "/"}}, Blobs: map[string]string{
		"blob:0": `{"rows":[{"api_key": "PLANTED-k1"},{"note":"x"`,
	}, Recordings: []Recording{{Match: MatchKey{Method: "GET", Path: "/rows"}, Status: 200, BodyRef: "blob:0", Hits: 1, Truncated: true}}}
	Redact(sc, RedactRules{})
	assert.NotContains(t, sc.Blobs["blob:0"], "PLANTED")
}

// WordPress hands the page nonces in hidden inputs, inline JSON
// (wpApiSettings), an API-client call, action links and heartbeat bodies;
// the REST API answers with an X-WP-Nonce header. All are redacted, and
// a redacted nonce still matches what the page posts back.
func TestRedactWordPressNonces(t *testing.T) {
	page := `<!DOCTYPE html><html><body>
<form method="post"><input type="hidden" id="_wpnonce" name="_wpnonce" value="5e5d14a8e9" /><input type="hidden" name="_wp_http_referer" value="/wp-admin/admin.php?page=demo" />
<input name="title" value="Keep me"></form>
<a href="post.php?post=5&amp;action=trash&amp;_wpnonce=dd7ec07410">Trash</a>
<script>var wpApiSettings = {"root":"http:\/\/127.0.0.1:8080\/wp-json\/","nonce":"0f3a9c2b1d","versionString":"wp\/v2\/"};
wp.apiFetch.use( wp.apiFetch.createNonceMiddleware( "a1b2c3d4e5" ) );</script>
<p>These are the basic security requirements for a bearer authentication flow.</p></body></html>`
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://127.0.0.1:8080",
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/wp-admin/admin.php"}, Kind: KindDocument, BodyRef: "blob:0", Hits: 1,
				Headers: map[string]string{"Content-Type": "text/html"}},
			{Match: MatchKey{Method: "POST", Path: "/wp-admin/admin.php"}, Kind: KindDocument, BodyRef: "blob:1", Hits: 1,
				RequestBody: "_wpnonce=5e5d14a8e9&_wp_http_referer=%2Fwp-admin%2Fadmin.php%3Fpage%3Ddemo&title=Keep+me"},
			{Match: MatchKey{Method: "POST", Path: "/wp-admin/admin-ajax.php"}, Kind: KindData, BodyRef: "blob:2", Hits: 1,
				RequestBody: "interval=60&_nonce=5f298abb9a&action=heartbeat&screen_id=dashboard&has_focus=true"},
			{Match: MatchKey{Method: "GET", Path: "/wp-json/demo/v1/status"}, Kind: KindData, BodyRef: "blob:3", Hits: 1,
				Headers: map[string]string{"X-WP-Nonce": "77aa11bb22", "Content-Type": "application/json"}},
		},
		Blobs: map[string]string{
			"blob:0": page, "blob:1": "",
			"blob:2": `{"wp-auth-check":true,"rest_nonce":"9c8b7a6f5e","heartbeat_nonce":"1a2b3c4d5e","wp-refresh-post-nonces":{"replace":{"_wpnonce":"6f6f6f6f6f"}},"server_time":1765400000}`,
			"blob:3": `{"ok":true}`,
		}}
	Redact(sc, RedactRules{})
	doc := sc.Blobs["blob:0"]
	for _, v := range []string{"5e5d14a8e9", "dd7ec07410", "0f3a9c2b1d", "a1b2c3d4e5"} {
		assert.NotContains(t, doc, v)
	}
	assert.Contains(t, doc, `name="_wpnonce" value="[redacted:field]"`)
	assert.Contains(t, doc, `value="Keep me"`)
	assert.Contains(t, doc, `"root":"http:\/\/127.0.0.1:8080\/wp-json\/"`, "the REST root is not a secret")
	assert.Contains(t, doc, "basic security requirements for a bearer authentication flow", "prose is not a credential")
	assert.NotContains(t, sc.Recordings[1].RequestBody, "5e5d14a8e9")
	assert.NotContains(t, sc.Recordings[2].RequestBody, "5f298abb9a")
	for _, v := range []string{"9c8b7a6f5e", "1a2b3c4d5e", "6f6f6f6f6f"} {
		assert.NotContains(t, sc.Blobs["blob:2"], v)
	}
	assert.Equal(t, redactedHeader, sc.Recordings[3].Headers["X-WP-Nonce"])

	// The page posts back the redacted nonce it was served, or the live one:
	// both match.
	assert.True(t, requestBodyMatches(&sc.Recordings[1], "_wpnonce=%5Bredacted%3Afield%5D&_wp_http_referer=%2Fwp-admin%2Fadmin.php%3Fpage%3Ddemo&title=Keep+me", nil))
	assert.True(t, requestBodyMatches(&sc.Recordings[1], "_wpnonce=0000aaaa11&_wp_http_referer=%2Fwp-admin%2Fadmin.php%3Fpage%3Ddemo&title=Keep+me", nil))
	assert.False(t, requestBodyMatches(&sc.Recordings[1], "_wpnonce=x&_wp_http_referer=%2Fwp-admin%2Fadmin.php%3Fpage%3Ddemo&title=Changed", nil))
}

func TestRedactCredentialsOnlyWhenShapedOrInAHeader(t *testing.T) {
	r := &redactor{stats: RedactionStats{}}
	for in, want := range map[string]string{
		"Authorization: Basic dXNlcjpwYXNz":                "Authorization: Basic [redacted:token]",
		`{"authorization": "Bearer abcdefghij"}`:           `{"authorization": "Bearer [redacted:token]"}`,
		"curl -H 'Authorization: bearer plainwords'":       "curl -H 'Authorization: bearer [redacted:token]'",
		"use Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ== to log in": "use Basic [redacted:token] to log in",
		"token Bearer eyJ0eXAi.abc123-def":                 "token Bearer [redacted:token]",
		"Basic security requirements apply":                "Basic security requirements apply",
		"basic Requirements":                               "basic Requirements",
		"a bearer authentication flow":                     "a bearer authentication flow",
	} {
		assert.Equal(t, want, r.text(in), in)
	}
}

// A value a field rule redacts is redacted wherever else it appears: a token
// in a JSON field and again in a URL in the same body (plain, escaped
// slashes, query-escaped), a response header, a later request's query and
// a navigation. Replay still matches the later request, whatever value the
// page sends for it; a short value is left elsewhere.
func TestRedactRepeatedValueEverywhere(t *testing.T) {
	const tok = "Zq8/Kw+abcdEF12xy"
	esc := strings.ReplaceAll(tok, "/", `\/`)
	qesc := "Zq8%2FKw%2BabcdEF12xy"
	body := `{"token":"` + esc + `","pin":"1234","download":"http://app.test/files/report?t=` + qesc + `&n=1",` +
		`"raw":"see ` + tok + `","escaped":"http:\/\/app.test\/x?t=` + esc + `","code":"1234"}`
	sc := &Scenario{Name: "repeat", BaseURL: "http://app.test",
		Steps: []Step{{Kind: StepNavigate, Selector: "/files/report?t=" + qesc + "&n=1"}},
		Blobs: map[string]string{"blob:0": body, "blob:1": "ok"},
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/api/session"}, Status: 200, BodyRef: "blob:0", Hits: 1,
				Headers: map[string]string{"Content-Type": "application/json", "Link": "</files/report?t=" + qesc + ">; rel=next"}},
			{Match: MatchKey{Method: "GET", Path: "/files/report", QueryKeys: []string{"t", "n"}, Query: map[string][]string{"t": {tok}, "n": {"1"}}}, Status: 200, BodyRef: "blob:1", Hits: 1},
		}}
	stats := Redact(sc, RedactRules{})
	assert.NotZero(t, stats[RedactRepeat], "%v", stats)
	out, err := sc.MarshalJSON()
	require.NoError(t, err)
	for _, v := range []string{tok, esc, qesc, "Zq8"} {
		assert.NotContains(t, string(out), v, "the redacted value survived as %q", v)
	}
	assert.Contains(t, sc.Blobs["blob:0"], `"code":"1234"`, "a value shorter than minRepeatLen is not chased")
	assert.Empty(t, queryDiff(&sc.Recordings[1], map[string][]string{"t": {"anything-the-page-sends"}, "n": {"1"}}, nil),
		"the later request still matches")
	assert.Zero(t, Redact(sc, RedactRules{}).Total(), "idempotent")
}

// A Next.js page writes an absent nonce as "$undefined" in its flight data,
// once per component. The sentinel is not a secret: neither the nonce field
// that holds it nor its other copies are rewritten, or React's hydration
// fails (#418) on replay. A real nonce in the same scenario is still
// redacted in its field and wherever else it appears.
func TestRedactLeavesFrameworkSentinels(t *testing.T) {
	const realNonce = "k3Vq9TzX0pLm"
	var flight, rsc strings.Builder
	for i := 0; i < 60; i++ {
		flight.WriteString(`self.__next_f.push([1,"` + itoa(i) + `:[\"$\",\"link\",\"` + itoa(i) +
			`\",{\"crossOrigin\":\"$undefined\",\"nonce\":\"$undefined\"}]\n"]);`)
		rsc.WriteString(itoa(i) + `:["$","script",null,{"src":"/c` + itoa(i) + `.js","nonce":"$undefined","async":"$undefined"}]` + "\n")
	}
	page := `<!DOCTYPE html><html><body data-n="` + realNonce + `" data-mode="guest-visitor-mode"><script>` + flight.String() + `</script></body></html>`
	sc := &Scenario{Name: "sentinel", BaseURL: "http://app.test",
		Blobs: map[string]string{
			"blob:0": page,
			"blob:1": rsc.String(),
			"blob:2": `{"nonce":"` + realNonce + `","user":null,"auth":"guest-visitor-mode"}`,
		},
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/"}, Status: 200, BodyRef: "blob:0", Hits: 1,
				Headers: map[string]string{"Content-Type": "text/html"}},
			{Match: MatchKey{Method: "GET", Path: "/", QueryKeys: []string{"_rsc"}, Query: map[string][]string{"_rsc": {"1x2y3"}}}, Status: 200, BodyRef: "blob:1", Hits: 1,
				Headers: map[string]string{"Content-Type": "text/x-component"}},
			{Match: MatchKey{Method: "GET", Path: "/api/session"}, Status: 200, BodyRef: "blob:2", Hits: 1,
				Headers: map[string]string{"Content-Type": "application/json"}},
		}}
	wantFlight, wantRSC := strings.Count(page, `$undefined`), strings.Count(rsc.String(), `$undefined`)
	Redact(sc, RedactRules{})
	assert.Equal(t, wantFlight, strings.Count(sc.Blobs["blob:0"], `$undefined`), "the page's flight data keeps every sentinel")
	assert.Equal(t, wantRSC, strings.Count(sc.Blobs["blob:1"], `$undefined`), "the RSC payload keeps every sentinel")
	assert.Contains(t, sc.Blobs["blob:1"], `"nonce":"$undefined"`, "a sentinel in a nonce field is not a secret")
	out, err := sc.MarshalJSON()
	require.NoError(t, err)
	assert.NotContains(t, string(out), realNonce, "the real nonce is redacted everywhere")
	assert.Contains(t, sc.Blobs["blob:0"], `data-n="[redacted:field]"`, "the real nonce's other copy is redacted")
	assert.NotContains(t, sc.Blobs["blob:2"], "guest-visitor-mode", "the field rule still redacts a word-shaped value")
	assert.Contains(t, sc.Blobs["blob:0"], `data-mode="guest-visitor-mode"`, "a word-shaped value is not chased elsewhere")
}

// Which redacted values are chased elsewhere (plausibleSecret).
func TestPlausibleSecret(t *testing.T) {
	for v, want := range map[string]bool{
		"k3Vq9TzX0pLm":         true,  // letters and digits
		"a1b2c3d4":             true,  // hex, 8
		"PLANTED-password":     true,  // 16, upper and lower
		"Zq8/Kw+abcdEF12xy":    true,  // base64
		"$undefined":           false, // RSC sentinel
		"$L5abcdef12":          false, // RSC reference
		"undefined":            false,
		"anonymous":            false, // a plain word
		"application/json":     false, // 16, one letter case
		"short1":               false, // under 8
		"has spaces 12345":     false, // not the token alphabet
		"abcdefghijklmnopqrst": false, // one class
	} {
		assert.Equal(t, want, plausibleSecret(v), v)
	}
}

// A short value that is in clear more than maxShortRepeats times elsewhere is
// structure, not a credential: only its field occurrence is redacted. A long
// one is chased however often it appears.
func TestRedactRepeatedShortValueTooFrequent(t *testing.T) {
	const short, long = "v2a9c7e1", "Long9TokenValue7XyZ"
	body := `{"token":"` + short + `","secret":"` + long + `"}`
	var page strings.Builder
	for i := 0; i <= maxShortRepeats; i++ {
		page.WriteString(`<i class="` + short + `" data-k="` + long + `"></i>`)
	}
	sc := &Scenario{Name: "freq", BaseURL: "http://app.test",
		Blobs: map[string]string{"blob:0": body, "blob:1": page.String()},
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/api/x"}, Status: 200, BodyRef: "blob:0", Hits: 1},
			{Match: MatchKey{Method: "GET", Path: "/"}, Status: 200, BodyRef: "blob:1", Hits: 1},
		}}
	Redact(sc, RedactRules{})
	assert.NotContains(t, sc.Blobs["blob:0"], short, "the field occurrence is redacted")
	assert.Equal(t, maxShortRepeats+1, strings.Count(sc.Blobs["blob:1"], short), "a structural short value is left")
	assert.NotContains(t, sc.Blobs["blob:1"], long, "a long value is chased everywhere")
}

// A long random token in a URL query parameter with an innocuous name is
// redacted wherever it appears: a link in an HTML body (&amp; too), a URL in
// a JSON string, a recorded query value and a navigation. Replay still
// matches the request. Long values that are not tokens (a redirect URL, a
// slug, a path) and the asset-version parameters stay.
func TestRedactLongURLTokens(t *testing.T) {
	tok := strings.Repeat("Xk9Qz2Lm7Rv4Tb8N_w-3", 8)[:150]
	const md5 = "5d41402abc4b9a76b9719d117c099d5a"
	html := `<a href="/link?device=` + tok + `&amp;n=1">open</a>` +
		`<a href="/wp-login.php?redirect_to=https%3A%2F%2Fapp.test%2Fwp-admin%2Fpost.php%3Fpost%3D123456789">in</a>` +
		`<a href="/read?article=an-article-title-from-2024-part-1-of-2">read</a>` +
		`<a href="/go?to=/a/very/long/path/segment/with/many/parts/123">go</a>` +
		`<script src="/app.js?ver=` + md5 + `"></script>`
	body := `{"session":"s3ss10nValue99","next":"https:\/\/app.test\/link?device=` + tok + `&n=1"}`
	sc := &Scenario{Name: "urltok", BaseURL: "http://app.test",
		Steps: []Step{{Kind: StepNavigate, Selector: "/link?device=" + tok + "&n=1"}},
		Blobs: map[string]string{"blob:0": html, "blob:1": body},
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/"}, Status: 200, BodyRef: "blob:0", Hits: 1, Headers: map[string]string{"Content-Type": "text/html"}},
			{Match: MatchKey{Method: "GET", Path: "/api/me"}, Status: 200, BodyRef: "blob:1", Hits: 1, Headers: map[string]string{"Content-Type": "application/json"}},
			{Match: MatchKey{Method: "GET", Path: "/link", QueryKeys: []string{"device", "n"}, Query: map[string][]string{"device": {tok}, "n": {"1"}}}, Status: 200, BodyRef: "blob:1", Hits: 1},
		}}
	stats := Redact(sc, RedactRules{})
	out, err := sc.MarshalJSON()
	require.NoError(t, err)
	assert.NotContains(t, string(out), tok[:40], "the token is nowhere in clear")
	assert.NotZero(t, stats[RedactURLToken], "%v", stats)
	assert.Contains(t, sc.Blobs["blob:0"], "redirect_to=https%3A%2F%2Fapp.test", "a redirect URL is not a token")
	assert.Contains(t, sc.Blobs["blob:0"], "article=an-article-title-from-2024-part-1-of-2", "a slug is not a token")
	assert.Contains(t, sc.Blobs["blob:0"], "to=/a/very/long/path", "a path is not a token")
	assert.Contains(t, sc.Blobs["blob:0"], "ver="+md5, "an asset version is kept")
	assert.Contains(t, sc.Blobs["blob:0"], "&amp;n=1", "the rest of the link is kept")
	assert.Empty(t, queryDiff(&sc.Recordings[2], map[string][]string{"device": {"another-live-token"}, "n": {"1"}}, nil), "replay still matches")
	assert.Zero(t, Redact(sc, RedactRules{}).Total(), "idempotent")

	kept := &Scenario{Name: "keep", BaseURL: "http://app.test", Blobs: map[string]string{"blob:0": html},
		Recordings: []Recording{{Match: MatchKey{Method: "GET", Path: "/"}, Status: 200, BodyRef: "blob:0", Hits: 1}}}
	Redact(kept, RedactRules{KeepQuery: []string{"Device"}})
	assert.Contains(t, kept.Blobs["blob:0"], tok, "keep-query leaves a named parameter")
}

func TestURLTokenValue(t *testing.T) {
	for v, want := range map[string]bool{
		strings.Repeat("aZ3_", 10):                     true,  // base64url
		"5d41402abc4b9a76b9719d117c099d5a":             true,  // hex, not a UUID's layout
		"Zq8%2FKw%2BabcdEF12xyQ9pLm3Rt7Vb2Nc5Hd8Jk1Wz": true,  // query-escaped base64
		"an-article-title-from-2024-part-1-of-2":       false, // slug
		"https%3A%2F%2Fapp.test%2Fwp-admin%2Fpost.php": false, // URL
		"/a/very/long/path/segment/with/many/parts/1":  false, // path
		"abcdefghijklmnopqrstuvwxyzabcdefghij":         false, // no digit
		"Xk9Qz2Lm7Rv4Tb8N":                             false, // short
	} {
		assert.Equal(t, want, urlTokenValue(v), v)
	}
}

// Generated ids are not tokens: a UUID in any spelling, a ULID, a cuid or
// cuid2 and a plain number are left by the long-token rule. 32 hex digits
// count as a UUID only in an RFC 9562 layout.
func TestStructuredID(t *testing.T) {
	for v, want := range map[string]bool{
		"8f14e45f-ceea-467a-9575-1b2c3d4e5f60":       true,  // v4
		"018f6b2e-4c1a-7d3e-8b9a-0c1d2e3f4a5b":       true,  // v7
		"8F14E45F-CEEA-167A-C575-1B2C3D4E5F60":       true,  // upper case, v1, another variant
		"{8f14e45f-ceea-467a-9575-1b2c3d4e5f60}":     true,  // braces
		"%7B8f14e45f-ceea-467a-9575-1b2c3d4e5f60%7D": true,  // braces, query-escaped
		"8f14e45fceea467a95751b2c3d4e5f60":           true,  // no hyphens
		"01HZX3K8Q9V7RYT2M4N6P8B0CD":                 true,  // ULID
		"cl9ebqhxk00003b600tymydho":                  true,  // cuid
		"tz4a98xxat96iws9zmbrgj3a":                   true,  // cuid2
		"12345678901234567890123456789012345":        true,  // number
		"5d41402abc4b9a76b9719d117c099d5a":           false, // hex, version nibble 9
		"8f14e45fceea467a15751b2c3d4e5f60":           false, // hex, variant 0xxx
		"8f14e45f-ceea-467a-9575-1b2c3d4e5f6":        false, // one digit short
		strings.Repeat("aZ3_", 10):                   false,
		"Xk9Qz2Lm7Rv4Tb8NXk9Qz2Lm7Rv4Tb8NXk9Q":       false,
	} {
		assert.Equal(t, want, structuredID(v), v)
	}
}

// An id in a link (?item=<uuid>) that is also in the page's route data stays
// in clear everywhere, so a page that routes by it still does; a long random
// token under an innocuous name beside it is still redacted, counted as
// url_token under a placeholder of that name, and chased elsewhere.
func TestRedactLeavesStructuredIDsInURLs(t *testing.T) {
	const id = "8f14e45f-ceea-467a-9575-1b2c3d4e5f60"
	const compact = "018f6b2e4c1a7d3e8b9a0c1d2e3f4a5b"
	tok := strings.Repeat("Xk9Qz2Lm7Rv4Tb8N_w-3", 8)[:150]
	page := `<a id="open" href="/items?item=` + id + `&amp;ref=` + compact + `">open</a>` +
		`<a href="/pair?device=` + tok + `">pair</a>` +
		`<script>self.__route = {"href":"/items/` + id + `","params":{"item":"` + id + `"},"pair":"` + tok + `"};</script>`
	sc := &Scenario{Name: "ids", BaseURL: "http://app.test",
		Steps: []Step{{Kind: StepNavigate, Selector: "/items?item=" + id + "&ref=" + compact}},
		Blobs: map[string]string{"blob:0": page, "blob:1": `{"item":"` + id + `"}`},
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/"}, Status: 200, BodyRef: "blob:0", Hits: 1, Headers: map[string]string{"Content-Type": "text/html"}},
			{Match: MatchKey{Method: "GET", Path: "/api/items", QueryKeys: []string{"item"}, Query: map[string][]string{"item": {id}}}, Status: 200, BodyRef: "blob:1", Hits: 1},
		}}
	stats := Redact(sc, RedactRules{})
	assert.Equal(t, 3, strings.Count(sc.Blobs["blob:0"], id), "the id is in clear in the link and the route data")
	assert.Contains(t, sc.Blobs["blob:0"], "ref="+compact)
	assert.Equal(t, "/items?item="+id+"&ref="+compact, sc.Steps[0].Selector, "the navigation keeps the id")
	assert.Equal(t, []string{id}, sc.Recordings[1].Match.Query["item"], "the recorded query keeps the id")
	assert.NotContains(t, sc.Blobs["blob:0"], tok[:40], "the token is redacted, the link and its copy in the data")
	assert.Contains(t, sc.Blobs["blob:0"], "device="+url.QueryEscape(redactedURLToken))
	assert.Contains(t, sc.Blobs["blob:0"], `"pair":"`+redactedURLToken+`"`, "the token's copy is chased")
	assert.Equal(t, 1, stats[RedactURLToken], "%v", stats)
	assert.Zero(t, stats[RedactQuery], "%v", stats)
}
