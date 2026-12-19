package daemon

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/target"
	cdp "github.com/chromedp/chromedp"
	"github.com/gorilla/websocket"

	"github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/proxy"
)

type crawlGuard struct {
	renderSeals
	ctx             context.Context
	assets          *crawlAssets
	mode            crawlsafe.State
	nonce           string // registered proxy pin for a verified browser run
	origins         map[string]bool
	apiHosts        map[string]bool
	proxyOrigin     string
	targetOrigin    string
	blocked         func(string)
	stop            func(string)
	documentRefused func()
	refusalBytes    int
}

func crawlOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil {
		return ""
	}
	port := u.Port()
	switch u.Scheme {
	case "ws", "http":
		u.Scheme = "http"
		if port == "" {
			port = "80"
		}
	case "wss", "https":
		u.Scheme = "https"
		if port == "" {
			port = "443"
		}
	default:
		return ""
	}
	return u.Scheme + "://" + net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}

func guardedCrawl(base string, blocked, stop func(string)) *crawlGuard {
	origin := crawlOrigin(base)
	return &crawlGuard{mode: crawlsafe.Guarded, origins: map[string]bool{origin: true}, proxyOrigin: origin, blocked: blocked, stop: stop}
}

// Only construct this mode after verification, with B2's API origins.
func breakableCrawl(base, issuer string, m *projectMocks, verifiedAPIs []string, blocked, stop func(string)) *crawlGuard {
	g := guardedCrawl(base, blocked, stop)
	g.mode = crawlsafe.Breakable
	g.apiHosts = map[string]bool{}
	for _, raw := range verifiedAPIs {
		if u, err := url.Parse(raw); err == nil {
			g.apiHosts[strings.ToLower(u.Hostname())] = true
		}
	}
	var origins []string
	if m != nil && m.Set != nil {
		origins = m.Origins()
	}
	for _, raw := range append(append(origins, issuer), verifiedAPIs...) {
		if origin := crawlOrigin(raw); origin != "" {
			g.origins[origin] = true
		}
	}
	return g
}

func crawlScheme(raw string) string {
	scheme, _, ok := strings.Cut(raw, ":")
	if ok {
		if u, err := url.Parse(scheme + ":"); err == nil && u.Scheme != "" {
			return u.Scheme + ":"
		}
	}
	return "unknown scheme"
}

func (g *crawlGuard) allow(raw, method string, rt network.ResourceType) (bool, string) {
	origin := crawlOrigin(raw)
	var scheme string
	if origin == "" {
		scheme = crawlScheme(raw)
		switch scheme {
		case "data:", "blob:", "about:":
			return true, ""
		}
	}
	allowed := origin != "" && g.origins[origin]
	if allowed && g.mode == crawlsafe.Guarded {
		u, _ := url.Parse(raw)
		// Proxy control routes can mutate state too. Only the beacon may write.
		allowed = method == "GET" || method == "HEAD" || method == "OPTIONS" ||
			(origin == g.proxyOrigin && proxy.TelemetryRoute(u.Path))
		switch rt {
		case network.ResourceTypeDocument, network.ResourceTypeXHR, network.ResourceTypeFetch,
			network.ResourceTypeEventSource, network.ResourceTypePing, network.ResourceTypeOther:
			allowed = allowed && crawl.SkipReason(u.EscapedPath()) != "unsafe"
		}
	}
	if !allowed {
		clean, _, _ := strings.Cut(raw, "?")
		clean, _, _ = strings.Cut(clean, "#")
		g.blocked(clean)
		// End a noisy crawl instead of silently dropping refusals or retaining
		// an unbounded list in the design library.
		g.refusalBytes += len(clean) + 1
		if g.refusalBytes > 1<<20 {
			return false, "crawl refusal log exceeded 1 MiB"
		}
		if rt == network.ResourceTypeDocument && g.documentRefused != nil {
			g.documentRefused()
		}
		if origin == "" {
			return false, "off-allowlist request to " + scheme
		}
		if g.mode == crawlsafe.Breakable {
			return false, "off-allowlist request to " + origin
		}
	}
	return allowed, ""
}

