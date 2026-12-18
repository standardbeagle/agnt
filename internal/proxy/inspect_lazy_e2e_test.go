//go:build chromee2e

package proxy

import (
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/input"
	cdp "github.com/chromedp/chromedp"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy/scripts"
)

// The style editor is not in the injected bundle. A page that never opens
// Inspect never loads it; the first Alt+Shift+I loads it once from the
// proxy's content-addressed asset and opens Inspect.
func TestE2E_Inspect_LoadsEditorOnFirstOpen(t *testing.T) {
	ctx := startInspectPageOpts(t, 1280, 800, "", false)

	var before struct {
		Stub    bool `json:"stub"`
		Loaded  bool `json:"loaded"`
		Scripts int  `json:"scripts"`
	}
	evalJSON(ctx, t, `
	  var c = document.querySelector('iframe').contentWindow, se = c.__devtool_style_editor;
	  return { stub: !!se.__lazyStub, loaded: se.isLoaded(),
	    scripts: c.document.querySelectorAll('script[data-devtool-style-editor]').length };`, &before)
	require.True(t, before.Stub, "the page holds the loader's stand-in")
	require.False(t, before.Loaded, "the editor is not loaded until Inspect opens: %+v", before)
	require.Zero(t, before.Scripts)

	realClick(ctx, t, pointOf(ctx, t, `__i.page('box-b')`, "box B"))
	require.NoError(t, cdp.Run(ctx,
		input.DispatchKeyEvent(input.KeyRawDown).WithKey("I").WithCode("KeyI").WithWindowsVirtualKeyCode(73).WithModifiers(input.ModifierAlt|input.ModifierShift),
		input.DispatchKeyEvent(input.KeyUp).WithKey("I").WithCode("KeyI").WithWindowsVirtualKeyCode(73).WithModifiers(input.ModifierAlt|input.ModifierShift),
		cdp.Poll(`(function(){ var se = document.querySelector('iframe').contentWindow.__devtool_style_editor;
		  return se.isLoaded() && (se.isOpen() || se.getState().selecting); })()`, nil, cdp.WithPollingTimeout(15*time.Second))))

	var after struct {
		Srcs []string `json:"srcs"`
	}
	evalJSON(ctx, t, `
	  var c = document.querySelector('iframe').contentWindow;
	  return { srcs: Array.prototype.map.call(c.document.querySelectorAll('script[data-devtool-style-editor]'), function(s){ return s.getAttribute('src'); }) };`, &after)
	require.Equal(t, []string{scripts.StyleEditorAssetPath()}, after.Srcs, "loaded exactly once, from the content-addressed asset")
	require.True(t, strings.HasPrefix(after.Srcs[0], scripts.StyleEditorAssetPrefix))

	// A second open does not load it again.
	require.NoError(t, cdp.Run(ctx,
		input.DispatchKeyEvent(input.KeyRawDown).WithKey("I").WithCode("KeyI").WithWindowsVirtualKeyCode(73).WithModifiers(input.ModifierAlt|input.ModifierShift),
		input.DispatchKeyEvent(input.KeyUp).WithKey("I").WithCode("KeyI").WithWindowsVirtualKeyCode(73).WithModifiers(input.ModifierAlt|input.ModifierShift),
		cdp.Sleep(300*time.Millisecond)))
	evalJSON(ctx, t, `
	  var c = document.querySelector('iframe').contentWindow;
	  return { srcs: Array.prototype.map.call(c.document.querySelectorAll('script[data-devtool-style-editor]'), function(s){ return s.getAttribute('src'); }) };`, &after)
	require.Len(t, after.Srcs, 1)
}
