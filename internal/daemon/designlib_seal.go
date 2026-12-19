package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/target"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
)

// The guard reader owns attach/detach. The renderer checks readiness before
// navigation and publishes a seal until browser context disposal completes.
// Neither registry is exposed to callers.
type renderSeals struct {
	rendering sync.Map // browser context ID -> *renderStatus, persists across worker detach
	sessions  sync.Map // flattened session ID -> *renderTarget
	sealed    sync.Map // browser context ID -> *renderSeal
}

var errUnsupportedWorker = errors.New("shared or service worker")
var errSealIncomplete = errors.New("seal incomplete")

type renderStatus struct {
	independent, failed atomic.Bool
}

const unattributedRequest = "unattributed request"

type renderSeal struct {
	request     func(string, string)
	console     func()
	uncertain   atomic.Bool
	unsupported atomic.Bool
}

type renderTarget struct {
	detached        chan struct{}
	failed          chan struct{}
	flush           func(func() error) error
	sealed          atomic.Bool
	id              cdp.BrowserContextID
	target          target.ID
	kind            string
	missingContext  bool
	componentWorker bool
	ready           chan struct{}
	offline         func(func() error) error
	// Only the guard reader changes the set. The renderer reads the count.
	channels map[string]bool
	open     atomic.Int32
}

func (s *renderTarget) isReady() bool {
	select {
	case <-s.ready:
		return true
	default:
		return false
	}
}

func (g *renderSeals) session(id string) *renderTarget {
	v, _ := g.sessions.Load(id)
	s, _ := v.(*renderTarget)
	return s
}

// A dedicated worker does not inherit offline WebSocket blocking. Install
// before resume so even constructors saved at startup see the seal.
const workerChannelGuard = `(()=>{
 const report=globalThis.` + socketBinding + `;
 if(typeof report!=='function') return false;
 let sealed=false;
 Object.defineProperty(globalThis,'__agntSealChannels',{value:()=>sealed=true});
 for(const name of ['WebSocket','WebSocketStream','WebTransport','EventSource']){
   if(!globalThis[name]) continue;
   const guard=new Proxy(globalThis[name],{construct(target,args,ctor){
     if(sealed){ report('sealed channel'); throw new DOMException('Sealed','NetworkError'); }
     if(name==='WebTransport'){ report(name); throw new DOMException('Crawl refused WebTransport','SecurityError'); }
     return Reflect.construct(target,args,ctor);
   }});
   Object.defineProperty(guard.prototype,'constructor',{value:guard,writable:false,configurable:false});
   globalThis[name]=guard;
   if(globalThis[name]!==guard) return false;
 }
 return true;
})()`

type guardSend func(string, string, any, *target.Info, func() error) error

func (g *renderSeals) attachRenderTarget(session, parent string, info *target.Info, send guardSend) *renderTarget {
	s := &renderTarget{id: info.BrowserContextID, missingContext: info.BrowserContextID == "", target: info.TargetID, kind: info.Type, ready: make(chan struct{}), detached: make(chan struct{}), failed: make(chan struct{})}
	if p := g.session(parent); p != nil && s.id == "" {
		s.id = p.id
	}
	// Chrome starts component service workers even on about:blank with
	// --disable-extensions. Web pages cannot register this reserved scheme.
	// Keep Fetch and offline checks for them, and require known ownership.
	s.componentWorker = s.kind == "service_worker" && s.id != "" && strings.HasPrefix(info.URL, "chrome-extension://")
	s.flush = func(done func() error) error {
		return send(session, "Runtime.getIsolateId", struct{}{}, info, done)
	}
	s.offline = func(done func() error) error {
		// Dedicated workers reject offline emulation and inherit their page's
		// interception. Other contexts that can independently make requests
		// get the second layer too, before a new target resumes.
		switch s.kind {
		case "worker":
			return send(session, "Runtime.evaluate", map[string]string{"expression": "globalThis.__agntSealChannels()"}, info, done)
		case "page", "iframe", "service_worker":
			return send(session, "Network.emulateNetworkConditions", network.EmulateNetworkConditions(true, 0, -1, -1), info, func() error {
				return send(session, "Network.setBypassServiceWorker", network.SetBypassServiceWorker(true), info, done)
			})
		default:
			return done()
		}
	}
	g.sessions.Store(session, s)
	// A known parent helps attribute requests, but cannot prove that
	// Chrome included this target in the context's seal.
	if s.missingContext {
		g.markUncertain()
	}
	if s.independentWorker() {
		// These targets can retain unwrapped constructors at script
		// startup. Remember even a short-lived worker until disposal.
		if flag, ok := g.rendering.Load(s.id); ok {
			flag.(*renderStatus).independent.Store(true)
		}
		if seal, ok := g.sealed.Load(s.id); ok {
			seal.(*renderSeal).unsupported.Store(true)
		}
	}
	return s
}

