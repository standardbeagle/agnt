// Package scripts provides embedded JavaScript for the DevTool proxy instrumentation.
package scripts

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"sort"
	"strings"
	"sync"
)

// Individual script files embedded at compile time
var (
	//go:embed core.js
	coreJS string

	//go:embed frames.js
	framesJS string

	//go:embed authbreakout.js
	authBreakoutJS string

	//go:embed ui-tokens.js
	uiTokensJS string

	//go:embed shadow-root.js
	shadowRootJS string

	//go:embed ui-kit.js
	uiKitJS string

	//go:embed utils.js
	utilsJS string

	//go:embed page-dom.js
	pageDomJS string

	//go:embed overlay.js
	overlayJS string

	//go:embed inspection.js
	inspectionJS string

	//go:embed tree.js
	treeJS string

	//go:embed visual.js
	visualJS string

	//go:embed layout.js
	layoutJS string

	//go:embed interactive.js
	interactiveJS string

	//go:embed capture.js
	captureJS string

	//go:embed accessibility.js
	accessibilityJS string

	//go:embed audit-utils.js
	auditUtilsJS string

	//go:embed audit-report.js
	auditReportJS string

	//go:embed audit-dom.js
	auditDomJS string

	//go:embed audit-css.js
	auditCssJS string

	//go:embed audit-security-checks.js
	auditSecurityChecksJS string

	//go:embed audit-security-active.js
	auditSecurityActiveJS string

	//go:embed audit-security-panel.js
	auditSecurityPanelJS string

	//go:embed audit-security-signin.js
	auditSecuritySigninJS string

	//go:embed audit-security.js
	auditSecurityJS string

	//go:embed audit-performance.js
	auditPerformanceJS string

	//go:embed audit-quality.js
	auditQualityJS string

	//go:embed audit-api.js
	auditApiJS string

	//go:embed audit-loading.js
	auditLoadingJS string

	//go:embed audit-animations.js
	auditAnimationsJS string

	//go:embed audit-design.js
	auditDesignJS string

	//go:embed interaction.js
	interactionJS string

	//go:embed framework-detector.js
	frameworkDetectorJS string

	//go:embed react-renders.js
	reactRendersJS string

	//go:embed inventory.js
	inventoryJS string

	//go:embed inventory-panel.js
	inventoryPanelJS string

	//go:embed api-tracker.js
	apiTrackerJS string

	//go:embed mutation.js
	mutationJS string

	//go:embed toast.js
	toastJS string

	//go:embed indicator-bridge.js
	indicatorBridgeJS string

	//go:embed walkthrough-proxy.js
	walkthroughProxyJS string

	//go:embed indicator-styles.js
	indicatorStylesJS string

	//go:embed indicator-data.js
	indicatorDataJS string

	//go:embed indicator-tabs.js
	indicatorTabsJS string

	//go:embed indicator-layout.js
	indicatorLayoutJS string

	//go:embed indicator-thread.js
	indicatorThreadJS string

	//go:embed persona-chip.js
	personaChipJS string

	//go:embed outbox-recorder.js
	outboxRecorderJS string

	//go:embed outbox.js
	outboxJS string

	//go:embed mocks.js
	mocksJS string

	//go:embed agent-loop.js
	agentLoopJS string

	//go:embed indicator.js
	indicatorJS string

	//go:embed sketch.js
	sketchJS string

	//go:embed board-place.js
	boardPlaceJS string

	//go:embed style-editor-ext-board-content.js
	boardContentJS string

	//go:embed style-editor-ext-board-tools.js
	boardToolsJS string

	//go:embed style-editor-ext-board-inspect.js
	boardInspectJS string

	//go:embed board-snapshot.js
	boardSnapshotJS string

	//go:embed figma-capture.js
	figmaCaptureJS string

	//go:embed figma-plan.js
	figmaPlanJS string

	//go:embed figma-export.js
	figmaExportJS string

	//go:embed board.js
	boardJS string

	//go:embed board-send-check.js
	boardSendCheckJS string

	//go:embed design.js
	designJS string

	//go:embed walkthrough.js
	walkthroughJS string

	//go:embed variant-engine.js
	variantEngineJS string

	//go:embed walkthrough-viewer.js
	walkthroughViewerJS string

	//go:embed feedback-client.js
	feedbackClientJS string

	//go:embed public-boot.js
	publicBootJS string

	//go:embed demo-indicator.js
	demoIndicatorJS string

	//go:embed palette.js
	paletteJS string

	//go:embed style-editor.js style-editor/*.js
	styleEditorFiles embed.FS

	//go:embed style-editor-loader.js
	styleEditorLoaderJS string

	//go:embed style-editor-ext-clip.js
	styleEditorClipJS string
	//go:embed style-editor-ext-keyframes.js
	styleEditorKeyframesJS string

	//go:embed style-editor-ext-effects.js
	styleEditorEffectsJS string

	//go:embed style-editor-ext-transform3d.js
	styleEditorTransform3DJS string

	//go:embed style-editor-ext-widths.js
	styleEditorWidthsJS string

	//go:embed style-editor-ext-source.js
	styleEditorSourceJS string

	//go:embed source-map.js
	sourceMapJS string
	//go:embed style-editor-ext-grid-areas.js
	styleEditorGridAreasJS string

	//go:embed style-editor-ext-grid-place.js
	styleEditorGridPlaceJS string

	//go:embed style-editor-ext-clipboard.js
	styleEditorClipboardJS string

	//go:embed style-editor-ext-colour.js
	styleEditorColourJS string

	//go:embed style-editor-ext-autorepeat.js
	styleEditorAutorepeatJS string

	//go:embed override-store.js
	overrideStoreJS string

	//go:embed transform.js
	transformJS string

	//go:embed voice.js
	voiceJS string

	//go:embed snapshot-helper.js
	snapshotHelperJS string

	//go:embed diagnostics.js
	diagnosticsJS string

	//go:embed session.js
	sessionJS string

	//go:embed store.js
	storeJS string

	//go:embed content.js
	contentJS string

	//go:embed text-fragility.js
	textFragilityJS string

	//go:embed responsive-risk.js
	responsiveRiskJS string

	//go:embed wireframe.js
	wireframeJS string

	//go:embed design-lib.js
	designLibJS string

	//go:embed design-lib-walk.js
	designLibWalkJS string

	//go:embed design-lib-panel.js
	designLibPanelJS string

	//go:embed responsive.js
	responsiveJS string

	//go:embed responsive-mode.js
	responsiveModeJS string

	//go:embed api.js
	apiJS string

	//go:embed react-component.js
	reactComponentJS string

	//go:embed markup-walk.js
	markupWalkJS string

	//go:embed provenance.js
	provenanceJS string

	//go:embed page-structure.js
	pageStructureJS string

	//go:embed indicator-structure.js
	indicatorStructureJS string

	//go:embed html2canvas-loader.js
	html2canvasLoaderJS string

	//go:embed html2canvas-pro.min.js
	html2canvasProJS string

	//go:embed axe-core.min.js
	axeCoreJS string

	//go:embed impeccable-detect.js
	impeccableDetectJS string
)

