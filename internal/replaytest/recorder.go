package replaytest

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// AssembleScenario builds a Scenario from a window of proxy log entries.
// Interaction entries become ordered Steps; HTTP entries become Recordings
// with response bodies out-of-lined into Blobs (blob:0, blob:1, ...). Paths
// are templated via TemplatePath, query keys are extracted (dropping the
// cache-buster "_"), and consecutive identical recordings are coalesced into
// one with an incremented Hits count.
//
// Steps always open with a navigate to the page the recording started on: the
// replay driver starts from a blank browser, so without it the first recorded
// click has no document to find its target in. Each step also asserts that the
// element the user touched next is present once it has run — the one check the
// log supports without a DOM snapshot. DOM signatures are captured by the first
// baseline replay (see Driver.RunSeed).
func AssembleScenario(name, baseURL string, entries []proxy.LogEntry) *Scenario {
	return Assemble(name, baseURL, entries, nil)
}

// Assemble is AssembleScenario with the proxy's replay recording (see
// proxy.ReplayRecording): when capture is non-nil, the app's own documents
// and data calls come from it (whole bodies, decoded, as the upstream sent
// them) and the traffic log's 10KB-capped HTTP entries are not used. Without
// one (a daemon that predates it), the log's entries are used: data calls
// only, since the log holds each document as the proxy rewrote it.
//
// Either way static assets are not recorded (proxy.ClassifyReplayCall):
// replay serves them live from the front end. A body that could not be
// decoded is recorded as Unreplayable with no body, never as a placeholder
// standing in for one.
func Assemble(name, baseURL string, entries []proxy.LogEntry, capture *proxy.ReplayRecording) *Scenario {
	sc := &Scenario{
		Name:       name,
		Version:    ScenarioVersion,
		BaseURL:    baseURL,
		RecordedAt: time.Now().UTC().Format(time.RFC3339),
		Blobs:      map[string]string{},
	}
	sc.Steps = []Step{{Kind: StepNavigate, Selector: startPath(entries, capture)}}
	// origins[i] is the event step i was made from (none for the navigate).
	origins := []*proxy.InteractionEvent{nil}
	events := orderedInteractions(entries)
	sc.Completeness = &RecordingCompleteness{LogOnly: capture == nil, Interactions: len(events)}
	for _, ev := range events {
		if addInteractionStep(sc, ev) {
			origins = append(origins, ev)
		}
	}
	blobN := 0
	addBlob := func(body string) string {
		ref := fmt.Sprintf("blob:%d", blobN)
		blobN++
		sc.Blobs[ref] = body
		return ref
	}
	// at[i] is when the request behind sc.Recordings[i] was made (zero:
	// unknown), for stepExpectations.
	var at []time.Time
	if capture != nil {
		sc.Completeness.CallsDropped = capture.CallsDropped
		sc.Completeness.BodiesDropped = capture.BodiesDropped
		sc.Completeness.InFlight = capture.InFlight
		sc.Recordings = sc.captureRecordings(capture, addBlob)
		for _, c := range capture.Calls {
			at = append(at, c.Time)
		}
	}
	for _, e := range entries {
		switch e.Type {
		case proxy.LogTypeHTTP:
			h := e.HTTP
			if h == nil || capture != nil {
				continue
			}
			if rec, ok := sc.logRecording(h, addBlob); ok {
				sc.Recordings = append(sc.Recordings, rec)
				at = append(at, e.Timestamp())
			}
		case proxy.LogTypeReplayCapture:
			// A cross-origin response the page reported. One from an untrusted
			// connection never becomes a fixture (the proxy drops those frames;
			// this is the second fence).
			rc := e.ReplayCapture
			if rc == nil || e.Untrusted || rc.Method == "" || rc.URL == "" {
				continue
			}
			path, keys := splitPathQuery(rc.URL)
			origin := originOf(rc.URL)
			// The app's own backend reached by an absolute URL while the page
			// was viewed through the proxy: at replay the page is served from
			// that origin, so it is a same-origin call there.
			if origin == originOf(baseURL) {
				origin = ""
			}
			// With a proxy capture, the app's own calls are already there.
			if origin == "" && capture != nil {
				continue
			}
			ref := addBlob(rc.Body)
			var headers map[string]string
			if rc.ContentType != "" {
				headers = map[string]string{"Content-Type": rc.ContentType}
			}
			sc.Recordings = append(sc.Recordings, Recording{
				Match:          MatchKey{Method: strings.ToUpper(rc.Method), Path: TemplatePath(path), QueryKeys: keys, Origin: origin, Query: queryValuesOf(rc.URL)},
				Kind:           KindData,
				RequestBodySig: rc.RequestBodySig,
				Status:         rc.Status,
				Headers:        headers,
				BodyRef:        ref,
				Hits:           1,
				Truncated:      rc.Truncated,
			})
			at = append(at, e.Timestamp())
		}
	}
	for i := 0; i+1 < len(sc.Steps); i++ {
		next := sc.Steps[i+1]
		target := next.Selector
		if next.Submitter != "" {
			target = next.Submitter
		}
		sc.Steps[i].Assertions = []Assertion{{Selector: target, Type: AssertPresent}}
	}
	markNavigations(sc, origins, capture)
	stepExpectations(sc, origins, at)
	coalesceHits(sc)
	return sc
}

