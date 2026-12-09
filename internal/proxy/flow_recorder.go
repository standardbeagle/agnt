package proxy

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Flow recording (Pro: whole_site) — see docs/design/2026-12-09-flow-history-pro.md.
//
// While a recording is active the proxy keeps, beside the traffic log, one
// FlowCall per navigation and per fetch/XHR transaction, with a response body
// capture far larger than the log's 10KB. Every bound below is counted when it
// is hit and the count travels with the recording: a flow report never
// silently analyses less than the flow contained.
//
// Reader: the `flow` MCP tool (stop → analysis → .agnt/flows), which shows the
// counts to the AI. The recording lives only in proxy memory.

const (
	// FlowMaxCalls caps the calls one recording holds.
	FlowMaxCalls = 3000
	// FlowMaxBody caps one captured response body.
	FlowMaxBody = 512 * 1024
	// FlowMaxTotalBody caps all captured bodies together, keeping the stop
	// reply well under the 16 MiB IPC frame cap.
	FlowMaxTotalBody = 8 * 1024 * 1024
)

// FlowCall kinds.
const (
	FlowKindNavigation = "navigation"
	FlowKindCall       = "call"
)

// FlowCall is one recorded transaction.
type FlowCall struct {
	Seq             int           `json:"seq"`
	Kind            string        `json:"kind"`
	Method          string        `json:"method"`
	URL             string        `json:"url"`
	Page            string        `json:"page,omitempty"` // referring document URL (the initiating page)
	Start           time.Time     `json:"start"`
	Duration        time.Duration `json:"duration"`
	Status          int           `json:"status"`
	ContentType     string        `json:"content_type,omitempty"`
	ContentEncoding string        `json:"content_encoding,omitempty"`
	RequestBody     string        `json:"request_body,omitempty"`
	// Body is the captured response body (raw bytes as a string; may be
	// gzip/deflate-encoded, see ContentEncoding). Empty for navigations.
	Body string `json:"body,omitempty"`
	// Size is the number of response body bytes streamed to the client,
	// whether or not they were captured.
	Size int64 `json:"size"`
	// BodyTruncated: the body exceeded FlowMaxBody. BodyDropped: the
	// recording's FlowMaxTotalBody budget was spent before this call.
	BodyTruncated bool `json:"body_truncated,omitempty"`
	BodyDropped   bool `json:"body_dropped,omitempty"`
}

// FlowRecording is a finished (or in-progress, for status) recording.
type FlowRecording struct {
	Name          string     `json:"name"`
	ProxyID       string     `json:"proxy_id"`
	Start         time.Time  `json:"start"`
	End           time.Time  `json:"end,omitempty"`
	Calls         []FlowCall `json:"calls"`
	CallsDropped  int        `json:"calls_dropped,omitempty"`
	BodiesDropped int        `json:"bodies_dropped,omitempty"`
	BodiesCut     int        `json:"bodies_truncated,omitempty"`
	BodyBytes     int64      `json:"body_bytes"`
}

// FlowRecorder accumulates one recording. Safe for concurrent use.
type FlowRecorder struct {
	mu  sync.Mutex
	rec FlowRecording
}

// ErrFlowActive is returned by StartFlow when a recording is already running.
var ErrFlowActive = errors.New("a flow recording is already running on this proxy")

// ErrNoFlow is returned by StopFlow when no recording is running.
var ErrNoFlow = errors.New("no flow recording is running on this proxy")

// StartFlow begins a recording named name.
func (ps *ProxyServer) StartFlow(name string) error {
	fr := &FlowRecorder{rec: FlowRecording{Name: name, ProxyID: ps.ID, Start: time.Now()}}
	if !ps.flow.CompareAndSwap(nil, fr) {
		if cur := ps.flow.Load(); cur != nil {
			return fmt.Errorf("%w: %q", ErrFlowActive, cur.Name())
		}
		return ErrFlowActive
	}
	return nil
}

// StopFlow ends the running recording and returns it.
func (ps *ProxyServer) StopFlow() (*FlowRecording, error) {
	fr := ps.flow.Swap(nil)
	if fr == nil {
		return nil, ErrNoFlow
	}
	fr.mu.Lock()
	defer fr.mu.Unlock()
	rec := fr.rec
	rec.End = time.Now()
	return &rec, nil
}

// FlowStatusInfo is the running recording's progress, without its calls.
type FlowStatusInfo struct {
	Name          string    `json:"name"`
	Start         time.Time `json:"start"`
	Calls         int       `json:"calls"`
	CallsDropped  int       `json:"calls_dropped,omitempty"`
	BodiesDropped int       `json:"bodies_dropped,omitempty"`
	BodyBytes     int64     `json:"body_bytes"`
}