// Role identifies which per-frame bundle flavour to build. The proxy knows
// the frame role at injection time: the chrome-shell document is generated by
// BuildShellDocument (chrome), a wrapped content frame's request carries the
// frame marker (content), and everything else — unwrapped fallback, HTML
// fragments, passive embeds, legacy injection — gets the full bundle, which
// is byte-for-byte today's behaviour.
type Role string

const (
	// RoleFull is the complete bundle: every module (passive/legacy default).
	RoleFull Role = ""
	// RoleChrome is the shell bundle: shared + chrome-only modules, without
	// the content-only set.
	RoleChrome Role = "chrome"
	// RoleContent is the content-frame bundle: shared modules (including the
	// indicator-bridge / walkthrough-proxy forwarding stubs) + content-only
	// modules, without the chrome-only set.
	RoleContent Role = "content"
	// RolePublic is the HARD-ALLOWLISTED public bundle for the walkthrough-publish
	// plane (P4). Unlike RoleChrome/RoleContent — which are SUBTRACTIVE filters
	// over the full module set — RolePublic is built from an EXPLICIT ALLOWLIST
	// (rolePublicModules) and contains ONLY those members: the mandatory demo
	// disclosure badge (INV-14), the variant renderer, the read-only walkthrough
	// viewer, the feedback client, and the boot glue
	// that starts the viewer from the share token in the URL. It carries NONE
	// of the dev-control surface (no core WS/exec channel, no __devtool control
	// API, no audits/capture/inspection/design/indicator/authbreakout), ships no
	// html2canvas, and runs under `script-src 'self'` with no eval/inline. The
	// dependency-closure + forbidden-symbol tests in role_public_test.go fail the
	// build if a forbidden module ever enters this bundle.
	RolePublic Role = "public"
)

// combinedScripts caches one built bundle per Role.
var combinedScripts sync.Map // Role -> string

// wrappedModules holds each module with its IIFE stripped, built once and
// shared by every role's bundle (the modules are the same bytes in each).
var wrappedModules = sync.OnceValue(func() map[string]string {
	w := make(map[string]string, len(moduleOrder))
	for _, m := range moduleOrder {
		w[m.name] = wrapModule(moduleScript[m.name])
	}
	return w
})

// Version is the agnt version to inject into scripts.
// Set this before calling GetCombinedScript() for the first time.
var Version = "dev"

// moduleEntry declares a JS module and its hard dependencies.
// Dependencies must appear earlier in moduleOrder.
type moduleEntry struct {
	name string
	deps []string
}

