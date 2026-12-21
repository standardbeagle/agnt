package daemon

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chromedp/cdproto/animation"
	"github.com/chromedp/cdproto/browser"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/css"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/emulation"
	"github.com/chromedp/cdproto/log"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/proxy/scripts"
)

//go:embed designlib_render.js
var renderSource string

var renderJS = strings.Replace(renderSource, "__STATE_ATTRIBUTE__", designlib.StateAttributePattern, 1)

const freezeCSS = `*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}`

// Both agnt frames normally open a control channel. Prevent its creation
// in this disposable page only. No real connection is exempt from refusal.
const noRenderTransport = `(() => {
 // The hidden proxy indicator must not replace its theme stylesheet
 // during a media capture. Keep the application's listeners intact.
 if (window===top) window.__agntRenderShell=true;
 const Native=window.WebSocket;
 window.WebSocket=new Proxy(Native,{construct(target,args,ctor) {
   if (args[0]===(location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/__devtool_metrics')
     return Object.assign(new EventTarget(),{readyState:3,close(){}});
   return Reflect.construct(target,args,ctor);
 }});
})()`

type stateRenderer struct {
	visitor     *designVisitor
	guard       *crawlGuard
	resetFailed int
	// Plans keep touch bundles adjacent to their example. Retain only
	// this example's transient reference, even with no_shots.
	base renderSample
	// Reference path for comparing reset and fresh-context results in tests.
	// Production never applies two witnesses in one context: a timer can
	// leave residue after a clean reset and a quiet observation window.
	reuse bool
	// job holds one plan state's comparisons and job-local results. Nil
	// for a bare bundle render.
	job *stateJob
	// renderOne renders one plan state. Nil is renderJob; tests fake it.
	renderOne func(context.Context, *stateJob)
}

func (r *stateRenderer) note(path string, err error) {
	if r.job != nil {
		r.job.notes = append(r.job.notes, stateNoteEntry{path, err})
		return
	}
	r.visitor.stateNote(path, err)
}

func (r *stateRenderer) keepStyle() func(string) (string, bool) {
	if r.job != nil {
		return r.job.keepStyle(r.visitor)
	}
	return r.visitor.keepStyleText
}

func (v *designVisitor) renderStates(ctx context.Context, guard *crawlGuard) error {
	states, components := v.store.RenderInputs()
	planner, remaining := reserveStates(renderSummary{states, components}, nil)
	v.state.planStates(plannedStates(planner))
	return v.renderPlan(ctx, guard, planner, remaining, nil)
}

func (v *designVisitor) renderPlan(ctx context.Context, guard *crawlGuard, planner statePlan, remaining int, check *designRecheck) error {
	if len(planner.families) == 0 {
		return nil
	}
	// Reconcile the staged PNGs with the published graph on every exit,
	// including cancellation after the last bundle and failed validation.
	defer v.store.ReconcileShots()
	graph := designlib.NewStateGraph()
	r := stateRenderer{visitor: v, guard: guard}
	audits, err := r.renderAll(ctx, planner.families, &remaining, check, graph)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	graph.ResetFailed = r.resetFailed
	if err := planner.finish(graph); err != nil {
		return err
	}
	// Findings copy the source locations of the rules they cite.
	edits := v.resolveSources(ctx, graph, audits)
	for _, audit := range audits {
		audit.edits = edits
		audit.findings(graph)
	}
	v.store.Summary().StateOutliers(graph)
	if err := ctx.Err(); err != nil {
		return err
	}
	if check != nil {
		return v.store.ApplyRecheck(check.previous, graph, check.ids[0], len(check.paths), check.ids[1:]...)
	}
	if v.publish != nil {
		return v.publish(ctx, graph)
	}
	return v.store.SetStateGraphContext(ctx, graph)
}

type renderPage struct {
	*renderSession
	ctx context.Context
}

// A deadline scopes the executor only. The target listener and every
// operation share the same session without copying atomics or maps.
type renderSession struct {
	crawl                      context.Context
	editing                    atomic.Pointer[css.StyleSheetID]
	guard                      *crawlGuard
	close                      func()
	world                      stateWorld
	node                       cdp.NodeID
	forced                     []cdp.NodeID
	env                        designlib.Environment
	badBase, retired           bool
	nativeInput                bool
	baseline, sheetDigest      string
	baseDigest                 string
	style                      designlib.Style
	sheetsChanged              atomic.Bool
	pseudoOwners               sync.Map // pseudo-element frontend ID -> originating element ID
	sheetOwners                sync.Map // css.StyleSheetID -> sheetOwner
	keepStyle                  func(string) (string, bool)
	freezeSheet                css.StyleSheetID
	boundSheets                map[css.StyleSheetID]bool
	activeSheets               map[css.StyleSheetID]bool // accessed only by the serial CDP listener
	sheetOverflow              atomic.Bool
	captureTimeout             time.Duration
	route                      string
	baseRead                   designlib.Evidence
	background                 []byte
	backgroundRect             designlib.Rect
	baseSubject                designlib.Rect
	request, resource, console atomic.Bool
	unattributed               atomic.Bool
}

