package replaytest

import (
	"net/url"
	"strings"

	"github.com/chromedp/cdproto/network"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// requestKind is what replay does with a paused request.
type requestKind int

const (
	reqStatic requestKind = iota
	reqDocument
	reqData
	reqPassThrough // not http(s): data:, blob:, chrome-extension:
)

func classifyResource(rt network.ResourceType, rawURL string) requestKind {
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return reqPassThrough
	}
	switch rt {
	case network.ResourceTypeDocument:
		return reqDocument
	case network.ResourceTypeXHR, network.ResourceTypeFetch, network.ResourceTypeEventSource,
		network.ResourceTypeOther, network.ResourceTypePing, network.ResourceTypePrefetch, network.ResourceTypePreflight:
		if proxy.IsStaticAssetPath(u.Path) {
			return reqStatic
		}
		return reqData
	}
	return reqStatic
}

// prefetchSignal names the documented signal that marks a request as a
// speculative prefetch, or "" for a request the page needs:
//
//   - Chrome's resource type Prefetch: <link rel=prefetch>;
//   - Sec-Purpose: prefetch (also "prefetch;prerender", speculation rules)
//     or the older Purpose: prefetch;
//   - Next-Router-Prefetch: Next.js's App Router on a prefetch it starts
//     itself. Next 15 sends it ("1") for a <Link>'s default (auto)
//     prefetch, and with Next-Router-Segment-Prefetch under the segment
//     cache; a full prefetch (prefetch={true}, router.prefetch()) carries
//     no such header and cannot be told from a navigation's fetch.
func prefetchSignal(rt network.ResourceType, h network.Headers) string {
	if rt == network.ResourceTypePrefetch {
		return "resource type Prefetch"
	}
	for _, name := range []string{"Sec-Purpose", "Purpose"} {
		if v := strings.ToLower(headerValue(h, name)); v == "prefetch" || strings.HasPrefix(v, "prefetch;") {
			return name + ": " + v
		}
	}
	if v := headerValue(h, "Next-Router-Prefetch"); v != "" && v != "0" {
		return "Next-Router-Prefetch: " + v
	}
	return ""
}

// headerValue reads a request header case-insensitively.
func headerValue(h network.Headers, name string) string {
	for k, v := range h {
		if strings.EqualFold(k, name) {
			if s, ok := v.(string); ok {
				return s
			}
		}
	}
	return ""
}
