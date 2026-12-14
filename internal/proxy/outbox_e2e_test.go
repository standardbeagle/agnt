//go:build chromee2e

package proxy

// The Outbox viewer in a real browser: a hostile email runs nothing, loads
// nothing from elsewhere until asked and leads nowhere, while a click and a
// drag on it still become marks; and notifications from the page and from its
// service worker are recorded.

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/outbox"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const outboxRootJS = `window.__o = {
  root: function(){ return document.getElementById('__devtool-root').shadowRoot; },
  all: function(s){ return [].slice.call(this.root().querySelectorAll(s)); },
  btn: function(t){ return this.all('.agnt-outbox-viewer button').filter(function(b){ return b.textContent.indexOf(t) === 0; })[0]; },
  mail: function(i){ var f = this.all('.agnt-outbox-frame')[i||0]; return f && f.contentDocument; },
  at: function(sel){ var f = this.all('.agnt-outbox-frame')[0].getBoundingClientRect(), r = this.mail().querySelector(sel).getBoundingClientRect();
    return {x: f.left + r.left, y: f.top + r.top, w: r.width, h: r.height}; }
};`

func TestE2E_OutboxViewer_HostileEmail(t *testing.T) {
	skipIfNoBrowser(t)

	var appImage, tracker atomic.Int32
	gif := []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tracker.Add(1)
		w.Header().Set("Content-Type", "image/gif")
		w.Write(gif)
	}))
	t.Cleanup(remote.Close)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/logo.gif":
			appImage.Add(1)
			w.Header().Set("Content-Type", "image/gif")
			w.Write(gif)
		case "/sw.js":
			w.Header().Set("Content-Type", "text/javascript")
			// An app-shell worker: it answers every page load itself.
			io.WriteString(w, `'use strict';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('message', (e) => self.registration.showNotification('From the worker', {body: 'push body'}).catch(() => {}));
self.addEventListener('fetch', (e) => { if (e.request.mode === 'navigate') e.respondWith(new Response('<!doctype html><title>shell</title>THE APP SHELL', {headers: {'Content-Type': 'text/html'}})); });`)
		default:
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			io.WriteString(w, `<!doctype html><html><head><title>App</title></head><body><h1 id="app">App</h1></body></html>`)
		}
	}))
	t.Cleanup(backend.Close)

	ps := startWrapProxy(t, backend)
	box := outbox.New(ps.BroadcastOutboxState)
	ps.SetOutbox(box, true)
	remoteURL := remote.URL // another port is another origin
	mail := func(body string) string {
		return box.Add(outbox.Message{Kind: outbox.KindEmail, Source: outbox.SourceSMTP, From: "shop@example.test", To: []string{"rae@example.test"},
			Subject: "Your order 1042", Headers: []outbox.Header{{Name: "Subject", Value: "Your order 1042"}}, HTML: `<html><head>
