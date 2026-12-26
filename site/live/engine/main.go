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
	lib    library
	ai     ai
}

func main() {
	cfg := js.Global().Get("agntLiveConfig")
	e, err := newEngine(cfg.Get("base").String(), cfg.Get("sid").String(), cfg.Get("app").String())
	if err != nil {
		js.Global().Call("agntLiveFailed", err.Error())
		return
	}
	js.Global().Call("agntLiveReady", map[string]any{
		"request":  promise(e.request),
		"socket":   js.FuncOf(e.openSocket),
		"files":    promise(e.files),
		"write":    promise(e.write),
		"fix":      promise(e.fix),
		"chaos":    promise(e.chaos),
		"libBegin": promise(e.lib.begin),
		"libPage":  promise(e.libPage),
		"libSnaps": promise(e.libSnaps),
		"libEnd":   promise(e.lib.end),
	})
	select {}
}

func newEngine(base, sid, name string) (*engine, error) {
	if err := os.MkdirAll(projectDir, 0o755); err != nil {
		return nil, err
	}
	e := &engine{paths: newPaths(base, sid)}
	a, err := newApp(name)
	if err != nil {
		return nil, err
	}
	e.app = a
	l, err := net.Listen("tcp", appAddr)
	if err != nil {
		return nil, err
	}
	go http.Serve(l, a)
	e.ps, err = proxy.NewProxyServer(proxy.ProxyConfig{ID: name, TargetURL: "http://" + appAddr, ListenPort: 8080, Path: projectDir})
	if err != nil {
		return nil, err
	}
	if err := e.lib.open(name); err != nil {
		return nil, err
	}
	e.ps.SetDesignLibrary(e.lib.hooks())
	if err := e.ai.start(e.ps); err != nil {
		return nil, err
	}
	if err := e.ps.Start(context.Background()); err != nil {
		return nil, err
	}
	e.client = &http.Client{
		Timeout: 2 * time.Minute,
		// Without a DialContext the js transport is the browser's fetch, which
		// cannot reach a listener inside this program.
		Transport:     &http.Transport{DialContext: (&net.Dialer{}).DialContext, DisableCompression: true, MaxIdleConnsPerHost: 8},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	return e, nil
}

// promise wraps fn so a call from JavaScript runs on its own goroutine: a
// callback that blocks would stop the only thread.
func promise(fn func(args []js.Value) (any, error)) js.Func {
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
