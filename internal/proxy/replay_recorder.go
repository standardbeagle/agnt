package proxy

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Replay recording (Pro: replaytest record/stop).
//
// While a replaytest recording runs, the proxy keeps, beside the traffic log,
// one ReplayCall per document and per API/data call, with the whole response
// body as the upstream sent it: before the proxy rewrites URLs or injects its
// runtime, and decoded from gzip/br/deflate/zstd. Static assets (scripts,
// styles, images, fonts, /_next/static) are not kept: replay serves them live
// from the front end. Every bound below is counted when it is hit and the
// count travels with the recording, so `stop` can say what is missing.
//
// Reader: the replaytest MCP tool (`stop`), which assembles the scenario. The
// recording lives only in proxy memory.

const (
	// ReplayMaxAge is the window after which an abandoned recording can be replaced.
	ReplayMaxAge = 2 * time.Hour
	// ReplayMaxCalls caps the calls one recording holds.
	ReplayMaxCalls = 3000
	// ReplayMaxBody caps one decoded response body.
	ReplayMaxBody = 2 * 1024 * 1024
	// ReplayMaxRawBody caps the encoded bytes buffered for one response.
	ReplayMaxRawBody = 2 * 1024 * 1024
	// ReplayMaxTotalBody caps all kept bodies together, keeping the stop
	// reply under the 16 MiB IPC frame cap.
	ReplayMaxTotalBody = 8 * 1024 * 1024
)

// Replay call kinds (ClassifyReplayCall).
const (
	ReplayKindDocument = "document"
	ReplayKindData     = "data"
	ReplayKindStatic   = "static"
)

// ReplayCall is one recorded transaction.
type ReplayCall struct {
	Seq int `json:"seq"`
	// Time is when the proxy received the request, not when its response
	// ended: a step's expected requests (replaytest) are the ones the page
	// made after it, and a long or streamed answer must not move a request
	// into a later step.
	Time   time.Time `json:"time"`
	Kind   string    `json:"kind"`
	Method string    `json:"method"`
	// URL is the request URI (path and query) with the proxy's frame marker
	// removed.
	URL                string `json:"url"`
	RequestContentType string `json:"request_content_type,omitempty"`
	RequestBody        string `json:"request_body,omitempty"`
	Status             int    `json:"status"`
	// Headers are the upstream's response headers, before the proxy rewrote
	// Location or Set-Cookie. Content-Encoding and Content-Length are dropped
	// once the body is decoded.
	Headers map[string]string `json:"headers,omitempty"`
	// Body is the decoded response body; BodyBase64 says it is base64 because
	// the bytes are not UTF-8 text.
	Body       string `json:"body,omitempty"`
	BodyBase64 bool   `json:"body_base64,omitempty"`
	// BodyTruncated: the body exceeded ReplayMaxBody (or its encoded form
	// ReplayMaxRawBody) and Body is its start.
	BodyTruncated bool `json:"body_truncated,omitempty"`
	// Undecodable says why Body could not be kept at all: an unknown or
	// corrupt content coding, or the recording's ReplayMaxTotalBody budget
	// spent. Such a call cannot be replayed.
	Undecodable string `json:"undecodable,omitempty"`
}

