//go:build chromee2e

package proxy

// Real-browser layout of the style editor panel at its three widths (320,
// 360, 560) and two zooms: no row overflows, every number field shows its
// whole value (drawn-text width measured on a canvas fits the field's
// content box), and the unit menu opens inside both the panel and the
// viewport. jsdom has no layout, so these are only proven here.

import (
	"fmt"
	"testing"
	"time"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

type panelLayout struct {
	Width       float64  `json:"width"`
	Rows        int      `json:"rows"`
	Overflowing []string `json:"overflowing"`
	Clipped     []string `json:"clipped"`
	MenuOutside []string `json:"menuOutside"`
	Menus       int      `json:"menus"`
}

const measureLayoutJS = `
var cw = __i.cw(), p = __i.panel(), pr = p.getBoundingClientRect();
var out = {width: pr.width, rows: 0, overflowing: [], clipped: [], menuOutside: [], menus: 0};
// Explicitly reveal folded sections so the sizing checks still cover default rows.
p.querySelectorAll('[data-section]').forEach(function(section) {
  if (section.querySelector('[data-property-row]')) section.setExpanded(true);
});
p.querySelectorAll('[data-show-defaults]').forEach(function(button) {
  if (!button.hidden && button.getAttribute('aria-expanded') === 'false') button.click();
});
var canvas = cw.document.createElement('canvas'), ctx = canvas.getContext('2d');
[].forEach.call(p.querySelectorAll('[data-property-row]'), function (row) {
  if (!row.offsetParent) return;
  out.rows++;
  if (row.scrollWidth > row.clientWidth + 1) out.overflowing.push(row.dataset.propertyRow + ' ' + row.scrollWidth + '>' + row.clientWidth);
  [].forEach.call(row.querySelectorAll('input[type=number]'), function (inp) {
    if (inp.value.length > 10) return;
    var cs = cw.getComputedStyle(inp);
    ctx.font = cs.fontSize + ' ' + cs.fontFamily;
    var text = ctx.measureText(inp.value).width;
    var box = inp.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (inp.scrollWidth > inp.clientWidth + 1 || text > box + 0.5) out.clipped.push(row.dataset.propertyRow + ' "' + inp.value + '" text ' + text.toFixed(1) + ' box ' + box.toFixed(1) + ' scroll ' + inp.scrollWidth + ' client ' + inp.clientWidth + ' w ' + inp.style.width + ' type ' + inp.type);
  });
});
var btns = [].slice.call(p.querySelectorAll('[data-unit-button]')).filter(function (b) { return b.offsetParent; }).slice(0, 6);
btns.forEach(function (b) {
  b.scrollIntoView({block: 'center'});
  b.click();
  var m = p.querySelector('[data-unit-menu]');
  if (!m) { out.menuOutside.push('no menu for ' + b.closest('[data-property-row]').dataset.propertyRow); return; }
  out.menus++;
  var r = m.getBoundingClientRect(), q = p.getBoundingClientRect();
  var inPanel = r.left >= q.left - 0.5 && r.right <= q.right + 0.5 && r.top >= q.top - 0.5 && r.bottom <= q.bottom + 0.5;
  var inView = r.left >= 0 && r.top >= 0 && r.right <= cw.innerWidth && r.bottom <= cw.innerHeight;
  if (!inPanel || !inView) out.menuOutside.push(b.closest('[data-property-row]').dataset.propertyRow + ' ' + JSON.stringify({l: r.left, t: r.top, r: r.right, b: r.bottom}));
  m.dispatchEvent(new cw.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
});
return out;`

func TestE2E_Inspect_PanelLayoutAtEveryWidth(t *testing.T) {
	for _, tc := range []struct {
		name string
		w, h int64
		zoom string
	}{{"1280x800", 1280, 800, "1"}, {"1920x1080-zoom1.5", 1920, 1080, "1.5"}} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := startInspectPage(t, tc.w, tc.h, tc.zoom)
			for _, pw := range []int{320, 360, 560} {
				var ignored any
				require.NoError(t, cdp.Run(ctx, cdp.Evaluate(fmt.Sprintf(`(function(){
				  var cw = __i.cw(), se = cw.__devtool_style_editor;
				  if (se.isOpen()) se.close();
				  cw.localStorage.setItem('__devtool_style_editor_pos', JSON.stringify({x: 20, y: 10, w: %d}));
				  se.open(cw.document.getElementById('box-a'));
				})()`, pw), &ignored), cdp.Sleep(400*time.Millisecond)))
				var got panelLayout
				evalJSON(ctx, t, measureLayoutJS, &got)
				require.InDelta(t, float64(pw), got.Width, 1.5, "panel width %d", pw)
				require.Greater(t, got.Rows, 10, "rows rendered at %d", pw)
				require.Greater(t, got.Menus, 0, "unit menus opened at %d", pw)
				require.Empty(t, got.Overflowing, "rows overflow at panel width %d", pw)
				require.Empty(t, got.Clipped, "number fields clip their value at panel width %d", pw)
				require.Empty(t, got.MenuOutside, "unit menus leave the panel or viewport at panel width %d", pw)
			}
		})
	}
}
