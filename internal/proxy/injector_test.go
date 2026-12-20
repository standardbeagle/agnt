package proxy

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/proxy/scripts"
)

// A caller/config-supplied proxy id carrying HTML that would break out of the
// inline <script> must be neutralised, not echoed verbatim. proxyID reaches the
// same %q-style interpolation as frameID but cannot be alphabet-constrained, so
// it is JS/HTML-encoded via jsStringLiteral.
func TestInjectProxyID_ScriptBreakoutNeutralised(t *testing.T) {
	const evil = `</script><script>alert(1)</script>`
	// Include an existing <script> so InjectProxyMeta (which splices after the
	// last </script>) actually injects rather than returning the body unchanged.
	body := []byte("<html><head><script>var a=1;</script></head><body></body></html>")

	cases := map[string][]byte{
		"InjectInstrumentationAndMeta": InjectInstrumentationAndMeta(body, evil),
		"InjectProxyMeta":              InjectProxyMeta(body, evil),
		"InjectContentRuntime":         InjectContentRuntime(body, evil, "f00d", ""),
		"BuildShellDocument":           BuildShellDocument(evil, "chrome-f00d", "/", ""),
	}
	for name, out := range cases {
		s := string(out)
		// The evil payload's own <script> tags must never survive un-encoded
		// (that is the break-out). Legit injected tags produce real </script>,
		// so we look for the attacker's opening sequence specifically.
		if strings.Contains(s, "<script>alert(1)") {
			t.Errorf("%s: proxy id broke out of the inline script: %q", name, s)
		}
		// json.Marshal encodes "<" as the six bytes <, so the payload's
		// tags survive only in inert escaped form (match the unambiguous
		// "u003cscript" tail to sidestep backslash-escaping confusion).
		if !strings.Contains(s, "u003cscript") {
			t.Errorf("%s: expected escaped proxy id, got: %q", name, s)
		}
	}
}

func TestShouldInject(t *testing.T) {
	tests := []struct {
		contentType string
		expected    bool
	}{
		{"text/html", true},
		{"text/html; charset=utf-8", true},
		{"TEXT/HTML", true},
		{"application/json", false},
		{"text/plain", false},
		{"application/javascript", false},
		{"image/png", false},
	}

	for _, tt := range tests {
		t.Run(tt.contentType, func(t *testing.T) {
			result := ShouldInject(tt.contentType)
			if result != tt.expected {
				t.Errorf("ShouldInject(%q) = %v, expected %v", tt.contentType, result, tt.expected)
			}
		})
	}
}

func TestInjectInstrumentation_BeforeHeadClose(t *testing.T) {
	html := []byte(`<!DOCTYPE html>
<html>
<head>
<title>Test</title>
</head>
<body>
<h1>Hello World</h1>
</body>
</html>`)

	result := InjectInstrumentation(html, 8080)

	// Should inject before </head>
	if !bytes.Contains(result, []byte("<script")) {
		t.Error("Script not injected")
	}

	// Script should appear before </head>
	scriptIdx := bytes.Index(result, []byte("<script"))
	headCloseIdx := bytes.Index(result, []byte("</head>"))

	if scriptIdx == -1 {
		t.Error("Script tag not found")
	}
	if headCloseIdx == -1 {
		t.Error("</head> tag not found")
	}
	if scriptIdx >= headCloseIdx {
		t.Error("Script should be injected before </head>")
	}
}

func TestInjectInstrumentation_AfterHeadOpen(t *testing.T) {
	html := []byte(`<!DOCTYPE html>
<html>
<head><title>Test</title>
<body>
<h1>Hello World</h1>
</body>
</html>`)

	result := InjectInstrumentation(html, 8080)

	// Should inject after <head>
	if !bytes.Contains(result, []byte("<script")) {
		t.Error("Script not injected")
	}

	// Script should appear after <head>
	headOpenIdx := bytes.Index(result, []byte("<head>"))
	scriptIdx := bytes.Index(result, []byte("<script"))

	if headOpenIdx == -1 {
		t.Error("<head> tag not found")
	}
	if scriptIdx == -1 {
		t.Error("Script tag not found")
	}
	if scriptIdx < headOpenIdx+6 {
		t.Error("Script should be injected after <head>")
	}
}

