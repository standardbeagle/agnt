package daemon

import (
	"context"
	"errors"
	"fmt"
	"io"
	"testing"
	"testing/synctest"
	"time"

	"github.com/chromedp/cdproto/fetch"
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
	log, _, refused, _, _, _ := a.report()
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
	_, fetched, refused, n, _, _ := a.report()
	require.Equal(t, 16, fetched)
	require.Equal(t, 1, refused)
	require.Equal(t, int64(32<<20), n)

	// Once the cap is exceeded even a small new request must not dial.
	f.asset.Body = []byte("x")
	_, err = a.get(t.Context(), "https://other.test/y", network.ResourceTypeImage)
	require.ErrorContains(t, err, "byte limit")
	require.Len(t, f.urls, 16)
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
	log, fetched, refused, _, _, _ := a.report()
	require.Len(t, log, maxAssetLog+5)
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
	log, _, _, n, _, _ := a.report()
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
	log, fetched, refused, n, _, _ := a.report()
	require.Equal(t, []designlib.AssetFetch{{URL: "https://cdn.test/x", Type: "font", Status: 200, Bytes: 4}, {URL: "https://cdn.test/y", Type: "image", Refused: "denied"}}, log)
	require.Equal(t, 1, fetched)
	require.Equal(t, 1, refused)
	require.Equal(t, int64(4), n)
}

// Delay the stale disposition reply until the asynchronous write completes.
type assetGuardSocket struct {
	scriptedGuardSocket
	sentDisposition chan struct{}
	waitSends       int // messages sent before the last event is read (default 3)
}

func (s *assetGuardSocket) WriteJSON(v any) error {
	err := s.scriptedGuardSocket.WriteJSON(v)
	want := s.waitSends
	if want == 0 {
		want = 3
	}
	if len(s.sent) == want {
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
		asset, err := a.getChecked(t.Context(), raw, network.ResourceTypeStylesheet, assetRequest{"s", fetch.RequestID(fmt.Sprint(i))}, fetch.RequestID(fmt.Sprint(i-1)), nil)
		require.NoError(t, err)
		if i == 1 {
			cached, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
			require.NoError(t, err)
			require.Equal(t, asset, cached)
		}
		raw = asset.Location
	}
	_, err := a.getChecked(t.Context(), raw, network.ResourceTypeStylesheet, assetRequest{"s", "7"}, "6", nil)
	require.EqualError(t, err, "redirect chain exceeded 5 hops")
	require.Len(t, f.urls, 6)
	log, _, refused, _, _, _ := a.report()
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
	// Hold the final read until the asset worker has answered, so serve's
	// shutdown cannot cancel the fetch first.
	socket := &assetGuardSocket{sentDisposition: make(chan struct{}), waitSends: 2, scriptedGuardSocket: scriptedGuardSocket{events: []string{
		`{"method":"Fetch.requestPaused","params":{"requestId":"a","resourceType":"Stylesheet","request":{"url":"https://cdn.test/old.css","method":"GET"}}}`,
		`{"id":2,"result":{}}`,
	}}}
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Len(t, socket.sent, 2)
	require.JSONEq(t, `{"id":2,"method":"Fetch.fulfillRequest","params":{"requestId":"a","responseCode":301,"responseHeaders":[{"name":"Location","value":"https://cdn.test/new.css"},{"name":"Access-Control-Allow-Origin","value":"*"}]}}`, socket.sent[1])
}

func TestCrawlAssets_TypeMismatchNotCached(t *testing.T) {
	const raw = "https://cdn.test/x.css"
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "text/css", Body: []byte("a{}")}}
	a := newCrawlAssets(f)
	_, err := a.get(t.Context(), raw, network.ResourceTypeImage)
	require.ErrorContains(t, err, "does not match image")
	asset, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
	require.NoError(t, err)
	require.Equal(t, f.asset, asset)
	require.Equal(t, []string{raw}, f.urls)
	_, _, _, n, _, _ := a.report()
	require.EqualValues(t, 3, n)
}

func TestCrawlAssets_CanceledFetchNotCached(t *testing.T) {
	const raw = "https://cdn.test/x.css"
	for _, cause := range []error{context.Canceled, context.DeadlineExceeded} {
		f := &fakeAssetFetcher{err: fmt.Errorf("fetch: %w", cause)}
		a := newCrawlAssets(f)
		_, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
		require.ErrorIs(t, err, cause)
		f.err = nil
		f.asset = proxy.StaticAsset{Status: 200, MediaType: "text/css"}
		_, err = a.get(t.Context(), raw, network.ResourceTypeStylesheet)
		require.NoError(t, err)
		require.Len(t, f.urls, 2)
	}
}

