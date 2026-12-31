//go:build chromee2e

package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawlmodel"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/stretchr/testify/require"
)

type chromeDriverEnv struct {
	*liveDriverEnv
	fake *fakeCrawlEnv
}

func (e chromeDriverEnv) RunScript(ctx context.Context, name string, timeout time.Duration) error {
	return e.fake.RunScript(ctx, name, timeout)
}

// The app exchanges the authorization code itself and reads userinfo from
// the proxy's real issuer. Only this app's session cookie supplies /api/me.
type crawlTestShop struct {
	base  atomic.Value
	html  string
	wrong atomic.Bool
}

func (s *crawlTestShop) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	base, _ := s.base.Load().(string)
	issuer := base + "/__agnt/oidc"
	email := ""
	if cookie, err := r.Cookie("sid"); err == nil {
		email = cookie.Value
	}
	switch r.URL.Path {
	case "/login":
		q := url.Values{"client_id": {"shop"}, "response_type": {"code"}, "scope": {"openid email"}, "redirect_uri": {base + "/callback"}}
		http.Redirect(w, r, issuer+"/authorize?"+q.Encode(), 302)
	case "/callback":
		client := http.Client{Timeout: 5 * time.Second}
		resp, err := client.PostForm(issuer+"/token", url.Values{"client_id": {"shop"}, "client_secret": {"test-only"}, "code": {r.URL.Query().Get("code")}, "grant_type": {"authorization_code"}, "redirect_uri": {base + "/callback"}})
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer resp.Body.Close()
		var token struct {
			Access string `json:"access_token"`
		}
		if json.NewDecoder(resp.Body).Decode(&token) != nil || token.Access == "" {
			http.Error(w, "exchange failed", 500)
			return
		}
		req, _ := http.NewRequest("GET", issuer+"/userinfo", nil)
		req.Header.Set("Authorization", "Bearer "+token.Access)
		info, err := client.Do(req)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		defer info.Body.Close()
		var claims struct{ Email string }
		if json.NewDecoder(info.Body).Decode(&claims) != nil || claims.Email == "" {
			http.Error(w, "missing email", 500)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "sid", Value: claims.Email, Path: "/", HttpOnly: true})
		http.Redirect(w, r, "/cart", 303)
	case "/api/me":
		if s.wrong.Load() {
			email = "wrong@example.com"
		}
		if email == "" {
			w.WriteHeader(401)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"email": email})
	default:
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, `<!doctype html><body><span id="who">%s</span><script>window.clicks=0</script>%s</body>`, email, s.html)
	}
}

func chromeCrawl(t *testing.T, html string, login bool) (*crawlDriver, *crawlTestShop) {
	t.Helper()
	designSkipIfNoBrowser(t)
	shop := &crawlTestShop{html: html}
	srv := httptest.NewServer(shop)
	t.Cleanup(srv.Close)
	profile := crawlTestProfile(t)
	d, fake := testCrawlDriver(t)
	r := d.run
	px, err := r.d.proxym.Create(t.Context(), proxy.ProxyConfig{ID: "driver", Path: r.project, TargetURL: srv.URL})
	require.NoError(t, err)
	base := strings.TrimRight(px.URL(), "/")
	shop.base.Store(base)
	issuer := ""
	if login {
		issuer = base + "/__agnt/oidc"
		r.cfg.Crawl.NoSignIn = false
		r.cfg.Crawl.PersonaCheck = "/api/me"
		r.cfg.DevOIDC = &config.DevOIDCConfig{Issuer: issuer, Clients: map[string]*config.DevOIDCClient{"shop": {RedirectURIs: []string{base + "/callback"}, Secret: "test-only", LoginPath: "/login", SessionCookies: []string{"sid"}}}, Personas: map[string]*config.DevPersona{"member": {Email: "member@example.com", Name: "Member"}, "admin": {Email: "admin@example.com", Name: "Admin"}}}
		r.d.applyDevOIDC(px, r.cfg, nil)
		require.NotNil(t, px.DevOIDCIssuer())
	}
	stop := func(reason string) { r.stop("guard", reason) }
	g := breakableCrawl(base, issuer, r.mocks, nil, func(string) {}, stop)
	// Match the verified run's proxy registration, including its pinned upstream.
	px.SetCrawlPin(r.id, map[string]string{"127.0.0.1": "127.0.0.1"})
	r.unpin = func() { px.ClearCrawlPin(r.id) }
	g.nonce = r.id
	pins, err := g.probedPins(t.Context(), nil)
	require.NoError(t, err)
	b := &crawlBrowser{session: newCrawlBrowser(profile, pins), profile: profile, base: base, issuer: issuer, cfg: r.cfg, stop: stop}
	r.browser = b
	require.NoError(t, b.start(t.Context(), g))
	pid := cdp.FromContext(b.session.Context()).Browser.Process().Pid
	t.Cleanup(func() {
		_, err := r.d.crawlCommand(context.Background(), r.project, "END", r.id, proto.Request{})
		require.NoError(t, err)
		require.Eventually(t, func() bool { _, alive := platform.ProcessStartTime(pid); return !alive }, 5*time.Second, 50*time.Millisecond)
	})
	d.env = chromeDriverEnv{&liveDriverEnv{b, r}, fake}
	d.bindings.Roles = map[string]crawlmodel.Role{"visitor": {Persona: "anon"}, "member": {Persona: "member"}, "admin": {Persona: "admin"}}
	m := d.bindings.Machines["Cart"]
	m.Actions["add"] = crawlmodel.Action{Steps: []crawlmodel.Step{{Control: new("Add")}}}
	d.bindings.Machines["Cart"] = m
	resetDriver(t, d)
	return d, shop
}

