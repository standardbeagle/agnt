package replaytest

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

type StepKind string

const (
	StepNavigate StepKind = "navigate"
	StepClick    StepKind = "click"
	StepInput    StepKind = "input"
	StepSubmit   StepKind = "submit"
)

type AssertType string

const (
	AssertText    AssertType = "text"
	AssertPresent AssertType = "present"
)

type Assertion struct {
	Selector string     `json:"selector"`
	Type     AssertType `json:"type"`
	Expect   string     `json:"expect"`
	Mask     bool       `json:"mask"`
}

type Step struct {
	Index    int      `json:"index"`
	Kind     StepKind `json:"kind"`
	Selector string   `json:"selector"`
	Value    string   `json:"value,omitempty"`
	// Submitter is, on a submit step, the button the user clicked to submit
	// the form: replay clicks it, so the page's click and submit handlers run
	// as they did. Empty for a form submitted with Enter: replay calls the
	// form's requestSubmit().
	Submitter string `json:"submitter,omitempty"`
	// DOMSkeleton is the page's structural skeleton once the step has run
	// (DOMSkeleton in domsig.go), captured by the first baseline replay and
	// compared by similarity on later runs.
	DOMSkeleton []string `json:"dom_skeleton,omitempty"`
	// DOMSignature is the exact markup hash of a scenario saved before
	// skeletons. It is no longer compared: the baseline lane replaces it
	// with a skeleton.
	DOMSignature string      `json:"dom_signature,omitempty"`
	Assertions   []Assertion `json:"assertions"`
	// Navigation is, on a click or submit, the navigation the recording saw
	// it start: replay waits for it before the next step
	// (Driver.waitNavigation), so that step acts on the new page and not on
	// the old one still showing. Nil when the step stayed on its page, or in
	// a scenario recorded before steps carried it: replay does not wait.
	Navigation *StepNavigation `json:"navigation,omitempty"`
	// Expects are the requests the recording saw follow this step before
	// the next one began (a click that starts a crawl, a page's delayed
	// fetches), one entry per recording key. Replay waits after the step,
	// bounded (expectWait), until they have been served, so the next step
	// and the step's checks see what they saw. Empty in a scenario recorded
	// before steps carried it: replay settles for 300 ms, as it did.
	Expects []ExpectedRequest `json:"expects,omitempty"`
}

// ExpectedRequest is a request the recording saw follow a step, matched by
// the recording it was answered from (method, origin, templated path).
type ExpectedRequest struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	Origin string `json:"origin,omitempty"`
	// Count is how many such requests followed the step.
	Count int `json:"count"`
	// AfterMs is how long after the step the last of them was made.
	AfterMs int64 `json:"after_ms"`
}

// key is the request's recording key, as replay counts what it served.
func (e ExpectedRequest) key() string { return servedKey(e.Method, e.Origin, e.Path) }

func (e ExpectedRequest) String() string {
	s := e.Method + " " + e.Origin + e.Path
	if e.Count > 1 {
		s += fmt.Sprintf(" (x%d)", e.Count)
	}
	return s
}

// servedKey names a recording by method, origin and templated path.
func servedKey(method, origin, path string) string { return method + " " + origin + path }

// Navigation kinds.
const (
	// NavDocument is a new document: a link, a form post and its redirect.
	NavDocument = "document"
	// NavSameDocument is a client-side route change (history.pushState).
	NavSameDocument = "same_document"
)

// StepNavigation is the navigation a step started.
type StepNavigation struct {
	Kind string `json:"kind"`
	// Path is the path (and query) the page was on afterwards.
	Path string `json:"path"`
}

type MatchKey struct {
	Method    string   `json:"method"`
	Path      string   `json:"path"`
	QueryKeys []string `json:"query_keys"`
	// Query is the request's query values (redacted like a body), kept
	// since replay compares them (query.go). Empty in a recording made
	// before: it matches on QueryKeys alone.
	Query map[string][]string `json:"query,omitempty"`
	// Origin ("https://api.example.com") is set for a call to another origin
	// than the app's: a third-party API, or an API on another port. Such a
	// call matches only a recording of the same origin, so a third party's
	// /items never answers the app's own /items. Empty for the app's own
	// calls, which match by path whatever origin the page is served from.
	Origin string `json:"origin,omitempty"`
}