// Blink exposes generated content as separate hit targets with no ordinary
// DOM parent in JavaScript. Index only these edges in the existing snapshot.
// State changes can create or remove pseudo-elements after prepare.
func (p *renderPage) indexPseudos(n *cdp.Node) {
	if n == nil {
		return
	}
	for _, pseudo := range n.PseudoElements {
		p.pseudoOwners.Store(pseudo.NodeID, n.NodeID)
	}
	for _, child := range n.Children {
		p.indexPseudos(child)
	}
	for _, shadow := range n.ShadowRoots {
		p.indexPseudos(shadow)
	}
	p.indexPseudos(n.ContentDocument)
}

func (p *renderPage) listen(event any) {
	switch e := event.(type) {
	case *dom.EventSetChildNodes:
		// DOM.requestNode pushes only the paths needed by the inspector.
		for _, n := range e.Nodes {
			p.indexPseudos(n)
		}
	case *dom.EventPseudoElementAdded:
		p.pseudoOwners.Store(e.PseudoElement.NodeID, e.ParentID)
	case *dom.EventPseudoElementRemoved:
		p.pseudoOwners.Delete(e.PseudoElementID)
	case *css.EventStyleSheetAdded:
		if p.activeSheets == nil {
			p.activeSheets = make(map[css.StyleSheetID]bool)
		}
		if e.Header == nil || e.Header.StyleSheetID == "" || len(p.activeSheets) >= maxStateHeaders {
			p.sheetOverflow.Store(true)
		} else {
			p.activeSheets[e.Header.StyleSheetID] = true
			url := e.Header.SourceURL
			if len(url) > designlib.MaxSheetFieldBytes {
				url = "" // A long data URL still has a resolvable owner node.
			}
			// Only the documented SourceMap header supplies this. Keep a
			// bounded copy for source lookup after rendering, never storage.
			mapURL := e.Header.SourceMapURL
			if len(mapURL) > 2048 {
				mapURL = ""
			}
			p.sheetOwners.Store(e.Header.StyleSheetID, sheetOwner{node: e.Header.OwnerNode, url: url, mapURL: mapURL, inline: e.Header.IsInline, startLine: int64(e.Header.StartLine), constructed: e.Header.IsConstructed})
		}
		p.sheetsChanged.Store(true)
	case *css.EventStyleSheetRemoved:
		delete(p.activeSheets, e.StyleSheetID)
		p.sheetOwners.Delete(e.StyleSheetID)
		p.sheetsChanged.Store(true)
	case *css.EventStyleSheetChanged:
		// CSS.enable enumerates active sheets before navigation. Blink
		// also reports synthetic inline declarations on any attribute
		// write, and detached scratch sheets used by canonicalRules.
		// Neither is active. The DOM observer accounts for inline edits.
		if id := p.editing.Load(); id != nil && *id == e.StyleSheetID && p.editing.CompareAndSwap(id, nil) {
			return
		}
		if p.activeSheets[e.StyleSheetID] {
			p.sheetsChanged.Store(true)
		}
	case *runtime.EventExceptionThrown:
		p.console.Store(true)
	case *log.EventEntryAdded:
		if e.Entry != nil && e.Entry.Level == log.LevelError {
			p.console.Store(true)
		}
	case *runtime.EventConsoleAPICalled:
		if e.Type == runtime.APITypeError {
			p.console.Store(true)
		}
	}
}

func (p *renderPage) evaluate(expr string, out any) error {
	return chromedp.Evaluate(expr, out, func(a *runtime.EvaluateParams) *runtime.EvaluateParams {
		return a.WithContextID(p.world.id).WithAwaitPromise(true)
	}).Do(p.ctx)
}

func (p *renderPage) nodeID(expr string) (cdp.NodeID, error) {
	var obj *runtime.RemoteObject
	if err := p.world.evaluate(expr, &obj).Do(p.ctx); err != nil {
		return 0, err
	}
	if obj == nil || obj.ObjectID == "" {
		return 0, errors.New("missing state node")
	}
	defer runtime.ReleaseObject(obj.ObjectID).Do(p.ctx)
	id, err := dom.RequestNode(obj.ObjectID).Do(p.ctx)
	if err == nil && id == 0 {
		err = errors.New("unresolved state node")
	}
	return id, err
}

func baseMetrics() *emulation.SetDeviceMetricsOverrideParams {
	return emulation.SetDeviceMetricsOverride(designViewportW, designViewportH, designlib.PreviewScale, false)
}

