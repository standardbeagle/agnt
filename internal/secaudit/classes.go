package secaudit

import (
	"path"
	"strings"
)

// staticAssetExts are file types a dev server hands out as-is. Probing one
// tells you about the static file handler; probing seventy tells you nothing
// more, and spends the request cap the API needed.
var staticAssetExts = map[string]bool{
	".js": true, ".mjs": true, ".cjs": true, ".css": true, ".map": true,
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".svg": true, ".webp": true, ".avif": true, ".ico": true,
	".woff": true, ".woff2": true, ".ttf": true, ".otf": true, ".eot": true,
	".mp4": true, ".webm": true, ".mp3": true, ".wav": true, ".wasm": true,
}

// maxAssetsProbed is how many static assets stand for the whole class.
const maxAssetsProbed = 2

// isStaticAsset reports whether a request is a read of a static file, judged
// by its method and the file extension of its path (the query is ignored).
func isStaticAsset(method, rawPath string) bool {
	m := strings.ToUpper(strings.TrimSpace(method))
	if m != "" && m != "GET" && m != "HEAD" && m != "OPTIONS" {
		return false
	}
	return staticAssetExts[strings.ToLower(path.Ext(stripQuery(rawPath)))]
}

// prioritizeEndpoints puts data endpoints first and keeps only the first
// maxAssetsProbed static assets; the rest are returned as skipped routes, so
// the report still accounts for every endpoint offered.
func prioritizeEndpoints(in []Endpoint) ([]Endpoint, []SkippedRoute) {
	var data, assets []Endpoint
	var skipped []SkippedRoute
	for _, ep := range in {
		if !isStaticAsset(ep.Method, ep.Path) {
			data = append(data, ep)
			continue
		}
		if len(assets) < maxAssetsProbed {
			assets = append(assets, ep)
			continue
		}
		m := strings.ToUpper(strings.TrimSpace(ep.Method))
		if m == "" {
			m = "GET"
		}
		skipped = append(skipped, SkippedRoute{Method: m, Path: stripQuery(ep.Path),
			Reason: "static asset: " + itoa(maxAssetsProbed) + " assets were probed to stand for the class, so the request cap goes to data endpoints"})
	}
	return append(data, assets...), skipped
}

// withSessionBearer gives every endpoint the supplied bearer token when the
// supplied session is an Authorization: Bearer header, so the JWT checks
// (which need a real token to forge from) can run. The proxy redacts
// Authorization from the traffic agnt reads, so this is the only way they can.
func withSessionBearer(eps []Endpoint, s *Session) []Endpoint {
	if !strings.EqualFold(strings.TrimSpace(s.Header), "Authorization") {
		return eps
	}
	v := strings.TrimSpace(s.Value)
	if len(v) < 7 || !strings.EqualFold(v[:7], "bearer ") {
		return eps
	}
	tok := strings.TrimSpace(v[7:])
	out := make([]Endpoint, len(eps))
	for i, ep := range eps {
		if ep.BearerToken == "" {
			ep.BearerToken = tok
		}
		out[i] = ep
	}
	return out
}

// responseClass names the kind of response a finding was about, for grouping:
// a header missing from every static file is one finding, not seventy.
func responseClass(f Finding) string {
	if isStaticAsset(f.Method, f.Where) {
		return "static"
	}
	return "data"
}

// maxAlsoAt bounds the endpoints a grouped finding names.
const maxAlsoAt = 20

// groupFindings merges findings that say the same thing (same check, status,
// severity and text) about the same class of response into one, which keeps
// the first location in Where and lists the others in AlsoAt. Order is kept.
func groupFindings(fs []Finding) []Finding {
	idx := map[string]int{}
	out := make([]Finding, 0, len(fs))
	for _, f := range fs {
		key := f.Check + "\x00" + string(f.Status) + "\x00" + string(f.Severity) + "\x00" + f.What + "\x00" + responseClass(f)
		if i, ok := idx[key]; ok {
			g := &out[i]
			if g.Count == 0 {
				g.Count = 1
			}
			g.Count++
			if f.Where != g.Where && len(g.AlsoAt) < maxAlsoAt {
				g.AlsoAt = append(g.AlsoAt, f.Where)
			}
			continue
		}
		idx[key] = len(out)
		out = append(out, f)
	}
	return out
}