// Recording kinds. A scenario recorded before kinds existed has none: its
// recordings are data calls, and its documents are loaded live.
const (
	KindDocument = "document"
	KindData     = "data"
)

type Recording struct {
	Match MatchKey `json:"match"`
	// Kind is "document" (a navigation: replay serves the page itself) or
	// "data" (an API or data call, React Server Components included).
	// Empty in a scenario recorded before kinds existed.
	Kind           string `json:"kind,omitempty"`
	RequestBodySig string `json:"request_body_sig,omitempty"`
	// RequestBody is the request body as sent (after redaction), for a
	// method that sends one. Replay matches a form or JSON body by its
	// content, field by field, and a field redaction rewrote matches any
	// value: the page posts back what it was served, and what it was served
	// was redacted too (a CSRF token). Empty: the body is matched by
	// RequestBodySig, or not at all.
	RequestBody        string            `json:"request_body,omitempty"`
	RequestContentType string            `json:"request_content_type,omitempty"`
	Status             int               `json:"status"`
	Headers            map[string]string `json:"headers"`
	BodyRef            string            `json:"body_ref"`
	// BodyEncoding is "base64" when the body's bytes are not text.
	BodyEncoding string `json:"body_encoding,omitempty"`
	Hits         int    `json:"hits"`
	// Unreplayable says why this response cannot be served (its body could
	// not be decoded or kept). Replay fails the run, naming it, when the
	// page asks for it.
	Unreplayable string `json:"unreplayable,omitempty"`
	// Truncated marks a body that is not the whole response: over the
	// proxy's replay recording cap (2 MB decoded), or over the page's 32KB
	// for a cross-origin one, or over the traffic log's 10KB in a scenario
	// recorded from the log. Replay serves what was kept, which an app
	// parsing JSON will usually reject.
	Truncated bool `json:"truncated,omitempty"`
}

// RecordingCompleteness describes capture before coalescing or editing. A log
// drop can cost interaction history; the proxy cannot identify the lost types.
type RecordingCompleteness struct {
	LogOnly                  bool  `json:"log_only,omitempty"`
	Interactions             int   `json:"interactions"`
	LogEntriesDropped        int64 `json:"log_entries_dropped"`
	CallsDropped             int   `json:"calls_dropped"`
	BodiesDropped            int   `json:"bodies_dropped"`
	RequestBodiesUnavailable int   `json:"request_bodies_unavailable"`
	InFlight                 int   `json:"in_flight"`
}

type Scenario struct {
	Name       string            `json:"name"`
	Version    int               `json:"version"`
	RecordedAt string            `json:"recorded_at"`
	LogWarning string            `json:"log_warning,omitempty"`
	BaseURL    string            `json:"base_url"`
	Steps      []Step            `json:"steps"`
	Recordings []Recording       `json:"recordings"`
	Blobs      map[string]string `json:"blobs"`
	// Absent for scenarios recorded before these counts were kept.
	Completeness *RecordingCompleteness `json:"completeness,omitempty"`
	// DOMSimilarity is the skeleton similarity (0-1) a step needs; zero
	// means DefaultDOMSimilarity.
	DOMSimilarity float64 `json:"dom_similarity,omitempty"`
	// IgnoreBodyFields names request-body fields whose values replay does
	// not compare (the field must still be there): a bare name ("nonce")
	// at any depth, or a dot path from the body's root ("meta.sentAt").
	// Clearly volatile values are ignored without it (volatileBodyValue).
	IgnoreBodyFields []string `json:"ignore_body_fields,omitempty"`
	// IgnoreQuery names query parameters whose values replay does not
	// compare (the key must still be there). Cache-busters, asset versions
	// and nonces are ignored without it (queryIgnored).
	IgnoreQuery []string `json:"ignore_query,omitempty"`
	// IgnoreErrors are substrings of page errors that do not fail a run,
	// in addition to DefaultIgnoredErrors (page_errors.go).
	IgnoreErrors []string `json:"ignore_errors,omitempty"`
}