// stepExpectations gives each step the requests the recording saw made after
// it began and before the next step began (Step.Expects): replay waits for
// them. A step begins when its interaction did (InteractionEvent.StartTime:
// the pointerdown of a click, the focus or first keystroke of a typed
// value), since a page can start requests then, before the event the step
// is made from. A start before the previous step's event overlaps that
// step's interaction (a focus that came with a click into the field) and is
// not used: the requests after that event are the previous step's. Without
// a usable start, a step begins at its event's page time. The opening navigate's window starts at the first request. A step
// whose time is unknown (an event from an older page script) gets none, and
// its requests fall to the step before. The page's clock and the proxy's
// are the same machine's.
func stepExpectations(sc *Scenario, origins []*proxy.InteractionEvent, at []time.Time) {
	if len(origins) != len(sc.Steps) || len(at) != len(sc.Recordings) {
		return
	}
	pageTime := func(ms float64) time.Time { return time.UnixMicro(int64(ms * 1000)) }
	starts := make([]time.Time, len(sc.Steps))
	var prevEvent time.Time
	for i := 1; i < len(sc.Steps); i++ {
		ev := origins[i]
		if ev == nil || ev.PageTime <= 0 {
			continue
		}
		start := pageTime(ev.PageTime)
		if ev.StartTime > 0 && ev.StartTime < ev.PageTime && !pageTime(ev.StartTime).Before(prevEvent) {
			start = pageTime(ev.StartTime)
		}
		starts[i] = start
		prevEvent = pageTime(ev.PageTime)
	}
	// owner is the step whose window holds t: the last known start at or
	// before it, the opening navigate for anything before every start.
	owner := func(t time.Time) int {
		o := 0
		for i := 1; i < len(starts); i++ {
			if !starts[i].IsZero() && !t.Before(starts[i]) {
				o = i
			}
		}
		return o
	}
	first := map[int]time.Time{}
	type item struct {
		step int
		rec  *Recording
		t    time.Time
	}
	var items []item
	for i, t := range at {
		if t.IsZero() {
			continue
		}
		o := owner(t)
		items = append(items, item{o, &sc.Recordings[i], t})
		if f, ok := first[o]; !ok || t.Before(f) {
			first[o] = t
		}
	}
	if starts[0].IsZero() {
		starts[0] = first[0]
	}
	for _, it := range items {
		st := &sc.Steps[it.step]
		after := it.t.Sub(starts[it.step]).Milliseconds()
		if after < 0 {
			after = 0
		}
		m := it.rec.Match
		k := servedKey(m.Method, m.Origin, m.Path)
		found := false
		for j := range st.Expects {
			if st.Expects[j].key() == k {
				st.Expects[j].Count++
				st.Expects[j].AfterMs = max(st.Expects[j].AfterMs, after)
				found = true
				break
			}
		}
		if !found {
			st.Expects = append(st.Expects, ExpectedRequest{Method: m.Method, Path: m.Path, Origin: m.Origin, Count: 1, AfterMs: after})
		}
	}
}

