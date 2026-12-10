package proxy

import (
	"bytes"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// JSON responses and the upstream's origin.
//
// An app's API often hands the page absolute URLs built from the server's
// own address: a REST index's links, a "next" page URL, an upload's location,
// a settings payload with the API root (`"root":"http:\/\/127.0.0.1:8080\/api\/"`).
// Left pointing at the upstream, the page viewed through the proxy follows
// them to the upstream directly: another origin, so no cookies, a CORS
// failure, and nothing recorded or logged. The proxy rewrites them with the
// mapping inline scripts get (rewrite_scripts.go): the target's absolute
// origin, plain or with JSON-escaped slashes, at a URL boundary, becomes the
// proxy's; https stays https. Other origins and a bare host without a scheme
// are left alone.
//
// Scope: a response whose media type is application/json or ends in "+json"
// (application/problem+json, application/vnd.api+json, …), with a body of at
// most maxJSONRewriteBytes after decoding. A larger body passes through
// unchanged. A compressed body is decoded, rewritten and sent decoded, as an
// HTML document is; Content-Length is set to what is sent. An uncompressed
// body with no occurrence is sent as it came, headers and validators kept.

// maxJSONRewriteBytes bounds the JSON body the proxy buffers to rewrite.
const maxJSONRewriteBytes = 2 << 20 // 2 MiB

// isJSONMediaType reports whether contentType is JSON: application/json or a
// structured "+json" type. Exact media-type parsing (canonicalMediaType).
func isJSONMediaType(contentType string) bool {
	mt := canonicalMediaType(contentType)
	return mt == "application/json" || (strings.HasSuffix(mt, "+json") && !strings.HasSuffix(mt, "/ld+json"))
}

// rewriteJSONOrigins maps the target's absolute origin in a JSON body onto
// the proxy's, for the client behind req (proxyOriginFor). It returns body
// itself when nothing names the target.
func (ps *ProxyServer) rewriteJSONOrigins(req *http.Request, body []byte) []byte {
	if ps.TargetURL == nil || ps.TargetURL.Host == "" || !bytes.Contains(body, []byte(ps.TargetURL.Host)) {
		return body
	}
	proxyScheme, proxyHost := ps.proxyOriginFor(req)
	return rewriteOriginsInText(body, rewriteOrigin{
		targetHTTP:  "http://" + ps.TargetURL.Host,
		targetHTTPS: "https://" + ps.TargetURL.Host,
		httpProxy:   proxyScheme + "://" + proxyHost,
		httpsProxy:  "https://" + proxyHost,
	})
}

// finishJSONRewrite installs a JSON response's body once modifyResponse has
// read it whole (decoded when compressed was set). An unchanged body that was
// not compressed keeps its headers; any other is sent decoded, with its
// Content-Length, and without validators that described the upstream's bytes.
func (ps *ProxyServer) finishJSONRewrite(resp *http.Response, body []byte, compressed bool, hold func(io.ReadCloser) io.ReadCloser) {
	out := ps.rewriteJSONOrigins(resp.Request, body)
	changed := len(out) != len(body) || !bytes.Equal(out, body)
	resp.Body = hold(io.NopCloser(bytes.NewReader(out)))
	if !changed && !compressed {
		return
	}
	resp.ContentLength = int64(len(out))
	resp.Header.Set("Content-Length", strconv.Itoa(len(out)))
	resp.Header.Del("Content-Encoding")
	resp.Header.Del("Transfer-Encoding")
	resp.Header.Del("ETag")
	resp.Header.Del("Last-Modified")
	resp.Header.Del("Content-MD5")
}
