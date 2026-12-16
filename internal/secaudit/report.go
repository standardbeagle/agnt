package secaudit

import "time"

// Confidence labels how sure a finding is. Active probes confirm by re-sending
// (a flake does not survive a second identical request), but a dev server is a
// moving target, so nothing is ever claimed as certain.
type Confidence string

const (
	ConfidenceHigh   Confidence = "high"   // confirmed by a repeated probe with the same result
	ConfidenceMedium Confidence = "medium" // one clear signal, not re-confirmed
	ConfidenceLow    Confidence = "low"    // a hint worth a human look, easily a false positive
)

// Severity ranks a finding. The baseline never turns a severity into a pass/
// fail verdict on the whole app — it is advice, ranked.
type Severity string

const (
	SeverityCritical Severity = "critical"
	SeverityHigh     Severity = "high"
	SeverityMedium   Severity = "medium"
	SeverityLow      Severity = "low"
	SeverityInfo     Severity = "info"
)

// CheckStatus is the outcome of one named check against one endpoint.
type CheckStatus string

const (
	StatusFound     CheckStatus = "found"      // a problem was found
	StatusPassed    CheckStatus = "passed"     // the check ran and found nothing
	StatusNotTested CheckStatus = "not_tested" // the check could not run (reason given)
)

// Finding is one result. Evidence is already redacted (no secrets, no full
// tokens). Where is the endpoint or page location it concerns.
type Finding struct {
	Check      string      `json:"check"`  // e.g. "missing-auth", "sql-injection"
	Side       string      `json:"side"`   // "page" or "api"
	Status     CheckStatus `json:"status"` // found | passed | not_tested
	Severity   Severity    `json:"severity,omitempty"`
	Confidence Confidence  `json:"confidence,omitempty"`
	Where      string      `json:"where,omitempty"` // endpoint path or page selector
	Method     string      `json:"method,omitempty"`
	What       string      `json:"what"`               // plain-words description
	Evidence   string      `json:"evidence,omitempty"` // redacted proof
	Fix        string      `json:"fix,omitempty"`
	Reason     string      `json:"reason,omitempty"` // why not_tested
	// ExercisedAs says how the check sent its request: with the app's session
	// (the page sender) or without one (the direct sender), or that it could
	// not run because it needs a session. See the Exercised* constants.
	ExercisedAs string `json:"exercised_as,omitempty"`
	// ServerOutput is what the dev server printed (an error line, or its
	// exit) because of a request this finding is about.
	ServerOutput []ServerOutput `json:"server_output,omitempty"`
	// Control is the page control the user last acted on before the app
	// sent the request this finding is about (selector, then its label), and
	// CallSite the app code that sent it, both as the page reported them.
	Control  string `json:"control,omitempty"`
	CallSite string `json:"call_site,omitempty"`
	// Source is the app source locations (file:line) named in the server
	// output tied to this finding, library frames dropped.
	Source []string `json:"source,omitempty"`
	// Count is how many endpoints gave this same result when the report
	// grouped them (more than one); AlsoAt names the others, Where the first.
	Count  int      `json:"count,omitempty"`
	AlsoAt []string `json:"also_at,omitempty"`
}

// APIReport is the server-side half of the combined security report.
type APIReport struct {
	Target          string         `json:"target"`         // the probed origin
	EndpointsSeen   int            `json:"endpoints_seen"` // endpoints offered to the prober
	EndpointsProbed int            `json:"endpoints_probed"`
	Skipped         []SkippedRoute `json:"skipped,omitempty"`
	Findings        []Finding      `json:"findings"`
	Checks          []CheckOutcome `json:"checks"` // every check: found/passed/not_tested
	RequestsSent    int            `json:"requests_sent"`
	Duration        time.Duration  `json:"duration"`
	Consent         ConsentReport  `json:"consent"`
	// Stopped is set when the run halted early. ServerDied names the request
	// that appears to have taken the dev server down.
	Stopped    string `json:"stopped,omitempty"`
	ServerDied string `json:"server_died,omitempty"`
	// Limits lists everything this run did NOT cover, with the reason. It is
	// never empty: a baseline always has blind spots, and they are stated.
	Limits []string `json:"limits"`
	// ServerOutput is every server error line or exit tied to a probe request
	// during the run. None of it was raised as an incident.
	ServerOutput []ServerOutput `json:"server_output,omitempty"`
	// Created is every record a write probe created, with what became of it:
	// deleted when the API offered a DELETE and delete was opted in, otherwise
	// left behind with the reason. The run never leaves a created record
	// unaccounted for.
	Created []CreatedRecord `json:"created,omitempty"`
	// Mutations is set on a mutation-test run: each recommended test that was
	// selected, with its outcome.
	Mutations []MutationResult `json:"mutations,omitempty"`
}

// CreatedRecord is a record a write probe created on the server. Cleanup says
// what happened to it: "deleted" when the API accepted a DELETE and delete was
// opted in, otherwise "left_behind: <reason>". ID is empty when a record was
// created but the response carried no id to clean up or name.
type CreatedRecord struct {
	Method  string `json:"method"`
	Path    string `json:"path"`
	ID      string `json:"id,omitempty"`
	Cleanup string `json:"cleanup"`
}

// SkippedRoute records an endpoint the policy withheld, and why.
type SkippedRoute struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	Reason string `json:"reason"`
}

// CheckOutcome is the per-check rollup so a reader can see what ran.
type CheckOutcome struct {
	Check  string      `json:"check"`
	Status CheckStatus `json:"status"`
	Found  int         `json:"found,omitempty"`
	Reason string      `json:"reason,omitempty"`
	// ExercisedAs says how the check was run: see the Exercised* constants.
	// "" when nothing exercised it (not tested).
	ExercisedAs string `json:"exercised_as,omitempty"`
}

// How a check exercised an endpoint, for the report's provenance column.
const (
	// ExercisedPageSession: sent from the page with the app's own session
	// (same-origin fetch); "passed with your session".
	ExercisedPageSession = "page_session"
	// ExercisedDirectNoSession: sent by the direct sender with no session;
	// "passed unauthenticated".
	ExercisedDirectNoSession = "direct_no_session"
	// ExercisedSuppliedSession: sent by the direct sender carrying the
	// credential the operator supplied (session_header); "passed signed in".
	ExercisedSuppliedSession = "direct_supplied_session"
	// ExercisedNone: the check needs a session it did not have, so it did not
	// run; "couldn't test — needs a session".
	ExercisedNone = "none"
)

// ConsentReport echoes the opt-ins the run used, so a report is self-describing.
type ConsentReport struct {
	StateChanging bool `json:"state_changing"`
	Delete        bool `json:"delete"`
}

// BaselineDisclaimer is the truthful billing that every surface repeats. It is
// one string so it cannot drift between the tool, the report and the docs.
const BaselineDisclaimer = "This is a security baseline to help move an app out of development. " +
	"It finds common, obvious problems; it cannot prove an app is secure, and it is not a " +
	"penetration test or a code review. A clean result means these checks found nothing, " +
	"not that there is nothing to find."