// requestBodyNotCaptured starts the proxy's marker for a request body it did
// not read (chunked, or over its cap): there is no body to match on.
const requestBodyNotCaptured = "[request body not captured"
const missingRequestBody = "request body not captured; cannot match this request"

// captureRecordings turns the proxy's replay recording into recordings. The
// browser reached the app through the proxy, so a URL in a body or header
// may name the proxy's origin or carry its frame marker; both are rewritten
// to what the page sees at replay (scrubProxyRefs).
func (sc *Scenario) captureRecordings(capture *proxy.ReplayRecording, addBlob func(string) string) []Recording {
	target := originOf(sc.BaseURL)
	if target == "" {
		target = originOf(capture.TargetURL)
	}
	scrub := func(s string) string { return scrubProxyRefs(s, capture.ProxyOrigins, target) }
	var out []Recording
	for _, c := range capture.Calls {
		kind := KindData
		if c.Kind == proxy.ReplayKindDocument {
			kind = KindDocument
		}
		path, keys := splitPathQuery(c.URL)
		headers := map[string]string{}
		for k, v := range c.Headers {
			if strings.EqualFold(k, "Content-Encoding") || strings.EqualFold(k, "Content-Length") || strings.EqualFold(k, "Transfer-Encoding") {
				continue
			}
			headers[k] = scrub(v)
		}
		rec := Recording{
			Match:        MatchKey{Method: strings.ToUpper(c.Method), Path: TemplatePath(path), QueryKeys: keys, Query: queryValuesOf(scrub(c.URL))},
			Kind:         kind,
			Status:       c.Status,
			Headers:      headers,
			Hits:         1,
			Truncated:    c.BodyTruncated,
			Unreplayable: c.Undecodable,
		}
		if strings.HasPrefix(c.RequestBody, requestBodyNotCaptured) {
			sc.Completeness.RequestBodiesUnavailable++
			rec.Unreplayable = missingRequestBody
		} else if c.RequestBody != "" {
			body := scrub(c.RequestBody)
			rec.RequestBody = body
			rec.RequestContentType = c.RequestContentType
			rec.RequestBodySig = bodySig(body)
		}
		body := c.Body
		if c.BodyBase64 {
			rec.BodyEncoding = "base64"
		} else {
			body = scrub(body)
		}
		if c.Undecodable != "" {
			body = ""
		}
		rec.BodyRef = addBlob(body)
		out = append(out, rec)
	}
	return out
}

