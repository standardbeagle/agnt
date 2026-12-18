package proxy

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/url"

	"github.com/standardbeagle/agnt/internal/publish"
)

// StaticAsset is one guarded fetch's result.
type StaticAsset struct {
	Status      int
	Location    string
	Body        []byte
	ContentType string // Upstream header, including charset.
	MediaType   string // Canonical type for resource checks.
	AllowOrigin string
}

// StaticAssetFetcherConfig holds test seams; the zero value is production.
type StaticAssetFetcherConfig struct {
	Resolve   publish.Resolver
	Dial      func(ctx context.Context, network, addr string) (net.Conn, error)
	TLSConfig *tls.Config
}

type StaticAssetFetcher struct{ f guardedUpstreamFetcher }

func NewStaticAssetFetcher(c StaticAssetFetcherConfig) *StaticAssetFetcher {
	return &StaticAssetFetcher{f: guardedUpstreamFetcher{
		resolve: c.Resolve, dial: c.Dial, tlsConfig: c.TLSConfig, disableCompression: true,
	}}
}

// net/http would automatically send Basic auth for userinfo, including
// on a redirect.
func assetURLWithoutCredentials(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.User == nil
}

// Fetch takes only a URL: no caller headers, cookies or credentials can be forwarded.
func (s *StaticAssetFetcher) Fetch(ctx context.Context, rawURL string) (StaticAsset, error) {
	var asset StaticAsset
	if !assetURLWithoutCredentials(rawURL) {
		return asset, errors.New("invalid static asset URL or embedded credentials")
	}
	ctx, cancel := context.WithTimeout(ctx, upstreamFetchTimeout)
	defer cancel()
	resp, err := s.f.getHop(ctx, rawURL, subresourceAcceptHeader)
	if err != nil {
		return StaticAsset{}, err
	}
	defer resp.Body.Close()
	asset.Status = resp.StatusCode
	asset.AllowOrigin = resp.Header.Get("Access-Control-Allow-Origin")
	if isRedirectStatus(asset.Status) {
		location := resp.Header.Get("Location")
		if location == "" {
			return StaticAsset{}, fmt.Errorf("upstream: %d with no Location", asset.Status)
		}
		asset.Location, err = resolveRedirectTarget(rawURL, location)
		if err != nil {
			return StaticAsset{}, fmt.Errorf("upstream: bad redirect target: %w", err)
		}
		target, err := url.Parse(asset.Location)
		if err != nil || target.Scheme != "https" || target.Hostname() == "" || target.User != nil {
			return StaticAsset{}, errors.New("redirect target must be https without credentials")
		}
		return asset, nil
	}
	asset.ContentType = resp.Header.Get("Content-Type")
	asset.Body, asset.MediaType, err = readUpstreamSubresource(resp)
	if err != nil {
		return StaticAsset{}, err
	}
	return asset, nil
}