func TestInjectInstrumentation_AfterBody(t *testing.T) {
	html := []byte(`<!DOCTYPE html>
<html>
<body>
<h1>Hello World</h1>
</body>
</html>`)

	result := InjectInstrumentation(html, 8080)

	// Should inject after <body>
	if !bytes.Contains(result, []byte("<script")) {
		t.Error("Script not injected")
	}

	// Script should appear after <body>
	bodyOpenIdx := bytes.Index(result, []byte("<body>"))
	scriptIdx := bytes.Index(result, []byte("<script"))

	if bodyOpenIdx == -1 {
		t.Error("<body> tag not found")
	}
	if scriptIdx == -1 {
		t.Error("Script tag not found")
	}
	if scriptIdx < bodyOpenIdx+6 {
		t.Error("Script should be injected after <body>")
	}
}

func TestInjectInstrumentation_BodyWithAttributes(t *testing.T) {
	html := []byte(`<!DOCTYPE html>
<html>
<body class="page" id="main">
<h1>Hello World</h1>
</body>
</html>`)

	result := InjectInstrumentation(html, 8080)

	// Should inject after <body ...>
	if !bytes.Contains(result, []byte("<script")) {
		t.Error("Script not injected")
	}

	// Should still contain original body tag
	if !bytes.Contains(result, []byte(`<body class="page" id="main">`)) {
		t.Error("Original body tag modified")
	}
}

func TestInjectInstrumentation_MinimalHTML(t *testing.T) {
	html := []byte(`<html><body>Hello</body></html>`)

	result := InjectInstrumentation(html, 8080)

	// Should inject somewhere
	if !bytes.Contains(result, []byte("<script")) {
		t.Error("Script not injected")
	}
}

func TestInjectInstrumentation_NoHTML(t *testing.T) {
	html := []byte(`Hello World`)

	result := InjectInstrumentation(html, 8080)

	// Should prepend script as last resort
	if !bytes.Contains(result, []byte("<script")) {
		t.Error("Script not injected")
	}

	// Script should be at the beginning (checking for html2canvas script tag)
	scriptIdx := bytes.Index(result, []byte("<script"))
	if scriptIdx == -1 {
		t.Error("Script tag not found")
	}
	if scriptIdx > 10 { // Allow for some whitespace/newlines
		t.Error("Script should be prepended when no HTML tags found")
	}

	// Original content should still be there
	if !bytes.Contains(result, []byte("Hello World")) {
		t.Error("Original content missing")
	}
}

// The head, html and body tags are optional. A script ahead of the doctype
// would switch such a page to quirks mode and change its layout.
func TestInjectInstrumentation_KeepsDoctypeFirst(t *testing.T) {
	for _, page := range []string{
		"<!doctype html><title>x</title><p>hi",
		"<!-- build 7 -->\n<!DOCTYPE html>\n<style>p{}</style><p>hi",
	} {
		got := strings.ToLower(string(InjectInstrumentation([]byte(page), 1234)))
		doctype, script := strings.Index(got, "<!doctype html>"), strings.Index(got, "<script")
		if script != doctype+len("<!doctype html>") {
			t.Errorf("script at %d, doctype at %d in %q", script, doctype, got)
		}
	}
}

func TestInjectInstrumentation_EmitsExternalAssetTag(t *testing.T) {
	html := []byte(`<!DOCTYPE html>
<html>
<head></head>
<body></body>
</html>`)

	result := InjectInstrumentation(html, 8080)
	resultStr := string(result)

	// The bundle is no longer inlined; the injected body carries a small
	// external <script src> tag pointing at the content-addressed asset path.
	if !strings.Contains(resultStr, `<script src="`+instrumentationAssetPath()+`">`) {
		t.Errorf("expected external instrumentation asset tag, got: %s", resultStr)
	}
	// The ~1.3MB bundle must NOT be inlined into the response body.
	if len(result) > len(html)+512 {
		t.Errorf("injected body unexpectedly large (%d bytes) — bundle should be external, not inlined", len(result))
	}
}