// logRecording turns a traffic-log HTTP entry into a data recording, for a
// recording made without the proxy's replay capture. Documents and static
// assets are not recorded from the log (ok false): the log holds a document
// as the proxy rewrote it, so replay loads documents live for such a
// scenario. A body the log did not capture (a content-encoded or binary one,
// logged as a placeholder) is Unreplayable.
func (sc *Scenario) logRecording(h *proxy.HTTPLogEntry, addBlob func(string) string) (Recording, bool) {
	path, keys := splitPathQuery(h.URL)
	if proxy.ClassifyReplayCall(h.URL, h.RequestHeaders, headerOf(h.ResponseHeaders, "Content-Type")) != proxy.ReplayKindData {
		return Recording{}, false
	}
	rec := Recording{
		Match:     MatchKey{Method: h.Method, Path: TemplatePath(path), QueryKeys: keys, Query: queryValuesOf(h.URL)},
		Kind:      KindData,
		Status:    h.StatusCode,
		Headers:   h.ResponseHeaders,
		Hits:      1,
		Truncated: h.ResponseBodyIncomplete,
	}
	if strings.HasPrefix(h.RequestBody, requestBodyNotCaptured) {
		sc.Completeness.RequestBodiesUnavailable++
		rec.Unreplayable = missingRequestBody
	} else if h.RequestBody != "" {
		rec.RequestBody = h.RequestBody
		rec.RequestContentType = headerOf(h.RequestHeaders, "Content-Type")
		rec.RequestBodySig = bodySig(h.RequestBody)
	}
	body := h.ResponseBody
	switch {
	case logBodyPlaceholder.MatchString(body):
		rec.Unreplayable = "the traffic log did not capture this body (" + strings.Trim(body, "[]") + ")"
		rec.Truncated = false
		body = ""
	case h.ResponseBodyIncomplete:
		body = strings.TrimSuffix(body, proxy.TruncatedBodySuffix)
	}
	rec.BodyRef = addBlob(body)
	return rec, true
}

// logBodyPlaceholder matches the traffic log's stand-in for a body it did not
// keep ("[content-encoded gzip body not captured: 796 bytes]").
var logBodyPlaceholder = regexp.MustCompile(`^\[[^\]]* body not captured: [0-9]+ bytes\]$`)

