package scripts

import (
	"embed"
	"strings"
)

// A module that would be too large for one file is a list of parts: one file
// per concern in a folder of the module's name, and last the module's own file,
// which starts them. module-parts.js says how a part declares what it takes and
// offers. To the bundle such a module is one script, like any other.

// moduleParts names the files of each module that has parts, in the order they
// are joined and built. jstest/load-bundle.js reads this list.
var moduleParts = map[string][]string{
	"board": {
		"board/shared.js",
		"board/model.js",
		"board/sanitize.js",
		"board/theme.js",
		"board/stencils.js",
		"board/templates.js",
		"board/render.js",
		"board/requests.js",
		"board/editor-styles.js",
		"board/widgets.js",
		"board/save-dialog.js",
		"board/redesign-request.js",
		"board/redesign-review.js",
		"board/drafts.js",
		"board/editor-shell.js",
		"board/editor-chrome.js",
		"board/breakpoints.js",
		"board/canvas.js",
		"board/selected-nodes.js",
		"board/pages-and-components.js",
		"board/edit-nodes.js",
		"board/style-panel.js",
		"board/inspector.js",
		"board/tokens-panel.js",
		"board/layers.js",
		"board/keys.js",
		"board.js",
	},
	"indicator": {
		"indicator/shared.js",
		"indicator/panel-styles.js",
		"indicator/history.js",
		"indicator/micro-toast.js",
		"indicator/output-preview.js",
		"indicator/receipt-pill.js",
		"indicator/indicator-button.js",
		"indicator/button-placement.js",
		"indicator/connection.js",
		"indicator/incidents.js",
		"indicator/header-menus.js",
		"indicator/tabs.js",
		"indicator/style-edit-text.js",
		"indicator/attached-items.js",
		"indicator/capture.js",
		"indicator/modes.js",
		"indicator/security-panel.js",
		"indicator/audit-results.js",
		"indicator/audit-actions.js",
		"indicator/audit-menu.js",
		"indicator/send.js",
		"indicator/compose.js",
		"indicator/panel.js",
		"indicator/inspect-mode.js",
		"indicator/messages.js",
		"indicator/prefs.js",
		"indicator.js",
	},
	"style-editor": {
		"style-editor/parts.js",
		"style-editor/theme.js",
		"style-editor/state.js",
		"style-editor/css-syntax.js",
		"style-editor/color-values.js",
		"style-editor/number-values.js",
		"style-editor/shadow-values.js",
		"style-editor/gradient-values.js",
		"style-editor/grid-values.js",
		"style-editor/stylesheets.js",
		"style-editor/kit.js",
		"style-editor/panel-place.js",
		"style-editor/change-ledger.js",
		"style-editor/page-selection.js",
		"style-editor/edit-scope.js",
		"style-editor/rule-target.js",
		"style-editor/visual-guards.js",
		"style-editor/color-picker.js",
		"style-editor/number-controls.js",
		"style-editor/font-catalog.js",
		"style-editor/font-picker.js",
		"style-editor/shadow-control.js",
		"style-editor/gradient-layer.js",
		"style-editor/gradient-control.js",
		"style-editor/grid-overlay.js",
		"style-editor/grid-control.js",
		"style-editor/value-controls.js",
		"style-editor/css-variables.js",
		"style-editor/box-model.js",
		"style-editor/rule-edits.js",
		"style-editor/rule-edit-checks.js",
		"style-editor/rule-edit-panel.js",
		"style-editor/style-edits.js",
		"style-editor/requests.js",
		"style-editor/undo-history.js",
		"style-editor/design-state.js",
		"style-editor/style-rows.js",
		"style-editor/react-props.js",
		"style-editor/source-rows.js",
		"style-editor/attachments.js",
		"style-editor/panel-tools.js",
		"style-editor/frame-protocol.js",
		"style-editor/frame-owner-edits.js",
		"style-editor/frame-owner.js",
		"style-editor/frame-client.js",
		"style-editor/inspect-panel.js",
		"style-editor.js",
	},
}

//go:embed board.js board/*.js
//go:embed indicator.js indicator/*.js
//go:embed style-editor.js style-editor/*.js
var partFiles embed.FS

// Each module made of parts, joined. The style editor is in on_demand.go.
var (
	indicatorJS = joinParts("indicator")
	boardJS     = joinParts("board")
)

// joinParts returns the module as the page receives it: every part, joined.
func joinParts(module string) string {
	var b strings.Builder
	for _, name := range moduleParts[module] {
		src, err := partFiles.ReadFile(name)
		if err != nil {
			panic("scripts: part is not embedded: " + err.Error())
		}
		b.Write(src)
		b.WriteByte('\n')
	}
	return b.String()
}