// ReplayRecording is a finished (or in-progress, for status) recording.
type ReplayRecording struct {
	Name    string       `json:"name"`
	ProxyID string       `json:"proxy_id"`
	Start   time.Time    `json:"start"`
	End     time.Time    `json:"end,omitempty"`
	Calls   []ReplayCall `json:"calls"`
	// TargetURL is the upstream the proxy forwards to; ProxyOrigins are the
	// origins the browser reached the proxy by (from the requests' Host). A
	// body or header that names a proxy origin is rewritten to the target's
	// when the scenario is assembled.
	TargetURL     string   `json:"target_url"`
	ProxyOrigins  []string `json:"proxy_origins,omitempty"`
	CallsDropped  int      `json:"calls_dropped,omitempty"`
	BodiesDropped int      `json:"bodies_dropped,omitempty"`
	BodiesCut     int      `json:"bodies_truncated,omitempty"`
	// StaticSkipped counts static assets seen and deliberately not kept.
	StaticSkipped int `json:"static_skipped,omitempty"`
	InFlight      int `json:"in_flight,omitempty"`
	// Canceled counts in-scope requests the page canceled before their
	// response was complete (an aborted fetch, a navigation away). They
	// are not recorded: the page did not use their answer. At replay an
	// unmatched request the page cancels is a note, not a failure.
	Canceled  int   `json:"canceled,omitempty"`
	BodyBytes int64 `json:"body_bytes"`
}

// ReplayRecorder accumulates one recording. Safe for concurrent use.
type ReplayRecorder struct {
	mu      sync.Mutex
	rec     ReplayRecording
	origins map[string]bool
}

// ErrReplayActive is returned by StartReplayRecording when one is running.
var ErrReplayActive = errors.New("a replaytest recording is already running on this proxy")

// ErrNoReplay is returned by StopReplayRecording when none is running.
var ErrNoReplay = errors.New("no replaytest recording is running on this proxy")

// StartReplayRecording begins a recording named name.
func (ps *ProxyServer) StartReplayRecording(name string) error {
	target := ""
	if ps.TargetURL != nil {
		target = ps.TargetURL.String()
	}
	rr := &ReplayRecorder{
		rec:     ReplayRecording{Name: name, ProxyID: ps.ID, Start: time.Now(), TargetURL: target},
		origins: map[string]bool{},
	}
	if !ps.replay.CompareAndSwap(nil, rr) {
		if cur := ps.replay.Load(); cur != nil {
			cur.mu.Lock()
			n := cur.rec.Name
			expired := time.Since(cur.rec.Start) >= ReplayMaxAge
			cur.mu.Unlock()
			if expired && ps.replay.CompareAndSwap(cur, rr) {
				return nil
			}
			return fmt.Errorf("%w: %q", ErrReplayActive, n)
		}
		return ErrReplayActive
	}
	return nil
}

// StopReplayRecording ends the running recording and returns it.
func (ps *ProxyServer) StopReplayRecording(expected ...string) (*ReplayRecording, error) {
	rr := ps.replay.Load()
	if rr == nil {
		return nil, ErrNoReplay
	}
	rr.mu.Lock()
	defer rr.mu.Unlock()
	if len(expected) > 0 && expected[0] != rr.rec.Name {
		return nil, fmt.Errorf("%w named %q (%q is running)", ErrNoReplay, expected[0], rr.rec.Name)
	}
	if !ps.replay.CompareAndSwap(rr, nil) {
		return nil, ErrNoReplay
	}
	rec := rr.rec
	rec.End = time.Now()
	for o := range rr.origins {
		rec.ProxyOrigins = append(rec.ProxyOrigins, o)
	}
	sort.Strings(rec.ProxyOrigins)
	return &rec, nil
}

// add appends one call, applying the call and body budgets. Caller holds rr.mu.
func (rr *ReplayRecorder) add(c ReplayCall, origin string) {
	if origin != "" {
		rr.origins[origin] = true
	}
	if len(rr.rec.Calls) >= ReplayMaxCalls {
		rr.rec.CallsDropped++
		return
	}
	if c.BodyTruncated {
		rr.rec.BodiesCut++
	}
	if n := int64(len(c.Body)); n > 0 {
		if rr.rec.BodyBytes+n > ReplayMaxTotalBody {
			c.Body, c.BodyBase64, c.BodyTruncated = "", false, false
			c.Undecodable = fmt.Sprintf("body not kept: the recording's %d MB body budget was spent", ReplayMaxTotalBody>>20)
			rr.rec.BodiesDropped++
		} else {
			rr.rec.BodyBytes += n
		}
	}
	c.Seq = len(rr.rec.Calls)
	rr.rec.Calls = append(rr.rec.Calls, c)
}