func TestInstrumentationBundle_ContainsFeatures(t *testing.T) {
	// The instrumentation features now live in the externally-served bundle.
	bundle := string(instrumentationScriptBytes())
	expectedFeatures := []string{
		"WebSocket",
		"error",
		"performance",
		"window.addEventListener",
		"unhandledrejection",
		"window.location.host", // relative URL with current host (port-independent)
		"__devtool_metrics",
	}
	for _, feature := range expectedFeatures {
		if !strings.Contains(bundle, feature) {
			t.Errorf("instrumentation bundle missing feature: %s", feature)
		}
	}
}

func TestInjectInstrumentation_PreservesOriginalContent(t *testing.T) {
	html := []byte(`<!DOCTYPE html>
<html>
<head>
<title>Test Page</title>
<meta charset="utf-8">
</head>
<body>
<h1>Hello World</h1>
<p>This is a test.</p>
</body>
</html>`)

	result := InjectInstrumentation(html, 8080)

	// Original content should still be present
	expectedContent := []string{
		"<!DOCTYPE html>",
		"<title>Test Page</title>",
		"<meta charset=\"utf-8\">",
		"<h1>Hello World</h1>",
		"<p>This is a test.</p>",
	}

	resultStr := string(result)
	for _, content := range expectedContent {
		if !strings.Contains(resultStr, content) {
			t.Errorf("Original content missing: %s", content)
		}
	}
}

func TestInjectInstrumentation_PortIndependent(t *testing.T) {
	html := []byte(`<!DOCTYPE html><html><head></head></html>`)

	// The injected tag references a same-origin relative asset path, so it is
	// identical regardless of the (now-obsolete) port argument; the bundle
	// itself uses window.location.host for the metrics WebSocket.
	want := InjectInstrumentation(html, 8080)
	for _, port := range []int{3000, 9000} {
		if got := InjectInstrumentation(html, port); !bytes.Equal(got, want) {
			t.Errorf("injection should be port-independent; port %d differed", port)
		}
	}
	if !strings.Contains(string(want), `<script src="`+instrumentationAssetPath()+`">`) {
		t.Error("expected external instrumentation asset tag")
	}
}

func TestInjectProxyMeta(t *testing.T) {
	// Simulate body after InjectInstrumentation (contains a </script> tag)
	body := []byte(`<html><head><script>window.__devtool_version='1.0';</script></head><body></body></html>`)
	result := InjectProxyMeta(body, "my-app")
	resultStr := string(result)

	if !strings.Contains(resultStr, `window.__devtool_proxy_id="my-app"`) {
		t.Errorf("Expected proxy ID script, got: %s", resultStr)
	}

	// Verify it's inserted after the last </script>
	idx := strings.LastIndex(resultStr, `window.__devtool_proxy_id`)
	scriptEnd := strings.LastIndex(resultStr[:idx], "</script>")
	if scriptEnd == -1 {
		t.Error("Proxy meta should appear after a </script> tag")
	}
}

func TestInjectInstrumentationAndMeta(t *testing.T) {
	html := []byte(`<html><head><title>t</title></head><body><p>hi</p></body></html>`)
	result := InjectInstrumentationAndMeta(html, "my-app")
	s := string(result)

	// proxy-id is set inline (varies per proxy, cannot be a shared asset).
	if !strings.Contains(s, `window.__devtool_proxy_id="my-app"`) {
		t.Errorf("missing proxy id: %s", s)
	}
	// bundle is loaded via the external content-addressed asset tag.
	assetTag := `<script src="` + instrumentationAssetPath() + `">`
	if !strings.Contains(s, assetTag) {
		t.Errorf("missing external instrumentation asset tag: %s", s)
	}
	// proxy-id must be set BEFORE the bundle loads (document order).
	if idIdx, tagIdx := strings.Index(s, "window.__devtool_proxy_id"), strings.Index(s, assetTag); idIdx == -1 || idIdx > tagIdx {
		t.Error("proxy id must be set before the instrumentation bundle tag")
	}
	// body must not be bloated by an inlined bundle.
	if len(result) > len(html)+512 {
		t.Errorf("injected body too large (%d) — bundle should be external", len(result))
	}
	// original content preserved
	if !strings.Contains(s, "<title>t</title>") || !strings.Contains(s, "<p>hi</p>") {
		t.Error("original content not preserved")
	}
}

