//go:build chromee2e

package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/css"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/scope"
)

type renderFixture struct {
	ctx               context.Context
	d                 *Daemon
	dir, base, origin string
	store             *designlib.Store
	client            *daemonclient.Client
}

func renderProxy(t *testing.T, backend *httptest.Server) renderFixture {
	t.Helper()
	return renderProxyIn(t, backend, t.TempDir())
}
func renderProxyIn(t *testing.T, backend *httptest.Server, project string) renderFixture {
	t.Helper()
	designSkipIfNoBrowser(t)
	var allowed atomic.Bool
	allowed.Store(true)
	d, c := designDaemon(t, &allowed, &allowed)
	dir := normalizePath(project)
	attachProjectSession(t, c, dir)
	_, err := c.ProxyStart("render", backend.URL, 0, 0, dir)
	require.NoError(t, err)
	proxies := d.proxym.ListScoped(scope.Project(dir))
	require.Len(t, proxies, 1)
	st, err := d.designStore(dir)
	require.NoError(t, err)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Minute)
	t.Cleanup(cancel)
	return renderFixture{ctx, d, dir, strings.TrimRight(proxies[0].URL(), "/"), crawlOrigin(backend.URL), st, c}
}

func renderSite(t *testing.T, css, body string, extra http.HandlerFunc) renderFixture {
	t.Helper()
	designSkipIfNoBrowser(t)
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			if extra != nil {
				extra(w, r)
			} else {
				http.NotFound(w, r)
			}
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, `<!doctype html><html><head><link rel="icon" href="data:,"><style>body{margin:100px}.btn{background:white;color:black;width:100px;height:40px}%s</style></head><body>%s</body></html>`, css, body)
	}))
	t.Cleanup(site.Close)
	return renderProxy(t, site)
}

func (f renderFixture) crawl(t *testing.T) *designlib.StateGraph {
	t.Helper()
	return f.crawlQuery(t, designQuery{States: new(true)})
}

func (f renderFixture) crawlQuery(t *testing.T, q designQuery) *designlib.StateGraph {
	t.Helper()
	state := &designCrawlState{running: true}
	f.d.runDesignCrawl(f.ctx, state, f.store, nil, f.dir, f.base, f.origin, []string{"/"}, crawl.Budget{MaxPages: 30}, q)
	require.Empty(t, state.lastErr)
	st, err := designlib.Open(f.dir)
	require.NoError(t, err)
	g := st.StateGraph()
	require.NotNil(t, g, "crawl: %+v", st.Summary().Crawl)
	require.NotEmpty(t, g.Evidence)
	return g
}

const renderButton = `<button id="save" class="btn">Save</button>`
const hoverRule = `.btn:hover{background:rgb(1,2,3)}`

// The standard fixture owns #save on /. Derive its complete identity
// from the unique base, including Chrome version and fingerprint.
func renderFind(t *testing.T, g *designlib.StateGraph, pairs ...string) designlib.Evidence {
	t.Helper()
	return renderFor(t, g, "#save", pairs...)
}

func renderFor(t *testing.T, g *designlib.StateGraph, selector string, pairs ...string) designlib.Evidence {
	t.Helper()
	var bases []designlib.Evidence
	for _, e := range g.Evidence {
		if e.Origin == "rendered" && e.Example.Route == "/" && e.Example.Selector == selector && len(e.Assignment) == 0 {
			bases = append(bases, e)
		}
	}
	require.Len(t, bases, 1, "base for %s", selector)
	env := bases[0].Env
	for _, pair := range pairs {
		if feature, ok := strings.CutPrefix(pair, "media."); ok {
			name, value, _ := strings.Cut(feature, "=")
			if env.Media == nil {
				env.Media = map[string]string{}
			}
			env.Media[name] = value
			if name == "width" {
				env.ViewportW = renderWidth(value)
			}
			if name == "hover" && value == "none" || name == "pointer" && value == "coarse" {
				env.Touch = true
			}
		}
	}
	return renderRecord(t, g, bases[0].Example, env, pairs...)
}

func renderRecord(t *testing.T, g *designlib.StateGraph, example designlib.ExampleIdentity, env designlib.Environment, pairs ...string) designlib.Evidence {
	t.Helper()
	var found []designlib.Evidence
	for _, e := range g.Evidence {
		if e.Origin == "rendered" && e.Example == example && reflect.DeepEqual(e.Env, env) && slices.Equal(e.Assignment, designlib.NewAssignment(pairs...)) {
			found = append(found, e)
		}
	}
	require.Len(t, found, 1, "wanted %+v %+v %v", example, env, pairs)
	return found[0]
}

func renderWitness(t *testing.T, g *designlib.StateGraph, example designlib.ExampleIdentity, env designlib.Environment, w designlib.MatchedRule, pairs ...string) designlib.Evidence {
	t.Helper()
	e := renderRecord(t, g, example, env, pairs...)
	require.NotNil(t, e.Witness)
	require.NotNil(t, e.CanonicalWitness)
	require.NotEmpty(t, e.Witness.RuleKey)
	require.NotEmpty(t, w.RuleKey)
	require.True(t, w.SameSelector(*e.Witness), "expected witness %+v, recorded %+v", w, *e.Witness)
	require.True(t, w.SameSelector(*e.CanonicalWitness), "canonical %+v", *e.CanonicalWitness)
	var matched []designlib.MatchedRule
	for _, m := range e.MatchedRules {
		if e.CanonicalWitness.SameSelector(m) {
			matched = append(matched, m)
		}
	}
	require.Len(t, matched, 1, "wanted %+v", w)
	require.NotEmpty(t, matched[0].RuleKey)
	require.NotEmpty(t, matched[0].Source)
	return e
}

func TestStates_HoverWitnessRendersRuleValue(t *testing.T) {
	f := renderSite(t, hoverRule+`.btn{transition:background 10s}.btn:hover::before{content:'*'}`, renderButton, nil)
	g := f.crawl(t)
	base := renderFind(t, g)
	require.Equal(t, "pure", base.Render)
	// One assignment records a single witness, plus all additional matches.
	{
		s1 := f.store.States()
		var keys []string
		for _, family := range s1.Families {
			for _, variant := range family.Variants {
				for _, w := range variant.Witnesses {
					if w.Selector == ".btn:hover" {
						keys = append(keys, s1.RuleKeys[w.Rule])
					}
				}
			}
		}
		require.Len(t, keys, 1)
		e := renderWitness(t, g, base.Example, base.Env, designlib.MatchedRule{Selector: ".btn:hover", RuleKey: keys[0]}, "self.pseudo.hover=on")
		require.True(t, slices.ContainsFunc(e.MatchedRules, func(m designlib.MatchedRule) bool {
			return m.Selector == ".btn:hover::before" && m.PseudoElement == "before" && m.RuleKey != "" && m.Source != ""
		}))
		require.Equal(t, "pure", e.Render)
		require.NotEmpty(t, e.Witness.RuleKey)
		for _, rule := range e.MatchedRules {
			require.True(t, strings.HasPrefix(rule.Selector, ".btn"), "unexpected non-author rule %+v", rule)
		}
		require.Equal(t, "rgb(1, 2, 3)", e.Longhands["background-color"])
		require.NotEqual(t, base.Shot, e.Shot)
		file, err := os.Open(f.store.ShotPath(e.Shot))
		require.NoError(t, err)
		im, err := png.Decode(file)
		file.Close()
		require.NoError(t, err)
		r, g, b, _ := im.At(25*designlib.PreviewScale, 25*designlib.PreviewScale).RGBA()
		require.Equal(t, []uint32{1, 2, 3}, []uint32{r >> 8, g >> 8, b >> 8})
	}
	hover := renderFind(t, g, "self.pseudo.hover=on")
	require.True(t, slices.ContainsFunc(g.Edges, func(edge designlib.Edge) bool {
		return g.Evidence[edge.From].Key == base.Key && g.Evidence[edge.To].Key == hover.Key
	}))
}

func TestStates_GroupHoverOnAncestor(t *testing.T) {
	g := renderSite(t, `.group:hover .btn{color:rgb(1,2,3)}`, `<div class=group>`+renderButton+`</div>`, nil).crawl(t)
	e := renderFind(t, g, "ancestor(.group).pseudo.hover=on")
	require.Equal(t, "pure", e.Render)
	require.Equal(t, "rgb(1, 2, 3)", e.Longhands["color"])
}

func TestStates_MissingAncestorNotRendered(t *testing.T) {
	// A second route supplies the rule and its matching example to S1.
	// The first route's otherwise identical variant has no .group.
	f := renderSite(t, "", renderButton+`<a href="/other">Other</a>`, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/other" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><html><head><style>.btn{background:white;color:black;width:100px;height:40px}.group:hover .btn{color:red}</style></head><body><div class=group>`+renderButton+`</div></body></html>`)
	})
	e := renderFind(t, f.crawl(t), "ancestor(.group).pseudo.hover=on")
	require.Equal(t, "/", e.Example.Route)
	require.Equal(t, "not_rendered: needs ancestor .group", e.Render)
}

func TestStates_NamedContainerNeeded(t *testing.T) {
	const rule = `@container card (min-width: 300px){.btn{color:rgb(1,2,3)}}`
	for _, name := range []string{"other", "card"} {
		t.Run(name, func(t *testing.T) {
			g := renderSite(t, rule, `<div style="container:`+name+` / inline-size;width:200px">`+renderButton+`</div>`, nil).crawl(t)
			e := onlyRuleWitness(t, g)
			if name == "other" {
				require.Equal(t, "not_rendered: needs container card", e.Render)
				return
			}
			require.Equal(t, "pure", e.Render)
			require.Equal(t, "rgb(1, 2, 3)", e.Longhands["color"])
		})
	}
}

func TestStates_MediaNotRealisedNotRendered(t *testing.T) {
	// S1 drops wholly unsupported queries. The supported alternative
	// supplies a witness, but S2 still has to check the entire list.
	g := renderSite(t, `@media (min-width:1px), (min-resolution:5dppx){.btn{color:red}}`, renderButton, nil).crawl(t)
	require.Equal(t, "not_rendered: media not realised", onlyRuleWitness(t, g).Render)
}

func TestStates_PaddedShotIncludesRingAndShadow(t *testing.T) {
	f := renderSite(t, `.btn:hover{outline:6px solid red;outline-offset:4px;box-shadow:0 8px 20px black}`, renderButton, nil)
	e := renderFind(t, f.crawl(t), "self.pseudo.hover=on")
	require.Equal(t, "pure", e.Render)
	require.Equal(t, 176, e.PadRect.W)
	require.Equal(t, 116, e.PadRect.H)
	file, err := os.Open(f.store.ShotPath(e.Shot))
	require.NoError(t, err)
	defer file.Close()
	im, err := png.Decode(file)
	require.NoError(t, err)
	s := designlib.PreviewScale
	require.Equal(t, e.PadRect.W*s, im.Bounds().Dx())
	require.Equal(t, e.PadRect.H*s, im.Bounds().Dy())
	red, green, _, _ := im.At(31*s, 58*s).RGBA()
	require.Greater(t, red, green, "left outline missing")
	_, green, _, _ = im.At(88*s, 91*s).RGBA()
	require.Less(t, green, uint32(65535), "bottom shadow missing")
}

const onClass = `<script>new MutationObserver(()=>{
 if(document.querySelector('.btn.is-active')){ACTION}
}).observe(document.querySelector('.btn'),{attributes:true,attributeFilter:['class']})</script>`

func TestStates_ImpureOnAppMutation(t *testing.T) {
	// Keep the mutation observable in both cases. Only the nearer text
	// also changes the comparison pixels, which takes precedence.
	for _, outside := range []bool{true, false} {
		body := renderButton + `<div id=host></div><script>const root=document.querySelector('#host').attachShadow({mode:'open'})</script>` + strings.Replace(onClass, "ACTION", "root.textContent='changed'", 1)
		rules := `.btn.is-active:hover{color:red}`
		if outside {
			rules += "#host{margin-top:100px}"
		}
		g := renderSite(t, rules, body, nil).crawl(t)
		e := renderFind(t, g, "self.class.is-active=on", "self.pseudo.hover=on")
		if outside {
			require.Equal(t, "impure: page mutated", e.Render, e.Diagnostics)
		} else {
			require.Equal(t, "not_rendered: surroundings changed", e.Render)
			require.Contains(t, e.Diagnostics, "impure: page mutated")
		}
	}
}

func TestStates_ImpureOnRequest(t *testing.T) {
	var hits atomic.Int32
	body := renderButton + strings.Replace(onClass, "ACTION", `setTimeout(()=>fetch('/ping').catch(()=>{}),10)`, 1)
	g := renderSite(t, `.btn.is-active{color:red}`, body, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ping" {
			hits.Add(1)
		}
		w.WriteHeader(204)
	}).crawl(t)
	require.Equal(t, "impure: the page made a request", renderFind(t, g, "self.class.is-active=on").Render)
	require.Zero(t, hits.Load())
}

func TestStates_OpenSocketRefusedInGuarded(t *testing.T) {
	testOpenChannel(t, `window.socket=new WebSocket('ws://'+location.host+'/socket')`)
}

func TestStates_OpenEventSourceRefusedInGuarded(t *testing.T) {
	testOpenChannel(t, `window.stream=new EventSource('/events')`)
}

func testOpenChannel(t *testing.T, script string) {
	var ws, sse atomic.Int32
	body := renderButton + `<script>` + script + `</script>`
	f := renderSite(t, hoverRule, body, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/socket":
			u := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
			c, err := u.Upgrade(w, r, nil)
			if err != nil {
				return
			}
			defer c.Close()
			ws.Add(1)
			c.SetReadDeadline(time.Now().Add(time.Minute))
			_, _, _ = c.ReadMessage()
		case "/events":
			sse.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: open\n\n")
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
			case <-time.After(time.Minute):
			}
		default:
			http.NotFound(w, r)
		}
	})
	g := f.crawl(t)
	if strings.Contains(script, "WebSocket") {
		require.GreaterOrEqual(t, ws.Load(), int32(2))
		require.Zero(t, sse.Load())
	} else {
		require.GreaterOrEqual(t, sse.Load(), int32(2))
		require.Zero(t, ws.Load())
	}
	require.NotNil(t, onlyRuleWitness(t, g).Witness)
	for _, e := range g.Evidence {
		if e.Origin == "captured" {
			continue
		}
		if len(e.Assignment) == 0 {
			require.Equal(t, "not_rendered: open connection", e.Render)
		} else {
			require.Equal(t, "not_rendered: baseline unavailable", e.Render)
			require.Contains(t, e.Diagnostics, "not_rendered: open connection")
		}
		require.Empty(t, e.Shot)
	}
	require.False(t, f.store.Summary().Crawl.StatesRendered)
	require.Equal(t, "all states refused", f.store.Summary().Crawl.StatesSkipped)
	if strings.Contains(script, "WebSocket") {
		r, b := f.rendererMode(t, "", crawlsafe.Breakable)
		p, err := r.open(f.ctx, b)
		require.NoError(t, err)
		defer p.close()
		require.True(t, r.guard.openConnection(chromedp.FromContext(p.ctx).BrowserContextID))
		require.NoError(t, p.prepare(b))
	}
}

func TestStates_CrawlTabUntouched(t *testing.T) {
	f := renderSite(t, hoverRule+`.btn.is-active{color:red}body{height:2000px}`, renderButton, nil)
	// The crawl tab shares the very same browser process and proxy as
	// the renderer. Its DOM, scroll position and storage must be untouched.
	r, b := f.renderer(t, "")
	user := r.visitor.sess
	require.NoError(t, chromedp.Run(user.Context(), chromedp.Evaluate(`(()=>{const w=document.querySelector('#__devtool_content_frame').contentWindow;w.localStorage.setItem('user','unchanged');w.scrollTo(0,233);return w.scrollY})()`, nil)))
	digest := func() [32]byte {
		var dom string
		require.NoError(t, chromedp.Run(user.Context(), chromedp.Evaluate(`(()=>{const w=document.querySelector('#__devtool_content_frame').contentWindow,d=w.document;
			const style=w.getComputedStyle(d.querySelector('#save'));
			if(w.scrollY!==233 || w.localStorage.user!=='unchanged')throw Error('user state changed');
			return JSON.stringify([d.documentElement.outerHTML,Array.from(style,k=>[k,style.getPropertyValue(k)]),w.scrollX,w.scrollY,w.localStorage])})()`, &dom)))
		return sha256.Sum256([]byte(dom))
	}
	before := digest()
	g := designlib.NewStateGraph()
	for _, e := range r.renderBundle(f.ctx, b) {
		g.Add(e)
	}
	require.Equal(t, "pure", renderFind(t, g, "self.class.is-active=on").Render)
	require.Equal(t, before, digest())
}

// Use the same proxy, guarded browser, visitor and planner for experiments
// that must stop inside a bundle (or exercise both sides of the seal).
func (f renderFixture) renderer(t *testing.T, otherOrigin string) (*stateRenderer, Bundle) {
	t.Helper()
	return f.rendererMode(t, otherOrigin, crawlsafe.Guarded)
}

