package replaytest

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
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
	sc := &Scenario{
		Name:       name,
		Version:    ScenarioVersion,
		BaseURL:    baseURL,
		RecordedAt: time.Now().UTC().Format(time.RFC3339),
		Blobs:      map[string]string{},
	}
	sc.Steps = []Step{{Kind: StepNavigate, Selector: startPath(entries)}}
	for _, ev := range orderedInteractions(entries) {
		addInteractionStep(sc, ev)
	}
	blobN := 0
	for _, e := range entries {
		switch e.Type {
		case proxy.LogTypeHTTP:
			h := e.HTTP
			if h == nil {
				continue
			}
			path, keys := splitPathQuery(h.URL)
			ref := fmt.Sprintf("blob:%d", blobN)
			blobN++
			body := h.ResponseBody
			if h.ResponseBodyIncomplete {
				body = strings.TrimSuffix(body, proxy.TruncatedBodySuffix)
			}
			sc.Blobs[ref] = body
			sc.Recordings = append(sc.Recordings, Recording{
				Match:          MatchKey{Method: h.Method, Path: TemplatePath(path), QueryKeys: keys},
				RequestBodySig: bodySig(h.RequestBody),
				Status:         h.StatusCode,
				Headers:        h.ResponseHeaders,
				BodyRef:        ref,
				Hits:           1,
				Truncated:      h.ResponseBodyIncomplete,
			})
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
			ref := fmt.Sprintf("blob:%d", blobN)
			blobN++
			sc.Blobs[ref] = rc.Body
			var headers map[string]string
			if rc.ContentType != "" {
				headers = map[string]string{"Content-Type": rc.ContentType}
			}
			sc.Recordings = append(sc.Recordings, Recording{
				Match:          MatchKey{Method: strings.ToUpper(rc.Method), Path: TemplatePath(path), QueryKeys: keys, Origin: origin},
				RequestBodySig: rc.RequestBodySig,
				Status:         rc.Status,
				Headers:        headers,
				BodyRef:        ref,
				Hits:           1,
				Truncated:      rc.Truncated,
			})
		}
	}
	for i := 0; i+1 < len(sc.Steps); i++ {
		sc.Steps[i].Assertions = []Assertion{{Selector: sc.Steps[i+1].Selector, Type: AssertPresent}}
	}
	coalesceHits(sc)
	return sc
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
func addInteractionStep(sc *Scenario, ev *proxy.InteractionEvent) {
	kind, ok := mapInteractionKind(ev.EventType)
	if !ok || ev.Target.Selector == "" {
		return
	}
	last := &sc.Steps[len(sc.Steps)-1]
	// The page reports the field's whole value on every keystroke;
	// keep only the last one so replay types it once.
	if kind == StepInput && last.Kind == StepInput && last.Selector == ev.Target.Selector {
		last.Value = ev.Value
		return
	}
	if kind == StepSubmit && last.Kind == StepClick && clickSubmitted(last.Selector, ev.Target.Selector, ev.Submitter) {
		last.Kind = StepSubmit
		last.Submitter = last.Selector
		if ev.Submitter != "" {
			last.Submitter = ev.Submitter
		}
		last.Selector = ev.Target.Selector
		last.Value = ""
		return
	}
	sc.Steps = append(sc.Steps, Step{
		Index:     len(sc.Steps),
		Kind:      kind,
		Selector:  ev.Target.Selector,
		Value:     ev.Value,
		Submitter: ev.Submitter,
	})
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
// the page of the first interaction, else the first HTML document fetched, else
// the site root.
func startPath(entries []proxy.LogEntry) string {
	for _, e := range entries {
		raw := ""
		switch {
		case e.Type == proxy.LogTypeInteraction && e.Interaction != nil:
			raw = e.Interaction.URL
		case e.Type == proxy.LogTypeHTTP && e.HTTP != nil && e.HTTP.Method == "GET" && isHTML(e.HTTP.ResponseHeaders):
			raw = e.HTTP.URL
		}
		if raw == "" {
			continue
		}
		if u, err := url.Parse(raw); err == nil && u.Path != "" {
			return u.RequestURI()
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
// how many are the app's own calls, how many went to another origin, and which
// keys hold a body that is not the whole response.
type RecordingStats struct {
	SameOrigin int      `json:"same_origin"`
	External   int      `json:"external"`
	Truncated  []string `json:"truncated,omitempty"`
}

// Stats counts sc's recordings by kind and lists the truncated ones by key.
func (sc *Scenario) Stats() RecordingStats {
	var st RecordingStats
	for _, r := range sc.Recordings {
		if r.Match.Origin != "" {
			st.External++
		} else {
			st.SameOrigin++
		}
		if r.Truncated {
			st.Truncated = append(st.Truncated, recKey(r))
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
			if recKey(*last) == recKey(r) && sc.Blobs[last.BodyRef] == sc.Blobs[r.BodyRef] {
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
