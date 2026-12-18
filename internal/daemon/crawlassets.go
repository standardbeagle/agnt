package daemon

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"sync"

	"github.com/chromedp/cdproto/network"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/proxy"
)

type assetFetcher interface {
	Fetch(ctx context.Context, rawURL string) (proxy.StaticAsset, error)
}

var newAssetFetcher = func() assetFetcher {
	return proxy.NewStaticAssetFetcher(proxy.StaticAssetFetcherConfig{})
}

const (
	maxAssetsPerOrigin    = 100
	maxAssetsPerCrawl     = 400
	maxAssetBytesPerCrawl = 32 << 20
	maxAssetLog           = 200
)

type cachedAsset struct {
	ready chan struct{}
	asset proxy.StaticAsset
	err   error
}

type crawlAssets struct {
	fetch            assetFetcher
	mu               sync.Mutex
	hops             map[string]int
	cache            map[string]*cachedAsset
	perOrigin        map[string]int
	count            int
	total            int64
	log              []designlib.AssetFetch
	fetched, refused int
	bytes            int64
}

func newCrawlAssets(f assetFetcher) *crawlAssets {
	return &crawlAssets{fetch: f, hops: make(map[string]int), cache: make(map[string]*cachedAsset), perOrigin: make(map[string]int)}
}

func (a *crawlAssets) eligible(method string, rt network.ResourceType, rawURL string) bool {
	return method == "GET" && staticResource(rt) && crawlScheme(rawURL) == "https:" && crawlOrigin(rawURL) != ""
}

func staticResource(rt network.ResourceType) bool {
	switch rt {
	case network.ResourceTypeStylesheet, network.ResourceTypeFont, network.ResourceTypeImage:
		return true
	}
	return false
}

func assetTypeError(rt network.ResourceType, asset proxy.StaticAsset) error {
	if asset.Status >= 300 && asset.Status < 400 {
		return nil
	}
	media := asset.MediaType
	var matches bool
	switch rt {
	case network.ResourceTypeStylesheet:
		matches = media == "text/css"
	case network.ResourceTypeFont:
		matches = strings.HasPrefix(media, "font/") || media == "application/font-woff"
	case network.ResourceTypeImage:
		matches = strings.HasPrefix(media, "image/")
	}
	if matches {
		return nil
	}
	return fmt.Errorf("content-type %s does not match %s", media, strings.ToLower(string(rt)))
}

// load reserves a request before dialing. Concurrent callers for the same
// URL wait for the first result, including a refusal.
func (a *crawlAssets) load(ctx context.Context, rawURL string, rt network.ResourceType) (proxy.StaticAsset, bool, error) {
	origin := crawlOrigin(rawURL)
	a.mu.Lock()
	if a.hops[rawURL] > 5 {
		a.mu.Unlock()
		return proxy.StaticAsset{}, false, errors.New("redirect chain exceeded 5 hops")
	}
	if entry := a.cache[rawURL]; entry != nil {
		a.mu.Unlock()
		<-entry.ready
		if entry.err != nil {
			return proxy.StaticAsset{}, true, entry.err
		}
		// Chrome can request the same URL as a different resource type.
		return entry.asset, true, assetTypeError(rt, entry.asset)
	}
	entry := &cachedAsset{ready: make(chan struct{})}
	a.cache[rawURL] = entry
	defer close(entry.ready)
	switch {
	case a.perOrigin[origin] >= maxAssetsPerOrigin:
		entry.err = errors.New("static asset limit per origin exceeded")
	case a.count >= maxAssetsPerCrawl:
		entry.err = errors.New("static asset limit per crawl exceeded")
	default:
		a.perOrigin[origin]++
		a.count++
	}
	a.mu.Unlock()
	if entry.err != nil {
		return proxy.StaticAsset{}, false, entry.err
	}

	asset, err := a.fetch.Fetch(ctx, rawURL)
	if err == nil {
		err = assetTypeError(rt, asset)
	}
	if err == nil {
		a.mu.Lock()
		a.total += int64(len(asset.Body))
		if a.total > maxAssetBytesPerCrawl {
			err = errors.New("static asset byte limit per crawl exceeded")
		}
		a.mu.Unlock()
	}
	entry.err = err
	if err == nil {
		entry.asset = asset
	}
	return entry.asset, false, err
}

func (a *crawlAssets) get(ctx context.Context, rawURL string, rt network.ResourceType) (proxy.StaticAsset, error) {
	asset, cached, err := a.load(ctx, rawURL, rt)
	clean, _, _ := strings.Cut(rawURL, "?")
	clean, _, _ = strings.Cut(clean, "#")
	record := designlib.AssetFetch{URL: clean, Type: strings.ToLower(string(rt)), Cached: cached}
	a.mu.Lock()
	defer a.mu.Unlock()
	if err != nil {
		a.refused++
		record.Refused = err.Error()
		// net/http's URL error includes the full URL, possibly after a redirect.
		var transportErr *url.Error
		if errors.As(err, &transportErr) {
			record.Refused = transportErr.Err.Error()
		}
	} else {
		a.fetched++
		record.Status = asset.Status
		if asset.Location != "" {
			a.hops[asset.Location] = a.hops[rawURL] + 1
		}
		record.Bytes = len(asset.Body)
		if !cached {
			a.bytes += int64(record.Bytes)
		}
	}
	if len(a.log) < maxAssetLog {
		a.log = append(a.log, record)
	}
	if err != nil {
		return proxy.StaticAsset{}, err
	}
	return asset, nil
}

func (a *crawlAssets) report() (log []designlib.AssetFetch, fetched, refused int, bytes int64) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.log), a.fetched, a.refused, a.bytes
}
