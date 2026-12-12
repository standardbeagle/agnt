package replaytest

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func envOf(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestStaticRedirectCredentials(t *testing.T) {
	seen := make(chan http.Header, 1)
	dest := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen <- r.Header }))
	defer dest.Close()
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "original", r.Header.Get("X-Api-Key"))
		http.Redirect(w, r, dest.URL, 302)
	}))
	defer src.Close()
	rs := replayServer{auth: &Auth{origins: map[string]bool{src.URL: true}, headers: map[string]string{"X-Api-Key": "original", "Cookie": "a=b"}}}
	rs.serveStatic(context.Background(), &fetch.EventRequestPaused{Request: &network.Request{Method: "GET", URL: src.URL}}, src.URL)
	require.Len(t, seen, 1)
	h := <-seen
	assert.Empty(t, h.Get("X-Api-Key"))
	assert.Empty(t, h.Get("Cookie"))
}

func TestCrashEscapedCredentials(t *testing.T) {
	a := &Auth{}
	a.secret("token+value")
	crashes := []Crash{{Route: "/route?q=token%2Bvalue", Selector: "#token+value"}}
	a.redactCrashes(crashes)
	assert.Equal(t, "/route?q=[redacted:auth]", crashes[0].Route)
	assert.Equal(t, "#[redacted:auth]", crashes[0].Selector)
}

func TestResolveAuth_HeadersCookiesAndEnv(t *testing.T) {
	a, err := ResolveAuth(AuthInput{
		HeaderEnv:     map[string]string{"authorization": "WIDGETS_TOKEN"},
		Headers:       map[string]string{"X-Tenant": "acme-tenant"},
		HeaderOrigins: []string{"http://api.widgets.test:8081"},
		Cookies:       []CookieInput{{Name: "sid", ValueEnv: "WIDGETS_SID"}, {Name: "theme", Value: "dk", Domain: ".widgets.test"}},
	}, "http://127.0.0.1:3000/app", "", envOf(map[string]string{"WIDGETS_TOKEN": "Bearer tok-123456", "WIDGETS_SID": "sid-abcdef"}))
	require.NoError(t, err)
	assert.Equal(t, map[string]string{"Authorization": "Bearer tok-123456", "X-Tenant": "acme-tenant"}, a.headers)
	assert.True(t, a.origins["http://127.0.0.1:3000"] && a.origins["http://api.widgets.test:8081"])
	assert.Len(t, a.origins, 2, "headers go to the app's origin and the named ones only")
	require.Len(t, a.cookies, 2)
	assert.Equal(t, "http://127.0.0.1:3000/", a.cookies[0].URL, "a cookie without a domain is the app's")
	assert.Equal(t, ".widgets.test", a.cookies[1].Domain)

	// Every value is redacted from text, a Bearer token with or without
	// its scheme.
	out := a.Redact("401 for Bearer tok-123456; token tok-123456; sid-abcdef; tenant acme-tenant; dk mode")
	assert.NotContains(t, out, "tok-123456")
	assert.NotContains(t, out, "sid-abcdef")
	assert.NotContains(t, out, "acme-tenant")
	assert.Contains(t, out, "dk mode", "a value shorter than 4 characters is left alone")

	// The page's own header of the same name is replaced.
	merged := a.mergeHeaders(network.Headers{"Accept": "application/json", "authorization": "Bearer stale"})
	var names []string
	for _, h := range merged {
		names = append(names, h.Name+"="+h.Value)
	}
	assert.Equal(t, []string{"Accept=application/json", "Authorization=Bearer tok-123456", "X-Tenant=acme-tenant"}, names)
}

func TestResolveAuth_ErrorsNameTheInputNotTheValue(t *testing.T) {
	_, err := ResolveAuth(AuthInput{HeaderEnv: map[string]string{"Authorization": "MISSING_TOKEN"}}, "http://h", "", envOf(nil))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "MISSING_TOKEN is not set")

	_, err = ResolveAuth(AuthInput{Headers: map[string]string{"Bad Name": "secret-value"}}, "http://h", "", envOf(nil))
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "secret-value")

	_, err = ResolveAuth(AuthInput{HeaderOrigins: []string{"not an origin"}, Headers: map[string]string{"A": "bbbb"}}, "http://h", "", envOf(nil))
	assert.Error(t, err)

	a, err := ResolveAuth(AuthInput{}, "http://h", "", envOf(nil))
	assert.NoError(t, err)
	assert.Nil(t, a, "no credentials asked for")
	assert.Equal(t, "x", a.Redact("x"), "a nil Auth redacts nothing")

	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "state.json"), []byte(`{"cookies":[{"name":"sid","value":"leaky-secret"`), 0o600))
	_, err = ResolveAuth(AuthInput{StorageState: "state.json"}, "http://h", dir, envOf(nil))
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "leaky-secret")
}