func TestInjectProxyMeta_SpecialChars(t *testing.T) {
	body := []byte(`<head><script>x=1;</script></head>`)
	result := InjectProxyMeta(body, `foo"bar`)
	resultStr := string(result)

	// fmt %q escapes quotes, so the ID should be safely quoted
	if !strings.Contains(resultStr, `window.__devtool_proxy_id="foo\"bar"`) {
		t.Errorf("Expected escaped proxy ID, got: %s", resultStr)
	}
}

// TestInstrumentationAsset_NoHTMLWrapper guards the external-asset refactor:
// the bundle is served via <script src> as application/javascript, so it must
// not carry the legacy inline <script>…</script> HTML wrapper, which is a
// parse error in an external JS file and aborts the whole bundle.
func TestInstrumentationAsset_NoHTMLWrapper(t *testing.T) {
	b := instrumentationScriptBytes()
	if bytes.Contains(b, []byte("<script>")) || bytes.Contains(b, []byte("</script>")) {
		t.Fatal("served instrumentation asset still contains <script> HTML wrapper")
	}
	if len(b) == 0 {
		t.Fatal("instrumentation asset is empty")
	}
}

func TestHandleInstrumentationAsset(t *testing.T) {
	// Serves the bundle immutably for the content-addressed path.
	req := httptest.NewRequest(http.MethodGet, instrumentationAssetPath(), nil)
	rec := httptest.NewRecorder()
	handleInstrumentationAsset(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/javascript") {
		t.Errorf("content-type = %q, want application/javascript", ct)
	}
	if cc := rec.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Errorf("cache-control = %q, want immutable", cc)
	}
	if !bytes.Equal(rec.Body.Bytes(), instrumentationScriptBytes()) {
		t.Error("served body does not match the instrumentation bundle")
	}
	// An explicit Content-Length delimits the response so it is not sent
	// chunked. Chunked framing of this large blocking <head> asset has stalled
	// in some browsers, head-of-line-blocking every request behind it on the
	// same HTTP/1.1 connection.
	wantLen := strconv.Itoa(len(instrumentationScriptBytes()))
	if cl := rec.Header().Get("Content-Length"); cl != wantLen {
		t.Errorf("content-length = %q, want %q", cl, wantLen)
	}

	// HEAD returns the headers (incl. Content-Length) but no body.
	reqHead := httptest.NewRequest(http.MethodHead, instrumentationAssetPath(), nil)
	recHead := httptest.NewRecorder()
	handleInstrumentationAsset(recHead, reqHead)
	if recHead.Code != http.StatusOK {
		t.Fatalf("HEAD status = %d, want 200", recHead.Code)
	}
	if recHead.Body.Len() != 0 {
		t.Errorf("HEAD body len = %d, want 0", recHead.Body.Len())
	}
	if cl := recHead.Header().Get("Content-Length"); cl != wantLen {
		t.Errorf("HEAD content-length = %q, want %q", cl, wantLen)
	}

	// Unrelated path under the subtree 404s rather than leaking the bundle.
	req2 := httptest.NewRequest(http.MethodGet, "/__devtool/other.txt", nil)
	rec2 := httptest.NewRecorder()
	handleInstrumentationAsset(rec2, req2)
	if rec2.Code != http.StatusNotFound {
		t.Errorf("non-asset path status = %d, want 404", rec2.Code)
	}
}