func (r *stateRenderer) open(ctx context.Context, b Bundle) (*renderPage, error) {
	parent := r.visitor.sess.Context()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if parent == nil {
		return nil, errors.New("crawl browser stopped")
	}
	// chromedp.WithNewBrowserContext sends newWindow:false. Chrome cannot
	// open a tab in a fresh context until it has its first window.
	browserCtx := cdp.WithExecutor(parent, chromedp.FromContext(parent).Browser)
	lifetime, cancel := context.WithCancelCause(browserCtx)
	// The first chromedp.Run owns the target reader for its entire life.
	// Stop the navigation timer without cancelling that reader.
	nav := time.AfterFunc(designNavTimeout, func() { cancel(context.DeadlineExceeded) })
	defer nav.Stop()
	stop := context.AfterFunc(ctx, func() { cancel(ctx.Err()) })
	id, err := target.CreateBrowserContext().WithDisposeOnDetach(true).Do(lifetime)
	if err != nil || id == "" {
		if cause := context.Cause(lifetime); cause != nil {
			err = cause
		}
		stop()
		cancel(nil)
		if err == nil {
			err = errors.New("missing browser context")
		}
		return nil, err
	}
	r.guard.rendering.Store(id, new(renderStatus))
	dispose := func() {
		stop()
		cancel(nil)
		cleanup, done := context.WithTimeout(browserCtx, 5*time.Second)
		defer done()
		if err := target.DisposeBrowserContext(id).Do(cleanup); err != nil {
			// Never release a seal on a context that might still be live.
			if parent.Err() == nil {
				r.guard.stop("disposing sealed browser context: " + err.Error())
			}
			return
		}
		if err := r.guard.retire(cleanup, id); err != nil && parent.Err() == nil {
			r.guard.stop("draining disposed browser context: " + err.Error())
		}
	}
	tid, err := target.CreateTarget("about:blank").WithBrowserContextID(id).WithNewWindow(true).Do(lifetime)
	if err != nil {
		if cause := context.Cause(lifetime); cause != nil {
			err = cause
		}
		dispose()
		return nil, err
	}
	tab, closeTab := chromedp.NewContext(lifetime, chromedp.WithTargetID(tid))
	// WithTargetID does not populate the browser context on attachment.
	chromedp.FromContext(tab).BrowserContextID = id
	p := &renderPage{renderSession: &renderSession{
		crawl:     ctx,
		route:     r.visitor.settledRoutes[b.path],
		env:       designlib.Environment{ViewportW: designViewportW},
		guard:     r.guard,
		keepStyle: r.keepStyle(),
		close: func() {
			closeTab()
			dispose()
		},
	}}
	chromedp.ListenTarget(tab, p.listen)
	err = chromedp.Run(tab, chromedp.ActionFunc(func(exec context.Context) error {
		p.ctx = exec
		c := chromedp.FromContext(exec)
		if err := r.guard.waitGuarded(exec, c.BrowserContextID, c.Target.TargetID); err != nil {
			return errSealIncomplete
		}
		if _, err := page.AddScriptToEvaluateOnNewDocument(noRenderTransport).Do(exec); err != nil {
			return err
		}
		if err := log.Enable().Do(exec); err != nil {
			return err
		}
		if err := css.Enable().Do(exec); err != nil {
			return err
		}
		_, version, _, _, _, err := browser.GetVersion().Do(cdp.WithExecutor(exec, c.Browser))
		if err != nil {
			return err
		}
		p.env.Chrome = designlib.StateText(version, 200)
		if err := baseMetrics().Do(exec); err != nil {
			return err
		}
		if err := chromedp.Navigate(r.visitor.base + b.path).Do(exec); err != nil {
			return fmt.Errorf("navigation failed: %w", err)
		}
		if err := chromedp.Poll("("+designReadyJS+")===1", nil, chromedp.WithPollingTimeout(designReadyTimeout)).Do(exec); err != nil {
			return fmt.Errorf("ready check failed: %w", err)
		}
		if err := chromedp.Evaluate(hideAgntChrome, nil).Do(exec); err != nil {
			return err
		}
		if err := p.world.create(exec); err != nil {
			return err
		}
		// Use exactly the same Style normalisation and quiet window as Visit.
		adapter := `window.__devtool_page={
			doc:()=>document,
			query:s=>typeof s==='string' ? document.querySelector(s) : document.querySelector(s.host)?.shadowRoot?.querySelector(s.selector),
			computed:el=>getComputedStyle(el)
		};`
		return p.evaluate(adapter+scripts.DesignLibraryReader()+"\n"+designlib.StatesJS()+"\n"+renderJS+"\n"+statePaintJS+"\n__devtool_designlib.settle()", nil)
	}))
	if err != nil {
		if cause := context.Cause(lifetime); cause != nil {
			err = cause
		}
		p.close()
		return nil, err
	}
	return p, nil
}

var errOpenConnection = errors.New("open connection")