func (g *renderSeals) markUncertain() {
	g.sealed.Range(func(_, v any) bool { v.(*renderSeal).uncertain.Store(true); return true })
}

// The guard reader owns worker replies. Leave failed workers paused,
// wake any barrier already waiting and remember failures past detach.
func (g *renderSeals) workerFailure(s *renderTarget) {
	if s == nil || s.id == "" {
		g.markUncertain()
		return
	}
	if status, ok := g.rendering.Load(s.id); ok {
		status.(*renderStatus).failed.Store(true)
	}
	if seal, ok := g.sealed.Load(s.id); ok {
		seal.(*renderSeal).uncertain.Store(true)
	}
	select {
	case <-s.failed:
	default:
		close(s.failed)
	}
}

func (g *renderSeals) waitGuarded(ctx context.Context, id cdp.BrowserContextID, tid target.ID) error {
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		found := false
		g.sessions.Range(func(_, v any) bool {
			s := v.(*renderTarget)
			found = s.id == id && s.target == tid && s.isReady()
			return !found
		})
		if found {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
	}
}

func (g *renderSeals) seal(id cdp.BrowserContextID, onRequest func(url, resourceType string)) {
	g.sealed.Store(id, &renderSeal{request: onRequest})
}

func (s *renderTarget) independentWorker() bool {
	return s.kind == "shared_worker" || s.kind == "service_worker" && !s.componentWorker
}

func (g *renderSeals) detach(session string) {
	if v, ok := g.sessions.LoadAndDelete(session); ok {
		close(v.(*renderTarget).detached)
	}
}

func (s *renderTarget) ack(ctx context.Context, command func(func() error) error) error {
	done := make(chan struct{})
	if command == nil || command(func() error { close(done); return nil }) != nil {
		return errSealIncomplete
	}
	select {
	case <-done:
		return nil
	case <-s.failed:
		return errSealIncomplete
	case <-s.detached:
		return errSealIncomplete
	case <-ctx.Done():
		return errSealIncomplete
	}
}

// Fetch/Network setup precedes ready. A round trip on each flattened
// session then fences the guard reader's event stream. Recheck membership
// on the reader at the last reply so a racing attachment cannot be missed.
func (g *crawlGuard) sealChildren(ctx context.Context, id cdp.BrowserContextID, page target.ID) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	v, ok := g.sealed.Load(id)
	if !ok {
		return errSealIncomplete
	}
	seal := v.(*renderSeal)
	if flag, ok := g.rendering.Load(id); ok {
		status := flag.(*renderStatus)
		if status.failed.Load() {
			return errSealIncomplete
		}
		if status.independent.Load() {
			return errUnsupportedWorker
		}
	}
	seen := map[*renderTarget]bool{}
	for ctx.Err() == nil {
		var main *renderTarget
		var batch []*renderTarget
		g.sessions.Range(func(_, v any) bool {
			s := v.(*renderTarget)
			if s.missingContext || s.id == "" {
				seal.uncertain.Store(true)
			}
			if s.independentWorker() && s.id == id {
				seal.unsupported.Store(true)
			}
			if s.id == id {
				if s.target == page {
					main = s
				}
				if !seen[s] {
					batch = append(batch, s)
				}
			}
			return true
		})
		if seal.unsupported.Load() {
			return errUnsupportedWorker
		}
		if main == nil || seal.uncertain.Load() {
			return errSealIncomplete
		}
		for _, s := range batch {
			select {
			case <-s.ready:
			case <-s.failed:
				return errSealIncomplete
			case <-s.detached:
				return errSealIncomplete
			case <-ctx.Done():
				return errSealIncomplete
			}
			if !s.sealed.Load() {
				if err := s.ack(ctx, s.offline); err != nil {
					return err
				}
				s.sealed.Store(true)
			}
			if err := s.ack(ctx, s.flush); err != nil {
				return err
			}
			seen[s] = true
		}
		complete := false
		err := main.ack(ctx, func(done func() error) error {
			return main.flush(func() error {
				complete = true
				g.sessions.Range(func(_, v any) bool {
					s := v.(*renderTarget)
					if s.id == id && !seen[s] {
						complete = false
					}
					return true
				})
				return done()
			})
		})
		if seal.unsupported.Load() {
			return errUnsupportedWorker
		}
		if err != nil || ctx.Err() != nil || seal.uncertain.Load() {
			return errSealIncomplete
		}
		if complete {
			// Only initial preparation refuses a pre-existing channel.
			// observeConnection reports post-seal opens as requests.
			return nil
		}
	}
	return errSealIncomplete
}

