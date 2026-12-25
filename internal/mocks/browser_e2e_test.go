//go:build chromee2e

package mocks

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/proxy"
)

// A page written for the real Stripe.js and PayPal SDK, opened through the dev
// proxy in a real browser, pays at the mocks. No request leaves the machine:
// the browser cannot resolve any other name.
func TestE2E_BrowserCheckout(t *testing.T) {
	found := false
	for _, n := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"} {
		if _, err := exec.LookPath(n); err == nil {
			found = true
		}
	}
	if !found {
		t.Skip("no Chrome on this machine: the stand-ins were NOT checked in a real browser")
	}
	var set *Set
	ask := func(service, path, auth, ctype, body string) map[string]any {
		req, _ := http.NewRequest("POST", set.Server(service).URL()+path, strings.NewReader(body))
		req.Header.Set("Authorization", auth)
		req.Header.Set("Content-Type", ctype)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Error(err)
			return nil
		}
		defer resp.Body.Close()
		var out map[string]any
		json.NewDecoder(resp.Body).Decode(&out)
		return out
	}
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/intent":
			io.WriteString(w, str(ask("stripe", "/v1/payment_intents", sk, "application/x-www-form-urlencoded", "amount=1200&currency=usd&automatic_payment_methods[enabled]=true")["client_secret"]))
		case "/order":
			tok := str(ask("paypal", "/v1/oauth2/token", "Basic YTpi", "application/x-www-form-urlencoded", "grant_type=client_credentials")["access_token"])
			io.WriteString(w, str(ask("paypal", "/v2/checkout/orders", "Bearer "+tok, "application/json", `{"intent":"CAPTURE","purchase_units":[{"amount":{"currency_code":"USD","value":"12.00"}}]}`)["id"]))
		default:
			w.Header().Set("Content-Type", "text/html")
			io.WriteString(w, `<!doctype html><html><head><title>Shop</title>
<script src="https://js.stripe.com/v3/"></script>
<script src="https://www.paypal.com/sdk/js?client-id=test&currency=USD"></script></head><body><h1>Shop</h1><div id="pay" style="width:320px"></div><div id="pp" style="width:320px"></div><p id="out"></p><script>
var out = document.getElementById('out');
fetch('/intent').then(r => r.text()).then(secret => {
  window.stripe = Stripe('pk_test_page'); window.els = stripe.elements({clientSecret: secret}); els.create('payment').mount('#pay');
  window.pay = () => stripe.confirmPayment({elements: els, redirect: 'if_required'}).then(r => { out.textContent += ' stripe:' + (r.error ? r.error.code : r.paymentIntent.status); });
});
paypal.Buttons({createOrder: () => fetch('/order').then(r => r.text()), onApprove: d => { out.textContent += ' paypal:' + d.orderID; }, onError: e => { out.textContent += ' error:' + e.message; }}).render('#pp');
</script></body></html>`)
		}
	}))
	defer app.Close()
	var err error
	if set, err = Open(Options{ProjectDir: t.TempDir(), App: app.URL, Advanced: func() bool { return true }, Services: []ServiceConfig{{Name: "stripe"}, {Name: "paypal"}}}); err != nil {
		t.Fatal(err)
	}
	defer set.Close()
	ps, err := proxy.NewProxyServer(proxy.ProxyConfig{ID: "mocks-e2e", TargetURL: app.URL, ListenPort: 0, Path: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	if err := ps.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer ps.Stop(context.Background())
	ps.SetMocks(set)

	actx, acancel := cdp.NewExecAllocator(ctx, append(cdp.DefaultExecAllocatorOptions[:], cdp.NoSandbox, cdp.DisableGPU, cdp.WindowSize(1280, 900),
		cdp.Flag("host-resolver-rules", "MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost"))...)
	defer acancel()
	bctx, bcancel := cdp.NewContext(actx)
	defer bcancel()
	run := func(what, js string) {
		t.Helper()
		if err := cdp.Run(bctx, cdp.Poll(`(() => { const f = [...document.querySelectorAll('iframe')].find(f => { try { return f.contentDocument.getElementById('pay') } catch (e) { return false } }); if (!f) return false; const w = f.contentWindow, d = f.contentDocument; `+js+` })()`, nil, cdp.WithPollingTimeout(15*time.Second))); err != nil {
			var page string
			cdp.Run(bctx, cdp.Evaluate(`[...document.querySelectorAll('iframe')].map(f => { try { const d = f.contentDocument; return d.URL + ' ' + d.readyState + ' out:' + d.getElementById('out')?.textContent + ' ' + d.body.innerHTML.replace(/<script[^]*?<\/script>/g, '') } catch (e) { return String(e) } }).join('\n').slice(0, 3000)`, &page))
			t.Fatalf("%s: %v\n%s", what, err, page)
		}
	}
	if err := cdp.Run(bctx, cdp.Navigate(ps.ListenerOrigin()+"/")); err != nil {
		t.Fatal(err)
	}
	run("the card form shows", `const m = d.querySelector('#pay [data-agnt-mock]'); if (!m || !m.getBoundingClientRect().height) return false;
	  [['number','4242424242424242'],['exp','1240'],['cvc','123']].forEach(([n, v]) => { const i = m.shadowRoot.querySelector('input[name=' + n + ']'); i.value = v; i.dispatchEvent(new w.Event('input')); }); w.pay(); return true;`)
	run("the card payment succeeds", `return d.getElementById('out').textContent.includes('stripe:succeeded');`)
	run("the PayPal button shows", `const m = d.querySelector('#pp [data-agnt-mock]'); if (!m) return false; m.shadowRoot.querySelector('button').click(); return true;`)
	run("the PayPal window opens", `const m = d.querySelector('[data-agnt-mock=paypal-window]'); if (!m) return false; window.__seen = m.shadowRoot.querySelector('dialog').open; return true;`)
	if dir := os.Getenv("AGNT_MOCKS_SHOTS"); dir != "" {
		var png []byte
		if err := cdp.Run(bctx, cdp.CaptureScreenshot(&png)); err == nil {
			os.WriteFile(filepath.Join(dir, "mocks-checkout.png"), png, 0o644)
		}
	}
	run("the customer approves", `[...d.querySelector('[data-agnt-mock=paypal-window]').shadowRoot.querySelectorAll('button')].find(b => b.textContent === 'Approve').click(); return true;`)
	run("the order is approved", `return d.getElementById('out').textContent.includes('paypal:');`)
	p := set.Server("paypal").prov.(*paypal)
	set.Server("paypal").mu.Lock()
	defer set.Server("paypal").mu.Unlock()
	for _, o := range p.orders {
		if o["status"] != "APPROVED" {
			t.Error(fmt.Sprint("the order is ", o["status"]))
		}
	}
}
