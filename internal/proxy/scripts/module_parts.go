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
	"sketch": {
		"sketch/ink-colors.js",
		"sketch/drawing-state.js",
		"sketch/tool-set.js",
		"sketch/text-font.js",
		"sketch/rough-lines.js",
		"sketch/sketch-elements.js",
		"sketch/dock.js",
		"sketch/hints.js",
		"sketch/snapping.js",
		"sketch/reading-tags.js",
		"sketch/text-editing.js",
		"sketch/voice-notes.js",
		"sketch/history.js",
		"sketch/gestures.js",
		"sketch/keyboard.js",
		"sketch/page-room.js",
		"sketch/painting.js",
		"sketch/page-targets.js",
		"sketch/description.js",
		"sketch/picture.js",
		"sketch/compare.js",
		"sketch/session.js",
		"sketch.js",
	},
	"design": {
		"design/design-state.js",
		"design/variants.js",
		"design/selection.js",
		"design/element-context.js",
		"design/panel-styles.js",
		"design/panel.js",
		"design/alternatives-view.js",
		"design/frame-preview.js",
		"design/panel-place.js",
		"design/compare.js",
		"design/saved-alternatives.js",
		"design/swap.js",
		"design/requests.js",
		"design/page-scheme.js",
		"design/instant-variants.js",
		"design/chat.js",
		"design/ship.js",
		"design/session.js",
		"design.js",
	},
	"responsive-mode": {
		"responsive-mode/stage.js",
		"responsive-mode/settings.js",
		"responsive-mode/widgets.js",
		"responsive-mode/geometry.js",
		"responsive-mode/content-frame.js",
		"responsive-mode/findings.js",
		"responsive-mode/requests.js",
		"responsive-mode/bars.js",
		"responsive-mode/resize.js",
		"responsive-mode/ruler.js",
		"responsive-mode/spill-view.js",
		"responsive-mode/headline.js",
		"responsive-mode/compare.js",
		"responsive-mode/overlays.js",
		"responsive-mode/cause-cards.js",
		"responsive-mode/sweep.js",
		"responsive-mode/session.js",
		"responsive-mode.js",
	},
	"agent-loop": {
		"agent-loop/shared.js",
		"agent-loop/settings.js",
		"agent-loop/loop-state.js",
		"agent-loop/styles.js",
		"agent-loop/widgets.js",
		"agent-loop/incident.js",
		"agent-loop/incident-card.js",
		"agent-loop/card-stack.js",
		"agent-loop/incident-events.js",
		"agent-loop/verify.js",
		"agent-loop/chaos.js",
		"agent-loop/hud-place.js",
		"agent-loop/hud.js",
		"agent-loop.js",
	},
	"palette": {
		"palette/shared.js",
		"palette/palette-state.js",
		"palette/element-kind.js",
		"palette/palette-place.js",
		"palette/edits.js",
		"palette/palette-controls.js",
		"palette/palette-card.js",
		"palette/undo.js",
		"palette/selection-events.js",
		"palette.js",
	},
	"ui-kit": {
		"ui-kit/shared.js",
		"ui-kit/icons.js",
		"ui-kit/kit-styles.js",
		"ui-kit/controls.js",
		"ui-kit/activity.js",
		"ui-kit/spotlight.js",
		"ui-kit/activity-frames.js",
		"ui-kit/stepper.js",
		"ui-kit/layout.js",
		"ui-kit/roving.js",
		"ui-kit/mode-shell.js",
		"ui-kit.js",
	},
	"diagnostics": {
		"diagnostics/marks.js",
		"diagnostics/structure-views.js",
		"diagnostics/text-views.js",
		"diagnostics/use-views.js",
		"diagnostics/system-views.js",
		"diagnostics/diagnose.js",
		"diagnostics/dom-diff.js",
		"diagnostics.js",
	},
	"design-lib": {
		"design-lib/shared.js",
		"design-lib/limits.js",
		"design-lib/css-values.js",
		"design-lib/page-fonts.js",
		"design-lib/element-facts.js",
		"design-lib/component-kind.js",
		"design-lib/variables.js",
		"design-lib/spacing.js",
		"design-lib/copies.js",
		"design-lib/selectors.js",
		"design-lib/rule-states.js",
		"design-lib/reading.js",
		"design-lib/settling.js",
		"design-lib.js",
	},
	"responsive": {
		"responsive/frames.js",
		"responsive/layout-findings.js",
		"responsive/iframe-page.js",
		"responsive/audit-run.js",
		"responsive/report.js",
		"responsive/highlight.js",
		"responsive/constraints.js",
		"responsive/cause-clusters.js",
		"responsive/breakpoints.js",
		"responsive.js",
	},
	"accessibility": {
		"accessibility/scoring.js",
		"accessibility/names.js",
		"accessibility/checks.js",
		"accessibility/basic-audit.js",
		"accessibility/axe-audit.js",
		"accessibility/fast-audit.js",
		"accessibility/comprehensive-audit.js",
		"accessibility.js",
	},
	"transform": {
		"transform/shared.js",
		"transform/handle-state.js",
		"transform/snap.js",
		"transform/handles.js",
		"transform/drag.js",
		"transform/edit-request.js",
		"transform/revert.js",
		"transform.js",
	},
	"page-structure": {
		"page-structure/shared.js",
		"page-structure/kinds.js",
		"page-structure/box-facts.js",
		"page-structure/analysis.js",
		"page-structure/text.js",
		"page-structure/drawing.js",
		"page-structure.js",
	},
	"outbox": {
		"outbox/shared.js",
		"outbox/caught-messages.js",
		"outbox/widgets.js",
		"outbox/outbox-tab.js",
		"outbox/marking.js",
		"outbox/message-viewer.js",
		"outbox/outbox-styles.js",
		"outbox.js",
	},
	"audit-quality": {
		"audit-quality/page-quality.js",
		"audit-quality/all-audits.js",
		"audit-quality.js",
	},
	"audit-css": {
		"audit-css/modern-css.js",
		"audit-css.js",
	},
	"audit-security": {
		"audit-security/external-scripts.js",
		"audit-security.js",
	},
	"mutation": {
		"mutation/shared.js",
		"mutation/settings.js",
		"mutation/highlight.js",
		"mutation/dom-changes.js",
		"mutation/rate.js",
		"mutation/spinners.js",
		"mutation.js",
	},
	"interaction": {
		"interaction/shared.js",
		"interaction/settings.js",
		"interaction/stamps.js",
		"interaction/targets.js",
		"interaction/recording.js",
		"interaction/listeners.js",
		"interaction/sending.js",
		"interaction.js",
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
//go:embed sketch.js sketch/*.js
//go:embed design.js design/*.js
//go:embed responsive-mode.js responsive-mode/*.js
//go:embed agent-loop.js agent-loop/*.js
//go:embed palette.js palette/*.js
//go:embed ui-kit.js ui-kit/*.js
//go:embed diagnostics.js diagnostics/*.js
//go:embed design-lib.js design-lib/*.js
//go:embed responsive.js responsive/*.js
//go:embed accessibility.js accessibility/*.js
//go:embed transform.js transform/*.js
//go:embed page-structure.js page-structure/*.js
//go:embed outbox.js outbox/*.js
//go:embed audit-quality.js audit-quality/*.js
//go:embed audit-css.js audit-css/*.js
//go:embed audit-security.js audit-security/*.js
//go:embed mutation.js mutation/*.js
//go:embed interaction.js interaction/*.js
//go:embed style-editor.js style-editor/*.js
var partFiles embed.FS

// Each module made of parts, joined. The style editor is in on_demand.go.
var (
	interactionJS    = joinParts("interaction")
	mutationJS       = joinParts("mutation")
	auditSecurityJS  = joinParts("audit-security")
	auditCssJS       = joinParts("audit-css")
	auditQualityJS   = joinParts("audit-quality")
	outboxJS         = joinParts("outbox")
	pageStructureJS  = joinParts("page-structure")
	transformJS      = joinParts("transform")
	accessibilityJS  = joinParts("accessibility")
	responsiveJS     = joinParts("responsive")
	designLibJS      = joinParts("design-lib")
	diagnosticsJS    = joinParts("diagnostics")
	uiKitJS          = joinParts("ui-kit")
	paletteJS        = joinParts("palette")
	agentLoopJS      = joinParts("agent-loop")
	responsiveModeJS = joinParts("responsive-mode")
	designJS         = joinParts("design")
	sketchJS         = joinParts("sketch")
	indicatorJS      = joinParts("indicator")
	boardJS          = joinParts("board")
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
