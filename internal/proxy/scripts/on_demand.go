package scripts

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"sync"
)

// This file holds the scripts that no bundle carries: the proxy serves each at
// its own path when a page first needs it.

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

// styleEditorJS is the style editor as the page receives it: every part joined.
var styleEditorJS = joinParts("style-editor")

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