func (f renderFixture) rendererMode(t *testing.T, otherOrigin string, mode crawlsafe.State) (*stateRenderer, Bundle) {
	t.Helper()
	v := &designVisitor{base: f.base, store: f.store, measureBaselines: true, state: &designCrawlState{}}
	ctx, cancel := context.WithCancel(f.ctx)
	t.Cleanup(cancel)
	g := guardedCrawl(f.base, v.blockedNav, func(reason string) { t.Log(reason); cancel() })
	g.mode = mode
	if otherOrigin != "" {
		g.origins[crawlOrigin(otherOrigin)] = true
	}
	pins, err := g.browserPins(ctx, crawlsafe.Pins{"localhost": {"127.0.0.1"}})
	require.NoError(t, err)
	v.sess = newCrawlBrowser(crawlTestProfile(t), pins)
	require.NoError(t, v.sess.Start(ctx))
	t.Cleanup(func() { v.sess.Stop(context.Background()) })
	require.NoError(t, v.sess.Run(baseMetrics()))
	v.configureStates(ctx, f.d, f.dir)
	require.NoError(t, g.install(v.sess))
	f.store.BeginCrawl([]string{"/"}, false)
	result := crawl.Run(ctx, []string{"/"}, crawl.Budget{MaxPages: 1}, v, nil)
	require.Len(t, result.Visits, 1)
	require.Empty(t, result.Visits[0].Error)
	states, components := f.store.RenderInputs()
	plan := planS2(renderSummary{states, components})
	require.NotEmpty(t, plan)
	return &stateRenderer{visitor: v, guard: g}, plan[0]
}

func TestStates_NoContaminationAcrossBundles(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	for i := range 2 {
		func() {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			require.NoError(t, p.prepare(b))
			const dirty = `localStorage.getItem("x")==="yes" || document.cookie.includes("x=yes") || document.querySelector('#save').classList.contains('dirty')`
			var changed bool
			require.NoError(t, p.evaluate(dirty, &changed))
			require.False(t, changed)
			if i == 0 {
				require.NoError(t, p.evaluate(`localStorage.setItem('x','yes');document.cookie='x=yes; path=/';document.querySelector('#save').classList.add('dirty')`, nil))
				var all bool
				require.NoError(t, p.evaluate(strings.ReplaceAll(dirty, " || ", " && "), &all))
				require.True(t, all)
			}
		}()
	}
}

func TestStates_ResetBetweenRenders(t *testing.T) {
	f := renderSite(t, hoverRule+`.btn.is-active{color:red}.btn[data-phase=open]{color:blue}
 @media(prefers-color-scheme:dark){.btn{color:purple}}
 @media(max-width:600px){.btn{color:orange}}`, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	require.Len(t, b.states, 6)
	var base renderSample
	base.png = p.capture(b.states[0], &base.evidence)
	base.sheetDigest = p.sheetDigest
	base.baseDigest = p.baseDigest
	require.Equal(t, "pure", base.evidence.Render)
	for _, s := range b.states[1:] {
		var e designlib.Evidence
		p.capture(s, &e)
		require.Equalf(t, "pure", e.Render, "state %v want %+v got %+v", s.assignment, s.witness, e.MatchedRules)
		require.NotEqual(t, base.evidence.Longhands, e.Longhands, s.assignment)
		require.True(t, p.reset(base), "reset after %v", s.assignment)
		var clean bool
		require.NoError(t, p.evaluate(`renderState.element.className==='btn'&&!renderState.element.hasAttribute('data-phase')&&!matchMedia('(prefers-color-scheme:dark)').matches && innerWidth>600`, &clean))
		require.True(t, clean)
	}
}

func TestStates_HarborAllPureOrNamed(t *testing.T) {
	designSkipIfNoBrowser(t)
	var unsafe atomic.Int32
	f := renderProxy(t, harborSite(t, &unsafe))
	// Hundreds of isolated probe contexts for repeated route examples.
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Minute)
	defer cancel()
	f.ctx = ctx
	g := f.crawl(t)
	require.Zero(t, unsafe.Load())
	planned, pure, budget, captured := 0, 0, 0, 0
	for _, counts := range g.Skipped {
		planned += counts.Planned
		captured += counts.Captured
		budget += counts.NotRendered["budget"]
		require.Empty(t, counts.RenderedImpure)
	}
	require.Equal(t, planned+captured, len(g.Evidence)+budget)
	for _, e := range g.Evidence {
		if e.Origin == "captured" {
			continue
		}
		want := "pure"
		if e.Example.Route == "/about" {
			switch e.Example.Selector {
			case "html > body > main > details > div > a":
				if e.Assignment.Value(keyboardID) == "on" {
					want = "not_rendered: not keyboard-reachable"
					break
				}
				fallthrough
			case "html > body > main > details > div":
				want = "not_rendered: not visible"
			}
		}
		require.Equal(t, want, e.Render, "%v %v %q", e.Example, e.Assignment, e.Diagnostics)
		if e.Render == "pure" {
			pure++
		}
	}
	require.Equal(t, 73, planned)
	require.Equal(t, 66, pure)
	require.Zero(t, budget)
	for _, name := range []string{"hover", "focus"} {
		require.True(t, slices.ContainsFunc(g.Evidence, func(e designlib.Evidence) bool {
			return e.Render == "pure" && slices.Contains(e.Assignment, "self.pseudo."+name+"=on") &&
				slices.ContainsFunc(e.MatchedRules, func(m designlib.MatchedRule) bool { return m.Selector == ".btn-primary:"+name })
		}), name)
	}
}

// Each child reports its fetch outcome. Waiting for both replies prevents a
// "no hits" pass when the worker never ran or the frame hadn't loaded.
func TestStates_SealCoversNewTargets(t *testing.T) {
	var worker, frame atomic.Int32
	f := renderSite(t, hoverRule, renderButton, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/worker-hit":
			worker.Add(1)
		case "/frame-hit":
			frame.Add(1)
		}
		w.WriteHeader(204)
	})
	r, b := f.renderer(t, "")
	const probe = `(async()=>{
  const code="fetch("+JSON.stringify(location.origin+"/worker-hit")+").then(()=>postMessage('sent'),()=>postMessage('blocked'))";
  const worker=new Worker(URL.createObjectURL(new Blob([code],{type:'text/javascript'})));
  const a=new Promise(resolve=>worker.onmessage=e=>resolve(e.data));
  const frame=document.createElement('iframe');
  // Exercise the seal independently of the padded-frame refusal.
  frame.style.cssText='position:absolute;left:500px;top:100px';
  const b=new Promise(resolve=>addEventListener('message',e=>{if(e.source===frame.contentWindow) resolve(e.data)}));
  frame.srcdoc="<script>fetch('/frame-hit').then(()=>parent.postMessage('sent','*'),()=>parent.postMessage('blocked','*'))<"+"/script>";
  document.body.append(frame);
  const result=await Promise.all([a,b]);
  worker.terminate();
  return result;
 })()`
	for _, sealed := range []bool{false, true} {
		func() {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			if sealed {
				require.NoError(t, p.prepare(b))
			}
			var result []string
			require.NoError(t, p.evaluate(probe, &result))
			if !sealed {
				require.Equal(t, []string{"sent", "sent"}, result)
			} else {
				require.Equal(t, []string{"blocked", "blocked"}, result)
				var e designlib.Evidence
				p.capture(b.states[0], &e)
				require.Equal(t, "impure: the page made a request", e.Render)
			}
			require.Equal(t, int32(1), worker.Load())
			require.Equal(t, int32(1), frame.Load())
		}()
	}
}

func TestStates_SealCrossSiteOOPFrame(t *testing.T) {
	designSkipIfNoBrowser(t)
	var hits atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path == "/hit" {
			hits.Add(1)
			w.WriteHeader(204)
			return
		}
		w.Header().Set("Content-Type", "text/html")
		io.WriteString(w, `<!doctype html><script>onmessage=e=>{
   if(e.data==='probe')console.error('oop reaction');
   if(e.data==='probe')fetch('/hit').then(()=>parent.postMessage('sent','*'),()=>parent.postMessage('blocked','*'))
  }</script>`)
	}))
	t.Cleanup(other.Close)
	origin := strings.Replace(other.URL, "127.0.0.1", "localhost", 1)
	f := renderSite(t, hoverRule, renderButton+`<iframe id=other src="`+origin+`/"></iframe>`, nil)
	f.base = strings.Replace(f.base, "localhost", "127.0.0.1", 1)
	require.Contains(t, f.base, "127.0.0.1")
	r, b := f.renderer(t, origin)
	const probe = `new Promise(resolve=>{
  const child=document.querySelector('#other').contentWindow;
  addEventListener('message',e=>{if(e.source===child)resolve(e.data)});
  child.postMessage('probe','*');
 })`
	for _, sealed := range []bool{false, true} {
		func() {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			id := chromedp.FromContext(p.ctx).BrowserContextID
			oop := false
			r.guard.sessions.Range(func(_, value any) bool {
				s := value.(*renderTarget)
				oop = oop || s.id == id && s.kind == "iframe" && s.isReady()
				return true
			})
			require.True(t, oop, "cross-site frame did not get its own guarded CDP target")
			if sealed {
				require.NoError(t, p.prepare(b))
			}
			var result string
			require.NoError(t, p.evaluate(probe, &result))
			if sealed {
				require.Equal(t, "blocked", result)
				require.NoError(t, p.barrier())
				require.True(t, p.console.Load(), "OOPIF console error did not reach the seal")
				require.True(t, p.request.Load(), "OOPIF request did not reach the seal")
			} else {
				require.Equal(t, "sent", result)
			}
			require.Equal(t, int32(1), hits.Load())
		}()
	}
}

func TestStates_RenderContextAndMedia(t *testing.T) {
	body := `<input type=checkbox class=peer>` + renderButton
	f := renderSite(t, `.peer:checked + .btn{color:rgb(1,2,3)}
 .btn:focus:focus-visible{color:rgb(2,3,4)}
 @media (hover:none) and (pointer:coarse){.btn{color:rgb(3,4,5)}}
 .btn:disabled:enabled{color:red}`, body, nil)
	g := f.crawl(t)
	for _, tc := range []struct {
		pairs []string
		color string
	}{
		{[]string{"sibling(.peer, adjacent).pseudo.checked=on"}, "rgb(1, 2, 3)"},
		{[]string{"self.keyboard-focus=on", "self.pseudo.focus=on"}, "rgb(2, 3, 4)"},
		{[]string{"media.hover=none", "media.pointer=coarse"}, "rgb(3, 4, 5)"},
	} {
		e := renderFind(t, g, tc.pairs...)
		require.Equalf(t, "pure", e.Render, "state %v want %+v got %+v", tc.pairs, e.Witness, e.MatchedRules)
		require.Equal(t, tc.color, e.Longhands["color"])
		require.Equal(t, slices.Contains(tc.pairs, "media.pointer=coarse"), e.Env.Touch)
	}
	// S1 rejects opposite predicates before rendering.
	require.Contains(t, f.store.States().Unsatisfiable, ".btn:disabled:enabled")
	for _, e := range g.Evidence {
		if slices.Contains(e.Assignment, "self.pseudo.disabled=on") {
			require.NotContains(t, e.Assignment, "self.pseudo.enabled=on")
		}
	}
}

func TestStates_RenderFidelityAndImpurity(t *testing.T) {
	body := renderButton + strings.Replace(onClass, "ACTION", "throw new Error('fixture reaction')", 1)
	f := renderSite(t, `.btn.is-active{color:red}.btn.is-loading{background-image:url('/notcached.png')}`, body, nil)
	r, b := f.renderer(t, "")
	g := designlib.NewStateGraph()
	for _, e := range r.renderBundle(f.ctx, b) {
		g.Add(e)
	}
	require.Equal(t, "pure", renderFind(t, g).Render)
	require.Equal(t, "impure: console error", renderFind(t, g, "self.class.is-active=on").Render)
	require.Equal(t, "impure: resource not cached", renderFind(t, g, "self.class.is-loading=on").Render)
	b.style.BG = "#abcdef"
	for _, e := range r.renderBundle(f.ctx, b) {
		if len(e.Assignment) == 0 {
			require.Equal(t, "impure: base differs", e.Render)
		} else {
			require.Contains(t, e.Diagnostics, "impure: base differs")
		}
	}
}

func TestStates_RenderResidue(t *testing.T) {
	for _, when := range []string{"apply", "reset"} {
		t.Run(when, func(t *testing.T) {
			trigger := "active"
			if when == "reset" {
				trigger = "!active && document.querySelector('#save').className==='btn'"
			}
			body := renderButton + `<script>new MutationObserver(()=>{
				const active=document.querySelector('#save').classList.contains('is-active')
				if(` + trigger + `)document.body.classList.add('residue')
			}).observe(document.querySelector('#save'),{attributes:true,attributeFilter:['class']})</script>`
			f := renderSite(t, `.btn.is-active{color:red}.btn.is-later{color:blue}.residue .btn.is-later{color:green}`, body, nil)
			r, b := f.renderer(t, "")
			r.reuse = true
			// Only the second witness would reveal the application residue.
			var active, later renderState
			for _, s := range b.states {
				switch s.witness.Selector {
				case ".btn.is-active":
					active = s
				case ".btn.is-later":
					later = s
				}
			}
			require.NotEmpty(t, active.assignment)
			require.NotEmpty(t, later.assignment)
			b.states = []renderState{b.states[0], active, later}
			out := r.renderBundle(f.ctx, b)
			if when == "apply" {
				require.Equal(t, "impure: page mutated", out[1].Render)
				require.Zero(t, r.resetFailed)
			} else {
				require.Equal(t, "pure", out[1].Render)
				require.Equal(t, 1, r.resetFailed)
			}
			require.Equal(t, "pure", out[2].Render)
			require.Equal(t, "rgb(0, 0, 255)", out[2].Longhands["color"])
		})
	}
}

func TestStates_RenderRealisation(t *testing.T) {
	// Pin 16px of padding plus a 3px outline at the origin independently of
	// platform-specific native control outlines and vertical placement.
	f := renderSite(t, `body{margin:100px 19px}.btn{display:block;outline:3px solid black;outline-offset:0;box-shadow:none}.btn.is-hidden{display:none}
	.btn[data-x="off"]{color:red}.btn[data-x="present"]{color:blue}
	.btn[data-x="absent"]{color:red}.btn[data-x="^=lit"]{color:red}.btn[data-x^="ab"]{color:red}`, renderButton, nil)
	r, b := f.renderer(t, "")
	g := designlib.NewStateGraph()
	for _, e := range r.renderBundle(f.ctx, b) {
		g.Add(e)
	}
	require.Equal(t, "pure", renderFind(t, g).Render)
	require.Zero(t, renderFind(t, g).PadRect.X)
	require.Equal(t, "not_rendered: not visible", renderFind(t, g, "self.class.is-hidden=on").Render)
	for _, value := range []string{"=off", "=present", "=absent", "=^=lit", "^=ab"} {
		e := renderFind(t, g, "self.attr.data-x="+value)
		require.Equal(t, "pure", e.Render, value)
	}
	for _, name := range []string{"unsupported-test", "popover-open"} {
		s := renderState{assignment: designlib.NewAssignment("self.pseudo." + name + "=on"), changes: []renderChange{{Anchor: "self", Kind: "pseudo", Name: name, Value: "on"}}}
		b.states = []renderState{s}
		require.Contains(t, r.renderBundle(f.ctx, b)[0].Render, "not_rendered: not realised")
	}
	b.example.Selector = "#missing"
	b.states = []renderState{{}, b.states[0]}
	failed := r.renderBundle(f.ctx, b)
	require.Equal(t, "not_rendered: example unavailable", failed[0].Render)
	require.Equal(t, "not_rendered: baseline unavailable", failed[1].Render)
	require.Contains(t, failed[1].Diagnostics, failed[0].Render)
}

func TestStates_RenderTrackedBaseline(t *testing.T) {
	var second atomic.Bool
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		filter := "none"
		if second.Load() {
			filter = "blur(2px)"
		}
		// Change only the tracked longhand. A changed stylesheet
		// would also invalidate the authored rule's identity.
		fmt.Fprintf(w, `<!doctype html><style>body{margin:100px}.btn.is-active{color:red}</style><button id=save class=btn style="filter:%s">Save</button>`, filter)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	second.Store(true)
	out := r.renderBundle(f.ctx, b)
	require.Len(t, out, 2)
	for _, e := range out {
		require.Equal(t, "impure: base differs", e.Render)
		require.Equal(t, "blur(2px)", e.Longhands["filter"])
	}
}