// Each operation gets a fresh deadline under the crawl lifetime.
func (p renderPage) deadline() (*renderPage, context.CancelFunc) {
	timeout := p.captureTimeout
	if timeout == 0 {
		timeout = designNavTimeout
	}
	ctx, cancel := context.WithTimeout(p.ctx, timeout)
	p.ctx = ctx
	return &p, cancel
}

func (p *renderPage) barrier() error {
	c := chromedp.FromContext(p.ctx)
	return p.guard.sealChildren(p.ctx, c.BrowserContextID, c.Target.TargetID)
}

func (p *renderPage) seal() error {
	id := chromedp.FromContext(p.ctx).BrowserContextID
	p.guard.sealed.Store(id, &renderSeal{
		console: func() { p.console.Store(true) },
		request: func(_ string, rt string) {
			if rt == unattributedRequest {
				p.unattributed.Store(true)
			} else if renderResource(network.ResourceType(rt)) {
				p.resource.Store(true)
			} else {
				p.request.Store(true)
			}
		},
	})
	if err := p.barrier(); err != nil {
		return err
	}
	// Vendored chromedp routes both events and replies down messageQueue.
	// Target.run invokes listeners synchronously, including Execute's reply
	// listener. This evaluation and the final watch therefore fence p.listen.
	if err := p.evaluate("true", nil); err != nil {
		return errSealIncomplete
	}
	p.console.Store(false)
	if p.guard.refuseConnection(id) {
		return errOpenConnection
	}
	return nil
}

// Preserve application query order, escaping and duplicates. Only the
// proxy's content-frame marker can change between visits.
const settledRouteJS = `(()=>{
  const query=location.search.slice(1).split('&').filter(p=>p.split('=',1)[0]!=='__devtool_frame').join('&');
  const route=location.pathname+(query?'?'+query:'')+location.hash;
  return route.length<=8192 ? route : '';
})()`

func (p *renderPage) sameRoute() bool {
	var path string
	return p.route != "" && p.evaluate(settledRouteJS, &path) == nil && path == p.route
}

func (p *renderPage) prepare(b Bundle) error {
	return p.prepareSubject(b, b.example.Selector)
}

// Accept the same document selector or explicit {host, selector} as S1.
// The current crawl inventory supplies document selectors only.
func (p *renderPage) prepareSubject(b Bundle, subject any) error {
	p, done := p.deadline()
	defer done()
	if !p.sameRoute() {
		return errors.New("route changed")
	}
	if err := p.seal(); err != nil {
		return err
	}
	sheet, err := css.CreateStyleSheet(p.world.frame).Do(p.ctx)
	if err != nil {
		return err
	}
	if _, err = css.SetStyleSheetText(sheet, freezeCSS).Do(p.ctx); err != nil {
		return err
	}
	if err = animation.Enable().Do(p.ctx); err != nil {
		return err
	}
	if err = animation.SetPlaybackRate(0).Do(p.ctx); err != nil {
		return err
	}
	if err = p.evaluate("renderState.settle(0)", nil); err != nil {
		return err
	}
	var found bool
	sel, err := json.Marshal(subject)
	if err != nil {
		return err
	}
	freeze, _ := json.Marshal(freezeCSS)
	if err = p.evaluate("renderState.init("+string(sel)+","+string(freeze)+")", &found); err != nil {
		return err
	}
	if !found {
		return errors.New("example unavailable")
	}
	p.style = b.style
	// Flush adoption of the freeze sheet in open shadow roots before
	// fencing stylesheet events in each replacement context.
	if err = p.evaluate("(renderState.element.getBoundingClientRect(), innerWidth)", &p.env.ViewportW); err != nil {
		return err
	}
	// Bind the content document to this DOM session before requesting
	// frontend IDs for JS objects from its isolated world.
	_, err = dom.GetDocument().WithDepth(0).Do(p.ctx)
	if err != nil {
		return err
	}
	p.node, err = p.nodeID("renderState.element")
	if err != nil {
		return err
	}
	if err = p.evaluate("renderState.element instanceof HTMLInputElement && renderState.element.type==='text'", &p.nativeInput); err != nil {
		return err
	}
	if b.baseline == "" {
		return errors.New("baseline unavailable")
	}
	p.baseline = b.baseline
	// Let Blink report every adopted inspector sheet before arming
	// stylesheet events. The DOM and CSSOM observers are already live.
	if err = p.evaluate("renderState.settle(0)", nil); err != nil {
		return err
	}
	if err = p.evaluate("renderState.sheetDigest()", &p.sheetDigest); err != nil || p.sheetDigest == "" {
		return errors.New("stylesheet unavailable")
	}
	if strings.HasPrefix(p.sheetDigest, "[") {
		p.sheetDigest = fmt.Sprintf("%x", sha256.Sum256([]byte(p.sheetDigest)))
	}
	// Navigation, the inspector freeze sheet and initial shadow adoption
	// precede this fence. All subsequent sheet changes retire the context.
	p.sheetsChanged.Store(false)
	return nil
}

