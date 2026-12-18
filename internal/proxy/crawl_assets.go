package proxy

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"

	"github.com/standardbeagle/agnt/internal/publish"
)

// MaxStaticAssetBytes is reserved before a crawl fetch starts.
const MaxStaticAssetBytes = maxPublicSubresourceBytes

// StaticAsset is one guarded fetch's result.
type StaticAsset struct {
	Downloaded  int64 // includes partial reads even on refusal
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

var errStaticAssetPort = errors.New("static assets are fetched from port 443 only")

// Fetch takes only a URL: no caller headers, cookies or credentials can be forwarded.
func (s *StaticAssetFetcher) Fetch(ctx context.Context, rawURL string) (StaticAsset, error) {
	var asset StaticAsset
	// net/http would automatically send Basic auth for userinfo.
	u, err := url.Parse(rawURL)
	if err != nil || u.User != nil {
		return asset, errors.New("invalid static asset URL or embedded credentials")
	}
	if port := u.Port(); port != "" && port != "443" {
		return asset, errStaticAssetPort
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
		if port := target.Port(); port != "" && port != "443" {
			return StaticAsset{}, errStaticAssetPort
		}
		return asset, nil
	}
	asset.ContentType = resp.Header.Get("Content-Type")
	// The shared reader normally probes one byte past the limit. Never
	// spend that byte outside the crawl's reservation.
	body := &staticAssetBody{ReadCloser: resp.Body}
	resp.Body = body
	asset.Body, asset.MediaType, err = readUpstreamSubresource(resp)
	asset.Downloaded = body.read
	return asset, err
}

type staticAssetBody struct {
	io.ReadCloser
	read int64
	eof  bool
}

func (b *staticAssetBody) Read(p []byte) (int, error) {
	if b.eof {
		return 0, io.EOF
	}
	remaining := MaxStaticAssetBytes - b.read
	if remaining == 0 {
		return 0, fmt.Errorf("subresource exceeds %d bytes or ended without EOF at the limit", MaxStaticAssetBytes)
	}
	n, err := b.ReadCloser.Read(p[:min(int64(len(p)), remaining)])
	b.read += int64(n)
	b.eof = err == io.EOF
	return n, err
}
