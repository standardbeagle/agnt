package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/cdproto/storage"
	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawlmodel"
)

type crawlBrowser struct {
	session                       *chromedp.AutomationSession
	profile, base, issuer, client string
	cfg                           *config.AgntConfig
	stop                          func(string)
}

// Keep the DNS answer set for receipt comparison. Chrome needs the exact
// address that accepted the TCP probe, even when IPv4 was preferred.
func (g *crawlGuard) probedPins(ctx context.Context, dialed map[string]string) (map[string]string, error) {
	selected := make(map[string]string)
	for host := range g.apiHosts {
		if net.ParseIP(host) == nil && dialed[host] == "" {
			return nil, fmt.Errorf("missing probed address for API %s", host)
		}
		selected[host] = dialed[host]
	}
	return g.resolveBrowserPins(ctx, selected)
}

func (r *crawlRun) startBrowser() error {
	base := r.px.URL()
	issuer := ""
	if is := r.px.DevOIDCIssuer(); is != nil {
		issuer = is.IssuerURL(r.px.ListenerOrigin())
	}
	stop := func(reason string) { r.stop("guard", reason) }
	g := breakableCrawl(base, issuer, r.mocks, r.cfg.Crawl.APIOrigins, func(string) {}, stop)
	g.nonce = r.id
	pins, err := g.probedPins(r.ctx, r.pins)
	if err != nil {
		return err
	}
	profile := filepath.Join(r.dir, "profile")
	b := &crawlBrowser{session: newCrawlBrowser(profile, pins), profile: profile, base: strings.TrimRight(base, "/"), issuer: issuer, cfg: r.cfg, stop: stop}
	r.browser = b
	r.driver.env = &liveDriverEnv{b, r}
	return b.start(r.ctx, g)
}

const crawlIdleJS = `(()=>{
 let pending=0,last=performance.now();
 const changed=()=>{last=performance.now()};
 // A click can start a document navigation without mutating the old page.
 // Do not let wait_idle inherit the old page's pre-click quiet interval.
 for(const event of ["click","keydown","input","change","submit","beforeunload","load"])
   window.addEventListener(event,changed,true);
 new MutationObserver(changed).observe(document,{childList:true,subtree:true,attributes:true,characterData:true});
 const fetch=window.fetch;
 window.fetch=async function(...args){pending++;try{return await fetch.apply(this,args)}finally{pending--;changed()}};
 const send=XMLHttpRequest.prototype.send;
 XMLHttpRequest.prototype.send=function(...args){
   pending++;
   const done=()=>{pending--;changed()};
   this.addEventListener("loadend",done,{once:true});
   try{return send.apply(this,args)}catch(e){this.removeEventListener("loadend",done);done();throw e}
 };
 window.__agntCrawlIdle=()=>document.readyState==="complete" && pending===0 && performance.now()-last>=500
})()`

func (b *crawlBrowser) start(ctx context.Context, g *crawlGuard) error {
	// Stop owns allocator cleanup. A cancelled DRIVE must not detach the guard.
	if err := b.session.Start(context.Background()); err != nil {
		return err
	}
	if err := g.install(b.session); err != nil {
		return err
	}
	return b.run(ctx, 10*time.Second, cdp.ActionFunc(func(ctx context.Context) error {
		_, err := page.AddScriptToEvaluateOnNewDocument(crawlIdleJS).Do(ctx)
		return err
	}))
}

func (b *crawlBrowser) close() error {
	err := b.session.Stop(context.Background())
	for range 10 {
		if e := os.RemoveAll(b.profile); e == nil {
			return err
		}
		time.Sleep(50 * time.Millisecond)
	}
	return errors.Join(err, os.RemoveAll(b.profile))
}

func (b *crawlBrowser) run(parent context.Context, timeout time.Duration, actions ...cdp.Action) error {
	if parent.Err() != nil {
		return context.Cause(parent)
	}
	session := b.session.Context()
	if session == nil { // Chrome stopped between two steps
		return errors.New("the crawl browser was stopped")
	}
	ctx, cancel := context.WithTimeout(session, timeout)
	defer cancel()
	off := context.AfterFunc(parent, cancel)
	defer off()
	return cdp.Run(ctx, actions...)
}