func (p *renderPage) apply(s renderState, e *designlib.Evidence) string {
	env := &e.Env
	for _, m := range s.media {
		if m.Unsupported {
			return "media not realised"
		}
	}
	if s.intent == "probe" && slices.Contains(s.assignment, "self.keyboard-focus=on") {
		if reason := p.keyboardProbe(); reason != "" {
			return reason
		}
	}
	if s.contradictory {
		return "contradictory"
	}
	var features []*emulation.MediaFeature
	for _, c := range s.changes {
		if c.Kind != "media" {
			continue
		}
		if env.Media == nil {
			env.Media = map[string]string{}
		}
		name, value := designlib.StateText(c.Name, 200), designlib.StateText(c.Value, 200)
		if name == "" || name != c.Name || value != c.Value {
			return "media not realised"
		}
		env.Media[name] = value
		switch c.Name {
		case "hover", "pointer":
			if !mediaFeature.MatchString(name + ":" + value) {
				return "media not realised"
			}
			// Chrome ignores these features in setEmulatedMedia. Verify the
			// launch flags or the one-way touch override below.
		case "width":
			width := renderWidth(c.Value)
			if width == 0 || emulation.SetDeviceMetricsOverride(int64(width), designViewportH, designlib.PreviewScale, false).Do(p.ctx) != nil || p.evaluate("innerWidth", &env.ViewportW) != nil {
				return "media not realised"
			}
		default:
			if strings.HasPrefix(c.Name, "prefers-") || c.Name == "forced-colors" {
				features = append(features, &emulation.MediaFeature{Name: c.Name, Value: c.Value})
			}
		}
	}
	if len(features) > 0 && emulation.SetEmulatedMedia().WithFeatures(features).Do(p.ctx) != nil {
		return "media not realised"
	}
	if s.touch {
		if emulation.SetTouchEmulationEnabled(true).WithMaxTouchPoints(1).Do(p.ctx) != nil {
			return "media not realised"
		}
		env.Touch = true
	}
	for _, feature := range s.changes {
		if feature.Kind == "media" && (feature.Name == "hover" || feature.Name == "pointer") {
			var matches bool
			if p.evaluate(fmt.Sprintf("matchMedia('(%s:%s)').matches", feature.Name, feature.Value), &matches) != nil || !matches {
				return "media not realised"
			}
		}
	}
	if len(s.changes) == 0 {
		return ""
	}
	if len(env.Media) > 0 || env.Touch {
		// Media re-colours the whole document. Its own capture is the
		// reference for comparisons in that environment. Never compare
		// forced-colour focus to a normal-colour backdrop.
		p.background = nil
		if slices.ContainsFunc(s.changes, func(c renderChange) bool { return c.Kind != "media" }) {
			if p.evaluate("renderState.settle(100)", nil) != nil {
				e.Diagnostics = append(e.Diagnostics, "not_rendered: media baseline unsettled")
				return "media baseline unavailable"
			}
			var before designlib.Evidence
			media := renderState{assignment: slices.DeleteFunc(slices.Clone(s.assignment), func(pair string) bool { return !strings.HasPrefix(pair, "media.") }), media: s.media}
			p.readPaint(media, &before, true)
			if before.Render != "pure" || len(before.Diagnostics) > 0 {
				if before.Render != "pure" {
					e.Diagnostics = append(e.Diagnostics, before.Render)
				}
				e.Diagnostics = append(e.Diagnostics, before.Diagnostics...)
				return "media baseline unavailable"
			}
		}
	}
	changes, _ := json.Marshal(s.changes)
	var result struct {
		Reason  string
		Pseudos [][]string
	}
	if p.evaluate("renderState.apply("+string(changes)+")", &result) != nil {
		return "not forceable"
	}
	if result.Reason != "" {
		return result.Reason
	}
	for i, names := range result.Pseudos {
		id, err := p.nodeID(fmt.Sprintf("renderState.forced[%d]", i))
		if err != nil || css.ForcePseudoState(id, names).Do(p.ctx) != nil {
			return "not realised :" + strings.Join(names, " :")
		}
		p.forced = append(p.forced, id)
	}
	return ""
}

func (p *renderPage) capture(s renderState, e *designlib.Evidence) []byte {
	return p.observe(s, e, nil)
}

