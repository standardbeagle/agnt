package daemon

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"path"
	"slices"
	"strings"
	"sync"

	"github.com/chromedp/cdproto/network"
	"golang.org/x/sync/semaphore"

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
	originSlots      map[string]*semaphore.Weighted
	crawlSlots       *semaphore.Weighted
	count            int
	total            int64
	log              []designlib.AssetFetch
	fetched, refused int
	bytes            int64
}

func newCrawlAssets(f assetFetcher) *crawlAssets {
	return &crawlAssets{
		fetch:       f,
		hops:        make(map[string]int),
		cache:       make(map[string]*cachedAsset),
		perOrigin:   make(map[string]int),
		originSlots: make(map[string]*semaphore.Weighted),
		crawlSlots:  semaphore.NewWeighted(16),
	}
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

func assetHopKey(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	u.Scheme = strings.ToLower(u.Scheme)
	u.Host = strings.ToLower(u.Host)
	if (u.Scheme == "https" && u.Port() == "443") || (u.Scheme == "http" && u.Port() == "80") {
		u.Host = strings.TrimSuffix(u.Host, ":"+u.Port())
	}
	// Clean escaped segments so an encoded slash stays within its segment.
	escaped := u.EscapedPath()
	if escaped == "" {
		escaped = "/"
	}
	cleaned := path.Clean(escaped)
	if cleaned != "/" && (strings.HasSuffix(escaped, "/") || strings.HasSuffix(escaped, "/.") || strings.HasSuffix(escaped, "/..")) {
		cleaned += "/"
	}
	u.RawPath = cleaned
	u.Path, _ = url.PathUnescape(cleaned)
	u.Fragment, u.RawFragment = "", ""
	return u.String()
}

var errAssetFetchPanic = errors.New("static asset fetch panicked")
var errAssetByteLimit = errors.New("static asset byte limit per crawl exceeded")

// load coalesces transport work. Each caller checks its own resource type.
func (a *crawlAssets) load(ctx context.Context, rawURL string) (proxy.StaticAsset, bool, error) {
	origin := crawlOrigin(rawURL)
	a.mu.Lock()
	if a.hops[assetHopKey(rawURL)] > 5 {
		a.mu.Unlock()
		return proxy.StaticAsset{}, false, errors.New("redirect chain exceeded 5 hops")
	}
	if entry := a.cache[rawURL]; entry != nil {
		a.mu.Unlock()
		select {
		case <-ctx.Done():
			return proxy.StaticAsset{}, true, ctx.Err()
		case <-entry.ready:
			return entry.asset, true, entry.err
		}
	}
	switch {
	case a.total > maxAssetBytesPerCrawl:
		a.mu.Unlock()
		return proxy.StaticAsset{}, false, errAssetByteLimit
	case a.perOrigin[origin] >= maxAssetsPerOrigin:
		a.mu.Unlock()
		return proxy.StaticAsset{}, false, errors.New("static asset limit per origin exceeded")
	case a.count >= maxAssetsPerCrawl:
		a.mu.Unlock()
		return proxy.StaticAsset{}, false, errors.New("static asset limit per crawl exceeded")
	}
	a.perOrigin[origin]++
	a.count++
	entry := &cachedAsset{ready: make(chan struct{})}
	a.cache[rawURL] = entry
	slots := a.originSlots[origin]
	if slots == nil {
		slots = semaphore.NewWeighted(4)
		a.originSlots[origin] = slots
	}
	a.mu.Unlock()

	// A panic leaves the sentinel intact. Wake waiters with an error and
	// allow a retry while the original panic continues unwinding.
	entry.err = errAssetFetchPanic
	defer func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if entry.err == errAssetFetchPanic || errors.Is(entry.err, context.Canceled) || errors.Is(entry.err, context.DeadlineExceeded) || entry.err == errAssetByteLimit {
			delete(a.cache, rawURL)
		}
		close(entry.ready)
	}()
	entry.asset, entry.err = a.fetchBounded(ctx, rawURL, slots)
	return entry.asset, false, entry.err
}

func (a *crawlAssets) fetchBounded(ctx context.Context, rawURL string, slots *semaphore.Weighted) (proxy.StaticAsset, error) {
	if err := slots.Acquire(ctx, 1); err != nil {
		return proxy.StaticAsset{}, err
	}
	defer slots.Release(1)
	if err := a.crawlSlots.Acquire(ctx, 1); err != nil {
		return proxy.StaticAsset{}, err
	}
	defer a.crawlSlots.Release(1)

	// Recheck after queuing and charge before releasing either slot. Only the
	// in-flight set (16 × 2 MiB) can overshoot the cap. We never roll back
	// the total, so refusal of new fetches is sticky by design.
	a.mu.Lock()
	exceeded := a.total > maxAssetBytesPerCrawl
	a.mu.Unlock()
	if exceeded {
		return proxy.StaticAsset{}, errAssetByteLimit
	}
	asset, err := a.fetch.Fetch(ctx, rawURL)
	if err != nil {
		return proxy.StaticAsset{}, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.total += int64(len(asset.Body))
	if a.total > maxAssetBytesPerCrawl {
		return proxy.StaticAsset{}, errAssetByteLimit
	}
	a.bytes += int64(len(asset.Body))
	return asset, nil
}

func assetRecord(rawURL string, rt network.ResourceType, cached bool) designlib.AssetFetch {
	var clean string
	if u, parseErr := url.Parse(rawURL); parseErr == nil {
		u.User = nil
		u.RawQuery, u.Fragment, u.RawFragment = "", "", ""
		u.ForceQuery = false
		clean = u.String()
	}
	return designlib.AssetFetch{URL: clean, Type: strings.ToLower(string(rt)), Cached: cached}
}

func (a *crawlAssets) refuse(rawURL string, rt network.ResourceType, cached bool, err error) {
	record := assetRecord(rawURL, rt, cached)
	record.Refused = err.Error()
	// net/http's URL error includes the full URL, possibly after a redirect.
	var transportErr *url.Error
	if errors.As(err, &transportErr) {
		record.Refused = transportErr.Err.Error()
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	a.refused++
	if a.refused <= maxAssetsPerCrawl {
		a.log = append(a.log, record)
	}
}

func (a *crawlAssets) get(ctx context.Context, rawURL string, rt network.ResourceType) (proxy.StaticAsset, error) {
	return a.getChecked(ctx, rawURL, rt, nil)
}

func (a *crawlAssets) getChecked(ctx context.Context, rawURL string, rt network.ResourceType, appOrigin func(string) bool) (proxy.StaticAsset, error) {
	asset, cached, err := a.load(ctx, rawURL)
	if err == nil {
		err = assetTypeError(rt, asset)
		if asset.Status >= 300 && asset.Status < 400 && appOrigin != nil && appOrigin(crawlOrigin(asset.Location)) {
			err = errors.New("redirect into the app's own origin refused")
		}
	}
	if err != nil {
		a.refuse(rawURL, rt, cached, err)
		return proxy.StaticAsset{}, err
	}
	record := assetRecord(rawURL, rt, cached)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.fetched++
	record.Status = asset.Status
	if asset.Location != "" {
		next := assetHopKey(asset.Location)
		a.hops[next] = max(a.hops[next], a.hops[assetHopKey(rawURL)]+1)
	}
	record.Bytes = len(asset.Body)

	if a.fetched <= maxAssetLog {
		a.log = append(a.log, record)
	}
	return asset, nil
}

func (a *crawlAssets) report() (log []designlib.AssetFetch, fetched, refused int, bytes int64, logCut int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.log), a.fetched, a.refused, a.bytes, a.fetched + a.refused - len(a.log)
}