func crawlJS(x any) string                                         { v, _ := json.Marshal(x); return string(v) }
func crawlAwait(p *runtime.EvaluateParams) *runtime.EvaluateParams { return p.WithAwaitPromise(true) }

func (b *crawlBrowser) ClearState(ctx context.Context) error {
	actions := []cdp.Action{cdp.Evaluate(`if(location.protocol.startsWith('http')) sessionStorage.clear()`, nil), storage.ClearDataForOrigin(crawlOrigin(b.base), "all"), network.ClearBrowserCookies()}
	if b.issuer != "" {
		actions = append(actions, storage.ClearDataForOrigin(crawlOrigin(b.issuer), "all"))
	}
	return b.run(ctx, 10*time.Second, actions...)
}

func (b *crawlBrowser) Navigate(ctx context.Context, path string) error {
	if strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//") {
		path = b.base + path
	}
	if crawlOrigin(path) != crawlOrigin(b.base) || strings.ContainsAny(path, "\\\r\n") || !strings.HasPrefix(path, "http") {
		return fmt.Errorf("navigate requires a same-origin path: %q", path)
	}
	return b.run(ctx, 15*time.Second, cdp.Navigate(path))
}

func (b *crawlBrowser) URL(ctx context.Context) string {
	var u string
	if b.run(ctx, 3*time.Second, cdp.Location(&u)) != nil {
		return ""
	}
	return u
}

func (b *crawlBrowser) WaitQuiet(ctx context.Context, max time.Duration) error {
	return b.run(ctx, max, cdp.ActionFunc(func(ctx context.Context) error {
		for {
			var quiet bool
			err := cdp.Evaluate(`!!window.__agntCrawlIdle?.()`, &quiet).Do(ctx)
			if err == nil && quiet {
				return nil
			}
			if err != nil && !strings.Contains(err.Error(), "context") && !strings.Contains(err.Error(), "navigat") {
				return err
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(50 * time.Millisecond):
			}
		}
	}))
}

func (b *crawlBrowser) Screenshot(ctx context.Context) ([]byte, error) {
	var data []byte
	err := b.run(ctx, 10*time.Second, cdp.CaptureScreenshot(&data))
	return data, err
}

type crawlPage struct {
	DocumentID string              `json:"documentId"`
	Address    string              `json:"url"`
	Route      string              `json:"path"`
	Found      int                 `json:"found"`
	Values     map[string][]string `json:"texts"`
}

func (v crawlPage) Path() string                 { return v.Route }
func (v crawlPage) Scope(string) int             { return v.Found }
func (v crawlPage) Visible(_, sel string) int    { return len(v.Values[sel]) }
func (v crawlPage) Texts(_, sel string) []string { return v.Values[sel] }
func (b *crawlBrowser) View(ctx context.Context, scope string, selectors []string) (crawlmodel.PageView, error) {
	var v crawlPage
	if selectors == nil {
		selectors = []string{}
	}
	js := crawlmodel.SnapshotJS + "(" + crawlJS(scope) + "," + crawlJS(selectors) + ")"
	err := b.run(ctx, 5*time.Second, cdp.Evaluate(js, &v))
	return v, err
}

func (b *crawlBrowser) personaCheck(ctx context.Context, path string) (int, string, error) {
	var result struct {
		Status int
		Email  string
	}
	js := `(async()=>{const r=await fetch(` + crawlJS(path) + `,{credentials:"include",cache:"no-store"});
 if(r.status!==200)return {status:r.status};
 const o=await r.json();
 if(!o||Array.isArray(o)||typeof o!=="object"||typeof(o.email??"")!=="string")throw Error("invalid persona-check response");
 return {status:r.status,email:o.email??""}})()`
	err := b.run(ctx, 15*time.Second, cdp.Evaluate(js, &result, crawlAwait))
	return result.Status, result.Email, err
}