func TestStates_RenderLateShadowAndFreeze(t *testing.T) {
	body := renderButton + `<div id=host></div><div id=early></div><script>
	document.querySelector('#early').attachShadow({mode:'open'}).innerHTML='<style>span{transition:color 10s}</style><span>test</span>'</script>` +
		strings.Replace(onClass, "ACTION", `document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<span>changed</span>'`, 1)
	f := renderSite(t, `.btn.is-active{color:red}`, body, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	var duration string
	require.NoError(t, p.evaluate(`getComputedStyle(document.querySelector('#early').shadowRoot.querySelector('span')).transitionDuration`, &duration))
	require.Equal(t, "0s", duration)
	var e designlib.Evidence
	p.capture(b.states[1], &e)
	require.Equal(t, "impure: page mutated", e.Render)
}

func TestStates_RenderNoShots(t *testing.T) {
	// No geometry or style read distinguishes this from an opaque button.
	// The transient contribution probe must reject the empty hover.
	empty := renderSite(t, `.btn:hover{appearance:none;border:0;color:transparent;background:none}`, renderButton, nil)
	g := empty.crawlQuery(t, designQuery{States: new(true), NoShots: true})
	require.Equal(t, "not_rendered: not visible", onlyRuleWitness(t, g).Render)
	require.Empty(t, empty.store.Shots())

	f := renderSite(t, hoverRule, renderButton, nil)
	c := &designCrawlState{running: true}
	f.d.runDesignCrawl(f.ctx, c, f.store, nil, f.dir, f.base, f.origin, []string{"/"}, crawl.Budget{MaxPages: 1}, designQuery{States: new(true), NoShots: true})
	require.Empty(t, c.lastErr)
	st, err := designlib.Open(f.dir)
	require.NoError(t, err)
	require.True(t, st.Summary().Crawl.StatesRendered)
	require.Empty(t, st.Shots())
	require.NotNil(t, st.StateGraph())
	require.Equal(t, "pure", onlyRuleWitness(t, st.StateGraph()).Render)
	for _, e := range st.StateGraph().Evidence {
		if e.Origin == "rendered" {
			require.Equal(t, "pure", e.Render)
		}
		require.Empty(t, e.Shot)
	}
}

func TestStates_RenderWorkerConsole(t *testing.T) {
	body := renderButton + `<script>
		const w=new Worker(URL.createObjectURL(new Blob(["onmessage=()=>console.error('worker reaction')"],{type:'text/javascript'})))
	</script>` + strings.Replace(onClass, "ACTION", "w.postMessage(1)", 1)
	g := renderSite(t, `.btn.is-active{color:red}`, body, nil).crawl(t)
	require.Equal(t, "impure: console error", renderFind(t, g, "self.class.is-active=on").Render)
}

func TestStates_RenderCachedImage(t *testing.T) {
	var hits atomic.Int32
	f := renderSite(t, `.btn.is-active{background-image:url('/cached.svg')}`, renderButton+`<img src="/cached.svg" alt="">`, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cached.svg" {
			http.NotFound(w, r)
			return
		}
		hits.Add(1)
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		io.WriteString(w, `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="blue"/></svg>`)
	})
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	before := hits.Load()
	require.Positive(t, before)
	var e designlib.Evidence
	p.capture(b.states[1], &e)
	require.Equal(t, before, hits.Load())
	require.Equal(t, "pure", e.Render, e.Diagnostics)
	require.Contains(t, e.Longhands["background-image"], "/cached.svg")
}

func TestStates_RenderConjunctionReadback(t *testing.T) {
	for _, tc := range []struct{ rule, action, reason string }{
		{".btn.is-active", `document.querySelector('#save').classList.remove('is-active')`, "not realised self class is-active"},
		{`.btn.is-active[data-x="off"]`, `document.querySelector('#save').setAttribute('data-x','on')`, "not realised self attribute data-x"},
	} {
		body := renderButton + strings.Replace(onClass, "ACTION", tc.action, 1)
		g := renderSite(t, tc.rule+`{color:red}`, body, nil).crawl(t)
		witness := onlyRuleWitness(t, g)
		require.Equal(t, "not_rendered: "+tc.reason, witness.Render)
		require.Contains(t, witness.Diagnostics, "impure: page mutated")
	}
}

func TestStates_RenderContainerOutcomes(t *testing.T) {
	for _, tc := range []struct{ query, style, want string }{
		{"(min-width: 300px)", "max-width:200px", "not_rendered: container query unmatched"},
		{"(max-width: 50px)", "width:200px", "impure: container resize"},
		{"(min-width: 2000px)", "width:200px;text-align:right;position:fixed;left:100px;top:100px", "impure: container resize"},
		{"(height > 2px)", "height:40px", "not_rendered: container query not supported"},
	} {
		g := renderSite(t, "@container card "+tc.query+"{.btn{color:red}}", `<div style="container:card / inline-size;`+tc.style+`">`+renderButton+`</div>`, nil).crawl(t)
		require.Equal(t, tc.want, onlyRuleWitness(t, g).Render, tc.query)
	}
}

func TestStates_RenderRuleReadback(t *testing.T) {
	f := renderSite(t, `.other, .btn.is-active{color:red}`, renderButton, nil)
	r, b := f.renderer(t, "")
	require.Len(t, b.states, 2)
	require.Equal(t, int64(1), b.states[1].witness.Index)
	require.Equal(t, "pure", r.renderBundle(f.ctx, b)[1].Render)
	b.states[1].witness.Index = 0
	require.Equal(t, "not_rendered: rule not matched", r.renderBundle(f.ctx, b)[1].Render)
}

func TestStates_RenderEvidenceBudgetNoOrphan(t *testing.T) {
	var rules strings.Builder
	for i := 0; i < 100; i++ {
		fmt.Fprintf(&rules, ".btn.is-active:is(.btn,.%s%d){color:red}", strings.Repeat("a", 155), i)
	}
	f := renderSite(t, `.btn.is-active{background:red}`+rules.String(), renderButton, nil)
	r, b := f.renderer(t, "")
	r.visitor.shots = true
	require.GreaterOrEqual(t, len(b.states), 2)
	b.states = b.states[:2]
	out := r.renderBundle(f.ctx, b)
	require.Equal(t, "pure", out[0].Render)
	require.Equal(t, "not_rendered: evidence budget", out[1].Render)
	require.Empty(t, out[1].Shot)
	require.Equal(t, map[string]bool{out[0].Shot: true}, f.store.Shots())
}

func TestStates_RenderOptIn(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	var visits atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" {
			http.NotFound(w, req)
			return
		}
		if req.Header.Get("Sec-Fetch-Dest") == "document" {
			visits.Add(1)
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><html><head><link rel="icon" href="data:,"><style>body{margin:100px}.btn{background:white;color:black;width:100px;height:40px}`+hoverRule+`</style></head><body>`+renderButton+`</body></html>`)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	run := func(q designQuery, enabled bool) {
		visits.Store(0)
		state := &designCrawlState{running: true}
		f.d.runDesignCrawl(f.ctx, state, f.store, nil, f.dir, f.base, f.origin, []string{"/"}, crawl.Budget{MaxPages: 1}, q)
		require.Empty(t, state.lastErr)
		st, err := designlib.Open(f.dir)
		require.NoError(t, err)
		rec := st.Summary().Crawl
		require.Equal(t, enabled, rec.StatesRendered, "%+v", rec)
		if enabled {
			require.Empty(t, rec.StatesSkipped)
			hover := renderFind(t, st.StateGraph(), "self.pseudo.hover=on")
			require.Equal(t, "pure", hover.Render, "%q", hover.Diagnostics)
			require.Greater(t, visits.Load(), int32(1))
		} else {
			require.Equal(t, "disabled", rec.StatesSkipped)
			// The results of an earlier crawl with states stay.
			require.Equal(t, rec.StatesKept, st.StateGraph() != nil)
			require.NotEmpty(t, st.States().Families)
			require.Equal(t, int32(1), visits.Load(), "default crawl must not revisit the route for renders")
		}
	}
	run(designQuery{}, false)
	require.NoError(t, os.WriteFile(filepath.Join(f.dir, config.AgntConfigFileName), []byte("design-library { render-states true; }"), 0600))
	run(designQuery{}, false)
	require.NoError(t, config.SetProjectAllowed(f.dir, true))
	run(designQuery{}, true)
	run(designQuery{States: new(false)}, false)
}

func TestStates_R8OrdinaryCrawlTimeout(t *testing.T) {
	state := &designCrawlState{running: true}
	var rendering atomic.Bool
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" {
			http.NotFound(w, req)
			return
		}
		if state.visitedCount() > 0 {
			rendering.Store(true)
			select {
			case <-req.Context().Done():
				return
			case <-time.After(12 * time.Second):
			}
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><style>body{margin:100px}.btn:hover{color:red}</style>`+renderButton)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	f.d.runDesignCrawl(f.ctx, state, f.store, nil, f.dir, f.base, f.origin, []string{"/"}, crawl.Budget{MaxPages: 1, Timeout: 6 * time.Second}, designQuery{States: new(true)})
	require.True(t, rendering.Load())
	require.Empty(t, state.lastErr)
	require.Equal(t, "timeout", f.store.Summary().Crawl.Stopped)
	require.Equal(t, "render interrupted", f.store.Summary().Crawl.StatesSkipped)
	require.Nil(t, f.store.StateGraph())
}

func TestStates_RenderCancelBetweenBundles(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var pending atomic.Bool
	var store atomic.Pointer[designlib.Store]
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" {
			http.NotFound(w, req)
			return
		}
		if len(store.Load().Shots()) > 0 {
			pending.Store(true)
			cancel()
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><style>body{margin:100px}.btn{background:white}@media (hover:none){.btn{color:red}}</style>`+renderButton)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	store.Store(f.store)
	r, _ := f.renderer(t, "")
	r.visitor.shots = true
	require.NoError(t, f.store.Save())
	require.ErrorIs(t, r.visitor.renderStates(ctx, r.guard), context.Canceled)
	require.True(t, pending.Load(), "first bundle did not produce a shot")
	require.Empty(t, f.store.Shots())
	reopened, err := designlib.Open(f.dir)
	require.NoError(t, err)
	require.Nil(t, reopened.StateGraph())
	require.Empty(t, reopened.Shots())
	files, err := os.ReadDir(filepath.Join(designlib.Dir(f.dir), "shots"))
	require.NoError(t, err)
	require.Empty(t, files)
}

type renderIntercept struct {
	cdp.Executor
	beforeShot func()
}

func (x renderIntercept) Execute(ctx context.Context, method string, params, result any) error {
	if method == page.CommandCaptureScreenshot {
		x.beforeShot()
	}
	return x.Executor.Execute(ctx, method, params, result)
}

func TestStates_RenderObservationWindow(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton+`<canvas width="12" height="12" style="position:absolute;left:86px;top:100px"></canvas>`, nil)
	r, b := f.renderer(t, "")
	for _, tc := range []struct {
		name, script, want string
		at                 int
	}{
		{"proof", `document.styleSheets[0].deleteRule(document.styleSheets[0].cssRules.length-1)`, "not_rendered: rule not matched", 1},
		{"cssom", `document.styleSheets[0].insertRule('.unused{color:green}',document.styleSheets[0].cssRules.length)`, "impure: stylesheet changed", 1},
		{"query", `history.replaceState(null,"","?changed=1")`, "not_rendered: route changed", 1},
		{"fragment", `history.replaceState(null,"","#save")`, "not_rendered: route changed", 2},
		{"dom", `document.body.toggleAttribute("other")`, "impure: page mutated", 1},
		{"paint", `renderState.suppress=()=>false;document.querySelector('canvas').getContext('2d').fillRect(0,0,20,20)`, "not_rendered: paint proof unavailable", 2},
		{"pixels", `document.querySelector('canvas').getContext('2d').fillRect(0,0,20,20)`, "impure: unstable pixels", 2},
		{"measurement", `globalThis.statePaint=()=>({enabled:false,interactive:false,contrastReason:'changed'})`, "impure: observation changed", 1},
		{"geometry", `window.scrollBy(0,10)`, "impure: observation changed", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			if tc.name == "geometry" {
				require.NoError(t, p.evaluate("document.body.style.height='2000px'", nil))
			}
			require.NoError(t, p.prepare(b))
			calls := 0
			p.ctx = cdp.WithExecutor(p.ctx, renderIntercept{cdp.ExecutorFromContext(p.ctx), func() {
				calls++
				if calls == tc.at {
					require.NoError(t, p.evaluate(tc.script, nil))
				}
			}})
			var e designlib.Evidence
			shot := p.capture(b.states[1], &e)
			if tc.name == "paint" {
				require.Contains(t, e.Diagnostics, "impure: unstable pixels")
			}
			if tc.name == "cssom" {
				require.True(t, e.Measured())
				require.NotEmpty(t, shot)
			}
			if tc.name == "proof" {
				require.Empty(t, shot)
				require.False(t, e.Measured())
				require.Contains(t, e.Diagnostics, "impure: observation changed")
			}
			require.Equal(t, tc.want, e.Render, e.Diagnostics)
			require.True(t, p.retired)
		})
	}
}

func TestStates_RenderCaptureTimeout(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	var base, e designlib.Evidence
	require.NotEmpty(t, p.capture(b.states[0], &base))
	p.captureTimeout = time.Millisecond
	require.Empty(t, p.capture(b.states[1], &e))
	require.Equal(t, "not_rendered: capture timeout", e.Render)
	require.NotContains(t, e.Diagnostics, "not_rendered: seal incomplete")
	require.True(t, p.retired)
	require.Equal(t, "pure", base.Render)
}

func TestStates_RenderCSSOMResidue(t *testing.T) {
	for _, action := range []string{
		`document.styleSheets[0].insertRule('#save.is-later{color:green}',document.styleSheets[0].cssRules.length)`,
		`setTimeout(()=>document.styleSheets[0].insertRule('#save.is-later{color:green}',document.styleSheets[0].cssRules.length),30)`,
	} {
		f := renderSite(t, `.btn.is-active{color:red}.btn.is-later{color:blue}`, renderButton+strings.Replace(onClass, "ACTION", action, 1), nil)
		r, b := f.renderer(t, "")
		for _, reuse := range []bool{false, true} {
			r.reuse = reuse
			out := r.renderBundle(f.ctx, b)
			require.Len(t, out, 3)
			// Witnesses come in rule key order, not stylesheet order.
			active, later := out[1], out[2]
			if active.Witness.Selector != ".btn.is-active" {
				active, later = later, active
			}
			require.Equal(t, ".btn.is-active", active.Witness.Selector)
			require.Equal(t, "impure: stylesheet changed", active.Render)
			require.True(t, active.Measured())
			require.Equal(t, ".btn.is-later", later.Witness.Selector)
			require.Equal(t, "pure", later.Render)
			require.Equal(t, "rgb(0, 0, 255)", later.Longhands["color"])
		}
	}
}

func TestStates_SealWorkerLifecycle(t *testing.T) {
	for _, kind := range []string{"shared_worker", "service_worker"} {
		t.Run(kind, func(t *testing.T) {
			var hits atomic.Int32
			f := renderSite(t, hoverRule, renderButton, func(w http.ResponseWriter, req *http.Request) {
				switch req.URL.Path {
				case "/hit":
					hits.Add(1)
					w.WriteHeader(http.StatusNoContent)
				case "/probe.js":
					w.Header().Set("Content-Type", "text/javascript")
					fmt.Fprint(w, `
      const probe=port=>{console.error("probe");fetch("/hit").then(()=>port.postMessage("sent"),()=>port.postMessage("blocked"))};
      self.onconnect=e=>{const p=e.ports[0];p.onmessage=()=>probe(p);p.postMessage('ready')};
      self.onmessage=e=>probe(e.ports[0]);
     `)
				default:
					http.NotFound(w, req)
				}
			})
			r, b := f.renderer(t, "")
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			closed := false
			defer func() {
				if !closed {
					p.close()
				}
			}()
			id := chromedp.FromContext(p.ctx).BrowserContextID
			init := `new Promise(resolve=>{
     const w=new SharedWorker('/probe.js');globalThis.probePort=w.port;
     w.port.onmessage=e=>resolve(e.data)
   })`
			probe := `new Promise(resolve=>{probePort.onmessage=e=>resolve(e.data);probePort.postMessage('probe')})`
			if kind == "service_worker" {
				init = `(async()=>{
     globalThis.reg=await navigator.serviceWorker.register('/probe.js',{scope:'/'});
     const worker=reg.installing || reg.waiting || reg.active;
     if (!worker) return 'missing';
     return new Promise(resolve=>{
        function check(){ if(worker.state==='activated') resolve('ready');if(worker.state==='redundant') resolve('redundant') }
        worker.addEventListener('statechange',check);
        check()
     })
    })()`
				probe = `new Promise(resolve=>{const c=new MessageChannel();c.port1.onmessage=e=>resolve(e.data);reg.active.postMessage("probe",[c.port2])})`
			}
			eval := func(expr string) string {
				p, done := p.deadline()
				defer done()
				var value string
				err := p.evaluate(expr, &value)
				require.NoError(t, err)
				return value
			}
			require.Equal(t, "ready", eval(init))
			require.Equal(t, "sent", eval(probe))
			require.Equal(t, int32(1), hits.Load())
			var worker *renderTarget
			r.guard.sessions.Range(func(_, v any) bool {
				s := v.(*renderTarget)
				if s.kind == kind && s.id == id {
					worker = s
					return false
				}
				return true
			})
			require.NotNil(t, worker)
			require.True(t, worker.isReady())
			require.ErrorIs(t, p.prepare(b), errUnsupportedWorker)
			require.ErrorIs(t, p.barrier(), errUnsupportedWorker)
			require.False(t, worker.sealed.Load())
			require.Equal(t, int32(1), hits.Load())
			p.close()
			closed = true
			_, sealed := r.guard.sealed.Load(id)
			require.False(t, sealed)
			parent := r.visitor.sess.Context()
			ids, err := target.GetBrowserContexts().Do(cdp.WithExecutor(parent, chromedp.FromContext(parent).Browser))
			require.NoError(t, err)
			require.NotContains(t, ids, id)
			select {
			case <-worker.detached:
			case <-time.After(5 * time.Second):
				t.Fatal("worker remained attached after context disposal")
			}
		})
	}
}

func TestStates_RenderClippingMotionVisibility(t *testing.T) {
	f := renderSite(t, `
 .btn.is-hidden{visibility:hidden}
 .btn.is-edge{position:fixed;left:-10px}
 .btn.is-ring{position:fixed;left:10px;outline:15px solid red}
 .btn.is-motion::before{content:'m';animation:pulse 10s infinite!important}
 @keyframes pulse{to{opacity:0}}
 .wrap:has(.is-cut){overflow:hidden;width:60px}
 .wrap:has(.is-tight){overflow:hidden;width:100px}
 .btn.is-cut,.btn.is-tight{color:red}
 `, `<div class=wrap>`+renderButton+`</div>`, nil)
	g := f.crawl(t)
	ring := renderFind(t, g, "self.class.is-ring=on")
	require.Equal(t, "pure", ring.Render)
	require.Contains(t, ring.Clamped, "left")
	for class, want := range map[string]string{
		"is-hidden": "not visible", "is-edge": "clipped by frame or ancestor",
		"is-cut":   "clipped by frame or ancestor",
		"is-tight": "incomplete padding", "is-motion": "motion not suppressed",
	} {
		e := renderFind(t, g, "self.class."+class+"=on")
		require.Equal(t, "not_rendered: "+want, e.Render, class)
		require.Empty(t, e.Shot)
	}
}

func TestStates_RenderCompoundAndContext(t *testing.T) {
	f := renderSite(t, `
 .peer:checked ~ .btn{color:rgb(1,2,3)}
 .group.is-open > .group >
   .btn {color:rgb(2,3,4)}
 @media (width >= 400px) and (width < 600px) {
   .btn.is-mid {color:rgb(3,4,5)}
 }
 @media (width > 0) { @media (width < 550px) {
   .btn.is-narrow {color:rgb(4,5,6)}
 }}
 @supports (display:
   grid) { .btn.is-grid {color:rgb(5,6,7)} }
 @container (min-width:
   300px) { .btn.is-centered {color:rgb(6,7,8)} }
 `, `<div class=group style="container-type:inline-size;width:200px;text-align:center"><div class=group style="container-type:scroll-state"><input type=checkbox class=peer><span></span>`+renderButton+`</div></div>`, nil)
	g := f.crawl(t)
	for i, pair := range []string{"sibling(.peer, general).pseudo.checked=on", "ancestor(.group).class.is-open=on", "self.class.is-mid=on", "self.class.is-narrow=on", "self.class.is-grid=on", "self.class.is-centered=on"} {
		var hits int
		for _, e := range g.Evidence {

			if e.Witness == nil || !slices.Contains(e.Assignment, pair) {
				continue
			}
			hits++
			require.Equal(t, "pure", e.Render, "%s %+v %+v", pair, e.Witness, e.MatchedRules)
			require.Equal(t, fmt.Sprintf("rgb(%d, %d, %d)", i+1, i+2, i+3), e.Longhands["color"], pair)
			if i == 2 {
				require.Equal(t, 599, e.Env.ViewportW)
			}
			if i == 3 {
				require.Equal(t, 549, e.Env.ViewportW)
			}
		}
		require.Equal(t, 1, hits, "%s %+v", pair, g.Evidence)
	}
}

func TestStates_RenderSettledBaselineAfterRetirement(t *testing.T) {
	var loads atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" {
			http.NotFound(w, req)
			return
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><style>body{margin:100px;padding-top:1200px}.btn.is-hidden{display:none}.btn.is-active{color:red}</style>`+renderButton)
		if req.Header.Get("Sec-Fetch-Dest") == "iframe" && loads.Add(1) == 3 {
			fmt.Fprint(w, `<script>addEventListener('scroll',()=>{document.styleSheets[0].insertRule('#save{filter:blur(2px)}')},{once:true})</script>`)
		}
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	r.reuse = true
	require.Len(t, b.states, 3)
	if b.states[1].witness.Selector != ".btn.is-hidden" {
		b.states[1], b.states[2] = b.states[2], b.states[1]
	}
	out := r.renderBundle(f.ctx, b)
	require.Equal(t, int32(3), loads.Load())
	require.Equal(t, "pure", out[0].Render)
	require.Equal(t, "not_rendered: not visible", out[1].Render)
	require.Equal(t, "not_rendered: baseline mismatch", out[2].Render)
	require.Contains(t, out[2].Diagnostics, "impure: base differs")
}