// moduleOrder defines the load order for all embedded modules.
// Each entry names the module and lists modules it requires at load time.
// The buildCombinedScript function iterates this slice instead of a
// hardcoded sequence so that the dependency declarations are authoritative
// and verified at build time by TestModuleDependencyOrder.
var moduleOrder = []moduleEntry{
	// frames.js establishes the per-frame role (chrome|content|passive) + the
	// shell-side frame registry / active-target pointer / URL-bar nav-sync. It
	// MUST load FIRST — before core's WS/error-tracking init and before
	// interaction's listener attach — so those modules can gate their runtime on
	// window.__devtool_frame_role. It has no dependencies (creates its own
	// window.__devtool namespace defensively).
	{"frames", nil},
	// authbreakout reads window.__devtool_frame_role (set by frames) at eval
	// time and, in a popup return, must run before anything else touches the
	// window (it relays the callback URL to the opener and closes). Shared
	// role: shell exposes __devtool_auth, content intercepts navigations,
	// passive frames no-op.
	{"authbreakout", []string{"frames"}},
	{"core", nil},
	// html2canvas-loader publishes window.__devtool_ensureHtml2canvas, the
	// on-demand injector for the html2canvas-pro capture library. Dependency-free
	// (pure DOM) and inert until a capture site calls it, so it is safe anywhere;
	// it ships in every non-public bundle so both the chrome shell and content
	// frames can lazy-load html2canvas into their own window on first capture.
	{"html2canvas-loader", nil},
	// ui-tokens.js publishes window.__devtoolTokens (z-index scale, light/dark
	// color palettes, motion prefs) and the __devtoolOverlayStack Escape
	// coordinator. It MUST load before every UI module (toast, indicator,
	// palette, design, style-editor, sketch, overlay) because those build
	// their style strings from the tokens at module-eval time.
	{"ui-tokens", nil},
	// shadow-root.js MUST be loaded before any module that mounts UI so that
	// window.__devtoolGetMountRoot() is available when indicator/overlay init.
	// It has no dependencies of its own — pure DOM bootstrap.
	{"shadow-root", nil},
	// ui-kit.js publishes window.__devtoolKit (primitives: button, chip,
	// icons, kbd, status row, mode shell, activity stepper; the layout
	// contract; the agent spotlight) and window.__devtool_activity (the agent
	// activity bus, derived from core's proxy frames). It builds its
	// stylesheet from the tokens and adopts it into the shadow root, so it
	// loads after ui-tokens + shadow-root and before every UI consumer.
	// Shared role: the spotlight must draw in the frame that owns the element.
	{"ui-kit", []string{"frames", "core", "ui-tokens", "shadow-root"}},
	// react-renders installs (or wraps) React's DevTools global hook, so it
	// must evaluate before the app's own scripts — the bundle runs in <head>.
	// framework-detector reads the hook's renderers after it.
	{"react-renders", nil},
	{"framework-detector", nil},
	{"api-tracker", nil},
	{"utils", nil},
	// page-dom publishes window.__devtool_page, the single page-access layer
	// every auditor and analyzer reads the host page through (host document
	// via __devtool_context, light DOM, agnt's own injection excluded). It
	// loads right after utils (its selectorFor builds on generateSelector)
	// and before every consumer. Guarded by TestAuditorsReadThePageThroughPageDom.
	{"page-dom", []string{"frames", "utils"}},
	{"overlay", []string{"utils", "shadow-root"}},
	{"inspection", []string{"utils", "page-dom"}},
	{"tree", []string{"utils"}},
	{"visual", []string{"utils"}},
	{"layout", []string{"utils", "inspection", "visual", "page-dom"}},
	// page-structure: the page as its container box hierarchy (positioning,
	// containing blocks, stacking contexts, scroll containers, problems from
	// layout.diagnose + layout.findOverlaps) and one element's ancestor chain.
	// Shared role: the content frame analyses and draws, the shell formats
	// the text the AI gets.
	{"page-structure", []string{"utils", "page-dom", "layout"}},
	{"react-component", nil},
	{"markup-walk", nil},
	{"provenance", []string{"core", "markup-walk"}},
	{"interactive", []string{"utils"}},
	{"capture", []string{"utils"}},
	{"accessibility", []string{"utils", "page-dom"}},
	{"audit-utils", nil},
	{"audit-report", nil},
	{"audit-dom", []string{"utils", "page-dom"}},
	{"audit-css", []string{"utils", "page-dom"}},
	{"audit-security-checks", []string{"page-dom"}},
	{"audit-security-active", nil},
	{"audit-security-panel", nil},
	{"audit-security-signin", nil},
	{"audit-security", []string{"utils", "audit-utils", "page-dom", "audit-security-checks"}},
	{"audit-performance", []string{"utils", "audit-utils", "page-dom"}},
	// audit-api reads the recorded fetch/XHR buffer exposed by api-tracker, so
	// it must load after api-tracker (and utils for the shared conventions).
	{"audit-api", []string{"utils", "api-tracker"}},
	// audit-loading reads the spinner timeline exposed by mutation.js at call
	// time (window.__devtool_spinners), so there is no hard load-order
	// dependency on mutation — utils is required only for the shared
	// finding-id / grade conventions.
	{"audit-loading", []string{"utils"}},
	// audit-animations reads document.getAnimations() (the browser's own
	// registry) at call time — no observer module dependency; audit-utils is
	// required for the shared finding-id / grade / selector conventions.
	{"audit-animations", []string{"utils", "audit-utils", "page-dom"}},
	// audit-design lazy-loads the vendored Impeccable browser detector from
	// /__devtool_impeccable on first call (html2canvas-loader pattern), then
	// adapts window.impeccableDetect() findings to the shared audit shape.
	{"audit-design", []string{"utils", "audit-utils", "page-dom"}},
	{"audit-quality", []string{"utils", "audit-dom", "audit-css", "audit-security", "audit-performance", "page-dom"}},
	{"interaction", []string{"utils", "core"}},
	{"mutation", []string{"utils", "core"}},
	{"toast", []string{"ui-tokens", "ui-kit"}},
	{"voice", []string{"core"}},
	{"sketch", []string{"core", "voice", "page-dom"}},
	// board: wireframe and hi-fi boards (docs/design/2026-12-07-boards-wireframe-and-hifi.md).
	// Opens sketch mode over a board for ink, so it loads after sketch.
	// board-place puts a board on the live page and keeps it there.
	{"board-place", []string{"sketch"}},
	{"board-send-check", []string{"core"}},
	{"board", []string{"core", "sketch", "board-place", "board-send-check"}},
	{"design", []string{"core", "utils", "ui-tokens", "ui-kit", "page-dom"}},
	// walkthrough-proxy installs the non-host forwarding surface
	// (window.__devtool_walkthrough → parent host) in content/passive frames.
	// Shared role set: it ships in every bundle and self-gates on the same
	// isHost predicate as walkthrough.js, so the two never both install.
	{"walkthrough-proxy", []string{"frames"}},
	// walkthrough hosts the live-demo panel in the chrome shell and reaches the
	// active content frame via the shell frame registry. Needs core (transport)
	// + frames (role + registry); loads after design, before indicator/api.
	// Chrome-only: content frames get walkthrough-proxy instead.
	{"walkthrough", []string{"core", "frames", "walkthrough-proxy"}},
	// demo-indicator is the MANDATORY always-on disclosure badge for the public
	// plane (spec §9c / INV-14): every public artifact response says the page is an
	// agnt demo of a proxied site, not the site itself. Dependency-free on purpose
	// — the disclosure must not be contingent on another public member booting, so
	// it self-mounts on the RolePublic version marker alone and loads FIRST among
	// the public members. It cannot use ui-tokens for its z-scale (that module
	// hangs its surface off the dev-control namespace the public bundle is proven
	// free of), so its two constants are inlined. Inert in dev bundles like its
	// siblings, hence deliberately absent from moduleRole.
	{"demo-indicator", nil},
	// variant-engine is the declarative variant overlay renderer for the public
	// walkthrough-publish plane (P3). It is dependency-free (pure DOM + its own
	// isolated IIFE — it keeps a leading space after `function` so wrapModule
	// leaves its IIFE intact rather than merging it into the shared scope) and
	// inert until window.__variantEngine.create() is called, so it is safe to
	// ship in every role bundle. P4 moves it into the hard RolePublic split.
	{"variant-engine", nil},
	// walkthrough-viewer is the READ-ONLY player for the public walkthrough-publish
	// plane (P4). It is a strict subset of walkthrough.js: no authoring UI, no
	// core WS/exec transport, no cross-frame agent control. Dependency-free (pure
	// DOM in its own isolated IIFE) and inert until window.__walkthroughViewer.create()
	// is called, so it is safe to ship in every bundle; the RolePublic allowlist
	// selects it as one of the three public members.
	{"walkthrough-viewer", nil},
	// feedback-client is the third public member (P4) — the visitor feedback
	// widget and its same-origin POST transport. Dependency-free, no dev-control
	// surface, inert until window.__feedbackClient.init() or .mount() is called
	// (public-boot mounts it on a booted share).
	{"feedback-client", nil},
	// public-boot is the fourth public member: the glue that reads the share
	// token from window.location, fetches /s/{token}/walkthrough.json, starts
	// the viewer, and mounts the feedback widget. It must load AFTER
	// variant-engine + walkthrough-viewer (it calls both at DOMContentLoaded);
	// feedback-client is looked up at call time and is optional to the boot, so
	// it is not a hard dependency. It is the ONE public module that runs
	// on its own — double-gated on the RolePublic version marker and the
	// /s/{token} route so it stays inert in every dev bundle.
	{"public-boot", []string{"variant-engine", "walkthrough-viewer"}},
	{"palette", []string{"core", "utils", "page-dom"}},
	// style-editor-loader stands in for the ~21k-line style editor, which is
	// served on demand from StyleEditorAssetPath() the first time Inspect
	// opens (style-editor-loader.js). The editor itself is not in any bundle.
	{"style-editor-loader", []string{"core", "utils", "react-component"}},
	// override-store injects the delta stylesheet; transform renders the
	// geometry handles, listens for design.js's palette-show, snaps drags, and
	// emits design_edit. transform depends on the store + core + utils, and
	// loads after design so the selection signal source is present.
	{"override-store", nil},
	{"transform", []string{"core", "utils", "override-store", "overlay", "design"}},
	// indicator-bridge owns the global Ctrl/Cmd+Y hotkey registration in every
	// frame and installs the minimal forwarding __devtool_indicator surface for
	// content frames. Shared role set. The full indicator (chrome-only) detects
	// the bridge and skips its own hotkey registration, then overwrites the
	// forwarding surface with the real implementation.
	{"indicator-bridge", nil},
	// The floating indicator is split into six modules sharing symbols via
	// the window.__devtool_indicator_internal namespace, in load order:
	// indicator-styles (design tokens/STYLES/ICONS) → indicator-data
	// (reactive store, data refresh, chaos client) → indicator-tabs (VanJS
	// tab components) → indicator-layout (docked drawer / floating window
	// geometry, header drag, resize, shell content-frame inset) →
	// indicator-thread (Message-tab conversation with the agent) → indicator
	// (chrome shell: bug, panel, hotkeys, capture modes). Later modules alias
	// earlier ones at eval time; the chrome shell assigns its runtime-invoked
	// functions back onto the namespace, so they must load in this order.
	{"indicator-styles", []string{"ui-tokens"}},
	{"indicator-data", []string{"core", "utils", "indicator-styles"}},
	{"indicator-tabs", []string{"indicator-data", "indicator-styles"}},
	{"indicator-layout", []string{"core", "frames", "indicator-data"}},
	{"indicator-thread", []string{"indicator-styles", "indicator-data"}},
	// indicator-structure: the panel's Page structure view (outline, tags,
	// problems, Show on page, Send to AI) over the content frame's
	// page-structure module.
	{"indicator-structure", []string{"indicator-styles", "indicator-data", "page-structure"}},
	// persona-chip: dev-oidc persona switcher mounted in the indicator's panel
	// header; self-contained, so it only needs the design tokens.
	{"persona-chip", []string{"ui-tokens", "frames"}},
	// outbox-recorder copies the notifications the page shows to the proxy.
	// outbox is the panel's Outbox tab and message viewer.
	{"outbox-recorder", nil},
	{"outbox", []string{"core", "ui-tokens", "ui-kit", "shadow-root"}},
	// mocks is the panel's Mocks tab.
	{"mocks", []string{"core", "ui-tokens", "ui-kit", "shadow-root"}},
	{"indicator", []string{"core", "utils", "sketch", "design", "style-editor-loader", "toast", "framework-detector", "api-tracker", "shadow-root", "indicator-bridge", "indicator-styles", "indicator-data", "indicator-tabs", "indicator-layout", "indicator-thread", "indicator-structure", "provenance", "persona-chip"}},
	// agent-loop renders the in-page read-out of the incident pipeline (the
	// "caught by agnt · sent to agent" cards, the verified-fixed re-check) and
	// the chaos HUD, from the daemon's agent_loop frames and the proxy's
	// chaos_state pushes. Self-contained IIFE (leading comment keeps wrapModule
	// from merging it into the shared scope); chrome-only like the indicator.
	{"agent-loop", []string{"core", "frames", "ui-tokens", "shadow-root", "ui-kit", "api-tracker"}},
	// inventory measures the page for the UI inventory (Pro) while one records;
	// idle otherwise. inventory-panel is its start/stop card in the shell.
	{"inventory", []string{"core", "frames", "utils", "page-dom", "ui-tokens", "react-component", "toast"}},
	{"inventory-panel", []string{"core", "ui-tokens", "shadow-root", "ui-kit", "indicator"}},
	{"snapshot-helper", []string{"core"}},
	{"diagnostics", []string{"utils", "core", "page-dom"}},
	{"session", []string{"core"}},
	{"store", []string{"core"}},
	{"content", []string{"utils"}},
	{"text-fragility", []string{"utils", "page-dom"}},
	{"responsive-risk", []string{"utils", "page-dom"}},
	{"wireframe", []string{"utils"}},
	// design-lib reads a page for the design library (P1.4). Shared role: the
	// crawl evaluates it in the chrome shell, where page-dom resolves the
	// content frame, and a content frame can run it on itself.
	{"design-lib", []string{"utils", "page-dom", "react-component"}},
	// design-lib-walk reads the pages a person opens while a library is being
	// recorded; idle otherwise. design-lib-panel is the library's card in the shell.
	{"design-lib-walk", []string{"core", "frames", "page-dom", "design-lib"}},
	{"design-lib-panel", []string{"core", "ui-tokens", "shadow-root", "ui-kit", "indicator"}},
	{"responsive", []string{"utils", "page-dom"}},
	// responsive-mode augments the window.__devtool_responsive object created by
	// responsive.js with the interactive panel API, so it must load after it.
	{"responsive-mode", []string{"responsive"}},
	{"api", []string{
		"core", "frames", "utils", "overlay", "inspection", "tree", "visual",
		"layout", "page-structure", "markup-walk", "provenance", "interactive", "capture", "accessibility",
		"audit-quality", "audit-api", "audit-loading", "audit-animations", "audit-design", "audit-report", "interaction", "mutation",
		"voice", "indicator", "sketch", "board", "design", "walkthrough", "palette",
		"diagnostics", "session", "store", "content",
		"wireframe", "responsive", "responsive-mode", "style-editor-loader",
		"text-fragility", "responsive-risk", "snapshot-helper", "toast",
	}},
}

