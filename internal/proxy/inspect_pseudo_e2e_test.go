//go:build chromee2e

package proxy

import (
	"testing"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_Inspect_BeforeBackgroundAndCascade(t *testing.T) {
	ctx := startRuleEditInspectPage(t, 1280, 800)
	var got struct {
		Before        string
		After         string
		HostUnchanged bool
		Rules         []string
	}
	require.NoError(t, cdp.Run(ctx, cdp.Evaluate(`(function(){
		var w = __i.cw(), d = w.document, el = d.getElementById('c1');
		var style = d.createElement('style');
		style.textContent = '#c1::before { content: "tag"; background-color: red } .card::before { background-color: blue }';
		d.head.appendChild(style);
		var editor = w.__devtool_style_editor;
		editor.open(el);
		var menu = __i.panel().querySelector('#__devtool-style-scope');
		menu.value = '::before';
		menu.dispatchEvent(new w.Event('change'));
		var host = w.getComputedStyle(el).backgroundColor;
		var before = w.getComputedStyle(el, '::before').backgroundColor;
		editor.editProperty('background-color', 'lime');
		__i.panel().querySelector('[data-cascade-button="background-color"]').click();
		return {
			Before: before,
			After: w.getComputedStyle(el, '::before').backgroundColor,
			HostUnchanged: w.getComputedStyle(el).backgroundColor === host,
			Rules: Array.from(__i.panel().querySelectorAll('[data-cascade-rule]'), function(row) {
				return row.getAttribute('data-cascade-rule');
			})
		};
	})()`, &got)))
	require.Equal(t, "rgb(255, 0, 0)", got.Before)
	require.Equal(t, "rgb(0, 255, 0)", got.After)
	require.True(t, got.HostUnchanged)
	require.Equal(t, []string{"#c1::before", ".card::before"}, got.Rules)
}