func TestStates_RenderObserverBoundaries(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	var why string
	require.NoError(t, p.evaluate(`renderState.apply([{Anchor:'invalid',Kind:'class',Name:'x',Value:'on'}]).reason`, &why))
	require.Equal(t, "not forceable", why)
	var mutated bool
	require.NoError(t, p.evaluate(`(()=>{const ui=document.querySelector(':root > div#__devtool-root');if(ui?.shadowRoot)ui.shadowRoot.append(document.createElement('span'));
 renderState.apply([{Anchor:'self',Kind:'attr',Name:'data-Foo',Value:'yes',Operation:'='}]);
 if(renderState.element.getAttribute('data-foo')!=='yes')throw Error('not applied');
 return renderState.watch().mutated})()`, &mutated))
	require.False(t, mutated)
}

func TestStates_RenderScrolledAndFixed(t *testing.T) {
	f := renderSite(t, `
 html{overflow-x:hidden;overflow-y:scroll} body{padding-top:1400px}
 .btn.is-fixed,.btn.is-contained{position:fixed;top:100px;left:100px}
 .wrap:has(.is-fixed),.wrap:has(.is-contained){overflow:hidden;width:60px;height:50px}
 .wrap:has(.is-contained){contain:layout}
 .wrap:has(.is-scaled){width:80px;overflow:hidden;padding:20px}
 body:has(.is-scaled){transform:scale(.5)}
 .wrap:has(.is-transparent){opacity:0}
 .btn.is-scaled,.btn.is-transparent{color:red}
 `, `<div class="wrap">`+renderButton+`</div>`, nil)
	g := f.crawl(t)
	require.Equal(t, "pure", renderFind(t, g).Render)
	for name, want := range map[string]string{"fixed": "pure", "contained": "not_rendered: clipped by frame or ancestor", "scaled": "not_rendered: transformed ancestor", "transparent": "not_rendered: not visible"} {
		e := renderFind(t, g, "self.class.is-"+name+"=on")
		require.Equal(t, want, e.Render, name)
	}
}

func TestStates_RenderNestedFrame(t *testing.T) {
	f := renderSite(t, hoverRule, `<button class=btn><iframe width=40 height=20 srcdoc="<script>setInterval(()=>document.body.toggleAttribute('x'),20)</script>"></iframe></button>`, nil)
	g := f.crawl(t)
	for _, e := range g.Evidence {
		if e.Origin == "captured" {
			continue
		}
		// Focusability is checked before any geometry or frame read.
		if e.Intent == "probe" && slices.Contains(e.Assignment, "self.keyboard-focus=on") {
			if len(e.Env.Media) > 0 && e.Render != "not_rendered: not keyboard-reachable" {
				require.Equal(t, "not_rendered: media baseline unavailable", e.Render)
				require.Contains(t, e.Diagnostics, "not_rendered: unobserved frame")
			} else {
				require.Contains(t, []string{"not_rendered: not keyboard-reachable", "not_rendered: unobserved frame"}, e.Render)
			}
		} else {
			require.Equal(t, "not_rendered: unobserved frame", e.Render)
		}
		require.Empty(t, e.Shot)
	}
}

func TestStates_RenderContainerIntersection(t *testing.T) {
	f := renderSite(t, `
 @container card (min-width: 300px){.btn{color:red}}
 @container card (max-width: 400px){@container (min-width: 300px){.btn{background:blue}}}
 @container card (min-width: 300px){@container (max-width: 400px){.btn{border-color:red}}}
 @container outer (min-width: 600px){@container card (max-width: 400px){.btn{outline-color:blue}}}
 `, `<div style="container:outer / inline-size"><div style="container:card / inline-size;box-sizing:border-box;padding:22px;border:4px solid">`+renderButton+`</div></div>`, nil)
	g := f.crawl(t)
	witnesses := 0
	for _, e := range g.Evidence {
		if e.Example.Selector == "#save" && e.Witness != nil {
			witnesses++
			require.Equal(t, "pure", e.Render, "%+v", e.Witness)
		}
	}
	require.Equal(t, 4, witnesses)
}

func TestStates_RenderAttributePreservation(t *testing.T) {
	f := renderSite(t, hoverRule, `<button class=btn data-state="open pinned">Save</button>`, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	for _, tc := range []struct{ op, value, want string }{
		{"~=", "open", "open pinned"}, {"^=", "op", "open pinned"}, {"$=", "ned", "open pinned"},
		{"*=", "pin", "open pinned"}, {"~=", "busy", "open pinned busy"},
	} {
		s := renderState{changes: []renderChange{{Anchor: "self", Kind: "attr", Name: "data-state", Operation: tc.op, Value: tc.value}}}
		require.Empty(t, p.apply(s, &designlib.Evidence{Env: p.env}))
		var got, why string
		require.NoError(t, p.evaluate("renderState.element.getAttribute('data-state')", &got))
		require.Equal(t, tc.want, got)
		require.NoError(t, p.evaluate("renderState.verify()", &why))
		require.Empty(t, why)
		if tc.value == "busy" {
			require.NoError(t, p.evaluate("renderState.element.setAttribute('data-state','busy');renderState.verify()", &why))
			require.Contains(t, why, "not realised")
		}
		require.NoError(t, p.evaluate("renderState.reset()", nil))
	}
}

func TestStates_RenderNoShotsVisualBaseline(t *testing.T) {
	var loads atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" {
			http.NotFound(w, req)
			return
		}
		label := "Save"
		if req.Header.Get("Sec-Fetch-Dest") == "iframe" && loads.Add(1) == 3 {
			label = "Lost"
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, `<!doctype html><style>body{margin:100px}.btn{width:120px;height:40px}.btn.is-first{color:red}.btn.is-next{color:blue}.btn.is-last{color:green}</style><button class="btn">%s</button>`, label)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	require.False(t, r.visitor.shots)
	out := r.renderBundle(f.ctx, b)
	require.Len(t, out, 4)
	require.Equal(t, int32(4), loads.Load())
	for i, e := range out {
		want := "pure"
		if i == 2 {
			want = "not_rendered: baseline mismatch"
		}
		require.Equal(t, want, e.Render, "%d %+v", i, e.Diagnostics)
		require.NotEmpty(t, e.Env.Chrome)
		require.Positive(t, e.Env.ViewportW)
		require.Empty(t, e.Shot)
	}
	require.Empty(t, f.store.Shots())
}

func TestStates_RenderDocumentEdge(t *testing.T) {
	g := renderSite(t, `body{margin:0}.btn.is-visible{margin:100px}`, renderButton, nil).crawl(t)
	e := renderFind(t, g)
	require.Equal(t, "pure", e.Render)
	require.ElementsMatch(t, []string{"left", "top"}, e.Clamped)
	require.NotEmpty(t, e.Shot)
	require.Equal(t, "pure", renderFind(t, g, "self.class.is-visible=on").Render)
}

func TestStates_RenderVisibleWitnessAfterBaseRefusal(t *testing.T) {
	for _, tc := range []struct{ name, css, reason string }{

		{"hidden", `body{opacity:0}body:has(.is-visible){opacity:1}.btn.is-visible{color:red}`, "not visible"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := renderSite(t, tc.css, renderButton, nil).crawl(t)
			require.Equal(t, "not_rendered: "+tc.reason, renderFind(t, g).Render)
			require.Equal(t, "pure", renderFind(t, g, "self.class.is-visible=on").Render)
			require.Empty(t, g.Edges)
		})
	}
}

func TestStates_SealWitnessSocket(t *testing.T) {
	var hits atomic.Int32
	body := renderButton + strings.Replace(onClass, "ACTION", `window.socket=new WebSocket('ws://'+location.host+'/socket')`, 1)
	f := renderSite(t, `.btn.is-first{color:red}.btn.is-active{color:blue}.btn.is-later{color:green}`, body, func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/socket" {
			hits.Add(1)
			u := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
			if c, err := u.Upgrade(w, req, nil); err == nil {
				c.Close()
			}
		}
	})
	g := f.crawl(t)
	require.Zero(t, hits.Load())
	require.Equal(t, "pure", renderFind(t, g).Render)
	for _, name := range []string{"first", "later"} {
		e := renderFind(t, g, "self.class.is-"+name+"=on")
		require.Equal(t, "pure", e.Render)
		require.NotEmpty(t, e.Shot)
	}
	require.Equal(t, "impure: the page made a request", renderFind(t, g, "self.class.is-active=on").Render)
}

// The third navigation is the first replacement context. Its pre-existing
// channel must neither revoke the earlier captures nor prevent reopening.
func TestStates_SealRefusalScopedToContext(t *testing.T) {
	var loads atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, `<!doctype html><style>body{margin:100px}.btn.is-first{color:red}.btn.is-next{color:blue}.btn.is-last{color:green}</style>`+renderButton)
			if req.Header.Get("Sec-Fetch-Dest") == "iframe" && loads.Add(1) == 3 {
				fmt.Fprint(w, `<script>window.stream=new EventSource('/events')</script>`)
			}
		case "/events":
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: open\n\n")
			w.(http.Flusher).Flush()
			select {
			case <-req.Context().Done():
			case <-time.After(time.Minute):
			}
		default:
			http.NotFound(w, req)
		}
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	r.visitor.shots = true
	out := r.renderBundle(f.ctx, b)
	require.Len(t, out, 4)
	require.Equal(t, int32(4), loads.Load())
	require.Equal(t, "not_rendered: open connection", out[2].Render)
	require.NotEmpty(t, out[2].Env.Chrome)
	require.Empty(t, out[2].Shot)
	for _, i := range []int{0, 1, 3} {
		require.Equal(t, "pure", out[i].Render)
		require.NotEmpty(t, out[i].Shot)
	}
}

func TestStates_ToggleCoverage(t *testing.T) {
	const css = `
 .toggle{position:relative;width:40px;height:22px;border:0;border-radius:999px;background:#cfd5df}
 .toggle::after,.toggle span::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:white}
 .toggle:has(span)::after{content:none}
 .toggle:hover{background:blue}
 #veil::after{content:"";position:fixed;inset:0;z-index:10;background:black;pointer-events:none}
 `
	for _, tc := range []struct{ name, child, sibling, want string }{
		{"knob", "", "", "pure"},
		{"nested knob", "<span></span>", "", "pure"},
		{"overlay", "", "<div id=veil></div>", "not_rendered: covered by #veil"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := `<button class="toggle" id="save" role="switch" aria-checked="false">` + tc.child + "</button>" + tc.sibling
			g := renderSite(t, css, body, nil).crawl(t)
			for _, e := range []designlib.Evidence{renderFind(t, g), renderFind(t, g, "self.pseudo.hover=on")} {
				require.Equal(t, tc.want, e.Render, e.Diagnostics)
			}
		})
	}
}

func TestStates_R4Paint(t *testing.T) {
	f := renderSite(t, `
 .btn.is-big{transform:scale(2);box-shadow:20px 0 20px red}
 .btn.is-cover,.btn.is-pass{color:red}
 body:has(.is-pass) #veil{position:fixed;inset:0;z-index:10;background:black;pointer-events:none}
 body:has(.is-cover) #veil{position:fixed;inset:0;z-index:10;background:black}
 .btn.is-round{color:green;outline:none;outline-offset:100px}
 .card:has(.is-round){overflow:hidden;border-radius:12px;padding:40px}
 `, "<div class=card>"+renderButton+"</div><div id=veil></div>", nil)
	g := f.crawl(t)
	for k, want := range map[string]string{"big": "not_rendered: transformed subject", "cover": "not_rendered: covered by #veil", "pass": "not_rendered: covered by #veil", "round": "pure"} {
		t.Run(k, func(t *testing.T) { require.Equal(t, want, renderFind(t, g, "self.class.is-"+k+"=on").Render) })
	}
}

func TestStates_R4Size(t *testing.T) {
	for _, q := range []string{"(min-width:300px)", "(50px < width < 500px)"} {
		t.Run(q, func(t *testing.T) {
			g := renderSite(t, `.wrap{container:card / inline-size;width:200px}.wrap[style] .btn{background:red}
 @container card `+q+`{.btn{color:blue}}`, "<div class=wrap>"+renderButton+"</div>", nil).crawl(t)
			e := onlyRuleWitness(t, g)
			require.Equal(t, "pure", e.Render, e.Diagnostics)
			require.Equal(t, "rgb(255, 255, 255)", e.Longhands["background-color"])
		})
	}
}

func TestStates_R4Exclusive(t *testing.T) {
	f := renderSite(t, ".btn.btn--lg{color:red}", strings.Replace(renderButton, "btn", "btn btn--sm", 1), nil)
	r, _ := f.renderer(t, "")
	states, components := f.store.RenderInputs()
	states.Exclusive = [][]string{{"btn--sm", "btn--lg"}}
	b := planS2(renderSummary{states, components})[0]
	out := r.renderBundle(f.ctx, b)
	require.Len(t, out, 2)
	require.Equal(t, "not_rendered: exclusive classes btn--sm btn--lg", out[1].Render)
}