func (g *crawlGuard) refuseConnection(id cdp.BrowserContextID) bool {
	return g.mode != crawlsafe.Breakable && g.openConnection(id)
}

func (g *renderSeals) unseal(id cdp.BrowserContextID) { g.sealed.Delete(id) }

func (g *renderSeals) sealedRequest(session, raw, method string, rt network.ResourceType) bool {
	s := g.session(session)
	if s == nil || s.id == "" {
		// Never send a request with ambiguous ownership down the normal
		// allowlist while a sealed context exists.
		blocked := false
		g.sealed.Range(func(_, v any) bool {
			blocked = true
			v.(*renderSeal).request("", unattributedRequest)
			return true
		})
		return blocked
	}
	f, ok := g.sealed.Load(s.id)
	if !ok {
		return false
	}
	if method != "GET" && renderResource(rt) {
		rt = network.ResourceTypeOther
	}
	f.(*renderSeal).request(raw, string(rt))
	return true
}

func renderResource(rt network.ResourceType) bool {
	return rt == network.ResourceTypeImage || rt == network.ResourceTypeFont || rt == network.ResourceTypeStylesheet
}

// Network is enabled by the guard before a target resumes, including OOPIFs.
// A channel opened during sealing is also a request, even if immediately closed.
func (g *renderSeals) observeConnection(e guardEvent) {
	if s := g.session(e.Session); s != nil && (s.missingContext || s.id == "") {
		g.markUncertain()
	}
	switch e.Method {
	case "Runtime.consoleAPICalled", "Runtime.exceptionThrown":
		s := g.session(e.Session)
		if s == nil {
			return
		}
		if v, ok := g.sealed.Load(s.id); ok {
			var p struct{ Type string }
			if e.Method == "Runtime.exceptionThrown" || json.Unmarshal(e.Params, &p) != nil || p.Type == "error" {
				if notify := v.(*renderSeal).console; notify != nil {
					notify()
				}
			}
		}
		return
	case "Network.webSocketCreated", "Network.webSocketClosed", "Network.webTransportCreated", "Network.webTransportClosed", "Network.requestWillBeSent", "Network.loadingFinished", "Network.loadingFailed":
	default:
		return
	}
	s := g.session(e.Session)
	if s == nil {
		return
	}
	var p struct {
		RequestID, TransportID, Type string
	}
	if json.Unmarshal(e.Params, &p) != nil {
		return
	}
	key := p.RequestID
	if p.TransportID != "" {
		key = p.TransportID
	}
	switch e.Method {
	case "Network.requestWillBeSent":
		if p.Type != "EventSource" {
			// This also fires for cache hits. Fetch.requestPaused is
			// authoritative for intercepted HTTP requests.
			return
		}
		fallthrough
	case "Network.webSocketCreated", "Network.webTransportCreated":
		if s.channels == nil {
			s.channels = map[string]bool{}
		}
		g.sealedRequest(e.Session, "", "GET", network.ResourceTypeOther)
		if len(s.channels) >= 4096 {
			s.open.Store(-1)
			return
		}
		s.channels[key] = true
	default:
		delete(s.channels, key)
	}
	if s.open.Load() >= 0 {
		s.open.Store(int32(len(s.channels)))
	}
}

func (g *renderSeals) openConnection(id cdp.BrowserContextID) bool {
	open := false
	g.sessions.Range(func(_, v any) bool {
		s := v.(*renderTarget)
		open = s.id == id && s.open.Load() != 0
		return !open
	})
	return open
}

func (g *renderSeals) hasSeal() bool {
	active := false
	g.sealed.Range(func(_, _ any) bool { active = true; return false })
	return active
}
