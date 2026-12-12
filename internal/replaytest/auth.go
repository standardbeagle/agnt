package replaytest

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	cdpproto "github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/page"
)

// Credentials for a run: request headers, cookies, and a Playwright-style
// storage state (cookies and localStorage), applied before the first
// navigation. They come from the tool call or from environment variables it
// names, live only for the run, and are never written to a scenario, a
// report or a comparison: every value is redacted from the run's failures,
// notes and JS errors.
//
//   - Headers are added to requests to the app's origin (the scenario's
//     base_url) and to the origins header_origins names, never to any other
//     origin. They matter in the live lane, where requests reach the
//     network; the replay lane answers the page's requests itself.
//   - Cookies and localStorage are set in the browser in both lanes: an app
//     that reads its token from localStorage or document.cookie at start
//     needs them even when replay answers every request.
//   - Fields are values typed into a scenario's input steps, by the step's
//     selector, in both lanes. A password is never recorded (the page
//     script does not send it), so a flow that logs in by its own steps
//     replays with an empty password: the replay lane still matches the
//     login request (its redacted password field matches any value), but
//     the live lane posts the empty password to the real server, which
//     refuses it. fields / field_env supply it. A selector no input step
//     has is an error, not ignored.

// AuthInput is the tool's authentication input. Secret values are given
// literally (headers, a cookie's value) or by the name of an environment
// variable of the MCP server's that holds them (header_env, a cookie's
// value_env).
type AuthInput struct {
	Headers       map[string]string `json:"headers,omitempty"`
	HeaderEnv     map[string]string `json:"header_env,omitempty"`
	HeaderOrigins []string          `json:"header_origins,omitempty"`
	Cookies       []CookieInput     `json:"cookies,omitempty"`
	StorageState  string            `json:"storage_state,omitempty"`
	Fields        map[string]string `json:"fields,omitempty"`
	FieldEnv      map[string]string `json:"field_env,omitempty"`
}

// CookieInput is one cookie to set before the first navigation. Domain
// defaults to the app's host and Path to "/".
type CookieInput struct {
	Name     string `json:"name"`
	Value    string `json:"value,omitempty"`
	ValueEnv string `json:"value_env,omitempty"`
	Domain   string `json:"domain,omitempty"`
	Path     string `json:"path,omitempty"`
	Secure   bool   `json:"secure,omitempty"`
	HTTPOnly bool   `json:"http_only,omitempty"`
}

// Empty reports whether in asks for no credentials.
func (in AuthInput) Empty() bool {
	return len(in.Headers) == 0 && len(in.HeaderEnv) == 0 && len(in.Cookies) == 0 && in.StorageState == "" &&
		len(in.Fields) == 0 && len(in.FieldEnv) == 0
}

// Auth is resolved credentials, ready to apply to a browser.
type Auth struct {
	headers      map[string]string
	origins      map[string]bool
	cookies      []*network.CookieParam
	localStorage map[string][][2]string // origin -> name/value pairs, in order
	fields       map[string]string      // input step selector -> value
	secrets      []string
}