func (b *crawlBrowser) SignIn(ctx context.Context, persona string) error {
	if err := b.ClearState(ctx); err != nil {
		return err
	}
	cfg, oidc := b.cfg.Crawl, b.cfg.DevOIDC
	expected := ""
	if persona != "anon" {
		if cfg.NoSignIn || oidc == nil || oidc.Personas[persona] == nil {
			return fmt.Errorf("unknown dev-oidc persona %s", persona)
		}
		expected = oidc.Personas[persona].Email
		client := b.client
		if client == "" && len(oidc.Clients) == 1 {
			for id := range oidc.Clients {
				client = id
			}
		}
		if oidc.Clients[client] == nil {
			return errors.New("persona sign-in requires a dev-oidc client in the bindings when several are configured")
		}
		login := oidc.Clients[client].LoginPath
		if u, err := url.Parse(login); err == nil {
			login = u.Path
		}
		if err := b.Navigate(ctx, "/__agnt/oidc/state"); err != nil {
			return err
		}
		js := `(()=>{const f=document.createElement("form");f.method="POST";f.action="/__agnt/oidc/switch";
 for(const [name,value] of Object.entries(` + crawlJS(map[string]string{"persona": persona, "client": client}) + `)){
 const i=document.createElement("input");i.name=name;i.value=value;f.append(i)}
 document.body.append(f);f.submit()})()`
		if err := b.run(ctx, 15*time.Second, cdp.Evaluate(js, nil)); err != nil {
			return err
		}
		if err := b.waitLogin(ctx, login, cfg.PersonaLoginClick); err != nil {
			return err
		}
	} else {
		if cfg.PersonaCheck == "" && cfg.NoSignIn {
			return nil
		}
		if crawlOrigin(b.URL(ctx)) != crawlOrigin(b.base) {
			if err := b.Navigate(ctx, "/__agnt/oidc/state"); err != nil {
				return err
			}
		}
	}
	status, email, err := b.personaCheck(ctx, cfg.PersonaCheck)
	if err != nil {
		return fmt.Errorf("setup_failed: signed in as unknown, expected %s (persona-check: %w)", persona, err)
	}
	if persona == "anon" && (status == 401 || status == 403 || status == 200 && email == "") {
		return nil
	}
	if persona != "anon" && status == 200 && email != "" && email == expected {
		return nil
	}
	return fmt.Errorf("setup_failed: signed in as %s, expected %s (HTTP %d)", email, persona, status)
}

func (b *crawlBrowser) waitLogin(ctx context.Context, login, click string) error {
	for {
		deadline := time.Now().Add(15 * time.Second)
		onLogin := false
		for time.Now().Before(deadline) {
			var state struct {
				Path  string
				Ready bool
			}
			if err := b.run(ctx, time.Second, cdp.Evaluate(`({path:location.pathname,ready:document.readyState==="complete"})`, &state)); err == nil && state.Ready {
				onLogin = state.Path == login
				if !onLogin && !strings.HasPrefix(state.Path, "/__agnt/oidc/") {
					return nil
				}
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(100 * time.Millisecond):
			}
		}
		if !onLogin || click == "" {
			return errors.New("setup_failed: login timed out")
		}
		if err := b.Step(ctx, "", crawlmodel.Step{Control: &click}); err != nil {
			return err
		}
		click = ""
	}
}

func (b *crawlBrowser) OpenLink(ctx context.Context, raw, as string) error {
	u, err := url.Parse(raw)
	if err != nil || crawlOrigin(raw) != crawlOrigin(b.base) {
		b.stop("off-allowlist email link")
		return errors.New("off-allowlist email link")
	}
	if as == "scanner" {
		js := `(async()=>{for(const method of ["HEAD","GET"])await fetch(` + crawlJS(raw) + `,{method,credentials:"omit",cache:"no-store"})})()`
		return b.run(ctx, 15*time.Second, cdp.Evaluate(js, nil, crawlAwait))
	}
	if err := b.SignIn(ctx, as); err != nil {
		return err
	}
	return b.Navigate(ctx, u.String())
}
