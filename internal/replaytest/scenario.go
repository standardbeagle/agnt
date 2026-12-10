package replaytest

import (
	"encoding/json"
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
	Submitter    string      `json:"submitter,omitempty"`
	DOMSignature string      `json:"dom_signature"`
	Assertions   []Assertion `json:"assertions"`
}

type MatchKey struct {
	Method    string   `json:"method"`
	Path      string   `json:"path"`
	QueryKeys []string `json:"query_keys"`
	// Origin ("https://api.example.com") is set for a call to another origin
	// than the app's: a third-party API, or an API on another port. Such a
	// call matches only a recording of the same origin, so a third party's
	// /items never answers the app's own /items. Empty for the app's own
	// calls, which match by path whatever origin the page is served from.
	Origin string `json:"origin,omitempty"`
}

type Recording struct {
	Match          MatchKey          `json:"match"`
	RequestBodySig string            `json:"request_body_sig,omitempty"`
	Status         int               `json:"status"`
	Headers        map[string]string `json:"headers"`
	BodyRef        string            `json:"body_ref"`
	Hits           int               `json:"hits"`
	// Truncated marks a body that is not the whole response: the proxy keeps
	// the first 10KB of a same-origin body (and skips binary ones), the page
	// reports the first 32KB of a cross-origin one. Replay serves what was
	// kept, which an app parsing JSON will usually reject.
	Truncated bool `json:"truncated,omitempty"`
}

type Scenario struct {
	Name       string            `json:"name"`
	Version    int               `json:"version"`
	RecordedAt string            `json:"recorded_at"`
	BaseURL    string            `json:"base_url"`
	Steps      []Step            `json:"steps"`
	Recordings []Recording       `json:"recordings"`
	Blobs      map[string]string `json:"blobs"`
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