// storageState is Playwright's storageState file.
type storageState struct {
	Cookies []struct {
		Name     string  `json:"name"`
		Value    string  `json:"value"`
		Domain   string  `json:"domain"`
		Path     string  `json:"path"`
		Expires  float64 `json:"expires"`
		HTTPOnly bool    `json:"httpOnly"`
		Secure   bool    `json:"secure"`
		SameSite string  `json:"sameSite"`
	} `json:"cookies"`
	Origins []struct {
		Origin       string `json:"origin"`
		LocalStorage []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"localStorage"`
	} `json:"origins"`
}

// ResolveAuth turns in into credentials for an app at baseURL. A relative
// storage_state path is read from dir. getenv reads an environment variable
// (os.Getenv in production). An error names the input at fault, never a
// value. A nil Auth with no error means none was asked for.
func ResolveAuth(in AuthInput, baseURL, dir string, getenv func(string) string) (*Auth, error) {
	if in.Empty() {
		return nil, nil
	}
	base, err := url.Parse(baseURL)
	if err != nil || base.Host == "" {
		return nil, fmt.Errorf("auth: the scenario's base_url %q is not an absolute URL", baseURL)
	}
	a := &Auth{headers: map[string]string{}, origins: map[string]bool{originOf(baseURL): true}, localStorage: map[string][][2]string{}, fields: map[string]string{}}
	for _, o := range in.HeaderOrigins {
		if oo := originOf(o); oo != "" {
			a.origins[oo] = true
		} else {
			return nil, fmt.Errorf("auth: header_origins entry %q is not an origin (scheme://host[:port])", o)
		}
	}
	addHeader := func(name, value, from string) error {
		if name == "" || strings.ContainsAny(name, " :\r\n") {
			return fmt.Errorf("auth: %s has an invalid header name %q", from, name)
		}
		if value == "" || strings.ContainsAny(value, "\r\n") {
			return fmt.Errorf("auth: %s %s has an empty or multi-line value", from, name)
		}
		a.headers[http.CanonicalHeaderKey(name)] = value
		a.secret(value)
		return nil
	}
	for name, v := range in.Headers {
		if err := addHeader(name, v, "headers"); err != nil {
			return nil, err
		}
	}
	for name, env := range in.HeaderEnv {
		v := getenv(env)
		if v == "" {
			return nil, fmt.Errorf("auth: header_env %s: environment variable %s is not set in the MCP server's environment", name, env)
		}
		if err := addHeader(name, v, "header_env"); err != nil {
			return nil, err
		}
	}
	for sel, v := range in.Fields {
		if sel == "" || v == "" {
			return nil, fmt.Errorf("auth: fields needs an input step's selector and a value")
		}
		a.fields[sel] = v
		a.secret(v)
	}
	for sel, env := range in.FieldEnv {
		v := getenv(env)
		if v == "" {
			return nil, fmt.Errorf("auth: field_env %s: environment variable %s is not set in the MCP server's environment", sel, env)
		}
		if sel == "" {
			return nil, fmt.Errorf("auth: field_env needs an input step's selector")
		}
		a.fields[sel] = v
		a.secret(v)
	}
	for _, c := range in.Cookies {
		v := c.Value
		if c.ValueEnv != "" {
			if v = getenv(c.ValueEnv); v == "" {
				return nil, fmt.Errorf("auth: cookie %s: environment variable %s is not set in the MCP server's environment", c.Name, c.ValueEnv)
			}
		}
		if c.Name == "" || v == "" {
			return nil, fmt.Errorf("auth: a cookie needs a name and a value or value_env")
		}
		p := &network.CookieParam{Name: c.Name, Value: v, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly}
		if p.Domain == "" {
			p.URL = base.Scheme + "://" + base.Host + "/"
		}
		if p.Path == "" {
			p.Path = "/"
		}
		a.cookies = append(a.cookies, p)
		a.secret(v)
	}
	if in.StorageState != "" {
		path := in.StorageState
		if !filepath.IsAbs(path) && dir != "" {
			path = filepath.Join(dir, path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("auth: storage_state: %w", err)
		}
		var st storageState
		if err := json.Unmarshal(data, &st); err != nil {
			return nil, fmt.Errorf("auth: storage_state %s is not a Playwright storage state (cookies, origins): %v", in.StorageState, errNoValues(err))
		}
		for _, c := range st.Cookies {
			if c.Name == "" {
				continue
			}
			p := &network.CookieParam{Name: c.Name, Value: c.Value, Domain: c.Domain, Path: c.Path, Secure: c.Secure, HTTPOnly: c.HTTPOnly}
			if p.Path == "" {
				p.Path = "/"
			}
			if p.Domain == "" {
				p.URL = base.Scheme + "://" + base.Host + "/"
			}
			switch strings.ToLower(c.SameSite) {
			case "lax":
				p.SameSite = network.CookieSameSiteLax
			case "strict":
				p.SameSite = network.CookieSameSiteStrict
			case "none":
				p.SameSite = network.CookieSameSiteNone
			}
			if c.Expires > 0 {
				exp := cdpproto.TimeSinceEpoch(secondsToTime(c.Expires))
				p.Expires = &exp
			}
			a.cookies = append(a.cookies, p)
			a.secret(c.Value)
		}
		for _, o := range st.Origins {
			origin := originOf(o.Origin)
			if origin == "" {
				continue
			}
			for _, kv := range o.LocalStorage {
				a.localStorage[origin] = append(a.localStorage[origin], [2]string{kv.Name, kv.Value})
				a.secret(kv.Value)
			}
		}
	}
	return a, nil
}

// errNoValues keeps a JSON error's position and kind but not any text it
// quotes from the file.
func errNoValues(err error) string {
	if se, ok := err.(*json.SyntaxError); ok {
		return fmt.Sprintf("invalid JSON at byte %d", se.Offset)
	}
	return "unexpected JSON shape"
}

// minSecretLen: shorter values ("1", "on") are not redacted from text, where
// they would erase ordinary words and digits.
const minSecretLen = 4

func (a *Auth) secret(v string) {
	if len(v) >= minSecretLen {
		a.secrets = append(a.secrets, v, url.QueryEscape(v))
		// A Bearer header's token appears without its scheme too.
		if f := strings.Fields(v); len(f) == 2 && len(f[1]) >= minSecretLen {
			a.secrets = append(a.secrets, f[1], url.QueryEscape(f[1]))
		}
	}
	sort.Slice(a.secrets, func(i, j int) bool { return len(a.secrets[i]) > len(a.secrets[j]) })
}

// Redact replaces every credential value in s with [redacted:auth].
func (a *Auth) Redact(s string) string {
	if a == nil {
		return s
	}
	for _, v := range a.secrets {
		s = strings.ReplaceAll(s, v, "[redacted:auth]")
	}
	return s
}

func (a *Auth) redactCrashes(crashes []Crash) {
	for i := range crashes {
		c := &crashes[i]
		c.Route, c.Selector, c.Error = a.Redact(c.Route), a.Redact(c.Selector), a.Redact(c.Error)
	}
}

// RedactAll redacts each string of xs in place and returns it.
func (a *Auth) RedactAll(xs []string) []string {
	if a == nil {
		return xs
	}
	for i := range xs {
		xs[i] = a.Redact(xs[i])
	}
	return xs
}

// fieldValue is the value to type into the input step with selector sel,
// when the call supplied one.
func (a *Auth) fieldValue(sel string) (string, bool) {
	if a == nil {
		return "", false
	}
	v, ok := a.fields[sel]
	return v, ok
}

// checkFields returns an error naming each fields selector no input step of
// sc has: a value the run would never type is a mistake, not a no-op.
func (a *Auth) checkFields(sc *Scenario) error {
	if a == nil || len(a.fields) == 0 {
		return nil
	}
	inputs := map[string]bool{}
	var have []string
	for _, st := range sc.Steps {
		if st.Kind == StepInput && !inputs[st.Selector] {
			inputs[st.Selector] = true
			have = append(have, st.Selector)
		}
	}
	var missing []string
	for sel := range a.fields {
		if !inputs[sel] {
			missing = append(missing, sel)
		}
	}
	if len(missing) == 0 {
		return nil
	}
	sort.Strings(missing)
	return fmt.Errorf("auth: fields names %s, which no input step of scenario %s has (its input steps: %s)",
		strings.Join(missing, ", "), sc.Name, joinFew(have, 10))
}

// HasHeaders reports whether there are headers to add.
func (a *Auth) HasHeaders() bool { return a != nil && len(a.headers) > 0 }

// apply sets the cookies and installs the localStorage writer in the
// session's page, before its first navigation.
func (a *Auth) apply(ctx context.Context) error {
	if a == nil {
		return nil
	}
	if len(a.cookies) > 0 {
		if err := network.SetCookies(a.cookies).Do(ctx); err != nil {
			return fmt.Errorf("set cookies: %w", err)
		}
	}
	if len(a.localStorage) > 0 {
		data, _ := json.Marshal(a.localStorage)
		// Written once per origin per tab (a sessionStorage mark), before
		// any app script, so an app that clears a value (sign out) keeps it
		// cleared on its next page.
		js := `(function(){try{var s=` + string(data) + `[location.origin];if(!s||sessionStorage.getItem('__agnt_storage_state'))return;` +
			`for(var i=0;i<s.length;i++){localStorage.setItem(s[i][0],s[i][1]);}sessionStorage.setItem('__agnt_storage_state','1');}catch(e){}})();`
		if _, err := page.AddScriptToEvaluateOnNewDocument(js).Do(ctx); err != nil {
			return fmt.Errorf("install storage state: %w", err)
		}
	}
	return nil
}

// headerPatterns are the Fetch patterns that pause requests to the header
// origins, so continueWithHeaders can add the headers. Only the live lane
// uses them (enableLiveFetch): the replay lane answers from the recording,
// and adds the headers itself to a static asset it fetches live from one of
// those origins (replayServer.handle). None without headers.
func (a *Auth) headerPatterns() []*fetch.RequestPattern {
	if !a.HasHeaders() {
		return nil
	}
	var patterns []*fetch.RequestPattern
	origins := make([]string, 0, len(a.origins))
	for o := range a.origins {
		origins = append(origins, o)
	}
	sort.Strings(origins)
	for _, o := range origins {
		patterns = append(patterns, &fetch.RequestPattern{URLPattern: escapeFetchPattern(o) + "/*", RequestStage: fetch.RequestStageRequest})
	}
	return patterns
}

// escapeFetchPattern escapes Fetch's pattern wildcards ("*", "?", "\").
func escapeFetchPattern(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `*`, `\*`, `?`, `\?`)
	return r.Replace(s)
}

// continueWithHeaders continues a paused request, with the headers added
// when it goes to one of their origins.
func (a *Auth) continueWithHeaders(ctx context.Context, ev *fetch.EventRequestPaused) {
	if ev.Request == nil || !a.HasHeaders() || !a.origins[originOf(ev.Request.URL)] {
		_ = fetch.ContinueRequest(ev.RequestID).Do(ctx)
		return
	}
	_ = fetch.ContinueRequest(ev.RequestID).WithHeaders(a.mergeHeaders(ev.Request.Headers)).Do(ctx)
}

// namesOrigin reports whether rawURL's origin is one the credentials are for
// (the app's origin and header_origins).
func (a *Auth) namesOrigin(rawURL string) bool {
	return a != nil && a.origins[originOf(rawURL)]
}

// staticRequestHeaders are the credentials for a static asset replay fetches
// itself (from base_url) at rawURL: the headers and the cookies that apply to
// its host and path, only when its origin is one the credentials are for.
// Nil otherwise: an origin the caller did not name never gets them.
func (a *Auth) staticRequestHeaders(rawURL string) http.Header {
	if !a.namesOrigin(rawURL) {
		return nil
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil
	}
	h := http.Header{}
	for k, v := range a.headers {
		h.Set(k, v)
	}
	host := strings.ToLower(u.Hostname())
	var pairs []string
	for _, c := range a.cookies {
		dom := strings.ToLower(strings.TrimPrefix(c.Domain, "."))
		if dom == "" && c.URL != "" {
			if cu, err := url.Parse(c.URL); err == nil {
				dom = strings.ToLower(cu.Hostname())
			}
		}
		if dom == "" || (host != dom && !strings.HasSuffix(host, "."+dom)) {
			continue
		}
		if c.Path != "" && !strings.HasPrefix(u.Path, c.Path) {
			continue
		}
		if c.Secure && u.Scheme != "https" {
			continue
		}
		pairs = append(pairs, c.Name+"="+c.Value)
	}
	if len(pairs) > 0 {
		h.Set("Cookie", strings.Join(pairs, "; "))
	}
	if len(h) == 0 {
		return nil
	}
	return h
}

// mergeHeaders is the request's headers with the credentials set in place
// of any the page sent under the same name.
func (a *Auth) mergeHeaders(h network.Headers) []*fetch.HeaderEntry {
	var out []*fetch.HeaderEntry
	for k, v := range h {
		if _, ours := a.headers[http.CanonicalHeaderKey(k)]; ours {
			continue
		}
		if s, ok := v.(string); ok {
			out = append(out, &fetch.HeaderEntry{Name: k, Value: s})
		}
	}
	names := make([]string, 0, len(a.headers))
	for k := range a.headers {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, k := range names {
		out = append(out, &fetch.HeaderEntry{Name: k, Value: a.headers[k]})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// secondsToTime converts a storage state's expiry (seconds since the epoch,
// fractional) to a time.
func secondsToTime(s float64) time.Time {
	sec := int64(s)
	return time.Unix(sec, int64((s-float64(sec))*1e9))
}