// Fidelity reads use the same settle, guard and observation window as
// captures, without imposing capture eligibility on the unchanged state.
func (p *renderPage) observe(s renderState, e *designlib.Evidence, reference *renderSample) []byte {
	lifetime := p
	p, finish := p.deadline()
	if s.removal == nil || e.Env.Chrome == "" {
		e.Env = p.env
	}
	// Always close the observation window, including early refusals. Swap
	// at the end so events during reset or between reads cannot be lost.
	defer func() {
		var reasons []string
		timedOut := errors.Is(p.ctx.Err(), context.DeadlineExceeded)
		finish()
		// The barrier gets its own five seconds on the target lifetime.
		// A slow screenshot cannot invalidate previously certified nodes.
		if err := lifetime.barrier(); err != nil {
			reasons = append(reasons, "not_rendered: "+err.Error())
		}
		var watch struct{ Mutated, CSSChanged, Unknown bool }
		if !timedOut {
			ctx, cancel := context.WithTimeout(lifetime.ctx, 5*time.Second)
			check := renderPage{renderSession: p.renderSession, ctx: ctx}
			if !check.sameRoute() {
				reasons = append(reasons, "not_rendered: route changed")
			}
			err := check.evaluate("renderState.watch()", &watch)
			cancel()
			if err != nil {
				reasons = append(reasons, "not_rendered: watch failed")
			}
		}
		if p.unattributed.Swap(false) {
			reasons = append(reasons, "impure: "+unattributedRequest)
		}
		if p.request.Swap(false) {
			reasons = append(reasons, "impure: the page made a request")
		}
		if p.resource.Swap(false) {
			reasons = append(reasons, "impure: resource not cached")
		}
		if watch.Mutated {
			reasons = append(reasons, "impure: page mutated")
		}
		if p.console.Swap(false) {
			reasons = append(reasons, "impure: console error")
		}
		if watch.CSSChanged || p.sheetsChanged.Load() {
			reasons = append(reasons, "impure: stylesheet changed")
		}
		if watch.Unknown || p.sheetOverflow.Load() {
			reasons = append(reasons, "not_rendered: stylesheet unavailable")
		}
		if p.badBase {
			reasons = append(reasons, "impure: base differs")
		}
		resolveVerdict(e, reasons...)
		timeout := ""
		if p.crawl != nil && errors.Is(p.crawl.Err(), context.DeadlineExceeded) {
			timeout = "not_rendered: crawl timeout"
		} else if timedOut {
			timeout = "not_rendered: capture timeout"
		}
		if timeout != "" {
			previous := e.Render
			e.Render = timeout
			resolveVerdict(e, previous)
		}
		if len(s.assignment) == 0 && reference == nil {
			// Retain the actual verdict (including secondary impurities)
			// before wire limits or shot storage can discard a valid read.
			p.baseRead = *e
			p.baseRead.MatchedRules = slices.Clone(e.MatchedRules)
			p.baseRead.Diagnostics = slices.Clone(e.Diagnostics)
		}
		if reference == nil {
			// A comparison is never published as an evidence record.
			e.ClearRefusal()
			trimEvidence(e)
		}
		p.retired = p.retired || e.Render != "pure"
	}()
	if !p.sameRoute() {
		e.Render = "not_rendered: route changed"
		return nil
	}
	if p.retired {
		e.Render = "not_rendered: context retired"
		return nil
	}
	if s.removal != nil {
		return p.removed(s, e)
	}
	if why := p.apply(s, e); why != "" {
		e.Render = "not_rendered: " + designlib.StateText(why, 200)
		return nil
	}
	holdScroll := s.intent == "probe" && s.assignment.Value(keyboardID) == "on"
	if p.evaluate(fmt.Sprintf("renderState.settle(100,false,%t)", holdScroll), nil) != nil {
		e.Render = "not_rendered: settle failed"
		return nil
	}
	if reference != nil {
		p.checkBaseline(*reference, e)
		return nil
	}
	return p.read(s, e)
}

// A measurement or realisation refusal wins over every impurity. A
// specific impurity wins over bundle fidelity. Keep the remaining reasons
// in order and apply the byte limit to the final wire representation.
func finalizeEvidence(e *designlib.Evidence, reasons ...string) {
	resolveVerdict(e, reasons...)
	e.ClearRefusal()
	trimEvidence(e)
}

func resolveVerdict(e *designlib.Evidence, reasons ...string) {
	rank := func(reason string) int {
		switch {
		case strings.HasPrefix(reason, "not_rendered: "):
			return 0
		case reason == "impure: base differs":
			return 2
		case strings.HasPrefix(reason, "impure: "):
			return 1
		default:
			return 3
		}
	}
	if e.Render == "" {
		e.Render = "not_rendered: measurement unavailable"
	}
	all := append([]string{e.Render}, e.Diagnostics...)
	all = append(all, reasons...)
	e.Diagnostics = nil
	for _, r := range all {
		if r == "" || r == "pure" || r == e.Render || slices.Contains(e.Diagnostics, r) {
			continue
		}
		if rank(r) < rank(e.Render) {
			e.Render, r = r, e.Render
		}
		if r != "pure" {
			e.Diagnostics = append(e.Diagnostics, r)
		}
	}
}

