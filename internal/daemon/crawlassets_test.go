package daemon

import (
	"context"
	"errors"
	"fmt"
	"io"
	"testing"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/proxy"
)

type fakeAssetFetcher struct {
	urls  []string
	asset proxy.StaticAsset
	err   error
}

func (f *fakeAssetFetcher) Fetch(_ context.Context, raw string) (proxy.StaticAsset, error) {
	f.urls = append(f.urls, raw)
	return f.asset, f.err
}

func TestCrawlAssets_EligibleOnlyGETStaticHTTPS(t *testing.T) {
	a := newCrawlAssets(nil)
	const raw = "https://cdn.test/file"
	for _, rt := range []network.ResourceType{network.ResourceTypeStylesheet, network.ResourceTypeFont, network.ResourceTypeImage} {
		require.True(t, a.eligible("GET", rt, raw))
		require.False(t, a.eligible("POST", rt, raw))
		require.False(t, a.eligible("HEAD", rt, raw))
		require.False(t, a.eligible("GET", rt, "http://cdn.test/file"))
	}
	for _, rt := range []network.ResourceType{network.ResourceTypeXHR, network.ResourceTypeFetch, network.ResourceTypeDocument, network.ResourceTypeScript} {
		require.False(t, a.eligible("GET", rt, raw))
	}
}

func TestCrawlAssets_FontWithWrongContentTypeRefused(t *testing.T) {
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "text/css"}}
	a := newCrawlAssets(f)
	for range 2 {
		_, err := a.get(t.Context(), "https://cdn.test/x", network.ResourceTypeFont)
		require.EqualError(t, err, "content-type text/css does not match font")
	}
	require.Len(t, f.urls, 1)
	log, _, refused, _ := a.report()
	require.Equal(t, 2, refused)
	require.True(t, log[1].Cached)
}

func TestCrawlAssets_PerCrawlByteCap(t *testing.T) {
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "image/png", Body: make([]byte, 2<<20)}}
	a := newCrawlAssets(f)
	for i := range 16 {
		_, err := a.get(t.Context(), fmt.Sprintf("https://cdn.test/%d", i), network.ResourceTypeImage)
		require.NoError(t, err)
	}
	_, err := a.get(t.Context(), "https://other.test/x", network.ResourceTypeImage)
	require.ErrorContains(t, err, "byte limit")
	_, fetched, refused, n := a.report()
	require.Equal(t, 16, fetched)
	require.Equal(t, 1, refused)
	require.Equal(t, int64(32<<20), n)
}

func TestCrawlAssets_PerOriginCap(t *testing.T) {
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "font/woff2"}}
	a := newCrawlAssets(f)
	for origin := range 4 {
		for i := range 100 {
			_, err := a.get(t.Context(), fmt.Sprintf("https://cdn%d.test/%d", origin, i), network.ResourceTypeFont)
			require.NoError(t, err)
		}
		_, err := a.get(t.Context(), fmt.Sprintf("https://cdn%d.test:443/more", origin), network.ResourceTypeFont)
		require.ErrorContains(t, err, "per origin")
	}
	_, err := a.get(t.Context(), "https://other.test/x", network.ResourceTypeFont)
	require.ErrorContains(t, err, "per crawl")
	require.Len(t, f.urls, 400)
	log, fetched, refused, _ := a.report()
	require.Len(t, log, 200)
	require.Equal(t, 400, fetched)
	require.Equal(t, 5, refused)
}

func TestCrawlAssets_CacheServesRepeatWithoutRefetch(t *testing.T) {
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "text/css", Body: []byte("a{}")}}
	a := newCrawlAssets(f)
	const raw = "https://cdn.test/x?v=1"
	for range 2 {
		asset, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
		require.NoError(t, err)
		require.Equal(t, f.asset, asset)
	}
	_, err := a.get(t.Context(), raw, network.ResourceTypeImage)
	require.ErrorContains(t, err, "does not match image")
	_, err = a.get(t.Context(), "https://cdn.test/x?v=2", network.ResourceTypeStylesheet)
	require.NoError(t, err)
	require.Equal(t, []string{raw, "https://cdn.test/x?v=2"}, f.urls)
	log, _, _, n := a.report()
	require.True(t, log[1].Cached)
	require.Equal(t, int64(6), n)
	require.Equal(t, 2, a.count)
}

func TestCrawlAssets_ReportListsEachFetch(t *testing.T) {
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "application/font-woff", Body: []byte("font")}}
	a := newCrawlAssets(f)
	_, err := a.get(t.Context(), "https://cdn.test/x?token=secret#f", network.ResourceTypeFont)
	require.NoError(t, err)
	f.err = errors.New("denied")
	_, err = a.get(t.Context(), "https://cdn.test/y#frag", network.ResourceTypeImage)
	require.ErrorIs(t, err, f.err)
	log, fetched, refused, n := a.report()
	require.Equal(t, []designlib.AssetFetch{{URL: "https://cdn.test/x", Type: "font", Status: 200, Bytes: 4}, {URL: "https://cdn.test/y", Type: "image", Refused: "denied"}}, log)
	require.Equal(t, 1, fetched)
	require.Equal(t, 1, refused)
	require.Equal(t, int64(4), n)
}

// Delay the stale disposition reply until the asynchronous write completes.
type assetGuardSocket struct {
	scriptedGuardSocket
	sentDisposition chan struct{}
}