// moduleRole classifies modules for the per-frame bundle split. Modules not
// listed here are SHARED and ship in every bundle. The full (RoleFull) bundle
// always includes every module regardless of this map.
//
// A module may only be RoleContent (excluded from the chrome bundle) if
// nothing shipping in the chrome bundle dereferences its exports at bundle
// eval. api.js is the main hazard: it hard-derefs
// overlay/inspection/tree/visual/layout/interactive/capture/accessibility/
// audit(-quality, which itself eval-derefs -dom/-css/-security/-performance/
// -utils)/voice/sketch/design/style-editor/indicator inside the
// window.__devtool literal, so those all stay shared even though most of
// them only ever do real work in the content frame. The modules below are
// safe: api.js either doesn't touch them, references them as plain values
// (`mutations: mutations`), or guards them (`wireframe ? … : fallback`,
// `window.__devtool_snapshot || {…}`, `diagnostics` only when it carries a
// real method). core.js exports its transport diagnostics on a separate
// global (__devtool_transport_diag), so __devtool_diagnostics is absent — not
// substituted — where diagnostics.js is excluded, and api.js falls back to
// its "not loaded" stubs. session/palette/toast/responsive(-mode)
// stay shared deliberately: session feeds page-session tracking from every
// frame, palette + toast are user surfaces in both frames, and the indicator
// toggles window.__devtool_responsive in its own (shell) window.
//
// A module may only be RoleChrome (excluded from the content bundle) if its
// content-side callers are covered: indicator-bridge replaces the indicator's
// nested-frame hotkey forwarding + addAttachment surface, walkthrough-proxy
// replaces walkthrough's non-host forwarding proxy, and api.js guards its
// indicator block with a not-loaded fallback.
var moduleRole = map[string]Role{
	// Chrome-only: the shell UI itself.
	"indicator-styles":    RoleChrome,
	"indicator-data":      RoleChrome,
	"indicator-tabs":      RoleChrome,
	"indicator-layout":    RoleChrome,
	"indicator-thread":    RoleChrome,
	"indicator-structure": RoleChrome,
	"persona-chip":        RoleChrome,
	"indicator":           RoleChrome,
	"agent-loop":          RoleChrome,
	"walkthrough":         RoleChrome,
	"outbox":              RoleChrome,
	"mocks":               RoleChrome,
	"inventory-panel":     RoleChrome,
	"design-lib-panel":    RoleChrome,

	// Content-only: page-operating/telemetry modules the shell never
	// eval-requires.
	"audit-api":        RoleContent,
	"outbox-recorder":  RoleContent,
	"audit-loading":    RoleContent,
	"audit-animations": RoleContent,
	"audit-design":     RoleContent,
	"interaction":      RoleContent,
	"mutation":         RoleContent,
	"override-store":   RoleContent,
	"transform":        RoleContent,
	"snapshot-helper":  RoleContent,
	"diagnostics":      RoleContent,
	"store":            RoleContent,
	"content":          RoleContent,
	"text-fragility":   RoleContent,
	"responsive-risk":  RoleContent,
	"wireframe":        RoleContent,
	"react-renders":    RoleContent,
	"inventory":        RoleContent,
	"design-lib-walk":  RoleContent,
}

