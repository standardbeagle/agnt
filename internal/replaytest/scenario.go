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
	Index        int         `json:"index"`
	Kind         StepKind    `json:"kind"`
	Selector     string      `json:"selector"`
	Value        string      `json:"value,omitempty"`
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

// idSegment matches a path segment that looks like a volatile identifier:
// pure digits, or a long (>=12 char) opaque token (hex/uuid-like).
var idSegment = regexp.MustCompile(`^([0-9]+|[0-9a-zA-Z-]{12,})$`)

// jwtSegment matches a path segment that is a JWT. It is templated to ":jwt"
// so a token in a path is neither stored nor needed to match.
var jwtSegment = regexp.MustCompile(`^eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*$`)

// TemplatePath replaces identifier-looking path segments with ":id", and JWT
// segments with ":jwt", so that recordings match across differing ids and
// tokens at replay time. The worker's templatePath mirrors it.
func TemplatePath(path string) string {
	segs := strings.Split(path, "/")
	for i, seg := range segs {
		switch {
		case jwtSegment.MatchString(seg):
			segs[i] = ":jwt"
		case idSegment.MatchString(seg):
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