func TestResolveAuth_PlaywrightStorageState(t *testing.T) {
	dir := t.TempDir()
	state := `{"cookies":[{"name":"sid","value":"cookie-secret","domain":"127.0.0.1","path":"/","expires":-1,"httpOnly":true,"secure":false,"sameSite":"Lax"},
	{"name":"pref","value":"long-lived","domain":"127.0.0.1","path":"/","expires":1893456000.5,"httpOnly":false,"secure":false,"sameSite":"Strict"}],
	"origins":[{"origin":"http://127.0.0.1:3000","localStorage":[{"name":"auth_token","value":"ls-secret-token"}]}]}`
	require.NoError(t, os.WriteFile(filepath.Join(dir, "state.json"), []byte(state), 0o600))
	a, err := ResolveAuth(AuthInput{StorageState: "state.json"}, "http://127.0.0.1:3000", dir, envOf(nil))
	require.NoError(t, err)
	require.Len(t, a.cookies, 2)
	assert.True(t, a.cookies[0].HTTPOnly)
	assert.Equal(t, network.CookieSameSiteLax, a.cookies[0].SameSite)
	assert.Nil(t, a.cookies[0].Expires, "expires -1 is a session cookie")
	require.NotNil(t, a.cookies[1].Expires)
	assert.Equal(t, int64(1893456000), a.cookies[1].Expires.Time().Unix())
	assert.Equal(t, [][2]string{{"auth_token", "ls-secret-token"}}, a.localStorage["http://127.0.0.1:3000"])
	out := a.Redact("cookie-secret ls-secret-token")
	assert.False(t, strings.Contains(out, "secret"), out)
	assert.False(t, a.HasHeaders())
}

func TestEscapeFetchPattern(t *testing.T) {
	assert.Equal(t, `http://h:1`, escapeFetchPattern("http://h:1"))
	assert.Equal(t, `a\*b\?c\\d`, escapeFetchPattern(`a*b?c\d`))
}

// A flow that logs in through its own steps: the password the page never
// recorded comes from fields / field_env, is typed into that input step, and
// is redacted from text. A selector no input step has is an error.
func TestResolveAuth_FieldsForInputSteps(t *testing.T) {
	a, err := ResolveAuth(AuthInput{
		FieldEnv: map[string]string{"#user_pass": "WP_PASS"},
		Fields:   map[string]string{"#user_login": "editor-one"},
	}, "http://127.0.0.1:8080", "", envOf(map[string]string{"WP_PASS": "s3cret-pass"}))
	require.NoError(t, err)
	v, ok := a.fieldValue("#user_pass")
	assert.True(t, ok)
	assert.Equal(t, "s3cret-pass", v)
	_, ok = a.fieldValue("#other")
	assert.False(t, ok)
	assert.Equal(t, "login with [redacted:auth] failed", a.Redact("login with s3cret-pass failed"))

	sc := &Scenario{Name: "login", Steps: []Step{
		{Kind: StepNavigate, Selector: "/wp-login.php"},
		{Kind: StepInput, Selector: "#user_login", Value: "editor-one"},
		{Kind: StepInput, Selector: "#user_pass"},
		{Kind: StepClick, Selector: "#wp-submit"},
	}}
	assert.NoError(t, a.checkFields(sc))
	sc.Steps[2].Selector = "#pass"
	err = a.checkFields(sc)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "#user_pass")
	assert.Contains(t, err.Error(), "#pass")
	assert.NotContains(t, err.Error(), "s3cret-pass")

	_, err = ResolveAuth(AuthInput{FieldEnv: map[string]string{"#user_pass": "UNSET"}}, "http://h", "", envOf(nil))
	assert.ErrorContains(t, err, "UNSET is not set")
	var none *Auth
	assert.NoError(t, none.checkFields(sc))
}