// rolePublicModules is the EXPLICIT ALLOWLIST for the public bundle (P4). Unlike
// moduleRole (a subtractive per-frame classification), this is the complete,
// closed set of modules permitted in RolePublic: the variant renderer, the
// read-only walkthrough viewer, the feedback client, and the boot glue —
// plus the mandatory disclosure badge — nothing else. All but public-boot are
// dependency-free and public-boot depends only on two of them, so the public
// bundle's dependency closure is exactly this set;
// role_public_test.go pins this set (golden manifest), scans the
// assembled bundle for forbidden dev-surface tokens, and walks the closure so a
// forbidden module can never enter without failing the build.
var rolePublicModules = map[string]bool{
	// MANDATORY member (INV-14), not an opt-in one: the disclosure badge's value is
	// entirely in being unconditional, so there is deliberately no config key, op,
	// or query parameter that removes it. Adding it here is what makes it ship on
	// BOTH public artifact paths, since the self-contained shell and the proxied
	// upstream document serve the same RolePublic bundle.
	"demo-indicator":     true,
	"variant-engine":     true,
	"walkthrough-viewer": true,
	"feedback-client":    true,
	"public-boot":        true,
}

// includeInRole reports whether module name ships in the bundle for role.
func includeInRole(name string, role Role) bool {
	switch role {
	case RoleChrome:
		return moduleRole[name] != RoleContent
	case RoleContent:
		return moduleRole[name] != RoleChrome
	case RolePublic:
		// Allowlist, not blocklist: only the sanctioned public members ship.
		return rolePublicModules[name]
	default: // RoleFull
		return true
	}
}

