package replaytest

import "encoding/json"

type SeedResult struct {
	Preset   string   `json:"preset"`
	Passed   bool     `json:"passed"`
	Failures []string `json:"failures,omitempty"`
	// DurationMs is the run's wall-clock time: browser start, steps, settle
	// and teardown.
	DurationMs int64 `json:"duration_ms,omitempty"`
	// Notes are what the run saw that is not a failure: a speculative
	// prefetch replay had no recording for, answered 204.
	Notes []string `json:"notes,omitempty"`
	// Unused lists the recordings the run never served (unused.go), by
	// UnusedLabel. Empty in the live lane, which serves none.
	Unused []string `json:"unused_recordings,omitempty"`
}

type Crash struct {
	Route    string `json:"route"`
	Selector string `json:"selector"`
	Error    string `json:"error"`
}

type Report struct {
	Scenario   string       `json:"scenario"`
	Seeds      []SeedResult `json:"seeds"`
	Crashes    []Crash      `json:"crashes"`
	NewAsserts []Assertion  `json:"new_assertions,omitempty"`
	// BaselineCaptured counts steps whose DOM signature this run recorded as
	// the baseline (they had none), rather than compared.
	BaselineCaptured int `json:"baseline_captured,omitempty"`
	// BaselineWithheld counts skeletons a failed run observed and did not
	// keep: only a run that passes becomes the baseline.
	BaselineWithheld int `json:"baseline_withheld,omitempty"`
	// StaticAssets counts static assets fetched live that did not arrive
	// (refused 401/403, or no server answered); nil when every one did.
	StaticAssets *StaticAssetOutcome `json:"static_assets,omitempty"`
	// UnusedRecordings are the recordings the baseline run never served.
	UnusedRecordings []string `json:"unused_recordings,omitempty"`
	// Error is set when the replay could not run to the end (the browser
	// would not start, the scenario could not be driven). The report is
	// still written, so the saved file is never an older run's.
	Error string `json:"error,omitempty"`
}

func NewReport(scenario string) *Report { return &Report{Scenario: scenario} }

func (r *Report) AddSeedResult(preset string, passed bool, failures []string) {
	r.Seeds = append(r.Seeds, SeedResult{Preset: preset, Passed: passed, Failures: failures})
}

func (r *Report) AddCrash(route, selector, errMsg string) {
	r.Crashes = append(r.Crashes, Crash{Route: route, Selector: selector, Error: errMsg})
}

func (r *Report) CrashCount() int { return len(r.Crashes) }

func (r *Report) Passed() bool {
	if len(r.Crashes) > 0 || r.Error != "" {
		return false
	}
	for _, s := range r.Seeds {
		if !s.Passed {
			return false
		}
	}
	return true
}

func (r *Report) JSON() ([]byte, error) { return json.MarshalIndent(r, "", "  ") }