func TestCrawlAssets_ReportStripsUserinfo(t *testing.T) {
	a := newCrawlAssets(&fakeAssetFetcher{err: errors.New("credentials refused")})
	_, err := a.get(t.Context(), "https://u:p@cdn.test/x.css?secret#frag", network.ResourceTypeStylesheet)
	require.Error(t, err)
	log, _, _, _, _, _ := a.report()
	require.Equal(t, "https://cdn.test/x.css", log[0].URL)
}

func TestCrawlAssets_LogCutCounted(t *testing.T) {
	a := newCrawlAssets(&fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "text/css"}})
	for range maxAssetLog + 7 {
		_, err := a.get(t.Context(), "https://cdn.test/x.css", network.ResourceTypeStylesheet)
		require.NoError(t, err)
	}
	log, _, _, _, _, cut := a.report()
	require.Len(t, log, maxAssetLog)
	require.Equal(t, 7, cut)
}

type blockingAssetFetcher struct {
	started chan struct{}
	release chan struct{}
}

func (f blockingAssetFetcher) Fetch(ctx context.Context, _ string) (proxy.StaticAsset, error) {
	f.started <- struct{}{}
	select {
	case <-f.release:
		return proxy.StaticAsset{Status: 200, MediaType: "text/css"}, nil
	case <-ctx.Done():
		return proxy.StaticAsset{}, ctx.Err()
	}
}

func TestCrawlAssets_ConcurrencyBounded(t *testing.T) {
	for _, tc := range []struct{ origins, limit int }{{1, 4}, {6, 16}} {
		synctest.Test(t, func(t *testing.T) {
			f := blockingAssetFetcher{make(chan struct{}, 30), make(chan struct{})}
			a := newCrawlAssets(f)
			done := make(chan error, 30)
			for i := range 30 {
				go func() {
					raw := fmt.Sprintf("https://cdn%d.test/%d", i%tc.origins, i)
					_, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
					done <- err
				}()
			}
			synctest.Wait()
			started := len(f.started)
			close(f.release)
			require.Equal(t, tc.limit, started)
			for range 30 {
				require.NoError(t, <-done)
			}
		})
	}
}

func TestCrawlAssets_WaiterCancellation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := blockingAssetFetcher{make(chan struct{}, 2), make(chan struct{})}
		a := newCrawlAssets(f)
		const raw = "https://cdn.test/x.css"
		get := func(ctx context.Context) <-chan error {
			done := make(chan error, 1)
			go func() {
				_, err := a.get(ctx, raw, network.ResourceTypeStylesheet)
				done <- err
			}()
			return done
		}
		first := get(t.Context())
		<-f.started
		ctx, cancel := context.WithCancel(t.Context())
		waiter := get(ctx)
		synctest.Wait()
		cancel()
		synctest.Wait()
		close(f.release)
		require.ErrorIs(t, <-waiter, context.Canceled)
		require.NoError(t, <-first)
	})
}

func TestCrawlAssets_IndependentRedirectChains(t *testing.T) {
	const raw = "https://cdn.test/a"
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 302, Location: raw + "#frag"}}
	a := newCrawlAssets(f)
	get := func(session string, id, prev fetch.RequestID) error {
		_, err := a.getChecked(t.Context(), raw, network.ResourceTypeStylesheet, assetRequest{session, id}, prev, nil)
		return err
	}
	var prev fetch.RequestID
	for i := range 6 {
		id := fetch.RequestID(fmt.Sprint(i))
		require.NoError(t, get("deep", id, prev))
		prev = id
	}
	require.NoError(t, get("other", prev, ""))
	require.NoError(t, get("deep", "fresh", ""))
	require.EqualError(t, get("deep", "last", prev), "redirect chain exceeded 5 hops")
	require.NoError(t, get("other", "next", prev))
	require.NoError(t, get("deep", "next", "fresh"))
	require.Len(t, f.urls, 1)
}

func TestCrawlAssets_RedirectIntoAppRefused(t *testing.T) {
	for _, location := range []string{"https://APP.test:443/new.css", "https://backend.test/new.css"} {
		g := guardedCrawl("https://app.test", func(raw string) { t.Errorf("blocked %s", raw) }, func(reason string) { t.Fatal(reason) })
		g.targetOrigin = crawlOrigin("https://backend.test")
		g.assets = newCrawlAssets(&fakeAssetFetcher{asset: proxy.StaticAsset{Status: 302, Location: location}})
		socket := &assetGuardSocket{sentDisposition: make(chan struct{}), waitSends: 2, scriptedGuardSocket: scriptedGuardSocket{events: []string{
			`{"method":"Fetch.requestPaused","params":{"requestId":"a","resourceType":"Stylesheet","request":{"url":"https://cdn.test/old.css?token=secret","method":"GET"}}}`,
			`{"id":2,"result":{}}`,
		}}}
		require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
		require.Len(t, socket.sent, 2)
		require.Contains(t, socket.sent[1], "Fetch.failRequest")
		log, fetched, refused, _, _, _ := g.assets.report()
		require.Zero(t, fetched)
		require.Equal(t, 1, refused)
		require.Equal(t, []designlib.AssetFetch{{URL: "https://cdn.test/old.css", Type: "stylesheet", Refused: "redirect into the app's own origin refused"}}, log)
	}
}