func TestStates_R4Channels(t *testing.T) {
	var ws, events atomic.Int32
	f := renderSite(t, hoverRule, renderButton, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/socket":
			ws.Add(1)
			u := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}
			if c, err := u.Upgrade(w, r, nil); err == nil {
				c.Close()
			}
		case "/events":
			events.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: open\n\n")
		default:
			http.NotFound(w, r)
		}
	})
	r, b := f.renderer(t, "")
	for _, worker := range []bool{false, true} {
		t.Run(fmt.Sprint(worker), func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			p, done := p.deadline()
			defer done()
			script := `async()=>{const code="try{const ws=new WebSocket.prototype.constructor('ws://"+location.host+"/socket');}catch{} try{const es=new EventSource.prototype.constructor('"+location.origin+"/events'); es.onmessage=()=>es.close();}catch{}";
 if(!` + fmt.Sprint(worker) + `){eval(code);return 'ran'}
 const w=new Worker(URL.createObjectURL(new Blob([code+"postMessage('ran')"],{type:'text/javascript'})));
 return new Promise(resolve=>w.onmessage=e=>resolve(e.data))}`
			for _, sealed := range []bool{false, true} {
				if sealed {
					require.NoError(t, p.prepare(b))
				}
				var result string
				require.NoError(t, p.evaluate("("+script+")()", &result))
				require.Equal(t, "ran", result)
				require.NoError(t, p.evaluate("renderState.settle(300)", nil))
				if sealed {
					require.NoError(t, p.barrier())
					require.True(t, p.request.Load())
					require.Zero(t, ws.Load(), "WebSocket reached server")
					require.Zero(t, events.Load(), "EventSource reached server")
				} else {
					require.Positive(t, ws.Swap(0))
					require.Positive(t, events.Swap(0))
				}
			}
		})
	}
}

func TestStates_R4BaselineCSS(t *testing.T) {
	var loads atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/" {
			http.NotFound(w, req)
			return
		}
		color := "red"
		if req.Header.Get("Sec-Fetch-Dest") == "iframe" && loads.Add(1) == 3 {
			color = "lime"
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, `<!doctype html><style>body{margin:100px}.btn.is-first{color:red}.btn.is-next{color:%s}</style>%s`, color, renderButton)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	out := r.renderBundle(f.ctx, b)
	require.Len(t, out, 3)
	require.Equal(t, "pure", out[0].Render)
	require.Equal(t, "pure", out[1].Render)
	require.Equal(t, "not_rendered: baseline mismatch", out[2].Render)
}

