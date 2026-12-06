package overlay

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Real Vite 6.4.6 output, captured from `vite` (dev server) and `vite build
// --watch` with a syntax error in src/price.ts. Before the Vite structured
// parser these were filed as `unparsed` process alerts (two per failure, one
// of them a bare header), never as build failures.
var viteDevFailure = []string{
	"  VITE v6.4.6  ready in 62 ms",
	"  ➜  Local:   http://localhost:8977/",
	"  ➜  Network: use --host to expose",
	"12:19:45 AM [vite] (client) page reload src/price.ts",
	"12:19:46 AM [vite] Internal server error: Transform failed with 1 error:",
	`/home/beagle/work/scratch/vite-probe/src/price.ts:2:34: ERROR: Expected ")" but found ";"`,
	"  Plugin: vite:esbuild",
	"  File: /home/beagle/work/scratch/vite-probe/src/price.ts:2:34",
	"  ",
	`  Expected ")" but found ";"`,
	"  1  |  export function price(n: number): string {",
	`  2  |    return "$" + (n * 4.5).toFixed(2;`,
	"     |                                    ^",
	"      at failureErrorWithLog (/home/beagle/work/scratch/vite-probe/node_modules/esbuild/lib/main.js:1467:15)",
	"      at Socket.readFromStdout (/home/beagle/work/scratch/vite-probe/node_modules/esbuild/lib/main.js:581:7)",
}

var viteWatchFailure = []string{
	"build started...",
	"✓ 0 modules transformed.",
	"[commonjs] Transform failed with 1 error:",
	`/home/beagle/work/scratch/vite-probe/src/price.ts:2:34: ERROR: Expected ")" but found ";"`,
	"file: /home/beagle/work/scratch/vite-probe/src/price.ts:2:34",
	`Expected ")" but found ";"`,
	"1  |  export function price(n: number): string {",
	`2  |    return "$" + (n * 4.5).toFixed(2;`,
}

func TestVite_TransformFailureFoldsToOneBuildError(t *testing.T) {
	for name, lines := range map[string][]string{"dev": viteDevFailure, "watch": viteWatchFailure} {
		t.Run(name, func(t *testing.T) {
			var got []*AlertMatch
			for _, m := range collectBatches(t, lines, "web") {
				if m.Pattern.Category != "rebuild" { // "page reload" is a rebuild signal
					got = append(got, m)
				}
			}
			require.Len(t, got, 1, "one failure, one alert (the header folds into it): %+v", got)
			m := got[0]
			assert.Equal(t, "vite", m.Pattern.Category, "category vite makes it a build failure")
			assert.Equal(t, AlertSeverityError, m.Pattern.Severity)
			assert.Equal(t, `[vite] Expected ")" but found ";" (/home/beagle/work/scratch/vite-probe/src/price.ts:2:34)`, m.Line)
		})
	}
}

func TestVite_OtherFailureShapes(t *testing.T) {
	cases := []struct {
		name  string
		lines []string
		want  string
	}{
		{"babel", []string{"10:01:02 AM [vite] Internal server error: /src/App.jsx: Unexpected token (5:10)"},
			"[vite] Unexpected token (/src/App.jsx:5:10)"},
		{"resolve", []string{`10:01:02 AM [vite] Pre-transform error: Failed to resolve import "./x" from "src/main.ts". Does the file exist?`},
			`[vite] Failed to resolve import "./x" from "src/main.ts". Does the file exist? (src/main.ts)`},
		{"plugin", []string{"[plugin:vite:css] [postcss] /src/app.css:3:1: Unknown word"},
			"[vite] [postcss] /src/app.css:3:1: Unknown word (/src/app.css:3:1)"},
		{"esbuild", []string{`✘ [ERROR] Expected ")" but found ";"`}, `[vite] Expected ")" but found ";"`},
		{"error during build", []string{"error during build:", `RollupError: Could not resolve "./x" from "src/main.ts"`},
			`[vite] RollupError: Could not resolve "./x" from "src/main.ts" (src/main.ts)`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := collectBatches(t, c.lines, "web")
			require.Len(t, got, 1, "%+v", got)
			assert.Equal(t, "vite", got[0].Pattern.Category)
			assert.Equal(t, c.want, got[0].Line)
		})
	}
}

// Successful rebuild and reload chatter is never a build failure.
func TestVite_SuccessLinesAreNotFailures(t *testing.T) {
	got := collectBatches(t, []string{
		"build started...",
		"✓ 1 modules transformed.",
		"dist/assets/index-C7_SABxy.js  0.81 kB │ gzip: 0.46 kB",
		"built in 9ms.",
		"12:19:47 AM [vite] (client) page reload src/price.ts",
		"12:19:47 AM [vite] (client) hmr update /src/components/ErrorBoundary.tsx",
	}, "web")
	for _, m := range got {
		assert.NotEqual(t, "vite", m.Pattern.Category, "success output filed as a build failure: %q", m.Line)
		assert.Equal(t, "rebuild", m.Pattern.Category, "only rebuild signals expected, got %q", m.Line)
	}
}
