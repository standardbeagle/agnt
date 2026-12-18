//go:build chromee2e

package proxy

import (
	"encoding/base64"
	"testing"

	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"
)

func TestE2E_InspectSourceMap(t *testing.T) {
	source := base64.StdEncoding.EncodeToString([]byte(`{"version":3,"names":[],"sources":["src/Button.module.css"],"sourcesContent":[".primary { padding: 4px }"],"mappings":"AAAA"}`))
	page := `<!doctype html><html><head><style>.Button_primary__abc{padding:4px}
/*# sourceMappingURL=data:application/json;base64,` + source + ` */</style>
<style>html{font-size:16px;--tw-ring-offset-width:0px}.p-4{padding:1rem}.p-6{padding:1.5rem}</style>
</head><body><button id="button" class="Button_primary__abc">Button</button>
<div id="utility" class="p-4">Padding</div></body></html>`
	ctx := startInspectFixture(t, 1280, 900, page, "utility")
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
			var se = __i.cw().__devtool_style_editor;
			se.open(__i.page('button'));
			se._loadExtension('source').then(function(){window.sourceReady = true;});
		})()`, nil),
		cdp.Poll("window.sourceReady === true", nil)))
	var got struct {
		Module struct{ Kind, Selector, File string }
		Swap   struct{ Kind, From, To, Framework string }
	}
	evalJSON(ctx, t, `var se = __i.cw().__devtool_style_editor;
		se.editProperty('padding','24px');
		var first = se.attachChanges().changes[0].sourceMap;
		se.close();
		se.open(__i.page('utility'));
		se.editProperty('padding','24px');
		return {Module:first, Swap:se.attachChanges().changes[0].sourceMap};`, &got)
	require.Equal(t, "module", got.Module.Kind)
	require.Equal(t, ".primary", got.Module.Selector)
	require.Equal(t, "src/Button.module.css", got.Module.File)
	require.Equal(t, "class-swap", got.Swap.Kind)
	require.Equal(t, "tailwind", got.Swap.Framework)
	require.Equal(t, "p-4", got.Swap.From)
	require.Equal(t, "p-6", got.Swap.To)
}

func TestE2E_InspectSourceMapUtilityCascade(t *testing.T) {
	page := `<!doctype html><html><head><style>
:root { font-size:16px; --tw-x:0; --spacing:.25rem }
div { width:200px; height:40px }
@layer utilities {
  .p-6 { padding:calc(var(--spacing) * 6) }
  .p-2 { padding:calc(var(--spacing) * 2) }
  .p-4 { padding:calc(var(--spacing) * 4) }
}
</style></head><body>
<div id="utility" class="p-4">Padding</div>
<div id="conflict" style="transition: padding 200ms" class="p-2  p-4">Conflict</div></body></html>`
	ctx := startInspectFixture(t, 1280, 900, page, "utility")
	require.NoError(t, cdp.Run(ctx,
		cdp.Evaluate(`(function(){
			var se = __i.cw().__devtool_style_editor;
			se.open(__i.page('utility'));
			se._loadExtension('source').then(function(){window.sourceReady = true;});
		})()`, nil),
		cdp.Poll("window.sourceReady === true", nil)))
	var got struct {
		Swap             struct{ Kind, From, To string }
		Conflict         struct{ Kind, Reason string }
		Classes, Padding string
	}
	evalJSON(ctx, t, `var se = __i.cw().__devtool_style_editor;
		se.editProperty('padding','24px');
		var swap = se.attachChanges().changes[0].sourceMap;
		se.close();
		var el = __i.page('conflict');
		se.open(el);
		se.editProperty('padding','24px');
		var conflict = se.attachChanges().changes[0].sourceMap;
		return {Swap:swap, Conflict:conflict, Classes:el.className, Padding:__i.cw().getComputedStyle(el).paddingTop};`, &got)
	require.Equal(t, "class-swap", got.Swap.Kind)
	require.Equal(t, "p-4", got.Swap.From)
	require.Equal(t, "p-6", got.Swap.To)
	require.Equal(t, "unmapped", got.Conflict.Kind)
	require.Contains(t, got.Conflict.Reason, "swapping p-4 → p-6 would not reproduce the preview")
	require.Contains(t, got.Conflict.Reason, ".p-2 wins")
	require.Equal(t, "p-2  p-4", got.Classes)
	require.Equal(t, "24px", got.Padding)
}