func TestStates_R4PostProof(t *testing.T) {
	f := renderSite(t, `@container card (min-width:300px){.btn{color:red}}`, `<div style="container:card / inline-size;width:200px">`+renderButton+"</div>", nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	calls := 0
	p.ctx = cdp.WithExecutor(p.ctx, renderIntercept{cdp.ExecutorFromContext(p.ctx), func() {
		calls++
		if calls == 1 {
			require.NoError(t, p.evaluate(`document.querySelector('#save').parentElement.style.maxWidth='10px'`, nil))
		}
	}})
	var e designlib.Evidence
	require.Empty(t, p.capture(b.states[1], &e))
	require.Equal(t, 3, calls)
	require.Equal(t, "not_rendered: container query unmatched", e.Render)
}

func TestStates_R4ComposedAncestry(t *testing.T) {
	f := renderSite(t, hoverRule, `<div id=host style="container:card / inline-size;transform:translateX(5px)">`+renderButton+`</div>
 <script>document.querySelector('#host').attachShadow({mode:'open'}).innerHTML='<section class=wrap style="container:inner / inline-size;overflow:hidden;width:40px"><slot></slot></section>'</script>`, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	var clipped bool
	require.NoError(t, p.evaluate("renderState.geometry().clipped", &clipped))
	require.True(t, clipped)
	var result string
	require.NoError(t, p.evaluate(`renderState.apply([{Kind:"class",Anchor:"ancestor(.wrap)",Path:":scope *",Name:"large",Value:"on"}]).reason||""`, &result))
	require.Empty(t, result)
	var transformed bool
	require.NoError(t, p.evaluate("renderState.geometry().transformed", &transformed))
	require.True(t, transformed)
	require.NoError(t, p.evaluate(`renderState.apply([{Kind:"container",Anchor:"inner",MinWidth:200,MaxWidth:400},{Kind:"container",Anchor:"card",MinWidth:300,MaxWidth:500}]).reason||""`, &result))
	require.Empty(t, result)
	require.NoError(t, p.evaluate(`renderState.containers.map(n=>n.className||n.id).join(',')`, &result))
	require.Equal(t, "wrap large,host", result)
	require.NoError(t, p.evaluate(`document.querySelector("#save").assignedSlot.animate([{opacity:0},{opacity:1}],10000);renderState.motion()`, &transformed))
	require.True(t, transformed)
	// Move the same retained subject inside the root, with no assigned slot.
	require.NoError(t, p.evaluate(`(()=>{
 const host=document.querySelector("#host");
 host.shadowRoot.append(renderState.element);
 host.animate([{opacity:0},{opacity:1}],10000);
 return renderState.geometry().transformed && renderState.motion() &&
   !renderState.apply([{Kind:"class",Anchor:"ancestor(#host)",Path:":scope > *",Name:"active",Value:"on"}]).reason &&
   host.classList.contains("active");
 })()`, &transformed))
	require.True(t, transformed)
}

func TestStates_RenderSizingSelectorCollision(t *testing.T) {
	f := renderSite(t, `.wrap{container:card / inline-size;width:200px}@container card (min-width:300px){.btn{color:red}}`, "<div class=wrap>"+renderButton+"</div><span></span>", nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	// Deliberately target the generated attribute from an author selector
	// whose subject is neither the example nor the container.
	require.NoError(t, p.evaluate(`(()=>{
 const sheet=document.adoptedStyleSheets.at(-1);
 document.styleSheets[0].insertRule(sheet.cssRules[0].selectorText+" + span{color:green}");
 })()`, nil))
	var e designlib.Evidence
	require.Empty(t, p.capture(b.states[1], &e))
	require.Equal(t, "not_rendered: container not sizable", e.Render)
}

func TestStates_SealWebTransportConstructor(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	// Use the app's main world where the guard installed its constructor.
	var result string
	require.NoError(t, chromedp.Evaluate(`(()=>{try{
 new (document.querySelector('#__devtool_content_frame').contentWindow.WebTransport)('https://127.0.0.1/');
 return 'opened'
 }catch(e){return e.name}})()`, &result).Do(p.ctx))
	require.Equal(t, "SecurityError", result)
	require.NoError(t, p.barrier())
	require.True(t, p.request.Load())
}

func TestStates_RenderLoadConsoleFence(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	// Deliver an already queued load error just as the guard drains the
	// main target. The next error belongs to the observation itself.
	c := chromedp.FromContext(p.ctx)
	var main *renderTarget
	r.guard.sessions.Range(func(_, v any) bool {
		s := v.(*renderTarget)
		if s.target == c.Target.TargetID {
			main = s
			return false
		}
		return true
	})
	require.NotNil(t, main)
	flush := main.flush
	main.flush = func(done func() error) error {
		p.console.Store(true)
		return flush(done)
	}
	require.NoError(t, p.prepare(b))
	main.flush = flush
	require.False(t, p.console.Load())
	// A target evaluation reply cannot overtake its earlier console events.
	for range 10 {
		require.NoError(t, p.evaluate(`console.error("during observation")`, nil))
		require.True(t, p.console.Swap(false))
	}
	require.NoError(t, p.evaluate(`console.error("last")`, nil))
	var e designlib.Evidence
	p.capture(b.states[0], &e)
	require.Equal(t, "impure: console error", e.Render)
}

func TestStates_RenderOpenRootMotionAndSVG(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton+`<div id=host></div><svg><rect id=icon width=30 height=30 /></svg>
 <script>const root=document.querySelector('#host').attachShadow({mode:'open'});
 root.innerHTML='<span>moving</span>';
 root.querySelector('span').animate([{opacity:1},{opacity:0}],{duration:10000,iterations:Infinity})</script>`, nil)
	r, b := f.renderer(t, "")
	for _, selector := range []string{"#host", "#icon"} {
		t.Run(selector, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			b.example.Selector = selector
			require.NoError(t, p.prepare(b))
			var ok bool
			if selector == "#host" {
				require.NoError(t, p.evaluate("renderState.motion()", &ok))
			} else {
				// HTML folds ASCII capitals. SVG preserves the supplied name.
				require.NoError(t, p.evaluate(`(()=>{
 renderState.apply([{Kind:"attr",Anchor:"self",Name:"data-Foo",Operation:"=",Value:"x"}]);
 return renderState.element.hasAttribute('data-Foo') && !renderState.watch().mutated
 })()`, &ok))
			}
			require.True(t, ok)
		})
	}
}

func TestStates_EmptyCrawlAccounting(t *testing.T) {
	f := renderSite(t, "", "<p>No controls</p>", nil)
	state := &designCrawlState{running: true}
	f.d.runDesignCrawl(f.ctx, state, f.store, nil, f.dir, f.base, f.origin, []string{"/"}, crawl.Budget{MaxPages: 1}, designQuery{States: new(true)})
	require.Empty(t, state.lastErr)
	st, err := designlib.Open(f.dir)
	require.NoError(t, err)
	require.Nil(t, st.StateGraph())
	require.False(t, st.Summary().Crawl.StatesRendered)
	require.Equal(t, "no eligible states", st.Summary().Crawl.StatesSkipped)
}

func TestStates_RecordRoute(t *testing.T) {
	var redirect atomic.Bool
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/" && redirect.Load() {
			http.Redirect(w, req, "/other", http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><style>body{margin:100px}`+hoverRule+`</style>`+renderButton)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	redirect.Store(true)
	out := r.renderBundle(f.ctx, b)
	require.Equal(t, "not_rendered: route changed", out[0].Render)
	require.Equal(t, "not_rendered: baseline unavailable", out[1].Render)
	redirect.Store(false)
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	require.NoError(t, p.evaluate(`history.replaceState(null,"","/same-looking")`, nil))
	var e designlib.Evidence
	p.capture(b.states[1], &e)
	require.Equal(t, "not_rendered: route changed", e.Render)
}

func TestStates_RefusedBaseStyle(t *testing.T) {
	var filter atomic.Bool
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		style := ""
		if filter.Load() {
			style = "filter:blur(2px)"
		}
		// Document edges clamp the screenshot. An ancestor clip actually
		// prevents capturing the base's padding, but leaves .is-show room.
		fmt.Fprintf(w, `<!doctype html><style>div{overflow:hidden;padding:4px}.btn.is-show{margin:100px}</style><div><button class=btn style="%s">Save</button></div>`, style)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	filter.Store(true)
	out := r.renderBundle(f.ctx, b)
	require.Equal(t, "not_rendered: incomplete padding", out[0].Render)
	require.Contains(t, out[0].Diagnostics, "impure: base differs")
	require.Empty(t, out[0].Longhands)
	require.Equal(t, "blur(2px)", r.base.evidence.Longhands["filter"])
	require.Equal(t, "impure: base differs", out[1].Render)
	filter.Store(false)
	b.states = b.states[1:]
	require.Equal(t, "not_rendered: baseline mismatch", r.renderBundle(f.ctx, b)[0].Render)
}

func TestStates_ReplacementEligibility(t *testing.T) {
	f := renderSite(t, hoverRule, `<div id=wrap>`+renderButton+`</div>`, nil)
	r, b := f.renderer(t, "")
	b.states = b.states[:1]
	require.Equal(t, "pure", r.renderBundle(f.ctx, b)[0].Render)
	for _, tc := range []struct {
		name, script, reason string
		shots                int
	}{
		{"padding", `document.querySelector('#wrap').style.overflow='hidden'`, "not_rendered: incomplete padding", 0},
		{"motion", `renderState.element.animate([{opacity:1},{opacity:1}],10000);true`, "not_rendered: motion not suppressed", 0},
		{"readback", `renderState.element.style.color="red"`, "impure: observation changed", 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			require.NoError(t, p.prepare(b))
			if tc.shots == 0 {
				require.NoError(t, p.evaluate(tc.script, nil))
			}
			calls := 0
			p.ctx = cdp.WithExecutor(p.ctx, renderIntercept{cdp.ExecutorFromContext(p.ctx), func() {
				calls++
				if calls == 2 {
					require.NoError(t, p.evaluate(tc.script, nil))
				}
			}})
			var e designlib.Evidence
			p.observe(renderState{}, &e, &r.base)
			require.Equal(t, tc.shots, calls)
			if tc.name == "motion" {
				require.Equal(t, tc.reason, e.Render, e.Diagnostics)
				return
			}
			require.Equal(t, "not_rendered: baseline mismatch", e.Render, e.Diagnostics)
			require.Contains(t, e.Diagnostics, tc.reason)
		})
	}
}

func TestStates_R6AuthoredRule(t *testing.T) {
	f := renderSite(t, hoverRule+".btn:hover{color:blue}", renderButton+"<style>"+hoverRule+"</style>", nil)
	r, b := f.renderer(t, "")
	require.Len(t, b.states, 4)
	out := r.renderBundle(f.ctx, b)
	sources := map[string]bool{}
	for _, e := range out[1:] {
		require.Equal(t, "pure", e.Render, e.Diagnostics)
		require.NotEmpty(t, e.Witness.RuleKey)
		var proof []string
		for _, m := range e.MatchedRules {
			if e.Witness.SameSelector(m) {
				proof = append(proof, m.Source)
			}
		}
		require.Len(t, proof, 1)
		require.NotEmpty(t, proof[0])
		sources[proof[0]] = true
	}
	require.Len(t, sources, 3)
	b.states = b.states[:2]
	b.states[1].witness.RuleKey = "different-sheet"
	require.Equal(t, "not_rendered: rule not matched", r.renderBundle(f.ctx, b)[1].Render)
}

func TestStates_R6LinkedMedia(t *testing.T) {
	f := renderSite(t, "", `<link rel="stylesheet" href="/style.css" media="screen">`+renderButton, func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		fmt.Fprint(w, "@supports (display: grid){"+hoverRule+"}")
	})
	r, b := f.renderer(t, "")
	out := r.renderBundle(f.ctx, b)
	require.Len(t, out, 2)
	require.Equal(t, "pure", out[1].Render, out[1].Diagnostics)
	require.Equal(t, []string{"@media screen", "@supports (display: grid)"}, out[1].Witness.At)
}

func TestStates_R6ContainerReadback(t *testing.T) {
	f := renderSite(t, `.unused { > .child { color:blue } }
    .box{container:card / inline-size;box-sizing:border-box;padding:18px;border:2px solid}
    @container card (min-width: 200px){.btn{color:red}}`, `<section style="width:440px"><div style="display:contents"><div class=box>`+renderButton+`</div></div></section>`, nil)
	r, _ := f.renderer(t, "")
	states, components := f.store.RenderInputs()
	var buttons []Bundle
	for _, b := range planS2(renderSummary{states, components}) {
		if b.example.Selector == "#save" {
			buttons = append(buttons, b)
		}
	}
	require.Len(t, buttons, 1)
	b := buttons[0]
	require.Len(t, b.states, 2, "%+v", states)
	for _, constrained := range []bool{false, true} {
		p, err := r.open(f.ctx, b)
		require.NoError(t, err)
		defer p.close()
		// Model an inactive import in the isolated world, including on
		// Chrome versions that expose a sheet for disabled imports.
		require.NoError(t, p.evaluate(`(()=>{
			const style=document.createElement('style');
			style.textContent='@import url("data:text/css,") supports(not (display:block));';
			document.head.append(style);
			const rule=style.sheet.cssRules[0];
			if (!(rule instanceof CSSImportRule)) throw Error('missing import');
			Object.defineProperty(rule,'styleSheet',{value:null});
		})()`, nil))
		if constrained {
			require.NoError(t, p.evaluate(`document.querySelector('.box').style.minWidth='400px'`, nil))
		}
		require.NoError(t, p.prepare(b))
		var e designlib.Evidence
		p.capture(b.states[1], &e)
		if constrained {
			require.Equal(t, "not_rendered: not realised container size", e.Render)
		} else {
			require.Equal(t, "pure", e.Render, e.Diagnostics)
			var width int
			require.NoError(t, p.evaluate(`document.querySelector('.box').offsetWidth`, &width))
			require.Equal(t, 340, width)
		}
	}
}

func TestStates_R6DynamicConflict(t *testing.T) {
	f := renderSite(t, `.btn.is-active{color:red}`, renderButton+strings.Replace(onClass, "ACTION", `document.querySelector('#save:not(.is-other)')?.classList.add("is-other")`, 1), nil)
	r, _ := f.renderer(t, "")
	states, components := f.store.RenderInputs()
	states.Exclusive = [][]string{{"is-active", "is-absent", "is-other"}}
	b := planS2(renderSummary{states, components})[0]
	out := r.renderBundle(f.ctx, b)
	require.Equal(t, "not_rendered: exclusive classes is-active is-other", out[1].Render)
	require.Contains(t, out[1].Diagnostics, "impure: page mutated")
}

func TestStates_R6ViewportBounds(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	// Model reserved scrollbars even on overlay-scrollbar headless hosts.
	var limits []int
	require.NoError(t, p.evaluate(`(()=>{
        Object.defineProperties(document.documentElement,{clientWidth:{value:300},clientHeight:{value:400}});
        const b=renderState.geometry();
        return [b.right-b.left,b.bottom-b.top]
    })()`, &limits))
	require.Equal(t, []int{300, 400}, limits)
	var mediaEvidence designlib.Evidence
	require.Empty(t, p.apply(renderState{changes: []renderChange{{Kind: "media", Name: "width", Value: "width < 510px"}}}, &mediaEvidence))
	require.Equal(t, 509, mediaEvidence.Env.ViewportW)
}

func TestStates_SealLateSharedWorker(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	require.NoError(t, p.evaluate(`(()=>{
        const code="onconnect=e=>e.ports[0].postMessage('started')";
        globalThis.late=new SharedWorker(URL.createObjectURL(new Blob([code],{type:'text/javascript'})));
        late.port.onmessage=()=>globalThis.started=true;
    })()`, nil))
	id := chromedp.FromContext(p.ctx).BrowserContextID
	require.Eventually(t, func() bool {
		flag, ok := r.guard.rendering.Load(id)
		return ok && flag.(*renderStatus).independent.Load()
	}, 5*time.Second, 10*time.Millisecond)
	require.ErrorIs(t, p.barrier(), errUnsupportedWorker)
	var started bool
	require.NoError(t, p.evaluate("!!globalThis.started", &started))
	require.False(t, started)
}

func TestStates_R7Visibility(t *testing.T) {
	for _, tc := range []struct{ name, css, body, want string }{
		{"hidden", ".wrap{container-type:inline-size;width:200px}@container (min-width:300px){.btn{display:none}}", "<div class=wrap>" + renderButton + "</div>", "not_rendered: not visible"},
		{"root", ":root{container-type:inline-size}@container (max-width:900px){.btn{color:red}}", renderButton, "pure"},
		{"paint", ".wrap{content-visibility:auto;padding:4px}.btn:hover{outline:8px solid red}", "<div class=wrap>" + renderButton + "</div>", "not_rendered: incomplete padding"},
		{"scrolled", "body{height:2000px}.btn{position:fixed;top:4px;left:100px}.btn:hover{outline:8px solid red}", renderButton + "<script>scrollTo(0,600)</script>", "not_rendered: incomplete padding"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := renderSite(t, tc.css, tc.body, nil)
			r, b := f.renderer(t, "")
			require.Len(t, b.states, 2)
			out := r.renderBundle(f.ctx, b)
			require.Equal(t, tc.want, out[1].Render, out[1].Diagnostics)
			if tc.name == "root" {
				require.Equal(t, "rgb(255, 0, 0)", out[1].Longhands["color"])
			}
		})
	}
}
func TestStates_R7FractionalSubject(t *testing.T) {
	f := renderSite(t, ".btn{display:block;margin-left:.75px;width:100.5px;height:40.5px;position:relative;top:.75px}"+hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	e := r.renderBundle(f.ctx, b)[0]
	require.Equal(t, "pure", e.Render)
	require.Equal(t, designlib.Rect{X: 16, Y: 16, W: 102, H: 42}, e.Subject)
}

func TestStates_R7Sources(t *testing.T) {
	for _, tc := range []struct{ name, css, body string }{
		{"subjects", ".btn:hover,.btn:hover::before{content:'x';color:red}", ""},
		{"adopted", "", `<script>document.adoptedStyleSheets=['.btn{color:blue}', '.btn:hover{color:red}'].map(text=>{let sheet=new CSSStyleSheet();sheet.replaceSync(text);return sheet})</script>`},
		{"scope", "@scope (body){.btn:hover{color:red}} @scope (.absent){.btn:hover{color:blue}}", ""},
		{"starting", ".btn:hover{color:red}@starting-style{.btn:hover{color:blue}}", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := renderSite(t, tc.css, renderButton+tc.body, nil)
			r, b := f.renderer(t, "")
			out := r.renderBundle(f.ctx, b)
			require.Greater(t, len(out), 1)
			e := out[1]
			require.Equal(t, "pure", e.Render, e.Diagnostics)
			require.Equal(t, "rgb(255, 0, 0)", e.Longhands["color"])
			if tc.name == "subjects" {
				var sources []string
				for _, m := range e.MatchedRules {
					if strings.Contains(m.Selector, ":hover") {
						sources = append(sources, m.Source)
					}
				}
				require.Len(t, sources, 2)
				require.Equal(t, sources[0], sources[1])
			}
		})
	}
}

func TestStates_R7SettledRoute(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton+`<script>history.replaceState(null,'','/?a=1&a=2#save')</script>`, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	require.Equal(t, "/?a=1&a=2#save", p.route)
	for _, route := range []string{"/?a=2&a=1#save", "/?a=1&a=2#other", "/?a=1&a=2&__devtool_frame=new#save"} {
		require.NoError(t, p.evaluate(fmt.Sprintf("history.replaceState(null,'',%q)", route), nil))
		require.Equal(t, strings.Contains(route, "__devtool_frame"), p.sameRoute())
	}
}

type emptyBaseStyles struct{ cdp.Executor }

func (x emptyBaseStyles) Execute(ctx context.Context, method string, params, result any) error {
	if method == css.CommandGetComputedStyleForNode {
		return nil
	}
	return x.Executor.Execute(ctx, method, params, result)
}

func TestStates_R7BaseRead(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	p.ctx = cdp.WithExecutor(p.ctx, emptyBaseStyles{cdp.ExecutorFromContext(p.ctx)})
	var e designlib.Evidence
	p.capture(renderState{}, &e)
	require.Equal(t, "not_rendered: base unreadable", e.Render)
	require.Empty(t, e.MatchedRules)
	other, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer other.close()
	require.NoError(t, other.evaluate("renderState.sheetDigest=()=>''; true", nil))
	require.EqualError(t, other.prepare(b), "stylesheet unavailable")
}

func TestStates_R7RefusalAndRemovalEnv(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	p.guard.sealedRequest("unresolved", "", "GET", "")
	var e designlib.Evidence
	p.capture(renderState{}, &e)
	require.Equal(t, "impure: unattributed request", e.Render)
	var removal designlib.Evidence
	p.capture(renderState{removal: &removalEdit{}}, &removal)
	require.Equal(t, p.env, removal.Env)
	require.NotEmpty(t, removal.Env.Chrome)
}

func TestStates_R7AttributionAcrossContexts(t *testing.T) {
	var rules strings.Builder
	for i := 0; i < 43; i++ {
		fmt.Fprintf(&rules, ".btn:is(.btn,.%s%d){--marker:%s}", strings.Repeat("a", 115), i, strings.Repeat("b", 120))
	}
	f := renderSite(t, rules.String()+hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	base := b
	base.states = b.states[:1]
	e := r.renderBundle(f.ctx, base)[0]
	require.Equal(t, "pure", e.Render)
	require.NotEmpty(t, e.MatchedRules)
	require.Empty(t, e.MatchedRules[0].Declarations, "the public base must shed attribution")
	require.NotEmpty(t, r.base.evidence.MatchedRules[0].Declarations)
	// A separate call forces a fresh context for the first witness.
	require.Greater(t, len(b.states), 1)
	b.states = b.states[1:2]
	require.Equal(t, "pure", r.renderBundle(f.ctx, b)[0].Render)
}

func TestStates_R8ShadowSubject(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton+`<div id=host></div><script>
 const root=document.querySelector('#host').attachShadow({mode:'open'});
 root.innerHTML='<style>.inner{width:100px;height:40px;transition:color 1s}.inner.active{color:red}</style><button class=inner>Save</button>';
 const author=new CSSStyleSheet();author.replaceSync('`+freezeCSS+`');root.adoptedStyleSheets=[author];
 </script>`, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	// The walk supplies document selectors. Exercise the reader's explicit
	// open-root subject in the same isolated world and capture pipeline.
	require.NoError(t, p.prepareSubject(b, map[string]string{"host": "#host", "selector": ".inner"}))
	var e designlib.Evidence
	shot := p.capture(renderState{assignment: designlib.NewAssignment("self.class.active=on"), changes: []renderChange{{Kind: "class", Anchor: "self", Name: "active", Value: "on"}}}, &e)
	require.Equal(t, "pure", e.Render)
	require.NotEmpty(t, shot)
	require.Equal(t, "rgb(255, 0, 0)", e.Longhands["color"])
	var selectors []string
	for _, m := range e.MatchedRules {
		require.NotEmpty(t, m.RuleKey)
		if m.PseudoElement == "" {
			selectors = append(selectors, m.Selector)
		}
	}
	require.ElementsMatch(t, []string{".inner", ".inner.active", "*"}, selectors)
}

func TestStates_R8Clips(t *testing.T) {
	f := renderSite(t, hoverRule, `<div id=box><div id=wrap>`+renderButton+`</div></div>`, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	for _, tc := range []struct {
		target, css string
		clipped     bool
	}{
		{"box", "border-bottom-right-radius:30px", true},
		{"box", "border-bottom-left-radius:30px", false},
		{"wrap", "display:contents;overflow:hidden;clip-path:inset(10px)", false},
		{"wrap", "overflow:hidden;width:50px;height:10px", false},
		{"subject", "clip-path:inset(1px)", true},
		{"subject", "mask-image:linear-gradient(transparent,black)", true},
		{"subject", "clip:rect(0,90px,40px,0)", true},
		{"frame", "clip-path:inset(1px)", true},
		{"frame", "mask-image:linear-gradient(transparent,black)", true},
		{"frame", "clip:rect(0,90px,40px,0)", true},
	} {
		var clipped bool
		require.NoError(t, p.evaluate(fmt.Sprintf(`(()=>{
 const box=document.querySelector('#box'),wrap=document.querySelector('#wrap'),subject=renderState.element,frame=window.frameElement;
 const old=frame.style.cssText;
 box.style.cssText='position:relative;overflow:hidden;width:300px;height:160px';
 wrap.style.cssText='';
 subject.style.cssText='position:absolute;bottom:20px;right:20px';
 ({box,wrap,subject,frame})[%q].style.cssText+=';'+%q;
 const result=renderState.geometry(16).clipped;
 frame.style.cssText=old;
 return result;
 })()`, tc.target, tc.css), &clipped))
		require.Equalf(t, tc.clipped, clipped, "%s %s", tc.target, tc.css)
	}
}

func TestStates_R8Container(t *testing.T) {
	f := renderSite(t, `.wrap{container-type:scroll-state}.wrap.active,.wrap[data-enabled]{container:card / inline-size}
 @container card (min-width:300px){.btn{color:red}}`, `<div class=wrap>`+renderButton+`</div>`, nil)
	r, b := f.renderer(t, "")
	for _, change := range []renderChange{{Kind: "class", Anchor: "ancestor(.wrap)", Name: "active", Value: "on"}, {Kind: "attr", Anchor: "ancestor(.wrap)", Name: "data-enabled", Operation: "present"}} {
		t.Run(change.Kind, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			// Simulate an HTTP origin without widening the proxy listener.
			require.NoError(t, p.evaluate("globalThis.secureCrypto=crypto; Object.defineProperty(globalThis,'crypto',{configurable:true,value:{getRandomValues:crypto.getRandomValues.bind(crypto)}});true", nil))
			require.NoError(t, p.prepare(b))
			require.Len(t, p.sheetDigest, 64)
			var digest string
			require.NoError(t, p.evaluate("Object.defineProperty(globalThis,'crypto',{value:secureCrypto}); renderState.sheetDigest()", &digest))
			require.Equal(t, digest, p.sheetDigest)
			state := b.states[1]
			state.changes = append(state.changes, change)
			var e designlib.Evidence
			p.capture(state, &e)
			require.Equal(t, "pure", e.Render)
			require.Equal(t, "rgb(255, 0, 0)", e.Longhands["color"])
		})
	}
}

func TestStates_R8ContainerEligibility(t *testing.T) {
	f := renderSite(t, `.wrap{container:card / inline-size;position:absolute;top:1500px}
 @container card (min-width:300px){.btn{color:red}}`, `<div class=wrap>`+strings.Repeat(`<div style="container-type:scroll-state">`, 33)+renderButton+strings.Repeat("</div>", 34), nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	// A disabled author sheet naming the sizing selector must not
	// participate in the collision check.
	require.NoError(t, p.evaluate(`(()=>{
 const sheet=new CSSStyleSheet();
 sheet.replaceSync(document.adoptedStyleSheets.at(-1).cssRules[0].selectorText+'{color:purple}');
 sheet.disabled=true;
 document.adoptedStyleSheets.push(sheet);
 window.scrollTo(0,0);
 })()`, nil))
	state := b.states[1]
	var e designlib.Evidence
	require.Empty(t, p.apply(state, &e))
	box, reason := p.measure(state, &e)
	require.True(t, box.Inside)
	require.False(t, box.Intersects)
	require.Equal(t, "not_rendered: not visible", reason)
}

func TestStates_R8DigestBudget(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton+`<div id=host></div><script>document.querySelector('#host').attachShadow({mode:'open'})</script>`, nil)
	r, b := f.renderer(t, "")
	for _, tc := range []struct{ name, script string }{
		{"host", "document.querySelector('#host').id='a'.repeat(4<<20);true"},
		{"url", "Object.defineProperty(document.styleSheets[0],'href',{value:'https://example.org/'+'a'.repeat(4<<20)});true"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			require.NoError(t, p.evaluate(tc.script, nil))
			require.EqualError(t, p.prepare(b), "stylesheet unavailable")
		})
	}
}

func TestStates_R8ResetProvenance(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	for _, field := range []string{"sheet", "rule", "attributes"} {
		t.Run(field, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			require.NoError(t, p.prepare(b))
			base := renderSample{sheetDigest: p.sheetDigest}
			base.png = p.capture(renderState{}, &base.evidence)
			base.baseDigest = p.baseDigest
			require.Equal(t, "pure", base.evidence.Render)
			if field == "sheet" {
				base.sheetDigest = "different"
			} else if field == "attributes" {
				base.baseDigest = "different"
			} else {
				base.evidence.MatchedRules[0].Source = "different"
			}
			require.False(t, p.reset(base))
			require.True(t, p.retired)
		})
	}
}

type resetDeadlines struct {
	cdp.Executor
	reset, capture time.Time
	media          bool
}

func (x *resetDeadlines) Execute(ctx context.Context, method string, params, result any) error {
	if method == runtime.CommandEvaluate && params.(*runtime.EvaluateParams).Expression == "renderState.reset()" {
		x.reset, _ = ctx.Deadline()
	}
	if method == page.CommandCaptureScreenshot {
		x.capture, _ = ctx.Deadline()
	}
	if method == "Emulation.setEmulatedMedia" {
		raw, _ := json.Marshal(params)
		x.media = strings.Contains(string(raw), `"name":"hover"`)
	}
	return x.Executor.Execute(ctx, method, params, result)
}

func TestStates_R7ResetAndMedia(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	var base designlib.Evidence
	shot := p.capture(renderState{}, &base)
	require.Equal(t, "pure", base.Render)
	x := &resetDeadlines{Executor: cdp.ExecutorFromContext(p.ctx)}
	p.ctx = cdp.WithExecutor(p.ctx, x)
	require.True(t, p.reset(renderSample{evidence: base, png: shot, sheetDigest: p.sheetDigest, baseDigest: p.baseDigest}))
	require.False(t, x.reset.IsZero())
	require.True(t, x.capture.After(x.reset), "capture inherited the reset deadline")
	var mediaEvidence designlib.Evidence
	reason := p.apply(renderState{changes: []renderChange{{Kind: "media", Name: "hover", Value: "hover"}}}, &mediaEvidence)
	require.Empty(t, reason)
	require.False(t, x.media)
	var mouse bool
	require.NoError(t, p.evaluate("matchMedia('(hover:hover) and (pointer:fine)').matches", &mouse))
	require.True(t, mouse)
	require.Equal(t, "media not realised", p.apply(renderState{changes: []renderChange{{Kind: "media", Name: "pointer", Value: "none"}}}, &mediaEvidence))
}

func TestStates_R9DOMBaseline(t *testing.T) {
	var variant atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		attr := []string{`class=btn`, `class="btn latent"`, `class=btn aria-expanded=false`}[variant.Load()]
		fmt.Fprintf(w, `<!doctype html><style>body{margin:100px}.btn:hover{color:red}.latent:hover,[aria-expanded]:hover{background:blue}</style><button id=save %s>Save</button>`, attr)
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	base, witness := b, b
	base.states, witness.states = b.states[:1], b.states[1:2]
	require.Equal(t, "pure", r.renderBundle(f.ctx, base)[0].Render)
	for _, v := range []int32{1, 2} {
		variant.Store(v)
		e := r.renderBundle(f.ctx, witness)[0]
		require.Equal(t, "not_rendered: baseline mismatch", e.Render, e.Diagnostics)
	}
	require.Equal(t, "impure: base differs", r.renderBundle(f.ctx, base)[0].Render)
}

type failStateShot struct{ cdp.Executor }

func (x failStateShot) Execute(ctx context.Context, method string, params, result any) error {
	if method == page.CommandCaptureScreenshot {
		return io.ErrUnexpectedEOF
	}
	return x.Executor.Execute(ctx, method, params, result)
}

func TestStates_R9BaselineFailure(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	b.states = b.states[:1]
	require.Equal(t, "pure", r.renderBundle(f.ctx, b)[0].Render)
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	p.ctx = cdp.WithExecutor(p.ctx, failStateShot{cdp.ExecutorFromContext(p.ctx)})
	var e designlib.Evidence
	p.observe(renderState{}, &e, &r.base)
	require.Equal(t, "not_rendered: screenshot failed", e.Render, e.Diagnostics)
}

func TestStates_R9RTL(t *testing.T) {
	f := renderSite(t, `html{direction:rtl}body{width:2800px;margin:100px 0}.btn{position:absolute;left:-1520px;top:100px}`+hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	var e designlib.Evidence
	p.capture(renderState{}, &e)
	require.Equal(t, "pure", e.Render, e.Diagnostics)
	require.Contains(t, e.Clamped, "left")
	require.Equal(t, 0, e.Subject.X)
	require.Equal(t, 116, e.PadRect.W)
}

func TestStates_R9Container(t *testing.T) {
	f := renderSite(t, `.outer{container:outer / inline-size;width:80px}.inner{container:inner / inline-size}
 @container inner (min-width: 50px){@container outer (min-width: 500px){.btn{color:red}}}`, `<div class=outer><div class=inner>`+renderButton+`</div></div><span class=before></span>`, nil)
	r, b := f.renderer(t, "")
	for _, tc := range []struct {
		name, rule string
		change     bool
	}{
		{"order", "", false},
		{"relative", `@scope (.inner) { > .btn { font-size:16px } }`, false},
		{"branches", `span.before, span.after { color:red }`, true},
		{"nested", `body { > span.before, > span.after { color:red } }`, true},
		{"scoped", `@scope (body) { span.before, span.after { color:red } }`, true},
		{"relative-branches", `@scope (body) { > span.before, > span.after { color:red } }`, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			if tc.rule != "" {
				require.NoError(t, p.evaluate(fmt.Sprintf(`(()=>{const s=new CSSStyleSheet(); s.insertRule(%q);document.adoptedStyleSheets.push(s)})()`, tc.rule), nil))
			}
			require.NoError(t, p.prepare(b))
			if tc.change {
				require.NoError(t, p.evaluate(`(()=>{
 const original=Element.prototype.setAttribute;
 Element.prototype.setAttribute=function(...args){
   original.apply(this,args);
   if(this.className==='inner') document.querySelector('span.before').className='after';
 };
 })()`, nil))
			}
			state := b.states[1]
			require.Len(t, state.changes, 2)
			if state.changes[0].Anchor != "inner" {
				slices.Reverse(state.changes)
			}
			var e designlib.Evidence
			p.capture(state, &e)
			if tc.change {
				require.Equal(t, "not_rendered: container not sizable", e.Render, e.Diagnostics)
				return
			}
			require.Equal(t, "pure", e.Render, e.Diagnostics)
			var width int
			require.NoError(t, p.evaluate(`document.querySelector('.inner').clientWidth`, &width))
			require.Greater(t, width, 100)
		})
	}
}

func TestStates_R9Canonical(t *testing.T) {
	for _, tc := range []struct{ name, css string }{
		{"scope", `@scope (html>body){.btn:hover{color:red}} @scope (html>.absent){.btn:hover{color:blue}}`},
		{"nested", `html>body { & > .btn:hover{color:red} } html>.absent { & > .btn:hover{color:blue} }`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := renderSite(t, tc.css, renderButton, nil)
			r, b := f.renderer(t, "")
			out := r.renderBundle(f.ctx, b)
			// Witnesses come in rule key order, so find the matching rule's.
			i := slices.IndexFunc(out, func(e designlib.Evidence) bool {
				return e.Witness != nil && !strings.Contains(e.Witness.Selector, ".absent")
			})
			require.Positive(t, i)
			require.Equal(t, "pure", out[i].Render, "%+v %+v", out[i].Witness, out[i].Diagnostics)
			require.Equal(t, "rgb(255, 0, 0)", out[i].Longhands["color"])
		})
	}
}

func TestStates_R9ObservationLimits(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	for _, script := range []string{
		`for(let i=0;i<512;i++) root.appendChild(document.createElement('div')).attachShadow({mode:'open'})`,
		`root.innerHTML='<i></i>'.repeat(50000)`,
	} {
		p, err := r.open(f.ctx, b)
		require.NoError(t, err)
		defer p.close()
		// Keep the synthetic subtree out of the injected page UI's
		// light-DOM mutation processing.
		require.NoError(t, p.evaluate(`(()=>{const host=document.createElement('div');host.hidden=true;
		const root=host.attachShadow({mode:'open'});`+script+`;document.body.append(host)})()`, nil))
		require.EqualError(t, p.prepare(b), "stylesheet unavailable")
	}
}

func TestStates_R9MediaPreferences(t *testing.T) {
	f := renderSite(t, `
	@media (prefers-reduced-motion: reduce){.btn{color:red}}
	@media (prefers-contrast: more){.btn{color:blue}}
	@media (forced-colors: active){.btn{outline-width:3px;outline-style:solid}}`, renderButton, nil)
	g := f.crawl(t)
	for _, pair := range []string{"media.prefers-reduced-motion=reduce", "media.prefers-contrast=more", "media.forced-colors=active"} {
		e := renderFind(t, g, pair)
		require.Equal(t, "pure", e.Render, "%s %v", pair, e.Diagnostics)
		require.NotNil(t, e.CanonicalWitness)
	}
}

func TestStates_R9NestedWorkerStream(t *testing.T) {
	var hits atomic.Int32
	f := renderSite(t, hoverRule, renderButton, func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path == "/stream" {
			hits.Add(1)
		}
		http.NotFound(w, req)
	})
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	p, done := p.deadline()
	defer done()
	require.NoError(t, p.prepare(b))
	var result string
	require.NoError(t, p.evaluate(`new Promise(resolve=>{
 const url=code=>URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
 const child=url("try{new WebSocketStream('ws://"+location.host+"/stream');postMessage('attempted')}catch(e){postMessage(e.name)}");
 const parent=new Worker(url("const w=new Worker("+JSON.stringify(child)+");w.onmessage=e=>postMessage(e.data)"));
 parent.onmessage=e=>resolve(e.data);
 })`, &result))
	require.Equal(t, "NetworkError", result)
	require.NoError(t, p.barrier())
	require.True(t, p.request.Swap(false))
	require.NoError(t, p.evaluate(`new Promise(resolve=>{
       const w=new Worker(URL.createObjectURL(new Blob(["try{new WebTransport('https://127.0.0.1/');postMessage('opened')}catch(e){postMessage(e.name)}"],{type:'text/javascript'})));
       w.onmessage=e=>resolve(e.data);
    })`, &result))
	require.Equal(t, "NetworkError", result)
	require.NoError(t, p.barrier())
	require.True(t, p.request.Load())
	require.Zero(t, hits.Load())
}

func TestStates_R9NativeBounds(t *testing.T) {
	f := renderSite(t, `.btn:hover{color:blue}`, `<input id=save class=btn value=editor>`, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	require.Len(t, p.nativeTextRect(renderBox{}), 4)
	require.NoError(t, p.evaluate("renderState.element.append(document.createElement('div'))", nil))
	require.Nil(t, p.nativeTextRect(renderBox{}))
}

func TestStates_R9PathSerialization(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	var rules []designlib.MatchedRule
	require.NoError(t, p.evaluate(`renderState.canonicalRules([{selector:".btn",at:["@scope (html>body) to (.limit>.edge)", "section>div"]}],false)`, &rules))
	require.Len(t, rules, 1)
	require.Equal(t, []string{"@scope (html > body) to (.limit > .edge)", "section > div"}, rules[0].At)
}

func TestStates_R10StartingState(t *testing.T) {
	var variant atomic.Int32
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		n := variant.Load()
		fmt.Fprintf(w, `<!doctype html><style>
			body{margin:100px}.btn:hover{color:red}
            .btn:hover:has(+ .later),.btn:hover:has(.descendant){color:blue}
			.theme-b .btn:hover, [data-mode="alt"] .btn:hover, .peer:checked ~ .btn:hover,
			.peer:indeterminate ~ .btn:hover, .peer:invalid ~ .btn:hover {background:blue}
			</style><body id="volatile-%d" data-time="%d" class="generated-%d">
			<input hidden class=peer type=checkbox><button id=save class=btn>Save</button>
			<script>const peer=document.querySelector('.peer');%s</script>`, n, n, n, []string{
			"", "document.body.classList.add('theme-b')", "document.body.dataset.mode='alt'",
			"peer.checked=true", "peer.indeterminate=true", "peer.setCustomValidity('invalid')", "",
			"peer.insertAdjacentHTML('afterend','<i hidden></i>'.repeat(512))",
			"document.querySelector('#save').insertAdjacentHTML('afterend','<i hidden class=later></i>')",
			"document.querySelector('#save').insertAdjacentHTML('beforeend','<i hidden class=descendant></i>')",
		}[n])
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	base, witness := b, b
	base.states = b.states[:1]
	witness.states = nil
	for _, s := range b.states {
		if s.witness.Selector == ".btn:hover" {
			witness.states = []renderState{s}
		}
	}
	require.Len(t, witness.states, 1)
	require.Equal(t, "pure", r.renderBundle(f.ctx, base)[0].Render)
	for i := 1; i <= 9; i++ {
		variant.Store(int32(i))
		want := "not_rendered: baseline mismatch"
		if i == 6 {
			want = "pure"
		}
		if i == 7 {
			want = "not_rendered: starting state budget"
		}
		e := r.renderBundle(f.ctx, witness)[0]
		require.Equal(t, want, e.Render, "case %d %v", i, e.Diagnostics)
	}
}

// An input that only the active state reads leaves the unchanged example
// identical, so only the private starting state can tell the loads apart.
// A value no author rule reads must not refuse.
func TestStates_R10StateOnlyInputs(t *testing.T) {
	const wrap = `--fx-accent:#b00;--fx-noise:n0;--fx-b:#eee;text-shadow:1px 1px red`
	const mismatch = "not_rendered: baseline mismatch"
	type load struct{ wrap, title, icon, script string }
	reference := load{wrap, "t0", "icon", ""}
	with := func(edit func(*load)) load {
		l := reference
		edit(&l)
		return l
	}
	accent := with(func(l *load) { l.wrap = strings.Replace(wrap, "#b00", "#0b0", 1) })
	indirect := with(func(l *load) { l.wrap = strings.Replace(wrap, "#eee", "#ddd", 1) })
	title := with(func(l *load) { l.title = "t1" })
	type change struct {
		name, want string
		load       load
	}
	for _, fixture := range []struct {
		name, css string
		changes   []change
	}{
		{"read", `.btn:hover{color:var(--fx-accent);background:var(--fx-a);text-shadow:inherit}
			.btn:hover::after{content:attr(title)}.btn:hover .icon.on{outline:2px solid red}`, []change{
			{"identical", "pure", reference},
			{"declaration order and spelling", "pure", with(func(l *load) {
				l.wrap = `--fx-accent:#000;text-shadow:1px  1px red; --fx-b: #eee;--fx-noise:n0;--fx-accent:#b00;`
			})},
			{"ancestor custom property", mismatch, accent},
			{"unread custom property", "pure", with(func(l *load) { l.wrap = strings.Replace(wrap, "n0", "n1", 1) })},
			{"indirect custom property", mismatch, indirect},
			{"ancestor property read by inherit", mismatch, with(func(l *load) { l.wrap = strings.Replace(wrap, "1px 1px red", "2px 2px blue", 1) })},
			{"attribute read by attr", mismatch, title},
			{"descendant class", mismatch, with(func(l *load) { l.icon = "icon on" })},
			{"animated custom property", mismatch, with(func(l *load) {
				l.script = `document.querySelector('.wrap').animate({'--fx-accent':['#0b0','#0b0']},{duration:1000,fill:'forwards'}).finish()`
			})},
		}},
		{"unread", `.btn:hover{color:red}`, []change{
			{"custom property", "pure", accent},
			{"indirect custom property", "pure", indirect},
			{"attribute", "pure", title},
		}},
	} {
		t.Run(fixture.name, func(t *testing.T) {
			var current atomic.Pointer[load]
			current.Store(&reference)
			site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				w.Header().Set("Content-Type", "text/html")
				l := current.Load()
				// No doctype: quirks mode, where a bare :hover matches links only.
				fmt.Fprintf(w, `<html><style>body{margin:100px}.btn{color:#222;text-shadow:none}%s</style>
			<div class=wrap style="%s"><div style="--fx-a:var(--fx-b)">
			<button id=save class=btn title="%s"><i class="%s"></i>Save</button></div></div>
			<script>%s</script>`, fixture.css, l.wrap, l.title, l.icon, l.script)
			}))
			t.Cleanup(site.Close)
			f := renderProxy(t, site)
			r, b := f.renderer(t, "")
			require.Equal(t, "#save", b.example.Selector)
			base, witness := b, b
			base.states = b.states[:1]
			witness.states = nil
			for _, s := range b.states {
				if s.witness.Selector == ".btn:hover" {
					witness.states = []renderState{s}
				}
			}
			require.Len(t, witness.states, 1)
			require.Equal(t, "pure", r.renderBundle(f.ctx, base)[0].Render)
			for _, c := range fixture.changes {
				current.Store(&c.load)
				e := r.renderBundle(f.ctx, witness)[0]
				require.Equal(t, c.want, e.Render, "%s %v", c.name, e.Diagnostics)
			}
		})
	}
}

