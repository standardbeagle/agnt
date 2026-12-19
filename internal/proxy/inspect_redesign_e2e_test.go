//go:build chromee2e

package proxy

import (
	"testing"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_RedesignCard(t *testing.T) {
	ctx := startInspectFixture(t, 1280, 800, `<!doctype html><style>
 .card {width:320px;padding:14px;border:1px solid #666;margin:16px}
 </style><main><article class="card" id="card"><h2>Orders</h2><p>Three <strong>new</strong></p></article></main>`, "card")
	const placed = `(function(){
 var w=__i.cw(), card=__i.page('card'), spot=card.previousElementSibling;
 if (!spot || spot.id!=='__devtool-board-spot' || !spot.shadowRoot.querySelector('article strong')) return false;
 var r=spot.getBoundingClientRect(), b=w.beforeRect;
 return w.getComputedStyle(card).display==='none' && ['width','height','x','y'].every(function(k){return Math.abs(r[k]-b[k])<1});
 })()`
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
 var w=__i.cw(), card=__i.page('card');
 w.original=card.cloneNode(true); w.beforeRect=card.getBoundingClientRect();
 w.__devtool_style_editor.open(card);
 __i.panel().querySelector('#__devtool-style-redesign-btn').click();
 })()`, nil),
		cdp.Poll(placed, nil),
		cdp.Evaluate(`__i.page('card').parentNode.replaceChildren(__i.cw().original.cloneNode(true))`, nil),
		cdp.Poll(placed, nil),
		cdp.Evaluate(`__i.cw().__devtool_board.close()`, nil),
		cdp.Poll(`(function(){
 var w=__i.cw(), card=__i.page('card');
 return card.parentNode.innerHTML===w.original.outerHTML && w.getComputedStyle(card).display!=='none' &&
 !w.document.getElementById('__devtool-board-page-style');
 })()`, nil)))
}
