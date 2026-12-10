package proxy

import (
	"bytes"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A server-rendered admin page hands its scripts the REST root and the
// ajax URL in inline script text, often with JSON-escaped slashes
// (wp_localize_script). Through the proxy they must name the proxy, or the
// page calls the upstream directly: no cookies, nothing recorded.
func TestRewriteInlineScripts_LocalizedSettingsPlainAndEscaped(t *testing.T) {
	ps := newTestProxyServer("http://127.0.0.1:3000", ":8080")
	in := `<html><body><script id="api-js-extra">
var wpApiSettings = {"root":"http:\/\/127.0.0.1:3000\/wp-json\/","nonce":"abc123","versionString":"wp\/v2\/"};
var ajaxurl = 'http://127.0.0.1:3000/wp-admin/admin-ajax.php';
</script>
<script type="application/json" id="cfg">{"api":"http://127.0.0.1:3000?x=1","other":"http:\/\/127.0.0.1:30001\/no","host":"127.0.0.1:3000.example.com"}</script>
<script type="application/ld+json">{"url":"http://127.0.0.1:3000/"}</script>
<script src="http://127.0.0.1:3000/app.js?v=http://127.0.0.1:3000"></script>
<p>Docs at http://127.0.0.1:3000/docs</p></body></html>`
	out := string(ps.rewriteURLsInBody([]byte(in)))
	assert.Contains(t, out, `"root":"http:\/\/localhost:8080\/wp-json\/"`, "escaped form keeps its escaping")
	assert.Contains(t, out, `var ajaxurl = 'http://localhost:8080/wp-admin/admin-ajax.php'`)
	assert.Contains(t, out, `"api":"http://localhost:8080?x=1"`)
	assert.Contains(t, out, `"other":"http:\/\/127.0.0.1:30001\/no"`, "a longer port is another origin")
	assert.Contains(t, out, `"host":"127.0.0.1:3000.example.com"`)
	assert.Contains(t, out, `<script type="application/ld+json">{"url":"http://127.0.0.1:3000/"}</script>`, "structured data is left")
	assert.Contains(t, out, `<script src="http://localhost:8080/app.js?v=http://127.0.0.1:3000"></script>`, "an external script's src is the attribute rewrite's; nothing else in its tag")
	assert.Contains(t, out, `<p>Docs at http://127.0.0.1:3000/docs</p>`, "text outside scripts is left")
	assert.Contains(t, out, `"nonce":"abc123"`)
}

func TestCSPPinsInlineScripts(t *testing.T) {
	for _, c := range []struct {
		name   string
		header []string
		body   string
		want   bool
	}{
		{"no policy", nil, `<p>`, false},
		{"self only", []string{"default-src 'self'"}, ``, false},
		{"nonce", []string{"script-src 'nonce-r4nd0m' 'strict-dynamic'"}, ``, false},
		{"unsafe-inline", []string{"script-src 'self' 'unsafe-inline'"}, ``, false},
		{"script hash", []string{"default-src 'self'; script-src 'self' 'sha256-AbC='"}, ``, true},
		{"default-src hash", []string{"default-src 'sha384-xyz='"}, ``, true},
		{"style hash only", []string{"style-src 'sha256-AbC='"}, ``, false},
		{"meta hash", nil, `<head><meta http-equiv="Content-Security-Policy" content="script-src 'sha512-q='"></head>`, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			assert.Equal(t, c.want, cspPinsInlineScripts(c.header, []byte(c.body)))
		})
	}
}

// Under a hash policy the inline script is served byte for byte (rewriting
// would block it), and the proxy says why the page still calls the upstream.
func TestModifyResponse_HashCSPLeavesInlineScriptsAndSaysSo(t *testing.T) {
	ps, err := NewProxyServer(ProxyConfig{ID: "csp", TargetURL: "http://127.0.0.1:3000", ListenPort: 8080, MaxLogSize: 100, Path: t.TempDir()})
	require.NoError(t, err)
	t.Cleanup(func() { ps.pageTracker.Stop(); ps.StopChaos() })
	script := `<script>var root = "http:\/\/127.0.0.1:3000\/wp-json\/";</script>`
	body := `<!DOCTYPE html><html><head></head><body>` + script + `</body></html>`
	req, _ := http.NewRequest(http.MethodGet, "http://localhost:8080/page?__devtool_frame=ab12", nil)
	resp := &http.Response{
		StatusCode: 200, Request: req,
		Header: http.Header{"Content-Type": {"text/html"}, "Content-Security-Policy": {"script-src 'self' 'sha256-AbC='"}},
		Body:   io.NopCloser(strings.NewReader(body)),
	}
	require.NoError(t, ps.modifyResponse(resp))
	got, _ := io.ReadAll(resp.Body)
	assert.True(t, bytes.Contains(got, []byte(script)), "the pinned script is unchanged")
	var found bool
	for _, e := range ps.Logger().Query(LogFilter{}) {
		if e.Type == LogTypeDiagnostic && e.Diagnostic != nil && e.Diagnostic.Event == "inline_script_urls_not_rewritten" {
			found = true
		}
	}
	assert.True(t, found, "the skipped rewrite is reported")

	// Without the hash policy the same document is rewritten.
	req2, _ := http.NewRequest(http.MethodGet, "http://localhost:8080/page?__devtool_frame=ab12", nil)
	resp2 := &http.Response{StatusCode: 200, Request: req2, Header: http.Header{"Content-Type": {"text/html"}}, Body: io.NopCloser(strings.NewReader(body))}
	require.NoError(t, ps.modifyResponse(resp2))
	got2, _ := io.ReadAll(resp2.Body)
	assert.Contains(t, string(got2), `http:\/\/localhost:8080\/wp-json\/`)
}