func chromePerform(t *testing.T, d *crawlDriver, role string) proto.Reply {
	t.Helper()
	return d.drive(t.Context(), proto.Request{Op: "perform", Machine: "Cart", Instance: "cart", Role: role, Actor: role, Action: "add"})
}

func chromeObserve(t *testing.T, d *crawlDriver) proto.Reply {
	t.Helper()
	return d.drive(t.Context(), proto.Request{Op: "observe", Machine: "Cart", Instance: "cart"})
}

func chromeMismatch(d *crawlDriver, ambiguous bool) {
	m := d.bindings.Machines["Cart"]
	m.States = map[string]crawlmodel.State{"Empty": {DOM: &crawlmodel.Predicate{Present: []string{"#missing"}}}}
	if ambiguous {
		for _, state := range []string{"Full", "Empty"} {
			m.States[state] = crawlmodel.State{DOM: &crawlmodel.Predicate{Present: []string{"#who"}}}
		}
	}
	d.bindings.Machines["Cart"] = m
}

func chromeClicks(t *testing.T, d *crawlDriver) int {
	var n int
	require.NoError(t, d.run.browser.session.Run(cdp.Evaluate("window.clicks", &n)))
	return n
}

func TestCrawlDriver_PerformNeedsIdentifiedState(t *testing.T) {
	d, _ := chromeCrawl(t, `<button onclick="window.clicks++">Add</button>`, false)
	for _, state := range []string{"?unmatched", "?ambiguous"} {
		chromeMismatch(d, state == "?ambiguous")
		reply := chromePerform(t, d, "visitor")
		require.Equal(t, "fault", reply.Result)
		require.Contains(t, reply.Message, state)
		require.Zero(t, chromeClicks(t, d))
	}
}

func TestCrawlDriver_ObserveUnmatchedAndAmbiguous(t *testing.T) {
	d, _ := chromeCrawl(t, "", false)
	for i, state := range []string{"?unmatched", "?ambiguous"} {
		chromeMismatch(d, i == 1)
		reply := chromeObserve(t, d)
		require.Equal(t, "ok", reply.Result)
		require.Equal(t, state, reply.State)
		require.NotEmpty(t, d.active.Observations[i].Evidence)
	}
}

func TestCrawlDriver_MissingControlIsFaultNotRefusal(t *testing.T) {
	d, _ := chromeCrawl(t, "", false)
	reply := chromePerform(t, d, "visitor")
	require.Equal(t, "fault", reply.Result)
	require.Contains(t, reply.Message, "Add")
	m := d.bindings.Machines["Cart"]
	a := m.Actions["add"]
	a.AbsentIsRefusal = true
	m.Actions["add"] = a
	reply = chromePerform(t, d, "visitor")
	require.Equal(t, "refused", reply.Result)
	require.Equal(t, new(true), reply.Uncoded)
}