func (s *assetGuardSocket) WriteJSON(v any) error {
	err := s.scriptedGuardSocket.WriteJSON(v)
	if len(s.sent) == 3 {
		close(s.sentDisposition)
	}
	return err
}
func (s *assetGuardSocket) ReadJSON(v any) error {
	if len(s.events) == 1 {
		select {
		case <-s.sentDisposition:
		case <-time.After(5 * time.Second):
			return errors.New("missing asset disposition")
		}
	}
	return s.scriptedGuardSocket.ReadJSON(v)
}

func TestCrawlAssets_FetchOnlyPausedURL(t *testing.T) {
	const raw = "https://cdn.test/remote.css?v=1"
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, ContentType: "text/css; charset=utf-8", MediaType: "text/css", AllowOrigin: "*", Body: []byte("a{}")}}
	g := guardedCrawl("https://app.test", func(s string) { t.Errorf("blocked %s", s) }, func(s string) { t.Fatal(s) })
	g.assets = newCrawlAssets(f)
	socket := &assetGuardSocket{sentDisposition: make(chan struct{}), scriptedGuardSocket: scriptedGuardSocket{events: []string{
		`{"method":"Fetch.requestPaused","params":{"requestId":"a","resourceType":"Image","request":{"url":"https://app.test/local","method":"GET"}}}`,
		`{"method":"Fetch.requestPaused","sessionId":"s","params":{"requestId":"b","resourceType":"Stylesheet","request":{"url":"https://cdn.test/remote.css?v=1","method":"GET","headers":{"Referer":"https://other.test/","Cookie":"secret","Authorization":"secret"}}}}`,
		`{"id":3,"error":{"code":-32602,"message":"Invalid InterceptionId."}}`,
	}}}
	require.ErrorIs(t, g.serveSession(t.Context(), socket, "root", make(chan struct{})), io.EOF)
	require.Equal(t, []string{raw}, f.urls)
	require.Contains(t, socket.sent[1], "Fetch.continueRequest")
	require.JSONEq(t, `{"id":3,"sessionId":"s","method":"Fetch.fulfillRequest","params":{"requestId":"b","responseCode":200,"responseHeaders":[{"name":"Content-Type","value":"text/css; charset=utf-8"},{"name":"Access-Control-Allow-Origin","value":"*"}],"body":"YXt9"}}`, socket.sent[2])
}

func TestCrawlAssets_RedirectHopCap(t *testing.T) {
	f := &fakeAssetFetcher{}
	a := newCrawlAssets(f)
	raw := "https://cdn.test/0"
	for i := 1; i <= 6; i++ {
		f.asset = proxy.StaticAsset{Status: 302, Location: fmt.Sprintf("https://cdn.test/%d", i)}
		asset, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
		require.NoError(t, err)
		if i == 1 {
			cached, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
			require.NoError(t, err)
			require.Equal(t, asset, cached)
		}
		raw = asset.Location
	}
	_, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
	require.EqualError(t, err, "redirect chain exceeded 5 hops")
	require.Len(t, f.urls, 6)
	log, _, refused, _ := a.report()
	require.Equal(t, 1, refused)
	require.Equal(t, err.Error(), log[len(log)-1].Refused)
}

func TestCrawlAssets_TargetOverrideAndProxyQuery(t *testing.T) {
	var blocked []string
	g := guardedCrawl("http://app.test:1234", func(raw string) { blocked = append(blocked, raw) }, func(reason string) { t.Fatal(reason) })
	g.targetOrigin = crawlOrigin("https://backend.test")
	f := &fakeAssetFetcher{}
	g.assets = newCrawlAssets(f)
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Fetch.requestPaused","params":{"requestId":"a","resourceType":"Image","request":{"url":"http://app.test:1234/_next/image?url=https%3A%2F%2Fcdn.test%2Fx","method":"GET"}}}`,
		`{"method":"Fetch.requestPaused","params":{"requestId":"b","resourceType":"Font","request":{"url":"https://backend.test/a%2Fb.woff2?v=1","method":"GET"}}}`,
		`{"method":"Fetch.requestPaused","params":{"requestId":"c","resourceType":"Script","request":{"url":"https://backend.test/script.js","method":"GET"}}}`,
	}}
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Empty(t, f.urls)
	require.Equal(t, []string{"https://backend.test/script.js"}, blocked)
	require.Len(t, socket.sent, 4)
	require.JSONEq(t, `{"id":2,"method":"Fetch.continueRequest","params":{"requestId":"a","interceptResponse":false}}`, socket.sent[1])
	require.JSONEq(t, `{"id":3,"method":"Fetch.continueRequest","params":{"requestId":"b","url":"http://app.test:1234/a%2Fb.woff2?v=1","interceptResponse":false}}`, socket.sent[2])
	require.Contains(t, socket.sent[3], "Fetch.failRequest")
}

func TestCrawlAssets_RedirectDisposition(t *testing.T) {
	g := guardedCrawl("http://app.test", func(raw string) { t.Errorf("blocked %s", raw) }, func(reason string) { t.Fatal(reason) })
	g.assets = newCrawlAssets(&fakeAssetFetcher{asset: proxy.StaticAsset{Status: 301, Location: "https://cdn.test/new.css", AllowOrigin: "*"}})
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Fetch.requestPaused","params":{"requestId":"a","resourceType":"Stylesheet","request":{"url":"https://cdn.test/old.css","method":"GET"}}}`,
	}}
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Len(t, socket.sent, 2)
	require.JSONEq(t, `{"id":2,"method":"Fetch.fulfillRequest","params":{"requestId":"a","responseCode":301,"responseHeaders":[{"name":"Location","value":"https://cdn.test/new.css"},{"name":"Access-Control-Allow-Origin","value":"*"}]}}`, socket.sent[1])
}