// moduleScript maps module names to their embedded JS variables.
var moduleScript = map[string]string{
	"core":                  coreJS,
	"frames":                framesJS,
	"html2canvas-loader":    html2canvasLoaderJS,
	"authbreakout":          authBreakoutJS,
	"ui-tokens":             uiTokensJS,
	"shadow-root":           shadowRootJS,
	"ui-kit":                uiKitJS,
	"framework-detector":    frameworkDetectorJS,
	"react-renders":         reactRendersJS,
	"api-tracker":           apiTrackerJS,
	"utils":                 utilsJS,
	"page-dom":              pageDomJS,
	"overlay":               overlayJS,
	"inspection":            inspectionJS,
	"tree":                  treeJS,
	"visual":                visualJS,
	"layout":                layoutJS,
	"page-structure":        pageStructureJS,
	"react-component":       reactComponentJS,
	"markup-walk":           markupWalkJS,
	"provenance":            provenanceJS,
	"interactive":           interactiveJS,
	"capture":               captureJS,
	"accessibility":         accessibilityJS,
	"audit-utils":           auditUtilsJS,
	"audit-report":          auditReportJS,
	"audit-dom":             auditDomJS,
	"audit-css":             auditCssJS,
	"audit-security-checks": auditSecurityChecksJS,
	"audit-security-active": auditSecurityActiveJS,
	"audit-security-panel":  auditSecurityPanelJS,
	"audit-security-signin": auditSecuritySigninJS,
	"audit-security":        auditSecurityJS,
	"audit-performance":     auditPerformanceJS,
	"audit-quality":         auditQualityJS,
	"audit-api":             auditApiJS,
	"audit-loading":         auditLoadingJS,
	"audit-animations":      auditAnimationsJS,
	"audit-design":          auditDesignJS,
	"interaction":           interactionJS,
	"mutation":              mutationJS,
	"toast":                 toastJS,
	"voice":                 voiceJS,
	"sketch":                sketchJS,
	"board":                 boardJS,
	"board-send-check":      boardSendCheckJS,
	"board-place":           boardPlaceJS,
	"design":                designJS,
	"walkthrough":           walkthroughJS,
	"demo-indicator":        demoIndicatorJS,
	"variant-engine":        variantEngineJS,
	"walkthrough-viewer":    walkthroughViewerJS,
	"feedback-client":       feedbackClientJS,
	"public-boot":           publicBootJS,
	"palette":               paletteJS,
	"style-editor-loader":   styleEditorLoaderJS,
	"override-store":        overrideStoreJS,
	"transform":             transformJS,
	"indicator-bridge":      indicatorBridgeJS,
	"walkthrough-proxy":     walkthroughProxyJS,
	"indicator-styles":      indicatorStylesJS,
	"indicator-data":        indicatorDataJS,
	"indicator-tabs":        indicatorTabsJS,
	"indicator-layout":      indicatorLayoutJS,
	"indicator-thread":      indicatorThreadJS,
	"indicator-structure":   indicatorStructureJS,
	"persona-chip":          personaChipJS,
	"indicator":             indicatorJS,
	"agent-loop":            agentLoopJS,
	"snapshot-helper":       snapshotHelperJS,
	"diagnostics":           diagnosticsJS,
	"session":               sessionJS,
	"store":                 storeJS,
	"content":               contentJS,
	"text-fragility":        textFragilityJS,
	"responsive-risk":       responsiveRiskJS,
	"wireframe":             wireframeJS,
	"design-lib":            designLibJS,
	"design-lib-walk":       designLibWalkJS,
	"design-lib-panel":      designLibPanelJS,
	"responsive":            responsiveJS,
	"responsive-mode":       responsiveModeJS,
	"api":                   apiJS,
	"outbox-recorder":       outboxRecorderJS,
	"outbox":                outboxJS,
	"mocks":                 mocksJS,
	"inventory":             inventoryJS,
	"inventory-panel":       inventoryPanelJS,
}