func TestStates_R10Paint(t *testing.T) {
	f := renderSite(t, hoverRule, `<div id=wrap>`+renderButton+`</div>`, nil)
	r, b := f.renderer(t, "")
	for _, tc := range []struct{ name, script, want string }{
		{"opacity", "el.style.filter='grayscale(1) opacity(0)'", "not visible"},
		{"parent", "el.parentElement.style.filter='opacity(0%)'", "not visible"},
		{"empty", "el.style.cssText='appearance:none;border:none;color:transparent;background:none'", "not visible"},
		{"clip", "el.style.clipPath='circle(0)'", "not visible"},
		{"reparent", "el.style.cssText='appearance:none;color:transparent;border:0;background:none';el.innerHTML='<i style=\"position:fixed;top:0;left:0;width:15px;height:15px;background:red\"></i>'", "not visible"},
		{"masked-cover", "el.style.maskImage='linear-gradient(transparent,transparent)';el.insertAdjacentHTML('afterend','<div id=cover style=\"position:fixed;inset:0;background:blue;z-index:5\"></div>')", "covered by #cover"},
		{"mask", "el.parentElement.style.maskImage='linear-gradient(transparent,transparent)'", "not visible"},
		{"partial", "el.style.clipPath='inset(2px)'", "clipped by frame or ancestor"},
		{"frame", "el.insertAdjacentHTML('afterend','<iframe style=\"position:absolute;left:202px;top:100px;border:0;width:8px;height:10px\"></iframe>')", "unobserved frame"},
		{"wrapper", "parent.document.documentElement.style.cssText='overflow:scroll!important;height:auto!important';parent.document.body.style.cssText='height:3000px!important;overflow:visible!important';parent.scrollTo(0,10)", "wrapper scrolled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			require.NoError(t, p.evaluate(`(()=>{const el=document.querySelector('#save');`+tc.script+`})()`, nil))
			require.NoError(t, p.prepare(b))
			var e designlib.Evidence
			p.capture(renderState{}, &e)
			require.Equal(t, "not_rendered: "+tc.want, e.Render, e.Diagnostics)
		})
	}
}

func TestStates_R10MediaBackground(t *testing.T) {
	// Reproduce the Kiln case with a white control on white paper.
	// Keep the proxy shell's light palette stable while the page's
	// background changes by more than the channel tolerance.
	f := renderSite(t, hoverRule+`
	.btn{appearance:none;border:0;background:white;color:white;position:relative}
    .btn::after{position:absolute;content:"";top:0;left:0;width:10px;height:10px;background:white}
	body{forced-color-adjust:none;background:white}
	@media (forced-colors:active) {
	  body{background:#ddd}
	  .btn:hover+i{background:green}
	}
	i{position:absolute;left:202px;top:100px;width:8px;height:10px;background:blue}`, renderButton+"<i></i>", nil)
	r, b := f.renderer(t, "")
	media := renderChange{Kind: "media", Name: "forced-colors", Value: "active"}
	const forced = "media.forced-colors=active"
	b.states = []renderState{{},
		{assignment: designlib.NewAssignment(forced), changes: []renderChange{media}},
		{assignment: designlib.NewAssignment(forced, "self.keyboard-focus=on"), changes: []renderChange{media, {Anchor: "self", Kind: "keyboard-focus", Value: "on"}}},
		{assignment: designlib.NewAssignment(forced, "self.pseudo.hover=on"), changes: []renderChange{media, {Anchor: "self", Kind: "pseudo", Name: "hover", Value: "on"}}},
	}
	for i, e := range r.renderBundle(f.ctx, b) {
		want := "pure"
		if i == 3 {
			want = "not_rendered: surroundings changed"
		}
		require.Equal(t, want, e.Render, "%d %+v", i, e.Diagnostics)
	}
}