// TestPublicInstrumentationAssetPath verifies the public bundle is served through
// the same content-addressed mechanism under its OWN hash — distinct from the dev
// (full/chrome/content) paths — and that the bytes served at the public path are
// free of every dev-control-surface token. A public page injecting
// PublicInstrumentationAssetPath() therefore never references or loads the dev
// bundle.
func TestPublicInstrumentationAssetPath(t *testing.T) {
	pubPath := PublicInstrumentationAssetPath()
	devPaths := map[string]string{
		"full":    instrumentationAssetPathForRole(scripts.RoleFull),
		"chrome":  instrumentationAssetPathForRole(scripts.RoleChrome),
		"content": instrumentationAssetPathForRole(scripts.RoleContent),
	}
	for name, p := range devPaths {
		if pubPath == p {
			t.Errorf("public asset path %q collides with %s dev path — the public plane must be a distinct bundle", pubPath, name)
		}
	}

	req := httptest.NewRequest(http.MethodGet, pubPath, nil)
	rec := httptest.NewRecorder()
	handleInstrumentationAsset(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("public asset status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	for _, tok := range []string{"__devtool", "new WebSocket", "eval(", "new Function", "html2canvas"} {
		if strings.Contains(body, tok) {
			t.Errorf("served public bundle contains forbidden dev-surface token %q", tok)
		}
	}
}

func TestInjectProxyMeta_NoScript(t *testing.T) {
	body := []byte(`<html><body>hello</body></html>`)
	result := InjectProxyMeta(body, "test")
	if string(result) != string(body) {
		t.Error("Should return body unchanged when no </script> marker exists")
	}
}

// The shell document must carry the inline auth-popup relay synchronously in
// its first <head> script — before the async instrumentation bundle tag — so
// an OAuth popup returning from the IdP relays its callback to the opener at
// parse time instead of waiting on the whole bundle to fetch and execute
// (the load-sensitive latency behind the popup round-trip e2e flake). The
// relay must be present regardless of auth config: the popup return check
// keys off window.opener/window.name/sessionStorage, not the config.
func TestBuildShellDocument_InlineAuthPopupRelay(t *testing.T) {
	for name, authCfgJS := range map[string]string{"noConfig": "", "withConfig": "window.__devtool_auth_config={};"} {
		t.Run(name, func(t *testing.T) {
			s := string(BuildShellDocument("pid", "chrome-f00d", "/", authCfgJS))

			for _, marker := range []string{
				"__devtool_auth_relayed",                 // double-relay guard flag shared with authbreakout.js
				"__devtool_auth_popup",                   // sessionStorage marker key (mirror of POPUP_KEY)
				"window.opener.__devtool_auth.complete(", // the relay call itself
				"window.name!=='__devtool_auth'",         // window.name half of the marker (mirror of POPUP_NAME)
			} {
				if !strings.Contains(s, marker) {
					t.Errorf("shell document missing inline relay marker %q", marker)
				}
			}

			// Parse-time ordering: the inline relay must precede the async bundle tag.
			relayAt := strings.Index(s, "__devtool_auth_relayed")
			bundleAt := strings.Index(s, "<script src=")
			if bundleAt == -1 {
				t.Fatal("shell document missing bundle script tag")
			}
			if relayAt == -1 || relayAt > bundleAt {
				t.Errorf("inline relay (at %d) must precede the bundle tag (at %d)", relayAt, bundleAt)
			}

			// The bundle's copy must key off the same guard flag so it never relays twice.
			if !strings.Contains(scripts.GetCombinedScriptForRole(scripts.RoleChrome), "__devtool_auth_relayed") {
				t.Error("authbreakout.js missing __devtool_auth_relayed double-relay guard")
			}
		})
	}
}

// TestBuildShellDocument_ContentSrcNoBreakout asserts finding 1: contentSrc
// derives from the requested URI (attacker-influenced) and must be HTML-escaped
// into the iframe src attribute. %q (Go-string quoting) leaves a literal double
// quote as \" which an HTML parser reads as a closing quote — permitting a
// `"><script>` break-out. html.EscapeString neutralises it.
func TestBuildShellDocument_ContentSrcNoBreakout(t *testing.T) {
	// A request target that closes the src attribute and injects markup.
	hostile := `/p?x="><script>alert(document.domain)</script>`
	out := string(BuildShellDocument("proxy-1", shellFrameID(frameIDForPath("/p")), hostile, ""))

	if strings.Contains(out, `"><script>alert`) {
		t.Fatalf("contentSrc broke out of the iframe src attribute:\n%s", out)
	}
	// The dangerous chars must be entity-escaped.
	if !strings.Contains(out, "&#34;&gt;&lt;script&gt;") {
		t.Fatalf("contentSrc was not HTML-escaped:\n%s", out)
	}
	// The iframe attribute must remain well-formed and reference the content id.
	if !strings.Contains(out, `<iframe id="`+contentFrameID+`" src="/p?x=`) {
		t.Fatalf("iframe tag malformed after escaping:\n%s", out)
	}
}

// TestIsFullHTMLDocument_StructuralPosition asserts finding 2: a document
// marker only counts when it leads the body (after BOM/whitespace and one
// optional comment), so an htmx/turbo fragment that merely mentions <html>/
// <head> in content is NOT wrapped, while a real document IS.
func TestIsFullHTMLDocument_StructuralPosition(t *testing.T) {
	cases := []struct {
		name string
		body string
		want bool
	}{
		{"fragment mentions <html> in text", `<div>use the <html> tag like <html></div>`, false},
		{"fragment mentions <head> in attribute", `<div data-tpl="<head>">x</div>`, false},
		{"fragment escaped mention", `<p>see &lt;html&gt; and &lt;head&gt;</p>`, false},
		{"plain fragment", `<span>hello</span>`, false},
		{"real doctype", `<!DOCTYPE html><html><head></head><body>hi</body></html>`, true},
		{"real doctype lowercase", `<!doctype html><html></html>`, true},
		{"leading whitespace then doctype", "\n\n   <!DOCTYPE html><html></html>", true},
		{"BOM then doctype", "\ufeff<!DOCTYPE html><html></html>", true},
		{"html element first", `<html lang="en"><head></head></html>`, true},
		{"head element first", `<head><title>x</title></head>`, true},
		{"leading comment then doctype", `<!-- saved from url --><!DOCTYPE html><html></html>`, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := isFullHTMLDocument([]byte(tc.body)); got != tc.want {
				t.Fatalf("isFullHTMLDocument(%q) = %v, want %v", tc.body, got, tc.want)
			}
		})
	}
}

// TestNeutralizeScriptClose_NoBreakout asserts finding 5: a config value that
// contains "</script>" cannot terminate the inline <script> the injectors emit.
// Defense in depth over the (already json-escaped) auth config producer.
func TestNeutralizeScriptClose_NoBreakout(t *testing.T) {
	hostileCfg := `window.__devtool_auth_config="</script><script>alert(1)//";`

	for _, tc := range []struct {
		name string
		out  string
	}{
		{"shell", string(BuildShellDocument("p", shellFrameID(frameIDForPath("/")), "/", hostileCfg))},
		{"content", string(InjectContentRuntime([]byte("<head></head>"), "p", frameIDForPath("/"), hostileCfg))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if strings.Contains(tc.out, `</script><script>alert(1)`) {
				t.Fatalf("auth config broke out of the inline <script>:\n%s", tc.out)
			}
			// The break-out token is defused to <\/script (identical in a JS string).
			if !strings.Contains(tc.out, `<\/script>`) {
				t.Fatalf("</script in config was not neutralized:\n%s", tc.out)
			}
		})
	}

	// Sanity: a config with no </script token passes through unchanged.
	if got := neutralizeScriptClose(`window.x=1;`); got != `window.x=1;` {
		t.Fatalf("benign config altered: %q", got)
	}
}