// Only browser-visible origins belong here. The backend behind the proxy
// may also have a receipt pin but is not itself a browser destination.
func (g *crawlGuard) browserPins(ctx context.Context, verified crawlsafe.Pins) (map[string]string, error) {
	return g.resolveBrowserPins(ctx, verified.Preferred())
}

func (g *crawlGuard) resolveBrowserPins(ctx context.Context, preferred map[string]string) (map[string]string, error) {
	pins := map[string]string{}
	for origin := range g.origins {
		u, err := url.Parse(origin)
		if err != nil || u.Hostname() == "" {
			return nil, errors.New("invalid crawl browser origin")
		}
		host := u.Hostname()
		if _, ok := pins[host]; ok {
			continue
		}
		if net.ParseIP(host) != nil {
			pins[host] = host
			continue
		}
		if strings.ContainsAny(host, "*,? ") {
			return nil, errors.New("invalid crawl resolver hostname")
		}
		ip := preferred[host]
		if ip == "" {
			// The local proxy and dev-oidc issuer need not be B2 backend names.
			result, answers, _ := crawlsafe.B2(ctx, &config.CrawlConfig{}, origin, net.DefaultResolver)
			if !result.OK {
				return nil, errors.New(result.Refusal)
			}
			ip = answers.Preferred()[host]
		}
		if !net.ParseIP(ip).IsLoopback() {
			return nil, fmt.Errorf("no loopback pin for %s", host)
		}
		pins[host] = ip
	}
	return pins, nil
}

func crawlBrowserFlags(pins map[string]string) map[string]string {
	var rules []string
	for host, ip := range pins {
		if net.ParseIP(host) != nil {
			if strings.Contains(host, ":") {
				host = "[" + host + "]"
			}
			rules = append(rules, "EXCLUDE "+host)
			continue
		}
		if strings.Contains(ip, ":") {
			ip = "[" + ip + "]"
		}
		rules = append(rules, "MAP "+host+" "+ip)
	}
	sort.Strings(rules)
	rules = append(rules, "MAP * ~NOTFOUND")
	return map[string]string{"host-resolver-rules": strings.Join(rules, ", ")}
}

const socketBinding = "__agntCrawlSocketBlocked"

// Fetch does not see upgrades. Check the URL once and pass that exact URL
// to the native constructor, even when the caller supplied a stringifier.
// Dedicated workers cannot receive the page script and still rely on
// Network.webSocketCreated as the stop signal.
func (g *crawlGuard) socketScript() string {
	origins, _ := json.Marshal(g.origins)
	return `(() => {
 const allowed = ` + string(origins) + `;
 const report = window.` + socketBinding + `;
 const parse = URL, construct = Reflect.construct;
 const guard = target => new Proxy(target, {
   construct(target, args, newTarget) {
     const url = new parse(args[0], document.baseURI);
     const secure = url.protocol === "wss:" || url.protocol === "https:";
     const scheme = secure ? "https:" : "http:";
     const origin = scheme + "//" + url.hostname + ":" + (url.port || (secure ? "443" : "80"));
     if (!allowed[origin] || url.username || url.password ||
         !["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
       report(origin);
       throw new DOMException("Crawl refused WebSocket", "SecurityError");
     }
     args[0] = url.href;
     return construct(target, args, newTarget);
   }
 });
 window.WebSocket = guard(window.WebSocket);
 if (window.WebSocketStream) window.WebSocketStream = guard(window.WebSocketStream);
 if (window.WebTransport) window.WebTransport = class {
   constructor() {
     report("WebTransport");
     throw new DOMException("Crawl refused WebTransport", "SecurityError");
   }
 };
})();`
}

