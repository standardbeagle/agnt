package replaytest

import (
	"encoding/json"
	"regexp"

	"github.com/chromedp/chromedp"

	"github.com/standardbeagle/agnt/internal/proxy/scripts"
)

// A step's selector is CSS, or a replay selector the page's recorder wrote
// for a click or a typed field it could only name by position in CSS:
//
//	[<css scope> >> ]role=<button|link|tab|menuitem>[name="<visible name>"]
//	[<css scope> >> ]role=<textbox|combobox|checkbox|radio>[name="<label>"]
//	[<css scope> >> ]text="<text>"
//
// A replay selector is resolved in the page by utils.js's
// resolveReplaySelector (scripts.ReplaySelectorResolverJS), the function
// that checked it named one element when it was recorded.
var replaySelectorRe = regexp.MustCompile(`^(?:[\s\S]*? >> )?(?:role=(?:button|link|tab|menuitem|textbox|combobox|checkbox|radio)\[name="(?:[^"\\]|\\[\s\S])*"\]|text="(?:[^"\\]|\\[\s\S])*")$`)

// IsReplaySelector reports whether sel is a replay selector rather than CSS.
func IsReplaySelector(sel string) bool { return replaySelectorRe.MatchString(sel) }

// elementJS is a JS expression for the element sel names, or null.
func elementJS(sel string) string {
	q, _ := json.Marshal(sel)
	if !IsReplaySelector(sel) {
		return "document.querySelector(" + string(q) + ")"
	}
	return "(function(){" + scripts.ReplaySelectorResolverJS() +
		";var r=resolveReplaySelector(" + string(q) + ",document);return r&&r.length?r[0]:null;})()"
}

// query is sel as a chromedp query: CSS by query, a replay selector by the
// resolver (chromedp retries a null result until the element appears).
func query(sel string) (string, chromedp.QueryOption) {
	if IsReplaySelector(sel) {
		return elementJS(sel), chromedp.ByJSPath
	}
	return sel, chromedp.ByQuery
}
