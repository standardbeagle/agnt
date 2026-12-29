//go:build js && wasm

// Command engine is agnt's reverse proxy and its engines for the live demos on
// the docs site. It runs in a web worker: a service worker hands it the sample
// app's requests, and a stand-in WebSocket in the page carries the control
// socket. Everything between those two seams is the shipped code.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"net/http"
	"os"
	"syscall/js"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
)

type engine struct {
	paths  paths
	app    *app
	ps     *proxy.ProxyServer
	client *http.Client
	ai     ai
	// replayPage answers for a page under the replay/ prefix.
	replayPage func(path string) (any, error)
}

// call is a function the page can call by name.
type call func(args []js.Value) (any, error)

// features are the parts of agnt a demo module turns on by naming them in
// `uses`. Each sets itself up on the engine before the proxy starts and
// returns the calls it adds.
var features = map[string]func(*engine) (map[string]call, error){
	"chaos":   startChaos,
	"library": startLibrary,
	"mocks":   startMocks,
	"outbox":  startOutbox,
	"replay":  startReplays,
}

func main() {
	cfg := js.Global().Get("agntLiveConfig")
	var uses []string
	for i := range cfg.Get("uses").Length() {
		uses = append(uses, cfg.Get("uses").Index(i).String())
	}
	e, calls, err := newEngine(cfg.Get("base").String(), cfg.Get("sid").String(), cfg.Get("app").String(), uses)
	if err != nil {
		js.Global().Call("agntLiveFailed", err.Error())
		return
	}
	ready := map[string]any{"socket": js.FuncOf(e.openSocket)}
	for name, fn := range calls {
		ready[name] = promise(fn)
	}
	js.Global().Call("agntLiveReady", ready)
	select {}
}

func newEngine(base, sid, name string, uses []string) (*engine, map[string]call, error) {
	if err := os.MkdirAll(projectDir, 0o755); err != nil {
		return nil, nil, err
	}
	e := &engine{paths: newPaths(base, sid)}
	a, err := newApp(name)
	if err != nil {
		return nil, nil, err
	}
	e.app = a
	l, err := net.Listen("tcp", appAddr)
	if err != nil {
		return nil, nil, err
	}
	go http.Serve(l, a)
	e.ps, err = proxy.NewProxyServer(proxy.ProxyConfig{ID: name, TargetURL: "http://" + appAddr, ListenPort: 8080, Path: projectDir})
	if err != nil {
		return nil, nil, err
	}
	e.client = &http.Client{
		Timeout: 2 * time.Minute,
		// Without a DialContext the js transport is the browser's fetch, which
		// cannot reach a listener inside this program.
		Transport:     &http.Transport{DialContext: (&net.Dialer{}).DialContext, DisableCompression: true, MaxIdleConnsPerHost: 8},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	e.offerNetwork()
	calls := map[string]call{"request": e.request, "files": e.files, "write": e.write, "edit": e.edit}
	for _, u := range uses {
		start := features[u]
		if start == nil {
			return nil, nil, fmt.Errorf("the engine has no feature %q", u)
		}
		added, err := start(e)
		if err != nil {
			return nil, nil, fmt.Errorf("%s: %w", u, err)
		}
		maps.Copy(calls, added)
	}
	if err := e.ai.start(e.ps); err != nil {
		return nil, nil, err
	}
	if err := e.ps.Start(context.Background()); err != nil {
		return nil, nil, err
	}
	return e, calls, nil
}

// promise wraps fn so a call from JavaScript runs on its own goroutine: a
// callback that blocks would stop the only thread.
func promise(fn call) js.Func {
	return js.FuncOf(func(_ js.Value, args []js.Value) any {
		return js.Global().Get("Promise").New(js.FuncOf(func(_ js.Value, settle []js.Value) any {
			go func() {
				defer func() {
					if r := recover(); r != nil {
						settle[1].Invoke(js.Global().Get("Error").New(fmt.Sprint(r)))
						panic(r)
					}
				}()
				v, err := fn(args)
				if err != nil {
					settle[1].Invoke(js.Global().Get("Error").New(err.Error()))
					return
				}
				settle[0].Invoke(v)
			}()
			return nil
		}))
	})
}

func startChaos(e *engine) (map[string]call, error) {
	return map[string]call{"chaos": e.chaos}, nil
}

// chaos turns one rule on or off, as the panel's Chaos tab does: {rule JSON} or
// null. Failures the page says nothing about are watched for while it is on.
func (e *engine) chaos(args []js.Value) (any, error) {
	ce := e.ps.ChaosEngine()
	ce.Clear()
	ce.Disable()
	if args[0].Truthy() {
		var rule proxy.ChaosRule
		if err := json.Unmarshal([]byte(args[0].String()), &rule); err != nil {
			return nil, err
		}
		if err := ce.AddRule(&rule); err != nil {
			return nil, err
		}
		ce.SetSwallowDetect(true)
		ce.Enable()
	}
	e.ps.BroadcastChaosState()
	return nil, nil
}