func trimEvidence(e *designlib.Evidence) {
	if len(e.Diagnostics) > 16 {
		e.Diagnostics = e.Diagnostics[:16]
	}
	fitsBytes := func() bool {
		raw, err := json.Marshal(e)
		return err == nil && len(raw) <= designlib.MaxEvidenceBytes
	}
	if fitsBytes() {
		return
	}

	// Optional attribution must never displace a measurement.
	for i := range e.MatchedRules {
		e.MatchedRules[i].Declarations = nil
		e.MatchedRules[i].SourceFile = ""
		e.MatchedRules[i].Line = 0
		e.MatchedRules[i].Served = nil
	}
	if fitsBytes() {
		return
	}

	if e.Shot != "" {
		e.Shot = ""
		e.ShotUnavailable = "shot budget"
		if fitsBytes() {
			return
		}
	}
	// Preserve the original verdict first. Oversized provenance and media
	// can exceed the wire limit even after removing all measured fields.
	const budget = "not_rendered: evidence budget"
	if e.Render != "pure" && e.Render != budget {
		e.Diagnostics = append([]string{designlib.StateText(e.Render, 214)}, e.Diagnostics[:min(15, len(e.Diagnostics))]...)
	}
	e.Render = budget
	e.ClearRefusal()
	if fitsBytes() {
		return
	}
	e.Witness = nil
	e.Env.Media = nil
	if len(e.Diagnostics) > 1 {
		e.Diagnostics = e.Diagnostics[:1]
	}
	// A transient check has no example or key. Check the final wire
	// size independently of those publication-only fields.
	if fitsBytes() {
		return
	}
	e.Env.Chrome = ""
	if !fitsBytes() {
		// Keep the bounded primary reason even when nothing else fits.
		// Add accounts for an unrepresentable identity as a budget skip.
		e.Diagnostics = nil
	}
}

type renderSample struct {
	evidence    designlib.Evidence
	png         []byte
	background  []byte
	sheetDigest string
	baseDigest  string
}

func (p *renderPage) reset(base renderSample) (ok bool) {
	defer func() {
		if !ok {
			p.retired = true
		}
	}()
	if p.retired || base.evidence.Render != "pure" {
		return false
	}
	if !p.resetOverrides() {
		return false
	}
	var e designlib.Evidence
	p.observe(renderState{}, &e, &base)
	return e.Render == "pure"
}

func (p *renderPage) resetOverrides() bool {
	p, done := p.deadline()
	defer done()
	if p.evaluate("renderState.reset()", nil) != nil {
		return false
	}
	for _, id := range p.forced {
		if css.ForcePseudoState(id, []string{}).Do(p.ctx) != nil {
			return false
		}
	}
	p.forced = nil
	return emulation.SetEmulatedMedia().Do(p.ctx) == nil && baseMetrics().Do(p.ctx) == nil
}

// A crawl-style mismatch is propagated to every dependent witness.
// Only geometry refusals with a complete style read can anchor a hidden
// example. Any independent impurity (including a secondary one) vetoes it.
func (base renderSample) usable() bool {
	e := base.evidence
	if base.sheetDigest == "" || base.baseDigest == "" || len(e.Longhands) == 0 {
		return false
	}
	switch {
	case e.Render == "pure" || e.Render == "impure: base differs":
		if len(base.png) == 0 {
			return false
		}
	case baselineGeometry(e.Render):
		// Geometry blocked the shot. checkBaseline must reproduce the
		// same refusal before an intervention can be measured.
	default:
		return false
	}
	return !slices.ContainsFunc(e.Diagnostics, func(reason string) bool { return reason != "impure: base differs" })
}

func baselineGeometry(reason string) bool {
	return reason == "not_rendered: not visible" || reason == "not_rendered: incomplete padding" ||
		reason == "not_rendered: clipped by frame or ancestor" || reason == "not_rendered: unobserved frame" ||
		strings.HasPrefix(reason, "not_rendered: covered by ")
}

func renderSetupReason(ctx context.Context, err error) string {
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return "crawl timeout"
	case ctx.Err() != nil:
		return "cancelled"
	case errors.Is(err, chromedp.ErrPollingTimeout):
		return "ready timeout"
	case errors.Is(err, context.DeadlineExceeded):
		return "navigation timeout"
	case errors.Is(err, context.Canceled):
		return "crawl browser stopped"
	default:
		return designlib.StateText(err.Error(), 200)
	}
}

// renderBundle renders b's states and finishes them in order.
func (r *stateRenderer) renderBundle(ctx context.Context, b Bundle) []designlib.Evidence {
	var out []designlib.Evidence
	for _, s := range r.render(ctx, b) {
		out = append(out, r.finish(s))
	}
	return out
}

// renderedState is one state as its context left it: before declaration
// removals are budgeted, before wire limits and with its shot not stored.
type renderedState struct {
	evidence    designlib.Evidence
	shot        []byte
	baseDiffers bool
}