// GetCombinedScript returns all JavaScript modules combined into a single script.
// The script is wrapped in appropriate tags and ordered for correct initialization.
// The result is cached after first call. Equivalent to
// GetCombinedScriptForRole(RoleFull).
func GetCombinedScript() string {
	return GetCombinedScriptForRole(RoleFull)
}

// GetCombinedScriptForRole returns the bundle flavour for the given frame
// role (RoleFull, RoleChrome, or RoleContent), built once and cached.
func GetCombinedScriptForRole(role Role) string {
	if s, ok := combinedScripts.Load(role); ok {
		return s.(string)
	}
	built := buildCombinedScript(role)
	s, _ := combinedScripts.LoadOrStore(role, built)
	return s.(string)
}

// buildCombinedScript assembles the modules for role in the dependency order
// defined by moduleOrder, skipping modules excluded from that role's bundle.
func buildCombinedScript(role Role) string {
	wrapped := wrappedModules()
	size := 1024
	for _, m := range moduleOrder {
		if includeInRole(m.name, role) {
			size += len(wrapped[m.name]) + len(m.name) + 16
		}
	}
	var sb strings.Builder
	sb.Grow(size)

	// Main script block
	sb.WriteString("<script>\n")

	// The public bundle (RolePublic) is a hard-allowlisted, dev-control-free
	// artifact: it must ship NEITHER the html2canvas capture library NOR the
	// window.__devtool_* version marker, both of which are dev-surface tokens the
	// forbidden-symbol scan rejects. Every other role keeps today's behaviour.
	isPublic := role == RolePublic

	// html2canvas-pro (~211KB) is NO LONGER prepended to the always-injected
	// bundle. It blocked first paint of every proxied page and parsed in every
	// frame that never captured a screenshot. It is now served on demand from
	// /__devtool_html2canvas and injected only when a capture actually runs, via
	// window.__devtool_ensureHtml2canvas (html2canvas-loader.js, shipped in every
	// non-public bundle). This mirrors how axe-core is already lazy-loaded.

	sb.WriteString("(function() {\n")
	sb.WriteString("  'use strict';\n\n")

	if isPublic {
		// Public-namespaced version marker — deliberately NOT __devtool_* so the
		// public bundle stays provably free of the dev-control namespace.
		sb.WriteString("  // Version injected at build/runtime (public plane)\n")
		sb.WriteString("  window.__agnt_public_version = '")
		sb.WriteString(Version)
		sb.WriteString("';\n\n")
	} else {
		// Inject version as first thing in the script
		sb.WriteString("  // Version injected at build/runtime\n")
		sb.WriteString("  window.__devtool_version = '")
		sb.WriteString(Version)
		sb.WriteString("';\n\n")
		// Where style-editor-loader.js loads the style editor from.
		sb.WriteString("  window.__devtool_style_editor_src = '")
		sb.WriteString(StyleEditorAssetPath())
		sb.WriteString("';\n\n")
		paths := make(map[string]string)
		for _, name := range StyleEditorExtNames() {
			paths[name] = StyleEditorExtAssetPath(name)
		}
		encoded, _ := json.Marshal(paths) // string keys and values only
		sb.WriteString("  window.__devtool_style_editor_ext_src = ")
		sb.Write(encoded)
		sb.WriteString(";\n\n")
	}

	// Load modules in dependency order from moduleOrder
	for _, m := range moduleOrder {
		if !includeInRole(m.name, role) {
			continue
		}
		sb.WriteString("  // ")
		sb.WriteString(m.name)
		sb.WriteString(" module\n")
		sb.WriteString(wrapped[m.name])
		sb.WriteString("\n\n")
	}

	sb.WriteString("})();\n")
	sb.WriteString("</script>\n")

	return sb.String()
}