// chromedp drops flattened events for sessions it did not itself attach.
// Use a dedicated browser CDP connection to own the entire guard tree,
// including popups. The profile belongs to this one fresh Chrome process.
func (g *crawlGuard) install(sess *chromedp.AutomationSession) error {
	ctx := sess.Context()
	data, err := os.ReadFile(filepath.Join(sess.Config().UserDataDir, "DevToolsActivePort"))
	if err != nil {
		return err
	}
	port, path, _ := strings.Cut(strings.TrimSpace(string(data)), "\n")
	n, err := strconv.Atoi(strings.TrimSpace(port))
	if err != nil || !strings.HasPrefix(path, "/devtools/browser/") {
		return errors.New("invalid Chrome debugging endpoint")
	}
	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	ws, _, err := dialer.DialContext(ctx, fmt.Sprintf("ws://127.0.0.1:%d%s", n, path), nil)
	if err != nil {
		return err
	}
	// Keep interception attached until Chrome exits. Detaching a live
	// target can release its paused requests.
	stop := g.stop
	var once sync.Once
	g.stop = func(reason string) {
		once.Do(func() {
			if err := sess.Stop(context.Background()); err != nil {
				reason += ": " + err.Error()
			}
			stop(reason)
		})
	}
	ready := make(chan struct{})
	failed := make(chan error, 1)
	root := cdp.FromContext(ctx).Target.TargetID
	go func() {
		err := g.serveSession(ctx, ws, root, ready)
		failed <- err
		if ctx.Err() == nil {
			g.stop("crawl guard stopped: " + err.Error())
		}
		ws.Close()
	}()
	select {
	case <-ready:
		return nil
	case err := <-failed:
		return err
	case <-time.After(10 * time.Second):
		g.stop("Chrome guard setup timed out")
		return errors.New("Chrome guard setup timed out")
	case <-ctx.Done():
		return ctx.Err()
	}
}

type guardSocket interface {
	Close() error
	ReadJSON(any) error
	WriteJSON(any) error
	SetWriteDeadline(time.Time) error
}

