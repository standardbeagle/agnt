//go:build chromee2e

package proxy

// The font picker makes no font request of its own: browsing it (open,
// scroll, hover every family, switch weights) starts no font fetch from any
// origin, including a second origin serving a unicode-range split
// stylesheet in the shape Google Fonts uses. Choosing an unloaded family
// asks first, and the font is fetched only after the user accepts.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

type fontHits struct {
	mu   sync.Mutex
	urls []string
}

func (h *fontHits) add(u string) { h.mu.Lock(); h.urls = append(h.urls, u); h.mu.Unlock() }
func (h *fontHits) list() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]string(nil), h.urls...)
}

func TestE2E_Inspect_FontPickerFetchesNothing(t *testing.T) {
	skipIfNoBrowser(t)
	hits := &fontHits{}
	cdn := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".css") {
			rw.Header().Set("Content-Type", "text/css")
			fmt.Fprint(rw, `@font-face { font-family: 'Cdn Sans'; src: url('/f/cdn-latin.woff2') format('woff2'); unicode-range: U+0000-00FF; }
@font-face { font-family: 'Cdn Sans'; src: url('/f/cdn-ext.woff2') format('woff2'); unicode-range: U+0100-024F; }`)
			return
		}
		hits.add("cdn" + r.URL.Path)
		rw.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(cdn.Close)
	page := `<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="` + cdn.URL + `/css2.css"><style>
@font-face { font-family: 'Local Face'; src: local('Arial'); }
@font-face { font-family: 'Fraunces'; src: url('/fonts/fraunces.woff2') format('woff2'); font-weight: 400; }
body { font-family: 'Local Face', sans-serif; padding: 40px; }
#t { font-size: 32px; }
</style></head><body><h1 id="t">Font fixture</h1></body></html>`
	backend := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/fonts/") {
			hits.add("same" + r.URL.Path)
			rw.WriteHeader(http.StatusNotFound)
			return
		}
		rw.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprint(rw, page)
	}))
	t.Cleanup(backend.Close)
	ps := startWrapProxy(t, backend)
	allocCtx, allocCancel := cdp.NewExecAllocator(context.Background(),
		append(cdp.DefaultExecAllocatorOptions[:], cdp.Flag("headless", true), cdp.Flag("no-sandbox", true),
			cdp.Flag("disable-gpu", true), cdp.WindowSize(1280, 800))...)
	t.Cleanup(allocCancel)
	ctx, cancel := cdp.NewContext(allocCtx)
	t.Cleanup(cancel)
	ctx, tcancel := context.WithTimeout(ctx, 120*time.Second)
	t.Cleanup(tcancel)
	var ignored any
	require.NoError(t, cdp.Run(ctx,
		cdp.EmulateViewport(1280, 800),
		cdp.Navigate("http://"+ps.ListenAddr+"/"),
		cdp.Poll(`(function(){ var f=document.querySelector('iframe'), c=f&&f.contentWindow;
		  return !!(c && c.__devtool_style_editor && (!c.__devtool_style_editor.ensure || (c.__devtool_style_editor.ensure().catch(function(){}), c.__devtool_style_editor.isLoaded())) && c.document.getElementById('t') && c.document.fonts.status === 'loaded'); })()`,
			nil, cdp.WithPollingTimeout(30*time.Second)),
		cdp.Evaluate(inspectJS, &ignored),
		cdp.Sleep(500*time.Millisecond)))
	before := hits.list()
	require.Empty(t, before, "the page itself fetched no font before the picker opened (premise)")

	// Open the picker, scroll, hover every family, switch every weight.
	var browsed struct {
		Options int  `json:"options"`
		Weights int  `json:"weights"`
		Picker  bool `json:"picker"`
	}
	evalJSON(ctx, t, `
	  var cw = __i.cw(), se = cw.__devtool_style_editor;
	  se.open(cw.document.getElementById('t'));
	  var p = __i.panel(), btn = p.querySelector('[data-property-control="font-family"] [data-font-button]');
	  btn.click();
	  var picker = p.querySelector('[data-font-picker]');
	  var opts = picker ? picker.querySelectorAll('[data-font-option]') : [];
	  [].forEach.call(opts, function (o) {
	    o.scrollIntoView({block: 'nearest'});
	    o.dispatchEvent(new cw.MouseEvent('mouseenter', {bubbles: true}));
	    o.dispatchEvent(new cw.MouseEvent('mouseover', {bubbles: true}));
	  });
	  var ws = picker ? picker.querySelectorAll('[data-font-weight]') : [];
	  [].forEach.call(ws, function (w) { if (!w.disabled) w.click(); });
	  return {options: opts.length, weights: ws.length, picker: !!picker};`, &browsed)
	require.True(t, browsed.Picker, "the picker opened")
	require.Greater(t, browsed.Options, 3, "families listed")
	require.NoError(t, cdp.Run(ctx, cdp.Sleep(1500*time.Millisecond)))
	require.Empty(t, hits.list(), "browsing the picker fetched fonts (any origin)")

	// Choosing the unloaded Fraunces asks first; nothing loads until Yes.
	var asked struct {
		Confirm bool   `json:"confirm"`
		Message string `json:"message"`
	}
	evalJSON(ctx, t, `
	  var p = __i.panel(), picker = p.querySelector('[data-font-picker]');
	  var f = [].filter.call(picker.querySelectorAll('[data-font-option]'), function (o) { return o.getAttribute('data-font-option') === 'Fraunces'; })[0];
	  if (f) f.click();
	  var c = p.querySelector('[data-font-confirm]'), m = p.querySelector('[data-font-confirm-message]');
	  return {confirm: !!(c && c.offsetParent !== null), message: m ? m.textContent : ''};`, &asked)
	require.True(t, asked.Confirm, "choosing an unloaded family asks first")
	require.Contains(t, asked.Message, "Fraunces")
	require.NoError(t, cdp.Run(ctx, cdp.Sleep(800*time.Millisecond)))
	require.Empty(t, hits.list(), "the confirm itself fetched nothing")
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`__i.panel().querySelector('[data-font-confirm-yes]').click()`, &ignored),
		cdp.Poll(`!!document.querySelector('iframe')`, nil), cdp.Sleep(1500*time.Millisecond)))
	got := hits.list()
	require.NotEmpty(t, got, "accepting loads the font")
	for _, u := range got {
		require.True(t, strings.HasPrefix(u, "same/fonts/fraunces"), "only the accepted family was fetched, got %v", got)
	}
}