func (rr *ReplayRecorder) skipStatic() {
	rr.mu.Lock()
	rr.rec.StaticSkipped++
	rr.mu.Unlock()
}

// staticExt are file extensions of assets replay serves live, never from a
// recording.
var staticExt = map[string]bool{
	".js": true, ".mjs": true, ".cjs": true, ".css": true, ".map": true, ".wasm": true,
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".svg": true, ".webp": true, ".avif": true, ".ico": true, ".bmp": true,
	".woff": true, ".woff2": true, ".ttf": true, ".otf": true, ".eot": true,
	".mp4": true, ".webm": true, ".mp3": true, ".wav": true, ".ogg": true, ".m4a": true,
	".webmanifest": true,
}

// IsStaticAssetPath reports whether p names a static asset by its location
// or extension: a bundler's static directory (/_next/static/, /static/,
// /assets/) or a script, style, image, font or media file.
func IsStaticAssetPath(p string) bool {
	if i := strings.IndexAny(p, "?#"); i >= 0 {
		p = p[:i]
	}
	if strings.HasPrefix(p, "/_next/static/") || strings.HasPrefix(p, "/static/") || strings.HasPrefix(p, "/assets/") || strings.HasPrefix(p, "/build/") {
		return true
	}
	return staticExt[strings.ToLower(path.Ext(p))]
}