<meta http-equiv="refresh" content="0;url=/gone"><script>parent.__pwned = 1</script></head><body style="font:16px sans-serif">
<p id="words">The total is wrong here, please read it again.</p>
<p><a id="link" href="http://` + ps.ListenAddr + `/followed" target="_top" style="display:inline-block;padding:12px">Track your order</a></p>
<img src="` + backend.URL + `/logo.gif" width="20" height="20" onload="parent.__pwned = 2">
<img id="remote" src="` + remoteURL + `/pixel.gif" width="20" height="20" onerror="parent.__pwned = 3">
<form action="/stolen"><input name="q" autofocus onfocus="parent.__pwned = 4"><button>Go</button></form>
<svg onload="parent.__pwned = 5"><a xlink:href="javascript:parent.__pwned=6"><text y="20">x</text></a></svg>
<iframe srcdoc="<script>top.__pwned = 7</script>"></iframe>` + body + `</body></html>`, Text: "The total"})
	}
	mail("")

	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:], cdp.Flag("headless", true), cdp.Flag("no-sandbox", true), cdp.Flag("disable-gpu", true), cdp.WindowSize(1280, 800))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 90*time.Second)
	t.Cleanup(tcancel)

	do := func(js string) {
		t.Helper()
		var ignored any
		require.NoError(t, cdp.Run(ctx, cdp.Evaluate(js+`;0`, &ignored)), js)
	}
	poll := func(what, js string) {
		t.Helper()
		require.NoError(t, cdp.Run(ctx, cdp.Poll(js, nil, cdp.WithPollingTimeout(15*time.Second))), what)
	}
	shot := func(name string) {
		dir := os.Getenv("AGNT_OUTBOX_SHOTS")
		if dir == "" {
			return
		}
		var png []byte
		require.NoError(t, cdp.Run(ctx, cdp.Sleep(400*time.Millisecond), cdp.CaptureScreenshot(&png)))
		require.NoError(t, os.WriteFile(filepath.Join(dir, name+".png"), png, 0o644))
	}

	require.NoError(t, cdp.Run(ctx, cdp.Navigate("http://"+ps.ListenAddr+"/")))
	poll("shell ready with the Outbox tab", `(function(){ var f=document.querySelector('iframe'), h=document.getElementById('__devtool-root');
	  var t = h && h.shadowRoot && h.shadowRoot.getElementById('__devtool-tab-outbox');
	  return !!(f && f.contentDocument && f.contentDocument.getElementById('app') && t && !t.hidden); })()`)
	do(outboxRootJS + `window.__devtool_indicator.togglePanel(true); __o.root().getElementById('__devtool-tab-outbox').click()`)
	poll("the list", `__o.all('.agnt-outbox-row').length === 1`)
	shot("list")
	do(`__o.all('.agnt-outbox-row')[0].click()`)
	poll("the message", `!!(__o.mail() && __o.mail().getElementById('words'))`)
	require.Eventually(t, func() bool { return appImage.Load() == 1 }, 5*time.Second, 50*time.Millisecond, "the app's own image loads")

	type point struct{ X, Y, W, H float64 }
	at := func(sel string) (p point) {
		evalJSON(ctx, t, `return __o.at('`+sel+`')`, &p)
		return p
	}

	// A real click on the link marks it and goes nowhere.
	p := at("#link")
	require.NoError(t, cdp.Run(ctx, cdp.MouseEvent("mouseMoved", p.X+20, p.Y+10), cdp.MouseClickXY(p.X+20, p.Y+10)))
	poll("a mark on the link", `__o.all('.agnt-outbox-quote').length === 1`)
	// A real drag marks the words it covers.
	w := at("#words")
	require.NoError(t, cdp.Run(ctx,
		cdp.MouseEvent("mousePressed", w.X+1, w.Y+w.H/2, cdp.ButtonLeft, cdp.ClickCount(1)),
		cdp.MouseEvent("mouseMoved", w.X+40, w.Y+w.H/2, cdp.ButtonLeft),
		cdp.MouseEvent("mouseMoved", w.X+90, w.Y+w.H/2, cdp.ButtonLeft),
		cdp.MouseEvent("mouseReleased", w.X+90, w.Y+w.H/2, cdp.ButtonLeft, cdp.ClickCount(1))))
	poll("a mark on the words", `__o.all('.agnt-outbox-quote').length === 2`)
	var quotes []string
	evalJSON(ctx, t, `return __o.all('.agnt-outbox-quote').map(function(q){ return q.textContent; })`, &quotes)
	assert.Equal(t, "Track your order", quotes[0])
	assert.True(t, strings.HasPrefix(quotes[1], "The total") && len(quotes[1]) < 30, "only the dragged words: %q", quotes[1])
	do(`__o.all('.agnt-outbox-field').forEach(function(f, i){ f.value = 'Fix ' + i; f.dispatchEvent(new Event('input')); })`)
	shot("marks")

	var st struct {
		Pwned any
		Href  string
		App   bool
		Form  string
	}
	evalJSON(ctx, t, `return {Pwned: window.__pwned || null, Href: location.pathname, App: !!document.querySelector('iframe').contentDocument.getElementById('app'),
	  Form: __o.mail().querySelector('form').getAttribute('action') || ''}`, &st)
	assert.Nil(t, st.Pwned, "nothing in the message may run")
	assert.Equal(t, "/", st.Href)
	assert.True(t, st.App, "the app's page is still there")
	assert.Empty(t, st.Form)
	assert.Zero(t, tracker.Load(), "a remote image tells its host the message was opened")

	do(`__o.btn('Load 1 remote image').click()`)
	require.Eventually(t, func() bool { return tracker.Load() == 1 }, 5*time.Second, 50*time.Millisecond, "it loads once asked for")
	poll("marks survive the reload", `__o.all('.agnt-outbox-mark').length >= 2`)

	// Under a scaled shell a click still marks what is under it.
	do(`document.documentElement.style.zoom = '1.5'; __o.all('.agnt-outbox-viewer')[0].scrollTop = 0`)
	var z struct{ X, Y float64 }
	evalJSON(ctx, t, `var f = __o.all('.agnt-outbox-frame')[0].getBoundingClientRect(), r = __o.mail().querySelector('#link').getBoundingClientRect(), k = f.width / __o.all('.agnt-outbox-frame')[0].offsetWidth;
	  return {X: f.left + (r.left + 20) * k, Y: f.top + (r.top + 10) * k, K: k}`, &z)
	require.NoError(t, cdp.Run(ctx, cdp.MouseClickXY(z.X, z.Y)))
	poll("a third mark", `__o.all('.agnt-outbox-quote').length === 3`)
	evalJSON(ctx, t, `return __o.all('.agnt-outbox-quote').map(function(q){ return q.textContent; })`, &quotes)
	assert.Equal(t, "Track your order", quotes[2])
	do(`document.documentElement.style.zoom = ''; __o.all('.agnt-outbox-field').forEach(function(f, i){ f.value = 'Fix ' + i; f.dispatchEvent(new Event('input')); })`)

	// The next one offers before and after.
	do(`__o.btn('Send to your AI').click()`)
	poll("sent", `__o.all('.agnt-outbox-status')[0].textContent.indexOf('Sent.') === 0`)
	mail(`<p>Second</p>`)
	poll("the banner", `!!__o.btn('Compare')`)
	do(`__o.btn('Compare').click()`)
	poll("both messages", `__o.all('.agnt-outbox-frame').length === 2 && !!(__o.mail(0) && __o.mail(0).getElementById('words') && __o.mail(1) && __o.mail(1).getElementById('words'))`)
	shot("compare")
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(420, 800)))
	shot("narrow")
	require.NoError(t, cdp.Run(ctx, cdp.EmulateViewport(1280, 800)))
	do(`__o.btn('Close').click()`)

	// Notifications, from the page and from its worker.
	do(`var w = document.querySelector('iframe').contentWindow; new w.Notification('From the page', {body: 'b'});
	  w.navigator.serviceWorker.register('/sw.js').then(function(){ return w.navigator.serviceWorker.ready; }).then(function(r){ r.active.postMessage('go'); window.__swReady = 1; })`)
	poll("the worker", `window.__swReady === 1`)
	require.Eventually(t, func() bool { return len(box.List(outbox.KindNotification, 0)) == 2 }, 10*time.Second, 100*time.Millisecond)
	sources := map[string]string{}
	for _, n := range box.List(outbox.KindNotification, 0) {
		sources[n.Subject] = n.Source
	}
	assert.Equal(t, map[string]string{"From the page": outbox.SourceBrowser, "From the worker": outbox.SourceServiceWorker}, sources)

	// That worker now answers page loads: the viewer still shows the message,
	// under the same policy.
	do(`__o.all('.agnt-outbox-row').filter(function(r){ return r.getAttribute('data-id') === 'm1'; })[0].click()`)
	poll("the message despite the worker", `!!(__o.mail() && __o.mail().getElementById('words'))`)
	evalJSON(ctx, t, `return {Pwned: window.__pwned || null, Href: __o.mail().URL}`, &st)
	assert.Equal(t, "about:srcdoc", st.Href, "premise: the worker answered the frame's load")
	assert.Nil(t, st.Pwned)
	assert.EqualValues(t, 1, tracker.Load(), "the policy goes with the document")
}
