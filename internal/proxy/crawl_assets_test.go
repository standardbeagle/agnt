package proxy

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/netip"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"
)

func staticAssetFixture(t *testing.T, handler http.HandlerFunc) (StaticAssetFetcherConfig, *[]string) {
	t.Helper()
	_, f, dials := testUpstream(t, handler)
	return StaticAssetFetcherConfig{Resolve: f.resolve, Dial: f.dial, TLSConfig: f.tlsConfig}, dials
}

func TestStaticAssetFetch_RefusesPrivateAddress(t *testing.T) {
	cfg, dials := staticAssetFixture(t, http.NotFound)
	_, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://10.0.0.5/x.css")
	require.ErrorContains(t, err, "denied address 10.0.0.5")
	require.Empty(t, *dials)
}

func TestStaticAssetFetch_RefusesRedirectToPrivate(t *testing.T) {
	cfg, dials := staticAssetFixture(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://127.0.0.1/x.css", http.StatusFound)
	})
	f := NewStaticAssetFetcher(cfg)
	redirect, err := f.Fetch(t.Context(), "https://example.com/x.css")
	require.NoError(t, err)
	_, err = f.Fetch(t.Context(), redirect.Location)
	require.ErrorContains(t, err, "denied address 127.0.0.1")
	require.Equal(t, []string{publicAddr.String() + ":443"}, *dials)
}

func TestStaticAssetFetch_RefusesNameResolvingToLoopback(t *testing.T) {
	cfg, dials := staticAssetFixture(t, http.NotFound)
	cfg.Resolve = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	}
	_, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://example.com/x.css")
	require.ErrorContains(t, err, "denied address 127.0.0.1")
	require.Empty(t, *dials)
}

func TestStaticAssetFetch_SendsNoCredentials(t *testing.T) {
	cfg, dials := staticAssetFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.UserAgent() != "agnt-publish" || r.Header.Get("Accept") != subresourceAcceptHeader {
			t.Errorf("unexpected request headers %v", r.Header)
		}
		for key := range r.Header {
			switch key {
			case "User-Agent", "Accept", "Accept-Encoding":
			case "Connection":
				// DisableKeepAlives adds this transport header.
				if r.Header.Get(key) != "close" {
					t.Errorf("unexpected Connection %q", r.Header.Get(key))
				}
			default:
				t.Errorf("unexpected header %q", key)
			}
		}
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "https://user:password@example.com/x.css", http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "text/css")
		w.Write([]byte("body{}"))
	})
	f := NewStaticAssetFetcher(cfg)
	_, err := f.Fetch(t.Context(), "https://example.com/x.css")
	require.NoError(t, err)
	_, err = f.Fetch(t.Context(), "https://user:password@example.com/x.css")
	require.ErrorContains(t, err, "credentials")
	_, err = f.Fetch(t.Context(), "https://example.com/redirect")
	require.ErrorContains(t, err, "credentials")
	require.Len(t, *dials, 2)
}

func TestStaticAssetFetch_PassesAllowOriginOnly(t *testing.T) {
	cfg, _ := staticAssetFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		w.Header().Set("Access-Control-Allow-Origin", "https://app.test")
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Set-Cookie", "session=secret")
		w.Write([]byte("body{}"))
	})
	const raw = "https://example.com/x.css"
	asset, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), raw)
	require.NoError(t, err)
	require.Equal(t, StaticAsset{Downloaded: 6, Body: []byte("body{}"), MediaType: "text/css", AllowOrigin: "https://app.test", Status: 200, ContentType: "text/css; charset=utf-8"}, asset)
}

func TestStaticAssetFetch_RedirectIsReturnedNotFollowed(t *testing.T) {
	var calls atomic.Int32
	cfg, _ := staticAssetFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/x.css" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		http.Redirect(w, r, "/other.css", http.StatusFound)
	})
	asset, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://example.com/x.css")
	require.NoError(t, err)
	require.Equal(t, StaticAsset{Status: 302, Location: "https://example.com/other.css"}, asset)
	require.EqualValues(t, 1, calls.Load())
}

func TestStaticAssetFetch_ContentTypeVerbatimAndBodyUntouched(t *testing.T) {
	const ct = "text/css; charset=utf-8"
	body := []byte("/* café */\r\n.btn{background:url(../icon.png)}\n")
	cfg, _ := staticAssetFixture(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", ct)
		w.Write(body)
	})
	asset, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://example.com/x.css")
	require.NoError(t, err)
	require.Equal(t, 200, asset.Status)
	require.Equal(t, ct, asset.ContentType)
	require.Equal(t, "text/css", asset.MediaType)
	require.Equal(t, sha256.Sum256(body), sha256.Sum256(asset.Body))
}

func TestStaticAssetFetch_RefusesCredentialedURL(t *testing.T) {
	cfg, dials := staticAssetFixture(t, http.NotFound)
	_, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://u:p@example.com/x.css")
	require.ErrorContains(t, err, "credentials")
	require.Empty(t, *dials)
}

func TestStaticAssetFetch_RefusesRedirectToHTTPOrCredentials(t *testing.T) {
	for _, location := range []string{"http://example.com/x.css", "https://u:p@example.com/x.css"} {
		cfg, dials := staticAssetFixture(t, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, location, http.StatusFound)
		})
		asset, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://example.com/start")
		require.EqualError(t, err, "redirect target must be https without credentials")
		require.Empty(t, asset.Location)
		require.Len(t, *dials, 1)
	}
}

func TestStaticAssetFetch_RefusesEncodedBody(t *testing.T) {
	cfg, _ := staticAssetFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		w.Header().Set("Content-Encoding", "gzip")
		w.Write([]byte("body{}"))
	})
	_, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://example.com/x.css")
	require.ErrorContains(t, err, "Content-Encoding")
}

func TestStaticAssetFetch_RefusesOversizeBody(t *testing.T) {
	cfg, _ := staticAssetFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css")
		w.Write(make([]byte, (2<<20)+1))
	})
	_, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://example.com/x.css")
	require.ErrorContains(t, err, "exceeds")
}

func TestStaticAssetFetch_RefusesNon443Port(t *testing.T) {
	const other = "https://example.com:8443/x.css"
	const reason = "static assets are fetched from port 443 only"
	cfg, dials := staticAssetFixture(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other, http.StatusFound)
	})
	f := NewStaticAssetFetcher(cfg)
	_, err := f.Fetch(t.Context(), other)
	require.EqualError(t, err, reason)
	require.Empty(t, *dials)
	asset, err := f.Fetch(t.Context(), "https://example.com:443/start")
	require.EqualError(t, err, reason)
	require.Empty(t, asset.Location)
	require.Equal(t, []string{publicAddr.String() + ":443"}, *dials)
}

func TestCrawlAssetReadLimit(t *testing.T) {
	for _, n := range []int{MaxStaticAssetBytes, MaxStaticAssetBytes + 1} {
		cfg, _ := staticAssetFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/css")
			w.Header().Set("Content-Length", fmt.Sprint(n))
			w.Write(make([]byte, n))
		})
		asset, err := NewStaticAssetFetcher(cfg).Fetch(t.Context(), "https://example.com/style.css")
		require.EqualValues(t, MaxStaticAssetBytes, asset.Downloaded)
		if n > MaxStaticAssetBytes {
			require.ErrorContains(t, err, "exceeds")
		} else {
			require.NoError(t, err)
		}
	}
}