func TestStates_R10Surroundings(t *testing.T) {
	f := renderSite(t, `.btn:hover{color:red}.btn:hover+i{background:green}
	i{position:absolute;left:202px;top:100px;width:8px;height:10px;background:blue}`, renderButton+"<i></i>", nil)
	r, b := f.renderer(t, "")
	out := r.renderBundle(f.ctx, b)
	require.Equal(t, "pure", out[0].Render)
	require.Equal(t, "not_rendered: surroundings changed", out[1].Render)
}

func TestStates_R10CoverIdentity(t *testing.T) {
	var change atomic.Bool
	site := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, `<!doctype html><style>body{margin:100px}.veil{position:fixed;inset:0;background:black}.btn:hover{color:red}.btn:hover+.veil{display:none}</style>%s<div class=veil id="%s%t"></div>`, renderButton, strings.Repeat("x", 220), change.Load())
	}))
	t.Cleanup(site.Close)
	f := renderProxy(t, site)
	r, b := f.renderer(t, "")
	base := b
	base.states = b.states[:1]
	require.Contains(t, r.renderBundle(f.ctx, base)[0].Render, "covered by #")
	change.Store(true)
	b.states = b.states[1:2]
	require.Equal(t, "not_rendered: baseline mismatch", r.renderBundle(f.ctx, b)[0].Render)
}

func TestStates_R10RuleSources(t *testing.T) {
	for _, tc := range []struct{ name, css, body string }{
		{"conditions", "", renderButton + `<style></style><script>const s=document.querySelectorAll("style")[1].sheet;
			s.insertRule('@media screen{.btn:hover{color:red}}');s.insertRule('@supports (display:grid){.btn:hover{color:red}}')</script>`},
		{"pseudo", "", renderButton + `<script>document.styleSheets[0].insertRule('.btn:hover,.btn:hover::before{content:"x";color:red}')</script>`},
		{"link", "", renderButton + `<link rel=stylesheet href="data:text/css,/*` + strings.Repeat("x", designlib.MaxSheetFieldBytes+1) + `*/.btn:hover%7Bcolor:red%7D">`},
		{"nesting", `& .unused{color:blue}@container (min-width:200px){.btn{color:red}}`, `<section style="container-type:inline-size;width:300px">` + renderButton + "</section>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := renderSite(t, tc.css, tc.body, nil)
			r, b := f.renderer(t, "")
			out := r.renderBundle(f.ctx, b)
			require.Greater(t, len(out), 1)
			for _, e := range out[1:] {
				require.Equal(t, "pure", e.Render, "%+v %v", e.Witness, e.Diagnostics)
				require.Equal(t, "rgb(255, 0, 0)", e.Longhands["color"])
				require.True(t, e.FitsStorage())
			}
		})
	}
}

type partialBaseStyles struct{ cdp.Executor }

func (x partialBaseStyles) Execute(ctx context.Context, method string, params, result any) error {
	if err := x.Executor.Execute(ctx, method, params, result); err != nil {
		return err
	}
	if method == css.CommandGetComputedStyleForNode {
		reply := result.(*css.GetComputedStyleForNodeReturns)
		reply.ComputedStyle = slices.DeleteFunc(reply.ComputedStyle, func(prop *css.ComputedStyleProperty) bool { return prop.Name == "outline-offset" })
	}
	return nil
}

func TestStates_R10PartialStyle(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	p.ctx = cdp.WithExecutor(p.ctx, partialBaseStyles{cdp.ExecutorFromContext(p.ctx)})
	var e designlib.Evidence
	p.capture(renderState{}, &e)
	require.Equal(t, "not_rendered: base unreadable", e.Render)
}

func TestStates_R10SelectorBudget(t *testing.T) {
	f := renderSite(t, hoverRule+".btn:is(.btn,."+strings.Repeat("x", designlib.MaxSelectorLen)+"){color:red}", renderButton, nil)
	r, b := f.renderer(t, "")
	require.Equal(t, "not_rendered: selector budget", r.renderBundle(f.ctx, b)[0].Render)
}

func TestStates_R10KeyboardOff(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	require.NoError(t, css.ForcePseudoState(p.node, []string{"focus"}).Do(p.ctx))
	var e designlib.Evidence
	p.capture(renderState{assignment: designlib.NewAssignment("self.keyboard-focus=off"), changes: []renderChange{{Kind: "keyboard-focus", Anchor: "self", Value: "off"}}}, &e)
	require.Equal(t, "not_rendered: not realised self :focus", e.Render)
}

func TestStates_R10PrivateBase(t *testing.T) {
	for _, kind := range []string{"shot", "evidence"} {
		t.Run(kind, func(t *testing.T) {
			rules := hoverRule
			if kind == "evidence" {
				for i := range 80 {
					rules += fmt.Sprintf(".btn:not(:hover):is(.btn,.%s%d){color:black}", strings.Repeat("x", 180), i)
				}
			}
			f := renderSite(t, rules, renderButton, nil)
			r, b := f.renderer(t, "")
			base := b
			base.states = b.states[:1]
			r.visitor.shots = true
			if kind == "shot" {
				for i := range designlib.MaxShots {
					require.NoError(t, f.store.PutShot(fmt.Sprintf("%08x", i), []byte("\x89PNG\r\n\x1a\n")))
				}
			}
			e := r.renderBundle(f.ctx, base)[0]
			if kind == "shot" {
				require.Equal(t, "pure", e.Render)
				require.Equal(t, "shot budget", e.ShotUnavailable)
				require.Empty(t, e.Shot)
				require.True(t, e.FitsStorage())
			} else {
				require.Equal(t, "not_rendered: evidence budget", e.Render)
			}
			require.True(t, r.base.usable())
			// The many :not(:hover) alternatives can exhaust S1's witness
			// slots. The independent hover probe must still be measurable.
			b.states = []renderState{{intent: "probe", assignment: designlib.NewAssignment("self.pseudo.hover=on"),
				changes: []renderChange{{Kind: "pseudo", Name: "hover", Anchor: "self", Value: "on"}}}}
			e = r.renderBundle(f.ctx, b)[0]
			require.Equal(t, "pure", e.Render, e.Diagnostics)
			require.Equal(t, "rgb(1, 2, 3)", e.Longhands["background-color"])
			require.True(t, e.FitsStorage())
		})
	}
}

func TestStates_R11Dark(t *testing.T) {
	f := renderSite(t, `@media(prefers-color-scheme:dark){body{background:#111}.btn{background:gray}.btn:hover{color:red}}`, renderButton, nil)
	r, b := f.renderer(t, "")
	out := r.renderBundle(f.ctx, b)
	for _, e := range out {
		require.Equal(t, "pure", e.Render, "%v %v", e.Assignment, e.Diagnostics)
	}
	require.Len(t, out, 3)
	for _, e := range out[1:] {
		require.Equal(t, "dark", e.Env.Media["prefers-color-scheme"])
		require.Equal(t, "rgb(128, 128, 128)", e.Longhands["background-color"])
		if len(e.Assignment) > 1 {
			require.Equal(t, "rgb(255, 0, 0)", e.Longhands["color"])
		}
	}
	require.True(t, slices.ContainsFunc(out, func(e designlib.Evidence) bool { return e.Assignment.Value("self.pseudo.hover") == "on" }))
	// Editing the app sheet changes its S1 digest even if all existing
	// rule positions are preserved. Keep both the refusal and the event.
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	require.NoError(t, p.evaluate(`matchMedia('(prefers-color-scheme:dark)').addEventListener('change',()=>document.styleSheets[0].insertRule('.unused{color:red}',document.styleSheets[0].cssRules.length))`, nil))
	var e designlib.Evidence
	p.capture(b.states[1], &e)
	require.Equal(t, "not_rendered: rule not matched", e.Render, e.Diagnostics)
	require.Contains(t, e.Diagnostics, "impure: stylesheet changed")
}

func TestStates_R11Layout(t *testing.T) {
	f := renderSite(t, hoverRule+`body{overflow-x:hidden;background:repeating-linear-gradient(#fff,#ccc 7px);padding-top:1200px;height:3000px}
 .btn:focus-visible{height:62px}`, renderButton, nil)
	r, b := f.renderer(t, "")
	b.states = []renderState{{}, {intent: "probe", assignment: designlib.NewAssignment("self.keyboard-focus=on"), changes: []renderChange{{Kind: "keyboard-focus", Anchor: "self", Value: "on"}}}}
	out := r.renderBundle(f.ctx, b)
	for _, e := range out {
		require.Equal(t, "pure", e.Render, e.Diagnostics)
	}
	require.Equal(t, 62, out[1].Subject.H)
}

func TestStates_R11Overflow(t *testing.T) {
	f := renderSite(t, hoverRule+`body{overflow-x:hidden}`, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	var e designlib.Evidence
	require.NotEmpty(t, p.capture(b.states[0], &e), e.Render)
	require.Equal(t, "pure", e.Render)
	for _, tc := range []struct {
		css     string
		clipped bool
	}{
		{"contain:paint;width:50px", true},
		{"overflow:hidden;contain:layout;width:99.75px", true},
		{"overflow:hidden;contain:layout;width:100.25px", false},
	} {
		var clipped bool
		require.NoError(t, p.evaluate(fmt.Sprintf(`(document.body.style.cssText=%q,renderState.geometry().clipped)`, tc.css), &clipped))
		require.Equal(t, tc.clipped, clipped, tc.css)
	}
}

func TestStates_R11Selectors(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.evaluate(`(()=>{
 const sheet=new CSSStyleSheet();
 sheet.replaceSync('@namespace xlink url(http://www.w3.org/1999/xlink); [xlink|href], [*|lang]{color:red}.btn:hover:has(+ .next),.btn:hover:has(.inside),.btn:only-child,.btn:nth-last-child(2),.btn:empty{color:blue}');
 document.adoptedStyleSheets.push(sheet);
 })()`, nil))
	require.NoError(t, p.prepare(b))
	var start string
	require.NoError(t, p.evaluate("renderState.startingState().value", &start))
	require.NotEmpty(t, start)
	for _, js := range []string{
		`el.insertAdjacentHTML('afterend','<i hidden class=next></i>')`,
		`el.insertAdjacentHTML('beforeend','<i hidden class=inside></i>')`,
		`el.setAttributeNS('http://www.w3.org/1999/xlink','xlink:href','x')`,
		`el.insertAdjacentHTML('afterend','<i hidden></i>'.repeat(512))`,
	} {
		var result struct{ Value, Reason string }
		require.NoError(t, p.evaluate(`(()=>{const el=renderState.element;`+js+`;return renderState.startingState()})()`, &result))
		if strings.Contains(js, "512") {
			require.Equal(t, "starting state budget", result.Reason)
		} else {
			require.NotEmpty(t, result.Value, result.Reason)
			require.NotEqual(t, start, result.Value)
			start = result.Value
		}
	}
}

func TestStates_R11Sizing(t *testing.T) {
	f := renderSite(t, `.wrap{container:card / inline-size;width:200px}@container card (min-width:300px){.btn{color:red}}`, "<div class=wrap>"+renderButton+"</div>", nil)
	r, b := f.renderer(t, "")
	for _, deep := range []bool{false, true} {
		p, err := r.open(f.ctx, b)
		require.NoError(t, err)
		if deep {
			require.NoError(t, p.evaluate(`(()=>{for(let i=0;i<32;i++){const wrap=document.createElement('div');wrap.style.containerType='inline-size';document.querySelector('#save').before(wrap);wrap.append(document.querySelector('#save'))}})()`, nil))
		} else {
			require.NoError(t, p.evaluate(`(()=>{
 document.body.insertAdjacentHTML('beforeend','<i hidden></i>'.repeat(1500));
 const sheet=new CSSStyleSheet();
 sheet.replaceSync(Array.from({length:1500},(_,i)=>'.item'+i+'{color:blue}').join(''));
 document.adoptedStyleSheets.push(sheet);
 })()`, nil))
		}
		require.NoError(t, p.prepare(b))
		var e designlib.Evidence
		p.capture(b.states[1], &e)
		want := "pure"
		if deep {
			want = "not_rendered: container sizing limit"
		}
		require.Equal(t, want, e.Render, e.Diagnostics)
		p.close()
	}
}

func TestStates_R11Reasons(t *testing.T) {
	f := renderSite(t, hoverRule+`@media(prefers-color-scheme:dark){.btn{display:none}}`, renderButton, nil)
	r, b := f.renderer(t, "")
	for _, tc := range []struct{ name, want, secondary string }{
		{"sibling", "needs sibling .peer", ""},
		{"media", "media baseline unavailable", "not_rendered: not visible"},
		{"overflow", "stylesheet unavailable", "impure: console error"},
		{"unknown", "stylesheet unavailable", "impure: console error"},
		{"timeout", "crawl timeout", "not_rendered: route changed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, err := r.open(f.ctx, b)
			require.NoError(t, err)
			defer p.close()
			require.NoError(t, p.prepare(b))
			s := renderState{}
			switch tc.name {
			case "sibling":
				s.changes = []renderChange{{Anchor: "sibling(.peer, adjacent)", Kind: "pseudo", Name: "hover", Value: "on"}}
			case "media":
				s.assignment = designlib.NewAssignment("media.prefers-color-scheme=dark", "self.pseudo.hover=on")
				s.changes = []renderChange{{Kind: "media", Name: "prefers-color-scheme", Value: "dark"}, {Anchor: "self", Kind: "pseudo", Name: "hover", Value: "on"}}
			case "unknown":
				require.NoError(t, p.evaluate(`renderState.watch=()=>({unknown:true});true`, nil))
				p.console.Store(true)
			case "overflow":
				p.sheetOverflow.Store(true)
				p.console.Store(true)
			case "timeout":
				expired, done := context.WithDeadline(f.ctx, time.Now().Add(-time.Second))
				defer done()
				p.crawl = expired
				p.route = "/different"
			}
			var e designlib.Evidence
			p.capture(s, &e)
			require.Equal(t, "not_rendered: "+tc.want, e.Render, e.Diagnostics)
			if tc.secondary != "" {
				require.Contains(t, e.Diagnostics, tc.secondary)
			}
			require.False(t, e.Measured())
		})
	}
}

func TestStates_R11PseudoReadback(t *testing.T) {
	f := renderSite(t, hoverRule, renderButton, nil)
	r, b := f.renderer(t, "")
	p, err := r.open(f.ctx, b)
	require.NoError(t, err)
	defer p.close()
	require.NoError(t, p.prepare(b))
	s := renderState{}
	for _, name := range []string{"checked", "indeterminate"} {
		s.changes = append(s.changes, renderChange{Kind: "pseudo", Anchor: "self", Name: name, Value: "on"})
	}
	var e designlib.Evidence
	require.Empty(t, p.apply(s, &e))
	var result struct {
		Both bool
		Why  string
	}
	require.NoError(t, p.evaluate(`({both:renderState.element.matches(':checked:indeterminate'),why:renderState.verify()})`, &result))
	t.Logf("forced checked and indeterminate on button %+v", result)
	if result.Both {
		require.Empty(t, result.Why)
	} else {
		require.Contains(t, result.Why, "not realised self :")
	}
}

// Rendering several contexts at once must not change a single result.
// The first crawl gives both compared crawls a previous graph, so their
// finding statuses and reviews are comparable too.
func TestStates_ParallelRenderMatchesSerial(t *testing.T) {
	fixture, _ := kilnSite(t)
	workers := 0
	if renderWorkers() < 2 {
		workers = 4 // this machine's default is serial; still compare a pool
	}
	t.Logf("default pool %d, compared pool %d", renderWorkers(), max(workers, renderWorkers()))
	fixture.crawlQuery(t, designQuery{workers: 1})
	parallel := fixture.crawlQuery(t, designQuery{workers: workers})
	serial := fixture.crawlQuery(t, designQuery{workers: 1})
	require.NotEmpty(t, serial.Findings)
	for _, g := range []*designlib.StateGraph{parallel, serial} {
		g.ID, g.PreviousID = "", ""
		g.RenderedAt = time.Time{} // when each crawl finished, not what it found
		// Chrome rasters combined states (forced colors with focus above
		// all) with varying edge pixels, also between two serial crawls.
		// Only their pixel-derived fields are left out; single states,
		// which findings rest on, must match to the pixel.
		for i := range g.Evidence {
			if e := &g.Evidence[i]; len(e.Assignment) > 1 && e.Measurement != nil {
				require.NotEmpty(t, e.Shot+e.ShotUnavailable)
				e.Shot, e.Measurement.FocusPaintChanged = "", false
			}
		}
	}
	require.Len(t, parallel.Evidence, len(serial.Evidence))
	for i, want := range serial.Evidence {
		require.Equal(t, want, parallel.Evidence[i], "%s %s %v", want.Example.Route, want.Example.Selector, want.Assignment)
	}
	require.Equal(t, serial.Findings, parallel.Findings)
	require.Equal(t, serial.Dimensions, parallel.Dimensions)
	require.Equal(t, serial.Skipped, parallel.Skipped)
	require.Equal(t, serial, parallel)
}