// A field that is gone, such as the box of a discount code already used, is a
// missing control like a button that is gone.
func TestCrawlDriver_MissingFieldIsMissingControl(t *testing.T) {
	d, _ := chromeCrawl(t, "", false)
	m := d.bindings.Machines["Cart"]
	for _, absent := range []bool{false, true} {
		m.Actions["add"] = crawlmodel.Action{Steps: []crawlmodel.Step{{Fill: new("Discount code"), Value: new("TEA5")}}, AbsentIsRefusal: absent}
		reply := chromePerform(t, d, "visitor")
		require.Contains(t, reply.Message, "Discount code")
		require.Equal(t, map[bool]string{false: "fault", true: "refused"}[absent], reply.Result)
	}
}

func TestCrawlDriver_ResetWaitsForAPageDrawnLater(t *testing.T) {
	d, _ := chromeCrawl(t, `<script>setTimeout(()=>document.body.insertAdjacentHTML("beforeend","<p id=late>Drawn</p>"),300)</script>`, false)
	m := d.bindings.Machines["Cart"]
	m.States = map[string]crawlmodel.State{"Empty": {DOM: &crawlmodel.Predicate{Present: []string{"#late"}}}}
	d.bindings.Machines["Cart"] = m
	resetDriver(t, d)
	require.Equal(t, "Empty", chromeObserve(t, d).State)
}

func TestCrawlDriver_DisabledControlIsUncodedRefusal(t *testing.T) {
	d, _ := chromeCrawl(t, `<button disabled onclick="window.clicks++" id="add">Add</button>`, false)
	for i := range 2 {
		if i == 1 {
			require.NoError(t, d.run.browser.session.Run(cdp.Evaluate(`add.disabled=false;add.setAttribute("aria-disabled","true")`, nil)))
		}
		reply := chromePerform(t, d, "visitor")
		require.Equal(t, "refused", reply.Result, "%+v", reply)
		require.Equal(t, new(true), reply.Uncoded)
		require.Zero(t, chromeClicks(t, d))
	}
	require.NoError(t, d.run.browser.session.Run(cdp.Evaluate(`setTimeout(()=>add.removeAttribute("aria-disabled"),1000)`, nil)))
	require.Equal(t, "done", chromePerform(t, d, "visitor").Result)
	require.Equal(t, 1, chromeClicks(t, d))
}

func TestCrawlDriver_LazySignInAndPersonaSwitch(t *testing.T) {
	d, shop := chromeCrawl(t, `<button onclick="window.clicks++">Add</button>`, true)
	m := d.bindings.Machines["Cart"]
	m.Fields = map[string]crawlmodel.Field{"email": {DOM: &crawlmodel.DOMField{Text: "#who", Parse: "string"}}}
	d.bindings.Machines["Cart"] = m
	require.Equal(t, "Empty", chromeObserve(t, d).State)
	status, _, err := d.run.browser.personaCheck(t.Context(), "/api/me")
	require.NoError(t, err)
	require.Equal(t, 401, status)
	for _, role := range []string{"member", "admin"} {
		reply := chromePerform(t, d, role)
		require.Equal(t, "done", reply.Result, "%+v", reply)
		require.Equal(t, role+"@example.com", chromeObserve(t, d).Fields["email"])
		require.Equal(t, 1, chromeClicks(t, d))
	}
	shop.wrong.Store(true)
	reply := chromePerform(t, d, "visitor")
	require.Equal(t, "fault", reply.Result)
	require.Contains(t, reply.Message, "signed in as wrong@example.com, expected anon")
}

// The old document can be quiet for seconds before a form click. While
// navigation is still pending, its old quiet interval must not satisfy wait_idle.
func TestCrawlDriver_ClickRestartsQuietInterval(t *testing.T) {
	d, _ := chromeCrawl(t, `<button onclick="window.idleAtClick=window.__agntCrawlIdle()">Add</button>`, false)
	b := d.run.browser
	require.NoError(t, b.WaitQuiet(t.Context(), 5*time.Second))
	require.NoError(t, b.Step(t.Context(), "", crawlmodel.Step{Control: new("Add")}))
	var idle bool
	require.NoError(t, b.session.Run(cdp.Evaluate("window.idleAtClick", &idle)))
	require.False(t, idle)
	require.NoError(t, b.WaitQuiet(t.Context(), 5*time.Second))
}