func (r *stateRenderer) render(ctx context.Context, b Bundle) []renderedState {
	var out []renderedState
	var p *renderPage
	if r.base.evidence.Example != b.example || len(b.states) > 0 && len(b.states[0].assignment) == 0 {
		r.base = renderSample{}
	}
	for i, s := range b.states {
		isBase := len(s.assignment) == 0
		e := designlib.Evidence{Label: b.label, Intent: s.intent, Assignment: s.assignment, Key: s.assignment.LogicalKey(), Example: b.example, Origin: "rendered", Reachable: "unknown", Env: designlib.Environment{ViewportW: designViewportW}}
		if s.witness.Selector != "" {
			e.Witness = &s.witness
		}
		if ctx.Err() != nil {
			e.Render = "not_rendered: " + renderSetupReason(ctx, ctx.Err())
		} else if b.example.Persona != "" || b.example.Fixture != "" {
			// The design-library walk has no setup replay. Never substitute an
			// anonymous visit for a persona or seeded fixture.
			e.Render = "not_rendered: needs setup"
		} else if !isBase && !r.base.usable() {
			e.Render = "not_rendered: baseline unavailable"
			if reason := r.base.evidence.Render; reason != "" && reason != "pure" {
				e.Diagnostics = append(e.Diagnostics, reason)
			}
		} else if p == nil {
			var err error
			p, err = r.open(ctx, b)
			if err == nil {
				err = p.prepare(b)
				e.Env = p.env
				if errors.Is(err, context.DeadlineExceeded) {
					err = errors.New("preparation timeout")
				}
			}
			if err != nil {
				e.Render = "not_rendered: " + renderSetupReason(ctx, err)
				r.note(b.example.Route, fmt.Errorf("render setup: %w", err))
			} else if !isBase {
				var check designlib.Evidence
				p.observe(renderState{}, &check, &r.base)
				switch check.Render {
				case "pure":
				case "impure: base differs":
					// Keep the crawl fidelity diagnostic on this context's witness.
					p.retired = false
				default:
					e.Render = check.Render
					e.Diagnostics = check.Diagnostics
					if !strings.HasPrefix(e.Render, "not_rendered: ") {
						finalizeEvidence(&e, "not_rendered: baseline not verified")
					}
				}
			}
		}
		var shot []byte
		if e.Render == "" {
			shot = p.capture(s, &e)
			if r.job != nil && e.Render == "pure" {
				r.job.inspect(p, s, &e, shot)
			}
			if isBase {
				r.base = renderSample{evidence: p.baseRead, png: shot, background: p.background, sheetDigest: p.sheetDigest, baseDigest: p.baseDigest}
			} else if !p.retired && r.reuse && !s.touch && i+1 < len(b.states) && !p.reset(r.base) {
				r.resetFailed++
			}
		}
		if isBase && r.base.sheetDigest == "" {
			r.base = renderSample{evidence: e}
		}
		if p != nil && (e.Render != "pure" || !r.reuse && !isBase || p.retired || s.touch || i+1 == len(b.states)) {
			p.close()
			p = nil
		}
		baseDiffers := !isBase && (r.base.evidence.Render == "impure: base differs" || slices.Contains(r.base.evidence.Diagnostics, "impure: base differs"))
		out = append(out, renderedState{evidence: e, shot: shot, baseDiffers: baseDiffers})
	}
	return out
}

// finish settles a rendered state and stores its shot. Shot storage has
// a crawl budget, so renderPlan finishes states in plan order.
func (r *stateRenderer) finish(s renderedState) designlib.Evidence {
	e := r.settle(s)
	if e.Shot != "" {
		if err := r.visitor.store.PutShot(e.Shot, s.shot); err != nil {
			why := "shot storage failed"
			if errors.Is(err, designlib.ErrShotBudget) {
				why = "shot budget"
			}
			e.Shot = ""
			e.ShotUnavailable = why
		}
	}
	return e
}

// settle applies base fidelity, the shot key and wire limits. It has no
// side effects beyond s's own evidence.
func (r *stateRenderer) settle(s renderedState) designlib.Evidence {
	e := s.evidence
	if s.baseDiffers {
		finalizeEvidence(&e, "impure: base differs")
	}
	if r.visitor.shots && len(s.shot) > 0 && !strings.HasPrefix(e.Render, "not_rendered: ") {
		// Pixel proof is already complete. As in no_shots mode,
		// failure to retain a PNG does not invalidate computed styles.
		if len(s.shot) > designlib.MaxShotBytes {
			e.ShotUnavailable = "shot budget"
		} else {
			e.Shot = designlib.StateShotKey(s.shot)
		}
	}
	finalizeEvidence(&e)
	if e.Shot != "" && !e.FitsStorage() {
		e.Shot = ""
		e.ShotUnavailable = "shot storage failed"
	}
	return e
}