func headerOf(h map[string]string, name string) string {
	for k, v := range h {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}

// frameMarkerRe finds the proxy's content-frame marker in a URL, plain or
// URL-encoded (as in a form field that carries a callback URL).
var (
	frameMarkerRe        = regexp.MustCompile(`(\?|&amp;|&)__devtool_frame=[A-Za-z0-9_-]*(&amp;|&)?`)
	frameMarkerEncodedRe = regexp.MustCompile(`(?i)(%3F|%26)__devtool_frame%3D[A-Za-z0-9_-]*(%26)?`)
)

// scrubProxyRefs rewrites what recording through the proxy left in a body or
// header: the proxy's origin becomes the app's (target), and the
// content-frame marker is removed with its separator. A query that began with
// the marker keeps its "?" for the parameter after it, and loses it when the
// marker was its only parameter.
func scrubProxyRefs(s string, proxyOrigins []string, target string) string {
	if s == "" {
		return s
	}
	if target != "" {
		for _, o := range proxyOrigins {
			if o == "" || o == target {
				continue
			}
			s = strings.ReplaceAll(s, o, target)
			s = strings.ReplaceAll(s, url.QueryEscape(o), url.QueryEscape(target))
		}
	}
	if strings.Contains(s, "__devtool_frame") {
		s = dropMarker(frameMarkerRe, s, "?")
		s = dropMarker(frameMarkerEncodedRe, s, "%3f")
	}
	return s
}

// dropMarker removes each match of re (groups: the separator before the
// marker, the one after it, if any). The marker leaves the separator that
// joins what was around it: "?" before a following parameter, the following
// "&" after an earlier one, nothing at the end of the query.
func dropMarker(re *regexp.Regexp, s, query string) string {
	return re.ReplaceAllStringFunc(s, func(m string) string {
		g := re.FindStringSubmatch(m)
		before, after := g[1], g[2]
		switch {
		case after == "":
			return ""
		case strings.EqualFold(before, query):
			return before
		default:
			return after
		}
	})
}

// orderedInteractions returns the log's interaction events in the order the
// user performed them: by the page's own stamp (PageTime, then Seq), taken
// when the event happened. Log order is when the proxy received a batch, and a
// debounced input is recorded after a click that followed it. Events without a
// stamp (an older page script) keep their log order among themselves.
func orderedInteractions(entries []proxy.LogEntry) []*proxy.InteractionEvent {
	var evs []*proxy.InteractionEvent
	for _, e := range entries {
		if e.Type == proxy.LogTypeInteraction && e.Interaction != nil {
			evs = append(evs, e.Interaction)
		}
	}
	sort.SliceStable(evs, func(i, j int) bool {
		a, b := evs[i], evs[j]
		if a.PageTime == 0 || b.PageTime == 0 {
			return false
		}
		if a.PageTime != b.PageTime {
			return a.PageTime < b.PageTime
		}
		return a.Seq < b.Seq
	})
	return evs
}

// addInteractionStep appends the step that replays ev, if it has one.
//
// One user submit is one step. Clicking a submit button fires a click and
// then the form's submit: the pair becomes a single submit step that names
// the button as its Submitter, and replay clicks it. A submit with no click
// before it (Enter in a field) is a submit step without one.
//
// It reports whether ev started a new step (rather than updating the last).
func addInteractionStep(sc *Scenario, ev *proxy.InteractionEvent) bool {
	kind, ok := mapInteractionKind(ev.EventType)
	sel := ev.Target.Selector
	if (kind == StepClick || kind == StepInput) && ev.Target.ReplaySelector != "" {
		// The page's replay name for a click (a role and visible name, or a
		// short text) or a typed field (its role and label), where the CSS
		// selector is a position.
		sel = ev.Target.ReplaySelector
	}
	if !ok || sel == "" {
		return false
	}
	// A checkbox or radio fires input after its click; replay clicks it, and
	// typing its value attribute into it would be a second, wrong step. A
	// current page script does not send the input; an older one does.
	if kind == StepInput && isToggleTarget(ev.Target) {
		return false
	}
	// A scenario is a file, often committed: a password never goes into it,
	// recorded (record-passwords) or not. Replay takes it from fields/field_env.
	value := ev.Value
	if ev.Password {
		value = ""
	}
	last := &sc.Steps[len(sc.Steps)-1]
	// The page reports the field's whole value on every keystroke;
	// keep only the last one so replay types it once.
	if kind == StepInput && last.Kind == StepInput && last.Selector == sel {
		last.Value = value
		return false
	}
	if kind == StepSubmit && last.Kind == StepClick && clickSubmitted(last.Selector, sel, ev.Submitter) {
		last.Kind = StepSubmit
		last.Submitter = last.Selector
		if ev.Submitter != "" {
			last.Submitter = ev.Submitter
		}
		last.Selector = sel
		last.Value = ""
		return false
	}
	sc.Steps = append(sc.Steps, Step{
		Index:     len(sc.Steps),
		Kind:      kind,
		Selector:  sel,
		Value:     value,
		Submitter: ev.Submitter,
	})
	return true
}

// markNavigations sets Navigation on each click or submit step the
// recording saw start one, from the page's own stamps (origins[i] is the
// event step i was made from):
//
//   - The next step's event happened in another document (InteractionEvent.
//     Doc): the step loaded a new page. Its path is where the next step's
//     event happened.
//   - The same document, on another path (InteractionEvent.Href): a
//     client-side route change.
//
// The last step has no next event. It loaded a page when the proxy recorded
// a GET document after it happened (ReplayCall.Time against the page's
// PageTime: the browser's and the proxy's clocks, one machine when the proxy
// is local); the path is the last such document's. Events from an older
// page script carry no Doc and mark nothing: replay then does not wait.
func markNavigations(sc *Scenario, origins []*proxy.InteractionEvent, capture *proxy.ReplayRecording) {
	if len(origins) != len(sc.Steps) {
		return
	}
	for i := 1; i < len(sc.Steps); i++ {
		st := &sc.Steps[i]
		cur := origins[i]
		if cur == nil || cur.Doc == "" || (st.Kind != StepClick && st.Kind != StepSubmit) {
			continue
		}
		if i+1 < len(sc.Steps) {
			next := origins[i+1]
			if next == nil || next.Doc == "" {
				continue
			}
			nextPath := scrubProxyRefs(next.Href, nil, "")
			switch {
			case next.Doc != cur.Doc:
				st.Navigation = &StepNavigation{Kind: NavDocument, Path: nextPath}
			case nextPath != "" && pathOnly(nextPath) != pathOnly(scrubProxyRefs(cur.Href, nil, "")):
				st.Navigation = &StepNavigation{Kind: NavSameDocument, Path: nextPath}
			}
			continue
		}
		if capture == nil || cur.PageTime <= 0 {
			continue
		}
		at := time.UnixMilli(int64(cur.PageTime))
		for _, c := range capture.Calls {
			if c.Kind == proxy.ReplayKindDocument && c.Method == "GET" && c.Time.After(at) {
				st.Navigation = &StepNavigation{Kind: NavDocument, Path: scrubProxyRefs(c.URL, nil, "")}
			}
		}
	}
}

// isToggleTarget reports whether t is a checkbox or radio input.
func isToggleTarget(t proxy.InteractionTarget) bool {
	if !strings.EqualFold(t.Tag, "input") {
		return false
	}
	typ := strings.ToLower(t.Attributes["type"])
	return typ == "checkbox" || typ == "radio"
}

// clickSubmitted reports whether a click on clickSel is what submitted the
// form formSel: it hit the submitter the page named (or an element inside
// it), or, from a page script that names none, an element inside the form.
func clickSubmitted(clickSel, formSel, submitter string) bool {
	if submitter != "" {
		return clickSel == submitter || strings.HasPrefix(clickSel, submitter+" ")
	}
	return strings.HasPrefix(clickSel, formSel+" ")
}

// startPath returns the path (with query) of the page the recording began on:
// the page of the first interaction, else the first document recorded, else
// the site root. The proxy's frame marker is removed.
func startPath(entries []proxy.LogEntry, capture *proxy.ReplayRecording) string {
	// The first recorded document is where the flow began. Interaction URLs
	// come second: they are read when a batch is flushed, so a batch sent after
	// a client-side navigation (router.push) carries the page the flow moved
	// to, not the one its first steps ran on.
	if capture != nil {
		for _, c := range capture.Calls {
			if c.Kind == proxy.ReplayKindDocument && c.Method == "GET" {
				return scrubProxyRefs(c.URL, nil, "")
			}
		}
	}
	for _, e := range entries {
		raw := ""
		switch {
		case e.Type == proxy.LogTypeInteraction && e.Interaction != nil:
			raw = e.Interaction.URL
		case capture == nil && e.Type == proxy.LogTypeHTTP && e.HTTP != nil && e.HTTP.Method == "GET" && isHTML(e.HTTP.ResponseHeaders):
			raw = e.HTTP.URL
		}
		if raw == "" {
			continue
		}
		if u, err := url.Parse(raw); err == nil && u.Path != "" {
			return scrubProxyRefs(u.RequestURI(), nil, "")
		}
	}
	return "/"
}

func isHTML(headers map[string]string) bool {
	for k, v := range headers {
		if strings.EqualFold(k, "Content-Type") {
			return strings.HasPrefix(strings.ToLower(strings.TrimSpace(v)), "text/html")
		}
	}
	return false
}

// mapInteractionKind maps a recorded browser event to the step that replays
// it. ok is false for events with no replayable action (scroll, focus, blur,
// mousemove, bare keydown): they are dropped rather than replayed as something
// they were not.
func mapInteractionKind(k string) (kind StepKind, ok bool) {
	switch strings.ToLower(k) {
	case "click", "dblclick", "contextmenu":
		return StepClick, true
	case "input", "change":
		return StepInput, true
	case "submit":
		return StepSubmit, true
	default:
		return "", false
	}
}

// splitPathQuery extracts a leading-slash path and the sorted-by-appearance
// set of query keys from a raw URL or path. Scheme+host are stripped so the
// resulting path is always a leading-slash path. The cache-buster "_" key is
// dropped.
func splitPathQuery(rawURL string) (string, []string) {
	path := rawURL
	query := ""
	if u, err := url.Parse(rawURL); err == nil && (u.Path != "" || u.Host != "") {
		path = u.Path
		if path == "" {
			path = "/"
		}
		query = u.RawQuery
	} else if i := strings.IndexByte(rawURL, '?'); i >= 0 {
		path = rawURL[:i]
		query = rawURL[i+1:]
	}
	var keys []string
	if query != "" {
		if vals, err := url.ParseQuery(query); err == nil {
			for k := range vals {
				if k != "_" {
					keys = append(keys, k)
				}
			}
		}
	}
	return path, keys
}

// originOf returns "scheme://host[:port]" of an absolute URL, lowercased, or
// "" for a relative one. The replay worker's originOf mirrors it.
func originOf(rawURL string) string {
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return ""
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
}

// RecordingStats summarises a scenario's recordings for the `stop` report:
// how many are the app's own calls (and of those, documents), how many went to
// another origin, which keys hold a body that is not the whole response, and
// which cannot be replayed at all.
type RecordingStats struct {
	SameOrigin   int      `json:"same_origin"`
	Documents    int      `json:"documents"`
	External     int      `json:"external"`
	Truncated    []string `json:"truncated,omitempty"`
	Unreplayable []string `json:"unreplayable,omitempty"`
	// StaticSkipped counts static assets the recording saw and did not keep
	// (replay serves them live); set by the caller from the proxy capture.
	StaticSkipped int `json:"static_skipped,omitempty"`
	// Canceled counts requests the page canceled while recording (an
	// aborted fetch); not recorded. Set by the caller from the proxy capture.
	Canceled int `json:"canceled,omitempty"`
}

// Stats counts sc's recordings by kind and lists the truncated and
// unreplayable ones by key.
func (sc *Scenario) Stats() RecordingStats {
	var st RecordingStats
	for _, r := range sc.Recordings {
		if r.Match.Origin != "" {
			st.External++
		} else {
			st.SameOrigin++
		}
		if r.Kind == KindDocument {
			st.Documents++
		}
		if r.Truncated {
			st.Truncated = append(st.Truncated, recKey(r))
		}
		if r.Unreplayable != "" {
			st.Unreplayable = append(st.Unreplayable, recKey(r)+": "+r.Unreplayable)
		}
	}
	return st
}

func bodySig(body string) string {
	if body == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(body))
	return hex.EncodeToString(sum[:8])
}

