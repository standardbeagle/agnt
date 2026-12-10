package proxy

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func newJSONTestProxy(t *testing.T) *ProxyServer {
	t.Helper()
	ps, err := NewProxyServer(ProxyConfig{ID: "json", TargetURL: "http://127.0.0.1:3000", ListenPort: 8080, MaxLogSize: 100, Path: t.TempDir()})
	require.NoError(t, err)
	t.Cleanup(func() { ps.pageTracker.Stop(); ps.StopChaos() })
	return ps
}

func jsonResponse(t *testing.T, contentType string, body []byte, gz bool) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, "http://localhost:8080/api/items", nil)
	h := http.Header{"Content-Type": {contentType}, "Etag": {`"v1"`}}
	if gz {
		var buf bytes.Buffer
		w := gzip.NewWriter(&buf)
		_, _ = w.Write(body)
		require.NoError(t, w.Close())
		body = buf.Bytes()
		h.Set("Content-Encoding", "gzip")
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	return &http.Response{StatusCode: 200, Request: req, Header: h, ContentLength: int64(len(body)), Body: io.NopCloser(bytes.NewReader(body))}
}

func readResp(t *testing.T, resp *http.Response) string {
	t.Helper()
	got, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	return string(got)
}

// An API that hands the page absolute URLs built from the server's address
// must name the proxy through it, plain and with escaped slashes, or the page
// follows them around the proxy and nothing is recorded. Other origins, a
// longer port and a bare host are left.
func TestModifyResponse_JSONUpstreamOriginRewritten(t *testing.T) {
	ps := newJSONTestProxy(t)
	in := `{"next":"http://127.0.0.1:3000/api/items?page=2","root":"http:\/\/127.0.0.1:3000\/api\/",` +
		`"other":"http://127.0.0.1:30001/x","cdn":"https://cdn.example.test/a.png","host":"127.0.0.1:3000"}`
	for _, gz := range []bool{false, true} {
		t.Run("gzip="+strconv.FormatBool(gz), func(t *testing.T) {
			resp := jsonResponse(t, "application/json; charset=utf-8", []byte(in), gz)
			require.NoError(t, ps.modifyResponse(resp))
			out := readResp(t, resp)
			assert.Contains(t, out, `"next":"http://localhost:8080/api/items?page=2"`)
			assert.Contains(t, out, `"root":"http:\/\/localhost:8080\/api\/"`, "escaped form keeps its escaping")
			assert.Contains(t, out, `"other":"http://127.0.0.1:30001/x"`, "a longer port is another origin")
			assert.Contains(t, out, `"cdn":"https://cdn.example.test/a.png"`)
			assert.Contains(t, out, `"host":"127.0.0.1:3000"`, "a bare host is not a URL")
			assert.Equal(t, strconv.Itoa(len(out)), resp.Header.Get("Content-Length"))
			assert.Equal(t, int64(len(out)), resp.ContentLength)
			assert.Empty(t, resp.Header.Get("Content-Encoding"), "sent decoded")
			assert.Empty(t, resp.Header.Get("Etag"), "the upstream's validator no longer describes the body")
		})
	}
}

func TestModifyResponse_JSONStructuredSuffixAndNotLDJSON(t *testing.T) {
	ps := newJSONTestProxy(t)
	in := `{"href":"http://127.0.0.1:3000/x"}`
	resp := jsonResponse(t, "application/vnd.api+json", []byte(in), false)
	require.NoError(t, ps.modifyResponse(resp))
	assert.Equal(t, `{"href":"http://localhost:8080/x"}`, readResp(t, resp))

	resp = jsonResponse(t, "application/ld+json", []byte(in), false)
	require.NoError(t, ps.modifyResponse(resp))
	assert.Equal(t, in, readResp(t, resp), "structured data about a page is not a URL the page calls")

	resp = jsonResponse(t, "text/plain", []byte(in), false)
	require.NoError(t, ps.modifyResponse(resp))
	assert.Equal(t, in, readResp(t, resp))
}

// A JSON body that names no upstream URL is served as it came, headers
// included.
func TestModifyResponse_JSONWithoutUpstreamUnchanged(t *testing.T) {
	ps := newJSONTestProxy(t)
	in := `{"id":1,"name":"a"}`
	resp := jsonResponse(t, "application/json", []byte(in), false)
	require.NoError(t, ps.modifyResponse(resp))
	assert.Equal(t, in, readResp(t, resp))
	assert.Equal(t, `"v1"`, resp.Header.Get("Etag"))
	assert.Equal(t, strconv.Itoa(len(in)), resp.Header.Get("Content-Length"))
}

// The rewrite buffers at most maxJSONRewriteBytes; a larger body passes
// through with its upstream URLs, whole.
func TestModifyResponse_JSONOverCapPassesThrough(t *testing.T) {
	ps := newJSONTestProxy(t)
	in := `{"u":"http://127.0.0.1:3000/x","pad":"` + strings.Repeat("a", maxJSONRewriteBytes) + `"}`
	for _, gz := range []bool{false, true} {
		t.Run("gzip="+strconv.FormatBool(gz), func(t *testing.T) {
			resp := jsonResponse(t, "application/json", []byte(in), gz)
			if gz {
				// A compressed body's decoded size is unknown until read.
				resp.ContentLength = -1
				resp.Header.Del("Content-Length")
			}
			require.NoError(t, ps.modifyResponse(resp))
			out := readResp(t, resp)
			if gz && resp.Header.Get("Content-Encoding") == "gzip" {
				zr, err := gzip.NewReader(strings.NewReader(out))
				require.NoError(t, err)
				b, _ := io.ReadAll(zr)
				out = string(b)
			}
			assert.Equal(t, in, out)
		})
	}
}
