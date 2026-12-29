//go:build chromee2e

package replaytest

// Static files fetched live during replay, from a front end behind a sign-in:
// the call's credentials go on the origins they are for and nowhere else,
// and a run that could not get its static files says whether they were
// refused or nobody answered.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const staticAuthToken = "Bearer synthetic-token-0001"

// guardedStatic serves one script that marks #id, only to a request carrying
// staticAuthToken when guarded, and notes every Authorization it was sent.
type guardedStatic struct {
	srv     *httptest.Server
	mu      sync.Mutex
	authSaw []string
}

func startGuardedStatic(t *testing.T, path, id string, guarded bool) *guardedStatic {
	t.Helper()
	g := &guardedStatic{}
	g.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("Authorization")
		g.mu.Lock()
		g.authSaw = append(g.authSaw, got)
		g.mu.Unlock()
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		if guarded && got != staticAuthToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "text/javascript")
		_, _ = w.Write([]byte(`document.getElementById('` + id + `').dataset.ok = '1';`))
	}))
	t.Cleanup(g.srv.Close)
	return g
}

func (g *guardedStatic) sawAuth() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, a := range g.authSaw {
		if a != "" {
			return true
		}
	}
	return false
}

func TestE2E_ReplayStaticAssetsGetCredentialsForTheirOriginOnly(t *testing.T) {
	skipWithoutChrome(t)
	app := startGuardedStatic(t, "/static/app.js", "app", true)
	other := startGuardedStatic(t, "/lib.js", "lib", false)

	scenario := func(base string) *Scenario {
		doc := `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Signed in</title></head><body><main><p id="app"></p><p id="lib"></p></main>` +
			`<script src="/static/app.js"></script><script src="` + other.srv.URL + `/lib.js"></script></body></html>`
		return &Scenario{Name: "static-auth", Version: ScenarioVersion, BaseURL: base,
			Steps: []Step{{Kind: StepNavigate, Selector: "/", Assertions: []Assertion{
				{Selector: `#app[data-ok]`, Type: AssertPresent}, {Selector: `#lib[data-ok]`, Type: AssertPresent}}}},
			Recordings: []Recording{{Match: MatchKey{Method: "GET", Path: "/"}, Kind: KindDocument, Status: 200,
				Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: "blob:0", Hits: 1}},
			Blobs: map[string]string{"blob:0": doc}}
	}
	run := func(sc *Scenario, base string, in AuthInput) *Report {
		t.Helper()
		d := NewDriver("")
		d.StepErrorsFail, d.NoSandbox, d.AssertWait, d.StaticBaseURL = true, NoSandboxFromEnv(), 3*time.Second, base
		if in.Headers != nil {
			a, err := ResolveAuth(in, sc.BaseURL, "", envOf(nil))
			require.NoError(t, err)
			d.Auth = a
		}
		rep, err := d.RunSeed(context.Background(), sc, "")
		require.NoError(t, err)
		t.Logf("%+v static=%+v", rep.Seeds[0], rep.StaticAssets)
		return rep
	}
	headers := map[string]string{"Authorization": staticAuthToken}

	// No credentials: the front end refuses its script, and the run says so.
	rep := run(scenario(app.srv.URL), "", AuthInput{})
	assert.False(t, rep.Seeds[0].Passed)
	require.NotNil(t, rep.StaticAssets)
	assert.GreaterOrEqual(t, rep.StaticAssets.Refused, 1)
	assert.Equal(t, 401, rep.StaticAssets.RefusedStatus)

	// With them: the app's script arrives; the other origin never sees them.
	rep = run(scenario(app.srv.URL), "", AuthInput{Headers: headers})
	assert.True(t, rep.Seeds[0].Passed, "%+v", rep.Seeds[0])
	assert.Nil(t, rep.StaticAssets)
	assert.False(t, other.sawAuth(), "credentials went to an origin they are not for")

	// base_url on a guarded static server: credentials only when the call
	// names that origin.
	static := startGuardedStatic(t, "/static/app.js", "app", true)
	rep = run(scenario(app.srv.URL), static.srv.URL, AuthInput{Headers: headers})
	assert.False(t, rep.Seeds[0].Passed, "base_url is another origin: not named, no credentials")
	require.NotNil(t, rep.StaticAssets)
	assert.GreaterOrEqual(t, rep.StaticAssets.Refused, 1)
	rep = run(scenario(app.srv.URL), static.srv.URL, AuthInput{Headers: headers, HeaderOrigins: []string{static.srv.URL}})
	assert.True(t, rep.Seeds[0].Passed, "%+v", rep.Seeds[0])
	assert.False(t, other.sawAuth())

	// The front end down: nobody answered, which is not a refusal.
	app.srv.Close()
	rep = run(scenario(app.srv.URL), "", AuthInput{Headers: headers})
	assert.False(t, rep.Seeds[0].Passed)
	require.NotNil(t, rep.StaticAssets)
	assert.GreaterOrEqual(t, rep.StaticAssets.Unreachable, 1)
	assert.Zero(t, rep.StaticAssets.Refused)
}

// The page keeps its recorded text without its script, so only the outcome
// tells that the build does not serve it.
func TestE2E_ReplayNamesAMissingStaticScript(t *testing.T) {
	skipWithoutChrome(t)
	app := startGuardedStatic(t, "/static/app.js", "app", false)
	sc := &Scenario{Name: "static-missing", Version: ScenarioVersion, BaseURL: app.srv.URL,
		Steps: []Step{{Kind: StepNavigate, Selector: "/", Assertions: []Assertion{{Selector: "#app", Type: AssertPresent}}}},
		Recordings: []Recording{{Match: MatchKey{Method: "GET", Path: "/"}, Kind: KindDocument, Status: 200,
			Headers: map[string]string{"Content-Type": "text/html; charset=utf-8"}, BodyRef: "blob:0", Hits: 1}},
		Blobs: map[string]string{"blob:0": `<!DOCTYPE html><html><head><link rel="stylesheet" href="/gone.css"></head><body><main><p id="app"></p></main><script src="/static/app.js"></script><script src="/gone.js"></script></body></html>`}}
	d := NewDriver("")
	d.StepErrorsFail, d.NoSandbox, d.AssertWait, d.StaticBaseURL = true, NoSandboxFromEnv(), 3*time.Second, app.srv.URL
	rep, err := d.RunSeed(context.Background(), sc, "")
	require.NoError(t, err)
	require.NotNil(t, rep.StaticAssets)
	assert.ElementsMatch(t, []string{app.srv.URL + "/gone.css (404)", app.srv.URL + "/gone.js (404)"}, rep.StaticAssets.Missing)
}