// wrapModule removes the outer IIFE from a module since we're wrapping everything
// in a single IIFE. It also indents the code for readability.
func wrapModule(js string) string {
	// Remove leading/trailing whitespace
	js = strings.TrimSpace(js)

	// Remove outer IIFE wrapper if present: (function() { ... })();
	if strings.HasPrefix(js, "(function()") {
		// Find the matching closing
		depth := 0
		start := -1
		end := -1

		// Braces are ASCII, so a byte scan finds them without decoding runes.
		for i := 0; i < len(js); i++ {
			c := js[i]
			if c == '{' {
				if start == -1 {
					start = i + 1
				}
				depth++
			} else if c == '}' {
				depth--
				if depth == 0 {
					end = i
					break
				}
			}
		}

		if start != -1 && end != -1 {
			// Extract content between braces
			content := js[start:end]
			// Remove 'use strict' if present (we add it at the top level)
			content = strings.Replace(content, "'use strict';", "", 1)
			content = strings.Replace(content, `"use strict";`, "", 1)
			return strings.TrimSpace(content)
		}
	}

	return js
}

// GetAxeCore returns the bundled axe-core JavaScript library.
func GetAxeCore() string {
	return axeCoreJS
}

// GetImpeccableDetect returns the bundled Impeccable design anti-pattern
// detector (Apache-2.0, https://impeccable.style), served on demand from
// /__devtool_impeccable. Deliberately NOT in the always-injected bundle
// (~366KB); audit-design.js lazy-loads it on the first auditDesign() call.
func GetImpeccableDetect() string {
	return impeccableDetectJS
}

// styleEditorParts lists the files that make the style editor, in the order
// they are joined and built. style-editor/parts.js defines how a file declares
// what it takes and offers; style-editor.js starts them, so it stays last.
// jstest/load-bundle.js reads this list.
var styleEditorParts = []string{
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
}

// styleEditorJS is the style editor as the page receives it: every part joined.
var styleEditorJS = joinStyleEditorParts()

func joinStyleEditorParts() string {
	var b strings.Builder
	for _, name := range styleEditorParts {
		src, err := styleEditorFiles.ReadFile(name)
		if err != nil {
			panic("scripts: style editor part is not embedded: " + err.Error())
		}
		b.Write(src)
		b.WriteByte('\n')
	}
	return b.String()
}

// GetStyleEditor returns the style editor served on demand: its parts, joined
// into one script.
func GetStyleEditor() string {
	return styleEditorJS
}

// StyleEditorAssetPath is the content-addressed path the proxy serves the
// style editor at, under its reserved /__devtool/ subtree. The hash changes
// with the editor's bytes, so the asset can be cached immutably.
func StyleEditorAssetPath() string {
	return styleEditorAssetPath()
}

var styleEditorAssetPath = sync.OnceValue(func() string {
	sum := sha256.Sum256([]byte(styleEditorJS))
	return StyleEditorAssetPrefix + hex.EncodeToString(sum[:8]) + ".js"
})

// StyleEditorAssetPrefix is the reserved path prefix of the style editor asset.
const StyleEditorAssetPrefix = "/__devtool/style-editor."

// GetHtml2Canvas returns the bundled html2canvas-pro library, served on demand
// (not inlined into the always-injected bundle) from /__devtool_html2canvas.
func GetHtml2Canvas() string {
	return html2canvasProJS
}

// GetScriptNames returns the list of embedded script names for debugging.
func GetScriptNames() []string {
	names := make([]string, len(moduleOrder))
	for i, m := range moduleOrder {
		names[i] = m.name + ".js"
	}
	return names
}

// StyleEditorExtAssetPrefix reserves the namespace for on-demand editors.
const StyleEditorExtAssetPrefix = "/__devtool/style-editor-ext."

var styleEditorExtensions = map[string]string{
	"board-content":  boardContentJS,
	"board-inspect":  boardInspectJS,
	"board-tools":    boardToolsJS,
	"board-snapshot": boardSnapshotJS,
	"figma-capture":  figmaCaptureJS,
	"figma-plan":     figmaPlanJS,
	"figma-export":   figmaExportJS,
	"clip":           styleEditorClipJS,
	"effects":        styleEditorEffectsJS,
	"grid-areas":     styleEditorGridAreasJS,
	"clipboard":      styleEditorClipboardJS,
	"colour":         styleEditorColourJS,
	"autorepeat":     styleEditorAutorepeatJS,
	"grid-place":     styleEditorGridPlaceJS,
	"keyframes":      styleEditorKeyframesJS,
	"source":         sourceMapJS + "\n" + styleEditorSourceJS,
	"transform3d":    styleEditorTransform3DJS,
	"widths":         styleEditorWidthsJS,
}

// StyleEditorExtNames returns a fresh sorted list of registered editors.
func StyleEditorExtNames() []string {
	names := make([]string, 0, len(styleEditorExtensions))
	for name := range styleEditorExtensions {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// GetStyleEditorExt returns the script for an on-demand editor.
func GetStyleEditorExt(name string) (string, bool) {
	body, ok := styleEditorExtensions[name]
	return body, ok
}

// StyleEditorExtAssetPath returns the content-addressed URL or "" for an unknown editor.
func StyleEditorExtAssetPath(name string) string {
	body, ok := GetStyleEditorExt(name)
	if !ok {
		return ""
	}
	sum := sha256.Sum256([]byte(body))
	return StyleEditorExtAssetPrefix + name + "." + hex.EncodeToString(sum[:8]) + ".js"
}