// A phone lays a page without a viewport meta tag out at ~980px. The shell's
// content iframe fills the shell, so without the tag the proxied page never
// gets its own mobile layout on a phone.
func TestBuildShellDocument_DeviceWidthViewport(t *testing.T) {
	s := string(BuildShellDocument("pid", "chrome-f00d", "/", ""))
	head := s[:strings.Index(s, "</head>")]
	if !strings.Contains(head, `<meta name="viewport" content="width=device-width, initial-scale=1">`) {
		t.Fatalf("shell <head> has no device-width viewport meta: %s", head)
	}
}

func TestInstrumentationAssetEditorExtension(t *testing.T) {
	const name = "board-tools"
	body, ok := scripts.GetStyleEditorExt(name)
	path := scripts.StyleEditorExtAssetPath(name)
	if !ok || path == "" {
		t.Fatalf("missing style editor extension %q", name)
	}
	for _, tc := range []struct {
		path, cache string
		status      int
	}{
		{path, "immutable", 200},
		{scripts.StyleEditorExtAssetPrefix + name + ".0000000000000000.js", "no-store", 200},
		{scripts.StyleEditorExtAssetPrefix + "missing.0000000000000000.js", "", 404},
	} {
		w := httptest.NewRecorder()
		handleInstrumentationAsset(w, httptest.NewRequest("GET", tc.path, nil))
		if w.Code != tc.status || !strings.Contains(w.Header().Get("Cache-Control"), tc.cache) || (tc.status == 200 && w.Body.String() != body) {
			t.Errorf("%s: %d %v", tc.path, w.Code, w.Header())
		}
	}
}