func coalesceHits(sc *Scenario) {
	if len(sc.Recordings) >= 2 {
		out := sc.Recordings[:1]
		for _, r := range sc.Recordings[1:] {
			last := &out[len(out)-1]
			if recKey(*last) == recKey(r) && sameQuery(last.Match.Query, r.Match.Query) && last.Kind == r.Kind && last.Unreplayable == r.Unreplayable && sc.Blobs[last.BodyRef] == sc.Blobs[r.BodyRef] {
				last.Hits++
				continue
			}
			out = append(out, r)
		}
		sc.Recordings = out
	}
	gcOrphanBlobs(sc)
}

// gcOrphanBlobs removes entries from sc.Blobs that no surviving Recording
// references. coalesceHits drops duplicate Recordings but leaves their
// BodyRef out of the survivor list — without this, sc.Blobs accumulates one
// orphaned entry per coalesced duplicate, growing the persisted scenario
// file with response bodies nothing will ever read again.
func gcOrphanBlobs(sc *Scenario) {
	if len(sc.Blobs) == 0 {
		return
	}
	live := make(map[string]bool, len(sc.Recordings))
	for _, r := range sc.Recordings {
		live[r.BodyRef] = true
	}
	for ref := range sc.Blobs {
		if !live[ref] {
			delete(sc.Blobs, ref)
		}
	}
}