// FlowStatus reports the running recording's progress, or nil when none runs.
func (ps *ProxyServer) FlowStatus() *FlowStatusInfo {
	fr := ps.flow.Load()
	if fr == nil {
		return nil
	}
	fr.mu.Lock()
	defer fr.mu.Unlock()
	return &FlowStatusInfo{
		Name: fr.rec.Name, Start: fr.rec.Start, Calls: len(fr.rec.Calls),
		CallsDropped: fr.rec.CallsDropped, BodiesDropped: fr.rec.BodiesDropped,
		BodyBytes: fr.rec.BodyBytes,
	}
}

// Name returns the recording's name.
func (fr *FlowRecorder) Name() string {
	fr.mu.Lock()
	defer fr.mu.Unlock()
	return fr.rec.Name
}

// add appends one call, applying the call and body budgets.
func (fr *FlowRecorder) add(c FlowCall) {
	fr.mu.Lock()
	defer fr.mu.Unlock()
	if len(fr.rec.Calls) >= FlowMaxCalls {
		fr.rec.CallsDropped++
		return
	}
	if c.BodyTruncated {
		fr.rec.BodiesCut++
	}
	if n := int64(len(c.Body)); n > 0 {
		if fr.rec.BodyBytes+n > FlowMaxTotalBody {
			c.Body = ""
			c.BodyDropped = true
			fr.rec.BodiesDropped++
		} else {
			fr.rec.BodyBytes += n
		}
	}
	c.Seq = len(fr.rec.Calls)
	fr.rec.Calls = append(fr.rec.Calls, c)
}

// flowClassify decides whether a request belongs in a flow recording, and as
// what, from the browser's Fetch Metadata (Sec-Fetch-Dest). A request without
// Fetch Metadata (curl, a test client) is a call only when its response is
// JSON — respCT is consulted for that case alone. agnt's own routes never are.
func flowClassify(r *http.Request, respCT string) (kind string, ok bool) {
	if IsAgntRoute(r.URL.Path) {
		return "", false
	}
	dest, present := r.Header["Sec-Fetch-Dest"]
	if !present || len(dest) == 0 {
		if strings.Contains(strings.ToLower(respCT), "json") {
			return FlowKindCall, true
		}
		return "", false
	}
	switch strings.ToLower(strings.TrimSpace(dest[0])) {
	case "document", "iframe":
		return FlowKindNavigation, true
	case "empty":
		return FlowKindCall, true
	}
	return "", false
}

// flowCaptureWanted reports whether the response recorder should keep a flow
// body for r: a recording is running and r may be a call. Navigations keep no
// body. Decided before the response, so a request lacking Fetch Metadata is
// captured provisionally and judged on its content type afterwards.
func (ps *ProxyServer) flowCaptureWanted(r *http.Request) bool {
	if ps.flow.Load() == nil || IsAgntRoute(r.URL.Path) {
		return false
	}
	dest := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Dest")))
	return dest == "" || dest == "empty"
}

// recordFlow appends the finished transaction to the running recording.
func (ps *ProxyServer) recordFlow(r *http.Request, start time.Time, dur time.Duration, status int, reqBody string, rr *responseRecorder) {
	fr := ps.flow.Load()
	if fr == nil {
		return
	}
	ct := rr.Header().Get("Content-Type")
	kind, ok := flowClassify(r, ct)
	if !ok {
		return
	}
	c := FlowCall{
		Kind:            kind,
		Method:          r.Method,
		URL:             r.URL.RequestURI(),
		Page:            flowPage(r.Header.Get("Referer")),
		Start:           start,
		Duration:        dur,
		Status:          status,
		ContentType:     ct,
		ContentEncoding: rr.Header().Get("Content-Encoding"),
		Size:            rr.flowSize,
	}
	if kind == FlowKindCall {
		c.RequestBody = reqBody
		if rr.flowBody != nil {
			c.Body = rr.flowBody.String()
		}
		c.BodyTruncated = rr.flowTruncated
	} else {
		c.Page = r.URL.RequestURI()
	}
	fr.add(c)
}

// flowPage reduces a Referer to its path and query — the page a call came
// from. The origin is the proxy's own and carries nothing.
func flowPage(ref string) string {
	if ref == "" {
		return ""
	}
	if i := strings.Index(ref, "://"); i >= 0 {
		rest := ref[i+3:]
		if j := strings.IndexByte(rest, '/'); j >= 0 {
			return rest[j:]
		}
		return "/"
	}
	return ref
}
