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
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/target"
	cdp "github.com/chromedp/chromedp"
	"github.com/gorilla/websocket"

	"github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/standardbeagle/agnt/internal/coverage/crawl"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
)

type crawlGuard struct {
	mode            crawlsafe.State
	origins         map[string]bool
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
	return &crawlGuard{mode: crawlsafe.Guarded, origins: map[string]bool{crawlOrigin(base): true}, blocked: blocked, stop: stop}
}

// Only construct this mode after verification, with B2's API origins.
func breakableCrawl(base, issuer string, m *projectMocks, verifiedAPIs []string, blocked, stop func(string)) *crawlGuard {
	g := guardedCrawl(base, blocked, stop)
	g.mode = crawlsafe.Breakable
	for _, raw := range append(append(m.Origins(), issuer), verifiedAPIs...) {
		if origin := crawlOrigin(raw); origin != "" {
			g.origins[origin] = true
		}
	}
	return g
}

func (g *crawlGuard) allow(raw, method string, document bool) bool {
	origin := crawlOrigin(raw)
	allowed := origin != "" && g.origins[origin]
	if allowed && g.mode == crawlsafe.Guarded {
		allowed = method == "GET" || method == "HEAD" || method == "OPTIONS"
		if document {
			u, _ := url.Parse(raw)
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
			g.stop("crawl refusal log exceeded 1 MiB")
		}
		if document && g.documentRefused != nil {
			g.documentRefused()
		}
		if g.mode == crawlsafe.Breakable {
			g.stop("off-allowlist request to " + origin)
		}
	}
	return allowed
}

func crawlBrowserFlags(pins map[string]string) map[string]string {
	var rules []string
	for host, ip := range pins {
		if strings.Contains(ip, ":") {
			ip = "[" + ip + "]"
		}
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		rules = append(rules, "MAP "+host+" "+ip)
	}
	sort.Strings(rules)
	if len(rules) == 0 {
		return nil
	}
	return map[string]string{"host-resolver-rules": strings.Join(rules, ", ")}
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
	context.AfterFunc(ctx, func() { ws.Close() })
	ready := make(chan struct{})
	failed := make(chan error, 1)
	root := cdp.FromContext(ctx).Target.TargetID
	go func() {
		err := g.serve(ws, root, ready)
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
		ws.Close()
		return errors.New("Chrome guard setup timed out")
	case <-ctx.Done():
		return ctx.Err()
	}
}

type guardSocket interface {
	ReadJSON(any) error
	WriteJSON(any) error
	SetWriteDeadline(time.Time) error
}

type guardEvent struct {
	ID      int             `json:"id"`
	Session string          `json:"sessionId"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
	Error   *struct {
		Code    int
		Message string
	} `json:"error"`
}

// A single reader/writer owns command IDs. Advance each target's setup
// only on success, so no child can resume ahead of its own Fetch guard.
func (g *crawlGuard) serve(ws guardSocket, root target.ID, ready chan struct{}) error {
	next := 0
	pending := map[int]func() error{}
	unfetchable := map[int]func() error{}
	send := func(session, method string, params any, then func() error) error {
		next++
		msg := map[string]any{"id": next, "method": method, "params": params}
		if session != "" {
			msg["sessionId"] = session
		}
		if then != nil {
			pending[next] = then
		}
		ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return ws.WriteJSON(msg)
	}
	attach := target.SetAutoAttach(true, true).WithFlatten(true)
	patterns := fetch.Enable().WithPatterns([]*fetch.RequestPattern{{URLPattern: "*", RequestStage: fetch.RequestStageRequest}})
	if err := send("", "Target.setAutoAttach", attach, nil); err != nil {
		return err
	}
	for {
		var e guardEvent
		if err := ws.ReadJSON(&e); err != nil {
			return err
		}
		if e.Error != nil {
			// A worker target has no Fetch domain of its own (-32601). Its
			// requests go through the page that started it, whose Fetch
			// handler still sees them, so the worker may run. Any other
			// failure ends the guard: an unguarded target must not run.
			if fallback := unfetchable[e.ID]; fallback != nil && e.Error.Code == -32601 {
				delete(unfetchable, e.ID)
				delete(pending, e.ID)
				if err := fallback(); err != nil {
					return err
				}
				continue
			}
			return fmt.Errorf("Chrome guard command %d failed (%d %s)", e.ID, e.Error.Code, e.Error.Message)
		}
		delete(unfetchable, e.ID)
		if then := pending[e.ID]; then != nil {
			delete(pending, e.ID)
			if err := then(); err != nil {
				return err
			}
			continue
		}
		var err error
		switch e.Method {
		case "Target.attachedToTarget":
			var a target.EventAttachedToTarget
			if err = json.Unmarshal(e.Params, &a); err != nil {
				return err
			}
			if a.TargetInfo == nil || a.SessionID == "" {
				return errors.New("invalid attached target")
			}
			session := string(a.SessionID)
			resume := func() error {
				if a.TargetInfo.TargetID == root {
					select {
					case <-ready:
					default:
						close(ready)
					}
				}
				if a.WaitingForDebugger {
					return send(session, "Runtime.runIfWaitingForDebugger", struct{}{}, nil)
				}
				return nil
			}
			children := func() error { return send(session, "Target.setAutoAttach", attach, resume) }
			enable := func() error {
				if g.mode == crawlsafe.Breakable {
					return send(session, "Network.enable", struct{}{}, children)
				}
				return children()
			}
			err = send(session, "Fetch.enable", patterns, enable)
			if err == nil && isWorkerTarget(a.TargetInfo.Type) {
				unfetchable[next] = enable
			}
		case "Fetch.requestPaused":
			var req fetch.EventRequestPaused
			if err = json.Unmarshal(e.Params, &req); err != nil {
				return err
			}
			if req.Request == nil {
				return errors.New("missing paused request")
			}
			if g.allow(req.Request.URL, req.Request.Method, req.ResourceType == network.ResourceTypeDocument) {
				err = send(e.Session, "Fetch.continueRequest", fetch.ContinueRequest(req.RequestID), nil)
			} else {
				err = send(e.Session, "Fetch.failRequest", fetch.FailRequest(req.RequestID, network.ErrorReasonBlockedByClient), nil)
			}
		case "Network.webSocketCreated":
			var socket network.EventWebSocketCreated
			if err = json.Unmarshal(e.Params, &socket); err != nil {
				return err
			}
			if g.mode == crawlsafe.Breakable {
				g.allow(socket.URL, "GET", false)
			}
		}
		if err != nil {
			return err
		}
	}
}

// isWorkerTarget is a dedicated worker. Its requests go through the page
// that started it. A shared or service worker belongs to no one page, so it
// has no such fallback: without its own Fetch guard it stops the crawl.
func isWorkerTarget(t string) bool {
	return t == "worker"
}