type guardEvent struct {
	ID      int             `json:"id"`
	Session string          `json:"sessionId"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
	Result  json.RawMessage `json:"result"`
	Error   *struct {
		Code    int
		Message string
	} `json:"error"`
}

// Invalid interception IDs are benign only for request dispositions.
func staleDisposition(code int, message string) bool {
	message = strings.TrimSuffix(message, ".")
	switch code {
	case -32602:
		return message == "Invalid InterceptionId"
	case -32001:
		return message == "Session with given id not found"
	case -32000:
		switch message {
		case "Session closed. Most likely the page has been closed", "Target closed", "Session detached", "No target with given id found", "Inspected target navigated or closed":
			return true
		}
	}
	return false
}

func (g *crawlGuard) serveSession(ctx context.Context, ws guardSocket, root target.ID, ready chan struct{}) error {
	g.ctx = ctx
	// Cancellation must also interrupt an idle ReadJSON.
	stopClose := context.AfterFunc(ctx, func() { ws.Close() })
	defer stopClose()
	return g.serve(ws, root, ready)
}

// Advance each target's setup only on success, so no child can resume
// ahead of its own Fetch guard.
func (g *crawlGuard) serve(ws guardSocket, root target.ID, ready chan struct{}) error {
	ctx := g.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithCancel(ctx)
	var workers sync.WaitGroup
	defer func() { cancel(); workers.Wait() }()
	type command struct {
		worker *renderTarget
		method string
		setup  *target.Info
		then   func() error
	}
	var mu sync.Mutex // serializes command IDs, pending replies and socket writes
	next := 0
	pending := map[int]command{}
	send := func(session, method string, params any, setup *target.Info, then func() error) error {
		mu.Lock()
		defer mu.Unlock()
		cmd := command{method: method, setup: setup, then: then}
		if method == "Runtime.evaluate" {
			cmd.worker = g.session(session)
			if cmd.worker == nil {
				// Detach raced the barrier or an earlier setup reply.
				// No live worker can acknowledge this command. Its barrier
				// wakes on detached. Never enqueue an ownerless reply.
				if setup != nil && setup.BrowserContextID != "" {
					g.markUncertain(setup.BrowserContextID)
				}
				return nil
			}
		}
		next++
		pending[next] = cmd
		msg := map[string]any{"id": next, "method": method, "params": params}
		if session != "" {
			msg["sessionId"] = session
		}
		if err := ws.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
			return err
		}
		return ws.WriteJSON(msg)
	}
	g.sendGuard = send // published by closing ready
	attach := target.SetAutoAttach(true, true).WithFlatten(true)
	patterns := fetch.Enable().WithPatterns([]*fetch.RequestPattern{{URLPattern: "*", RequestStage: fetch.RequestStageRequest}})
	if err := send("", "Target.setAutoAttach", attach, nil, nil); err != nil {
		return err
	}
	for {
		var e guardEvent
		if err := ws.ReadJSON(&e); err != nil {
			return err
		}
		mu.Lock()
		cmd := pending[e.ID]
		delete(pending, e.ID)
		mu.Unlock()
		if cmd.method == "Runtime.evaluate" {
			var reply struct {
				Result           struct{ Value bool }
				ExceptionDetails *json.RawMessage
			}
			if e.Error != nil || json.Unmarshal(e.Result, &reply) != nil || reply.ExceptionDetails != nil || !reply.Result.Value {
				g.workerFailure(cmd.worker)
				continue
			}
		}
		if e.Error != nil {
			code := e.Error.Code
			disposition := cmd.method == "Fetch.continueRequest" || cmd.method == "Fetch.failRequest" || cmd.method == "Fetch.fulfillRequest"
			child := cmd.setup != nil && cmd.setup.TargetID != root
			childGone := child && (code == -32000 || code == -32001)
			if (disposition || childGone) && staleDisposition(code, e.Error.Message) {
				continue
			}
			if code == -32601 && cmd.method == "Fetch.enable" {
				switch cmd.setup.Type {
				case "worker":
					// Dedicated workers inherit interception from the parent page.
					if err := cmd.then(); err != nil {
						return err
					}
					continue
				case "shared_worker", "service_worker":
					reason := "a " + cmd.setup.Type + " started, which the crawl guard cannot intercept"
					g.stop(reason)
					return errors.New(reason)
				}
			}
			return fmt.Errorf("Chrome guard command %d failed (%d %s)", e.ID, code, e.Error.Message)
		}
		if then := cmd.then; then != nil {
			if err := then(); err != nil {
				return err
			}
			continue
		}
		var err error
		g.observeConnection(e)
		switch e.Method {
		case "Target.detachedFromTarget":
			var a target.EventDetachedFromTarget
			if err = json.Unmarshal(e.Params, &a); err != nil {
				return err
			}
			g.detach(string(a.SessionID))
		case "Target.attachedToTarget":
			var a target.EventAttachedToTarget
			if err = json.Unmarshal(e.Params, &a); err != nil {
				return err
			}
			if a.TargetInfo == nil || a.SessionID == "" {
				return errors.New("invalid attached target")
			}
			session := string(a.SessionID)
			attached := g.attachRenderTarget(session, e.Session, a.TargetInfo, send)
			// A worker already running at attachment could have saved
			// native constructors before installation of the channel guard.
			if attached.kind == "worker" && !a.WaitingForDebugger {
				g.markUncertain(attached.id)
			}
			// A late independent worker cannot be sealed before its
			// script starts. Leave it paused until context disposal.
			if attached.independentWorker() {
				if _, sealed := g.sealed.Load(attached.id); sealed || attached.id == "" && g.hasSeal() {
					continue
				}
			}
			resume := func() error {
				if a.TargetInfo.TargetID == root {
					select {
					case <-ready:
					default:
						close(ready)
					}
				}
				if a.WaitingForDebugger {
					return send(session, "Runtime.runIfWaitingForDebugger", struct{}{}, a.TargetInfo, nil)
				}
				return nil
			}
			// Wait for each acknowledgement before sending the next command.
			type step struct {
				method string
				params any
			}
			steps := []step{{"Fetch.enable", patterns}}
			if attached.kind == "service_worker" {
				steps = append(steps, step{"Target.setAutoAttach", attach}, step{"Runtime.enable", struct{}{}})
			}
			steps = append(steps, step{"Network.enable", struct{}{}})
			if g.mode == crawlsafe.Breakable && g.nonce != "" {
				steps = append(steps, step{"Network.setExtraHTTPHeaders", network.SetExtraHTTPHeaders(network.Headers{"X-Agnt-Crawl-Run": g.nonce})})
			}
			if a.TargetInfo.Type == "page" || a.TargetInfo.Type == "iframe" {
				steps = append(steps,
					step{"Runtime.enable", struct{}{}},
					step{"Runtime.addBinding", map[string]string{"name": socketBinding}},
					step{"Page.enable", struct{}{}},
					step{"Page.addScriptToEvaluateOnNewDocument", map[string]any{"source": g.socketScript(), "runImmediately": true}},
				)
			}
			if attached.kind == "worker" || attached.kind == "shared_worker" {
				steps = append(steps, step{"Runtime.enable", struct{}{}})
			}
			if attached.kind != "service_worker" {
				steps = append(steps, step{"Target.setAutoAttach", attach})
			}
			if _, rendering := g.rendering.Load(attached.id); attached.kind == "worker" && rendering {
				steps = append(steps, step{"Runtime.addBinding", map[string]string{"name": socketBinding}}, step{"Runtime.evaluate", map[string]string{"expression": workerChannelGuard}})
			}
			// The renderer's own Log.enable covers the main page only.
			if _, rendering := g.rendering.Load(attached.id); rendering && (attached.kind == "iframe" || attached.kind == "worker") {
				steps = append(steps, step{"Log.enable", struct{}{}})
			}
			var advance func() error
			advance = func() error {
				if _, sealed := g.sealed.Load(attached.id); sealed && attached.independentWorker() {
					return nil
				}
				if len(steps) == 0 {
					if _, sealed := g.sealed.Load(attached.id); sealed {
						return attached.offline(func() error {
							attached.sealed.Store(true)
							close(attached.ready)
							return resume()
						})
					}
					close(attached.ready)
					return resume()
				}
				next := steps[0]
				steps = steps[1:]
				// Chrome defers service worker Runtime and Network replies
				// until startup resumes. Fetch and auto-attach have already
				// acknowledged. Queue offline controls too for a late component
				// worker. Site workers remain paused when sealed (above).
				if next.method == "Runtime.enable" && attached.kind == "service_worker" && a.WaitingForDebugger && attached.id != "" {
					_, sealed := g.sealed.Load(attached.id)
					if sealed {
						if !attached.componentWorker {
							return nil
						}
						steps = append(steps, step{"Network.emulateNetworkConditions", network.EmulateNetworkConditions(true, 0, -1, -1)}, step{"Network.setBypassServiceWorker", network.SetBypassServiceWorker(true)})
					}
					remaining := 2 + len(steps)
					ack := func() error {
						remaining--
						if remaining == 0 {
							if sealed {
								attached.sealed.Store(true)
								close(attached.ready)
								return nil
							}
							return advance()
						}
						return nil
					}
					if err := send(session, next.method, next.params, a.TargetInfo, ack); err != nil {
						return err
					}
					for _, cmd := range steps {
						if err := send(session, cmd.method, cmd.params, a.TargetInfo, ack); err != nil {
							return err
						}
					}
					steps = nil
					a.WaitingForDebugger = false
					return send(session, "Runtime.runIfWaitingForDebugger", struct{}{}, a.TargetInfo, ack)
				}
				return send(session, next.method, next.params, a.TargetInfo, advance)
			}
			err = advance()
		case "Fetch.requestPaused":
			var req fetch.EventRequestPaused
			if err = json.Unmarshal(e.Params, &req); err != nil {
				return err
			}
			if req.Request == nil {
				return errors.New("missing paused request")
			}
			raw, rt := req.Request.URL, req.ResourceType
			// Before redirects, allowlisting and the static asset fetcher.
			if g.sealedFrameRequest(e.Session, req.FrameID, raw, req.Request.Method, rt) {
				err = send(e.Session, "Fetch.failRequest", fetch.FailRequest(req.RequestID, network.ErrorReasonBlockedByClient), nil, nil)
				break
			}
			origin := crawlOrigin(raw)
			external := g.mode == crawlsafe.Guarded && origin != "" && !g.origins[origin]
			if external && origin == g.targetOrigin && req.Request.Method == "GET" && staticResource(rt) {
				// Keep the authored URL visible to Chrome for relative CSS references.
				if u, parseErr := url.Parse(raw); parseErr == nil {
					override := g.proxyOrigin + u.RequestURI()
					err = send(e.Session, "Fetch.continueRequest", fetch.ContinueRequest(req.RequestID).WithURL(override), nil, nil)
					break
				}
			}
			if external && g.assets != nil && g.assets.eligible(req.Request.Method, rt, raw) {
				workers.Add(1)
				go func(session string, id fetch.RequestID) {
					defer workers.Done()
					asset, fetchErr := g.assets.getChecked(ctx, raw, rt, assetRequest{session, id}, req.RedirectedRequestID, func(origin string) bool {
						return g.origins[origin] || (origin != "" && origin == g.targetOrigin)
					})
					var sendErr error
					if fetchErr != nil {
						sendErr = send(session, "Fetch.failRequest", fetch.FailRequest(id, network.ErrorReasonBlockedByClient), nil, nil)
					} else {
						reply := fetch.FulfillRequest(id, int64(asset.Status))
						var headers []*fetch.HeaderEntry
						if asset.Status >= 300 && asset.Status < 400 {
							headers = []*fetch.HeaderEntry{{Name: "Location", Value: asset.Location}}
						} else {
							headers = []*fetch.HeaderEntry{{Name: "Content-Type", Value: asset.ContentType}}
							reply = reply.WithBody(base64.StdEncoding.EncodeToString(asset.Body))
						}
						if asset.AllowOrigin != "" {
							headers = append(headers, &fetch.HeaderEntry{Name: "Access-Control-Allow-Origin", Value: asset.AllowOrigin})
						}
						reply = reply.WithResponseHeaders(headers)
						sendErr = send(session, "Fetch.fulfillRequest", reply, nil, nil)
					}
					if sendErr != nil {
						// Interrupt the reader so a broken guard connection stops the crawl.
						ws.Close()
					}
				}(e.Session, req.RequestID)
				continue
			}
			if allowed, reason := g.allow(raw, req.Request.Method, rt); allowed {
				err = send(e.Session, "Fetch.continueRequest", fetch.ContinueRequest(req.RequestID), nil, nil)
			} else {
				err = send(e.Session, "Fetch.failRequest", fetch.FailRequest(req.RequestID, network.ErrorReasonBlockedByClient), nil, nil)
				if err == nil && reason != "" {
					g.stop(reason)
					return errors.New(reason)
				}
			}
		case "Runtime.bindingCalled":
			var event struct{ Name, Payload string }
			if err = json.Unmarshal(e.Params, &event); err != nil {
				return err
			}
			if event.Name == socketBinding {
				if (event.Payload == "sealed channel" || event.Payload == "WebTransport") && g.sealedRequest(e.Session, "", "GET", network.ResourceTypeOther) {
					continue
				}
				if event.Payload == "WebTransport" {
					g.blocked(event.Payload)
					reason := "crawl refused WebTransport"
					g.stop(reason)
					return errors.New(reason)
				}
				origin := crawlOrigin(event.Payload)
				if origin == "" {
					origin = "unknown origin"
				}
				g.blocked(origin)
				reason := "off-allowlist WebSocket to " + origin
				g.stop(reason)
				return errors.New(reason)
			}
		case "Network.webSocketCreated":
			var socket network.EventWebSocketCreated
			if err = json.Unmarshal(e.Params, &socket); err != nil {
				return err
			}
			// Fetch cannot intercept sockets. Apply the same origin set here.
			if origin := crawlOrigin(socket.URL); origin == "" || !g.origins[origin] {
				if origin == "" {
					origin = crawlScheme(socket.URL)
				}
				clean, _, _ := strings.Cut(socket.URL, "?")
				clean, _, _ = strings.Cut(clean, "#")
				g.blocked(clean)
				reason := "off-allowlist WebSocket to " + origin
				g.stop(reason)
				return errors.New(reason)
			}
		}
		if err != nil {
			return err
		}
	}
}