// headerValue finds a header case-insensitively in a flattened header map.
func headerValue(h map[string]string, name string) string {
	for k, v := range h {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}

// ClassifyReplayCall decides what a request is to replay, from its path, its
// request headers and (when known) the response's content type:
//
//   - document: a navigation (Sec-Fetch-Dest document, iframe or frame);
//   - data: an API or data call: fetch/XHR (Sec-Fetch-Dest empty), a React
//     Server Components request (header RSC: 1, or text/x-component);
//   - static: everything else (scripts, styles, images, fonts, workers,
//     /_next/static/...), which replay serves live from the front end.
//
// A request without Fetch Metadata (curl, an old browser) is judged by its
// path, then by the response type. agnt's own routes are "" (never recorded).
func ClassifyReplayCall(reqPath string, reqHeaders map[string]string, respContentType string) string {
	if IsAgntRoute(strings.SplitN(reqPath, "?", 2)[0]) {
		return ""
	}
	ct := strings.ToLower(respContentType)
	if headerValue(reqHeaders, "RSC") == "1" || strings.Contains(ct, "text/x-component") {
		return ReplayKindData
	}
	dest := strings.ToLower(strings.TrimSpace(headerValue(reqHeaders, "Sec-Fetch-Dest")))
	switch dest {
	case "document", "iframe", "frame":
		return ReplayKindDocument
	case "empty":
		if IsStaticAssetPath(reqPath) {
			return ReplayKindStatic
		}
		return ReplayKindData
	case "":
		if IsStaticAssetPath(reqPath) {
			return ReplayKindStatic
		}
		switch {
		case strings.HasPrefix(ct, "text/html"):
			return ReplayKindDocument
		case strings.HasPrefix(ct, "image/"), strings.HasPrefix(ct, "font/"), strings.HasPrefix(ct, "text/css"),
			strings.Contains(ct, "javascript"), strings.HasPrefix(ct, "video/"), strings.HasPrefix(ct, "audio/"):
			return ReplayKindStatic
		}
		return ReplayKindData
	}
	return ReplayKindStatic
}

// replayCapture is one in-flight request's capture: created in handleProxy
// when a recording runs and the request may be in scope, filled by
// modifyResponse from the upstream response (before any rewrite), and
// finished in logProxiedRequest.
type replayCapture struct {
	rr *ReplayRecorder
	// at is when the proxy received the request: the call's Time.
	at      time.Time
	started bool
	status  int
	headers http.Header
	raw     bytes.Buffer
	rawCut  bool
	// wrapped is set when the proxy replaced the document with its chrome
	// shell: the real page is fetched again by the content frame, and that
	// request is the one recorded.
	wrapped bool
}

type replayCaptureKey struct{}

func withReplayCapture(ctx context.Context, c *replayCapture) context.Context {
	return context.WithValue(ctx, replayCaptureKey{}, c)
}

func replayCaptureFrom(ctx context.Context) *replayCapture {
	c, _ := ctx.Value(replayCaptureKey{}).(*replayCapture)
	return c
}

// replayCaptureFor returns the capture to attach to r, or nil when no
// recording runs or r is a static asset by its request alone (counted).
func (ps *ProxyServer) replayCaptureFor(r *http.Request, reqHeaders map[string]string) *replayCapture {
	rr := ps.replay.Load()
	if rr == nil {
		return nil
	}
	// The response type is not known yet; a request that is static by its
	// headers and path alone is skipped now, the rest decided at the end.
	kind := ClassifyReplayCall(r.URL.RequestURI(), reqHeaders, "")
	if kind == "" {
		return nil
	}
	if kind == ReplayKindStatic {
		dest := strings.ToLower(strings.TrimSpace(headerValue(reqHeaders, "Sec-Fetch-Dest")))
		if dest != "" || IsStaticAssetPath(r.URL.Path) {
			rr.skipStatic()
			return nil
		}
	}
	rr.mu.Lock()
	defer rr.mu.Unlock()
	if ps.replay.Load() != rr {
		return nil
	}
	rr.rec.InFlight++
	return &replayCapture{rr: rr, at: time.Now()}
}

// conditionalRequestHeaders make the upstream answer 304 from the browser's
// cache state. A 304 has no body to replay from a fresh browser, so while a
// recording runs they are dropped from in-scope requests and the upstream
// sends the whole response.
var conditionalRequestHeaders = []string{"If-None-Match", "If-Modified-Since", "If-Match", "If-Unmodified-Since", "If-Range"}

// beginReplayCapture is modifyResponse's first step: it keeps the upstream
// status and headers and tees the upstream body (still encoded) into the
// capture, before the proxy rewrites or injects anything.
func beginReplayCapture(resp *http.Response) {
	if resp == nil || resp.Request == nil {
		return
	}
	c := replayCaptureFrom(resp.Request.Context())
	if c == nil || c.started {
		return
	}
	c.started = true
	c.status = resp.StatusCode
	c.headers = resp.Header.Clone()
	if resp.Body != nil && resp.Body != http.NoBody {
		resp.Body = &replayTee{ReadCloser: resp.Body, c: c}
	}
}

// replayTee copies what the proxy reads from the upstream body into the
// capture, up to ReplayMaxRawBody.
type replayTee struct {
	io.ReadCloser
	c *replayCapture
}

func (t *replayTee) Read(p []byte) (int, error) {
	n, err := t.ReadCloser.Read(p)
	if n > 0 {
		if room := ReplayMaxRawBody - t.c.raw.Len(); room > 0 {
			if n <= room {
				t.c.raw.Write(p[:n])
			} else {
				t.c.raw.Write(p[:room])
				t.c.rawCut = true
			}
		} else {
			t.c.rawCut = true
		}
	}
	return n, err
}

// finishReplayCapture turns a completed capture into a ReplayCall. A call
// that failed (proxyErr) or that the client canceled is not recorded; a
// canceled one is counted.
func (ps *ProxyServer) finishReplayCapture(r *http.Request, c *replayCapture, reqHeaders map[string]string, reqBody string, proxyErr, canceled bool) {
	if c == nil {
		return
	}
	var call ReplayCall
	origin := ""
	defer func() {
		c.rr.mu.Lock()
		defer c.rr.mu.Unlock()
		c.rr.rec.InFlight--
		switch {
		case canceled && !c.wrapped:
			c.rr.rec.Canceled++
		case call.Kind == ReplayKindStatic:
			c.rr.rec.StaticSkipped++
		case call.Kind != "":
			c.rr.add(call, origin)
		}
	}()
	if c.wrapped || canceled || !c.started || proxyErr {
		return
	}
	call.Kind = ClassifyReplayCall(r.URL.RequestURI(), reqHeaders, c.headers.Get("Content-Type"))
	if call.Kind == "" || call.Kind == ReplayKindStatic {
		return
	}
	call = ReplayCall{
		Time:               c.at,
		Kind:               call.Kind,
		Method:             r.Method,
		URL:                replayRequestURI(r.URL),
		RequestContentType: headerValue(reqHeaders, "Content-Type"),
		RequestBody:        reqBody,
		Status:             c.status,
		Headers:            map[string]string{},
	}
	for k, v := range c.headers {
		call.Headers[k] = strings.Join(v, ", ")
	}
	decodeReplayBody(&call, c)
	if r.Host != "" {
		scheme := "http"
		if r.TLS != nil {
			scheme = "https"
		}
		origin = scheme + "://" + strings.ToLower(r.Host)
	}
}

// decodeReplayBody fills call's body from the captured upstream bytes,
// decoding the response's content coding. A coding that cannot be decoded
// leaves Undecodable set and no body: never a placeholder in its place.
func decodeReplayBody(call *ReplayCall, c *replayCapture) {
	raw := c.raw.Bytes()
	truncated := c.rawCut
	codings := contentCodings(c.headers)
	if len(codings) > 0 {
		if len(raw) == 0 {
			// Nothing was sent (a HEAD, a 304): nothing to decode.
			delete(call.Headers, "Content-Encoding")
			delete(call.Headers, "Content-Length")
			return
		}
		encoding, ok := decodableContentCoding(c.headers)
		if !ok {
			call.Undecodable = fmt.Sprintf("content coding %q has no decoder", strings.Join(codings, ", "))
			return
		}
		dec, closer, err := newDecoder(encoding, bytes.NewReader(raw))
		if err != nil {
			call.Undecodable = fmt.Sprintf("%s body could not be decoded: %v", encoding, err)
			return
		}
		decoded, rerr := io.ReadAll(io.LimitReader(dec, ReplayMaxBody+1))
		closer()
		if rerr != nil && !(truncated && (errors.Is(rerr, io.ErrUnexpectedEOF) || errors.Is(rerr, io.EOF))) {
			call.Undecodable = fmt.Sprintf("%s body could not be decoded: %v", encoding, rerr)
			return
		}
		raw = decoded
		delete(call.Headers, "Content-Encoding")
		delete(call.Headers, "Content-Length")
	}
	if len(raw) > ReplayMaxBody {
		raw = raw[:ReplayMaxBody]
		truncated = true
	}
	if truncated {
		delete(call.Headers, "Content-Length")
		for i := len(raw) - 1; i >= 0 && len(raw)-i < utf8.UTFMax; i-- {
			if utf8.RuneStart(raw[i]) {
				if !utf8.FullRune(raw[i:]) {
					raw = raw[:i]
				}
				break
			}
		}
	}
	call.BodyTruncated = truncated
	if utf8.Valid(raw) {
		call.Body = string(raw)
	} else {
		call.Body = base64.StdEncoding.EncodeToString(raw)
		call.BodyBase64 = true
	}
}

// replayRequestURI returns u's request URI without the proxy's content-frame
// marker: replay navigates the page directly, without the chrome shell.
func replayRequestURI(u *url.URL) string {
	if u == nil {
		return ""
	}
	c := *u
	c.RawQuery = stripFrameMarkerQuery(u.RawQuery)
	return c.RequestURI()
}