func TestCrawlAssets_RefusalsLoggedPastSuccessCap(t *testing.T) {
	a := newCrawlAssets(&fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "text/css"}})
	const raw = "https://cdn.test/x.css"
	for range maxAssetLog + 1 {
		_, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
		require.NoError(t, err)
	}
	for range maxAssetsPerCrawl + 2 {
		_, err := a.get(t.Context(), raw, network.ResourceTypeFont)
		require.Error(t, err)
	}
	log, fetched, refused, _, _, cut := a.report()
	require.Equal(t, maxAssetLog+1, fetched)
	require.Equal(t, maxAssetsPerCrawl+2, refused)
	require.Len(t, log, maxAssetLog+maxAssetsPerCrawl)
	for _, record := range log[maxAssetLog:] {
		require.Equal(t, "content-type text/css does not match font", record.Refused)
	}
	require.Equal(t, 3, cut)
}

type panicOnceAssetFetcher struct{ release chan struct{} }

func (f *panicOnceAssetFetcher) Fetch(context.Context, string) (proxy.StaticAsset, error) {
	if f.release != nil {
		<-f.release
		f.release = nil
		panic("fetch failed")
	}
	return proxy.StaticAsset{Status: 200, MediaType: "text/css"}, nil
}

func TestCrawlAssets_PanicInFetchReleasesWaiters(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const raw = "https://cdn.test/x.css"
		release := make(chan struct{})
		a := newCrawlAssets(&panicOnceAssetFetcher{release})
		recovered := make(chan any, 1)
		go func() {
			defer func() { recovered <- recover() }()
			a.get(t.Context(), raw, network.ResourceTypeStylesheet)
		}()
		synctest.Wait()
		waiter := make(chan error, 1)
		go func() {
			_, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
			waiter <- err
		}()
		synctest.Wait()
		close(release)
		require.Equal(t, "fetch failed", <-recovered)
		select {
		case err := <-waiter:
			require.ErrorIs(t, err, errAssetFetchPanic)
		case <-time.After(time.Second):
			t.Fatal("waiter stranded after fetch panic")
		}
		_, err := a.get(t.Context(), raw, network.ResourceTypeStylesheet)
		require.NoError(t, err)
	})
}

func TestCrawlAssets_ReserveBeforeDial(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f := blockingAssetFetcher{make(chan struct{}, 2), make(chan struct{})}
		a := newCrawlAssets(f)
		a.downloaded = maxAssetBytesPerCrawl - proxy.MaxStaticAssetBytes
		done := make(chan error, 2)
		for i := range 2 {
			go func() {
				_, err := a.get(t.Context(), fmt.Sprintf("https://cdn.test/%d", i), network.ResourceTypeStylesheet)
				done <- err
			}()
		}
		synctest.Wait()
		close(f.release)
		require.Len(t, f.started, 1)
		require.ErrorIs(t, <-done, errAssetByteLimit)
		require.NoError(t, <-done)
		_, err := a.get(t.Context(), "https://cdn.test/next", network.ResourceTypeStylesheet)
		require.NoError(t, err, "unused reservation should be returned")
	})
}

func TestCrawlAssets_DownloadedBytes(t *testing.T) {
	f := &fakeAssetFetcher{asset: proxy.StaticAsset{Status: 200, MediaType: "text/css", Body: []byte("a{}")}}
	a := newCrawlAssets(f)
	_, err := a.get(t.Context(), "https://cdn.test/x", network.ResourceTypeImage)
	require.Error(t, err)
	_, _, _, accepted, downloaded, _ := a.report()
	require.Zero(t, accepted)
	require.EqualValues(t, 3, downloaded)
	for range 2 {
		_, err = a.get(t.Context(), "https://cdn.test/x", network.ResourceTypeStylesheet)
		require.NoError(t, err)
	}
	f.asset = proxy.StaticAsset{Downloaded: 9}
	f.err = io.ErrUnexpectedEOF
	_, err = a.get(t.Context(), "https://cdn.test/y", network.ResourceTypeStylesheet)
	require.ErrorIs(t, err, io.ErrUnexpectedEOF)
	_, _, _, accepted, downloaded, _ = a.report()
	require.EqualValues(t, 3, accepted)
	require.EqualValues(t, 12, downloaded)
}
