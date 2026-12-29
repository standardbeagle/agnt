//go:build js && wasm

package main

import (
	"bytes"
	"io"
	"net"
	"net/http"
	"strings"
	"syscall/js"

	"github.com/gorilla/websocket"
)

var uint8Array = js.Global().Get("Uint8Array")

func bytesOf(v js.Value) []byte {
	if v.IsNull() || v.IsUndefined() {
		return nil
	}
	b := make([]byte, v.Get("byteLength").Int())
	js.CopyBytesToGo(b, uint8Array.New(v))
	return b
}

func jsBytes(b []byte) js.Value {
	v := uint8Array.New(len(b))
	js.CopyBytesToJS(v, b)
	return v
}

// request carries one browser request to the proxy: {method, path, headers,
// body, navigate, from}. A failure is a network failure, as chaos rules that
// drop the connection intend.
func (e *engine) request(args []js.Value) (any, error) {
	in := args[0]
	path, pre := e.paths.split(in.Get("path").String())
	if pre == e.paths.replay && in.Get("navigate").Bool() && e.replayPage != nil {
		return e.replayPage(path)
	}
	req, err := http.NewRequest(in.Get("method").String(), "http://"+proxyAddr+path, bytes.NewReader(bytesOf(in.Get("body"))))
	if err != nil {
		return nil, err
	}
	hs := in.Get("headers")
	for i := range hs.Length() {
		req.Header.Set(hs.Index(i).Index(0).String(), hs.Index(i).Index(1).String())
	}
	for _, h := range []string{"Origin", "Referer"} {
		req.Header.Del(h)
	}
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		req.Header.Set("Origin", "http://"+proxyAddr)
	}
	dest := in.Get("dest").String()
	if in.Get("navigate").Bool() {
		dest = "iframe"
		if pre == e.paths.run {
			dest = "document"
		}
	}
	if dest == "" {
		dest = "empty"
	}
	req.Header.Set("Sec-Fetch-Dest", dest)
	req.Header.Set("Sec-Fetch-Site", "same-origin")

	resp, err := e.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	switch ct := resp.Header.Get("Content-Type"); {
	case pre != "" && strings.HasPrefix(ct, "text/html"):
		body = []byte(withSocket(e.paths.html(string(body), pre), pre == e.paths.crawl))
	case strings.HasPrefix(path, "/__devtool/"):
		body = []byte(e.paths.script(string(body)))
	}
	headers := []any{}
	for k, vs := range resp.Header {
		if k == "Content-Length" || k == "Set-Cookie" {
			continue
		}
		for _, v := range vs {
			if k == "Location" {
				v = e.paths.location(v, pre)
			}
			headers = append(headers, []any{k, v})
		}
	}
	return map[string]any{"status": resp.StatusCode, "headers": headers, "body": jsBytes(body)}, nil
}

const injectedTag = "<script>window.__devtool_proxy_id"

// withSocket gives an instrumented page the stand-in for its control socket,
// ahead of the bundle that opens it.
func withSocket(body string, crawl bool) string {
	flag := ""
	if crawl {
		flag = "window.__agntLiveCrawl=true;"
	}
	return strings.Replace(body, injectedTag, "<script>"+flag+js.Global().Get("agntLiveConfig").Get("shim").String()+"</script>"+injectedTag, 1)
}

// openSocket joins a page's MessagePort to a real control socket.
func (e *engine) openSocket(_ js.Value, args []js.Value) any {
	port, origin := args[0], args[1].String()
	type frame struct {
		kind int
		data []byte
	}
	out := make(chan frame, 1024)
	done := make(chan struct{})
	closed := false
	hangUp := func() {
		if !closed {
			closed = true
			close(done)
		}
	}
	port.Set("onmessage", js.FuncOf(func(_ js.Value, a []js.Value) any {
		d := a[0].Get("data")
		f := frame{websocket.TextMessage, nil}
		switch {
		case d.IsNull():
			hangUp()
			return nil
		case d.Type() == js.TypeString:
			f.data = []byte(e.paths.strip(d.String(), origin))
		default:
			f = frame{websocket.BinaryMessage, bytesOf(d)}
		}
		select {
		case out <- f:
		default:
			hangUp() // a page this far ahead has lost frames: end it, never drop one quietly
		}
		return nil
	}))
	go func() {
		defer port.Call("postMessage", js.Null())
		d := websocket.Dialer{NetDialContext: (&net.Dialer{}).DialContext}
		c, _, err := d.Dial("ws://"+proxyAddr+"/__devtool_metrics", http.Header{"Origin": {"http://" + proxyAddr}})
		if err != nil {
			return
		}
		defer c.Close()
		port.Call("postMessage", true)
		go func() {
			defer c.Close()
			for {
				select {
				case f := <-out:
					if c.WriteMessage(f.kind, f.data) != nil {
						return
					}
				case <-done:
					return
				}
			}
		}()
		for {
			_, m, err := c.ReadMessage()
			if err != nil {
				return
			}
			port.Call("postMessage", string(m))
		}
	}()
	return nil
}