// domThreshold is the similarity a step's skeleton needs.
func (s *Scenario) domThreshold() float64 {
	if s.DOMSimilarity > 0 && s.DOMSimilarity <= 1 {
		return s.DOMSimilarity
	}
	return DefaultDOMSimilarity
}

// ScenarioVersion is the version a new recording is written with. Version 2
// changed which path segments are templated (see TemplatePath); a scenario
// saved at version 1 or earlier keeps the rule it was recorded with, so its
// stored keys are never re-templated (TemplatePathFor).
const ScenarioVersion = 2

// legacyIDSegment is the version-1 rule: pure digits, or any segment of 12 or
// more letters, digits and dashes. It also templated plain words, so
// /api/conversations became /api/:id. Kept only to replay scenarios saved
// with it.
var legacyIDSegment = regexp.MustCompile(`^([0-9]+|[0-9a-zA-Z-]{12,})$`)

var (
	digitsSegment = regexp.MustCompile(`^[0-9]+$`)
	uuidSegment   = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	// tokenSegment is the alphabet of an opaque id: hex, base62, ULID, cuid,
	// nanoid. A segment in it is an id only when it also mixes in digits
	// (isOpaqueID), so a plain word never is.
	tokenSegment = regexp.MustCompile(`^[0-9A-Za-z_-]{8,}$`)
)

// isOpaqueID reports whether seg looks like a generated identifier: 8 or more
// id characters with at least two digits and one letter
// ("cmxhexhxv001toth0dwgijga1", "64b7f0c2e1a9d3f4b5c6d7e8",
// "01HZX3K5Q8M9N2P4R6T8V0W2YA"). "conversations", "v2" and "oauth2" stay.
func isOpaqueID(seg string) bool {
	if !tokenSegment.MatchString(seg) {
		return false
	}
	digits, letters := 0, 0
	for _, r := range seg {
		switch {
		case r >= '0' && r <= '9':
			digits++
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z':
			letters++
		}
	}
	return digits >= 2 && letters >= 1
}

// jwtSegment matches a path segment that is a JWT. It is templated to ":jwt"
// so a token in a path is neither stored nor needed to match.
var jwtSegment = regexp.MustCompile(`^eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*$`)

// TemplatePath replaces identifier-looking path segments with ":id", and JWT
// segments with ":jwt", so that recordings match across differing ids and
// tokens at replay time. An id is all digits, a UUID, or an opaque token that
// mixes digits into letters (isOpaqueID); a plain word stays literal. The
// worker's templatePath and the CDP replay matcher mirror it.
func TemplatePath(path string) string { return TemplatePathFor(path, ScenarioVersion) }

// TemplatePathFor templates path with the rule of scenario version v: the
// version-1 rule for scenarios saved at version 1 or earlier.
func TemplatePathFor(path string, v int) string {
	segs := strings.Split(path, "/")
	for i, seg := range segs {
		switch {
		case seg == "":
		case jwtSegment.MatchString(seg):
			segs[i] = ":jwt"
		case v < 2 && legacyIDSegment.MatchString(seg):
			segs[i] = ":id"
		case v >= 2 && (digitsSegment.MatchString(seg) || uuidSegment.MatchString(seg) || isOpaqueID(seg)):
			segs[i] = ":id"
		}
	}
	return strings.Join(segs, "/")
}

func (s *Scenario) MarshalJSON() ([]byte, error) {
	type alias Scenario
	return json.MarshalIndent((*alias)(s), "", "  ")
}

func UnmarshalScenario(data []byte) (*Scenario, error) {
	var s Scenario
	if err := json.Unmarshal(data, &s); err != nil {
		return nil, err
	}
	return &s, nil
}
