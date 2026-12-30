package tools

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// noSandboxNote is appended to a replay/compare result that ran Chrome
// without its sandbox, so the choice is never silent.
func noSandboxNote(in ReplaytestInput) string {
	if in.ChromeNoSandbox != nil {
		return " Chrome ran with --no-sandbox (chrome_no_sandbox: true)."
	}
	return " Chrome ran with --no-sandbox (" + replaytest.ChromeNoSandboxEnv + "=1)."
}

// staticAssetHint says what happened to the static assets replay fetched
// live, when some did not arrive: refused with 401/403 (the front end wants
// credentials) or not answered (no server there). "" when they all arrived.
func staticAssetHint(st *replaytest.StaticAssetOutcome, staticBase, appURL string) string {
	if st == nil || st.Empty() {
		return ""
	}
	from := "the recorded app URL (" + appURL + ")"
	if staticBase != "" {
		from = "base_url (" + staticBase + ")"
	}
	var parts []string
	if st.Refused > 0 {
		fix := "pass credentials (headers or header_env, cookies, or storage_state) for it"
		if staticBase == "" {
			fix = "pass base_url (a static server for the built front end), or credentials (headers or header_env, cookies, or storage_state) for it"
		}
		parts = append(parts, fmt.Sprintf("the server at %s refused %d static file(s) with %d %s; %s", from, st.Refused, st.RefusedStatus, http.StatusText(st.RefusedStatus), fix))
	}
	if st.Unreachable > 0 {
		fix := "start that static server"
		if staticBase == "" {
			fix = "pass base_url (a static server for the built front end)"
		}
		parts = append(parts, fmt.Sprintf("no server answered at %s for %d static file(s) (%s): it is down; %s", from, st.Unreachable, st.UnreachableBy, fix))
	}
	if len(st.Missing) > 0 {
		parts = append(parts, fmt.Sprintf("%d script(s) or stylesheet(s) of the page are missing at %s: %s", len(st.Missing), from, strings.Join(st.Missing, ", ")))
	}
	return ". " + strings.ToUpper(parts[0][:1]) + parts[0][1:] + strings.Join(append([]string{""}, parts[1:]...), "; also ")
}

// compareSummary is the one-paragraph text of a comparison: every number in
// it comes from cmp.
func compareSummary(c *replaytest.Comparison) string {
	sec := func(ms int64) float64 { return float64(ms) / 1000 }
	lane := func(name string, s replaytest.LaneSummary) string {
		return fmt.Sprintf("%s median %.2fs, mean %.2fs, total %.1fs (min %.2fs, max %.2fs), %d/%d failed", name,
			sec(s.MedianMs), sec(s.MeanMs), sec(s.TotalMs), sec(s.MinMs), sec(s.MaxMs), s.Failures, s.Runs)
	}
	msg := fmt.Sprintf("compared %s over %d runs per lane: %s; %s", c.Scenario, c.RunsPerLane,
		lane("live", c.Live), lane("replay", c.Replay))
	if c.NoValidComparison != "" {
		msg += "; " + c.NoValidComparison
	} else if c.Speedup > 0 {
		msg += fmt.Sprintf("; by median replay is %.1f× faster (%.2fs saved per run), by mean %.1f× (%.1fs saved over the %d runs)",
			c.Speedup, sec(c.SavedMsPerRun), c.MeanSpeedup, sec(c.SavedMsTotal), c.RunsPerLane)
	}
	if n := len(c.UnusedRecordings); n > 0 {
		msg += fmt.Sprintf("; %d recording(s) no replay run requested (unused_recordings), so neither lane timed the flow they belong to", n)
		if docs := countUnusedDocuments(c.UnusedRecordings); docs > 0 {
			msg += fmt.Sprintf(", including %d page(s) never loaded", docs)
		}
	}
	msg += ". " + c.Method
	if g := c.Grid; g != nil {
		msg += fmt.Sprintf(" Estimate (inputs: $%.2f per parallel per month from %s, %d runs/month, %.0f usable minutes per parallel per month; "+
			"live minutes per run from the measured total, %.1fs over %d runs, failures included): "+
			"%.1f grid minutes/month live → %d parallel(s), about $%.2f/month; %.1f CI minutes saved per month. %s",
			g.Inputs.PricePerParallelMonth, g.Inputs.PriceSource, g.Inputs.RunsPerMonth, g.Inputs.MinutesPerParallelMonth,
			sec(g.LiveTotalMs), g.LiveRuns,
			g.GridMinutesPerMonth, g.ParallelsNeeded, g.EstimatedMonthlyCostUSD, g.CIMinutesSavedPerMonth, g.Caveat)
	}
	return msg
}

// stopSummary is stop's report on what was saved: counts by kind, and, loudly,
// what replay cannot serve faithfully.
func stopSummary(sc *replaytest.Scenario, st replaytest.RecordingStats, capture *proxy.ReplayRecording) string {
	own := fmt.Sprintf("%d from the app's own origin", st.SameOrigin)
	if st.Documents > 0 {
		own += fmt.Sprintf(" (%d of them documents)", st.Documents)
	}
	msg := fmt.Sprintf("stopped recording %s: saved scenario with %d step(s) and %d recording(s) — %s, %d from other origins",
		sc.Name, len(sc.Steps), len(sc.Recordings), own, st.External)
	if st.StaticSkipped > 0 {
		msg += fmt.Sprintf("; %d static asset request(s) not recorded (replay fetches scripts, styles, images and fonts live from the front end, or from base_url)", st.StaticSkipped)
	}
	if st.Canceled > 0 {
		msg += fmt.Sprintf("; %d request(s) the page canceled before their answer arrived were not recorded (at replay, an unmatched request the page cancels within %s is a note, not a failure)", st.Canceled, replaytest.UnmatchedHold)
	}
	if n := len(st.Unreplayable); n > 0 {
		shown := st.Unreplayable
		if len(shown) > 5 {
			shown = shown[:5]
		}
		msg += fmt.Sprintf(". UNREPLAYABLE: %d recording(s) have no usable body, and a replay that requests one fails: %s", n, strings.Join(shown, "; "))
		if n > len(shown) {
			msg += fmt.Sprintf("; and %d more", n-len(shown))
		}
	}
	if n := len(st.Truncated); n > 0 {
		shown := st.Truncated
		if len(shown) > 3 {
			shown = shown[:3]
		}
		limit := "the traffic log keeps 10KB of a same-origin body, the page 32KB of a cross-origin one"
		if capture != nil {
			limit = fmt.Sprintf("the proxy keeps %d MB of a body, the page 32KB of a cross-origin one", proxy.ReplayMaxBody>>20)
		}
		msg += fmt.Sprintf(". %d recording(s) hold only part of the response body (%s), so replay serves a cut body there: %s", n, limit, strings.Join(shown, "; "))
		if n > len(shown) {
			msg += fmt.Sprintf("; and %d more", n-len(shown))
		}
	}
	if capture != nil && capture.InFlight > 0 {
		msg += fmt.Sprintf(". WARNING: %d request(s) still in flight at stop were not recorded", capture.InFlight)
	}
	if capture != nil && (capture.CallsDropped > 0 || capture.BodiesDropped > 0) {
		msg += fmt.Sprintf(". The proxy's recording hit its caps: %d call(s) over %d not kept, %d body(ies) over the %d MB budget not kept", capture.CallsDropped, proxy.ReplayMaxCalls, capture.BodiesDropped, proxy.ReplayMaxTotalBody>>20)
	}
	return msg
}

// redactionSummary says what redaction did, by kind and never by value, and
// says loudly when the built-in rules are off.
func redactionSummary(st replaytest.RedactionStats, rules replaytest.RedactRules) string {
	msg := "Redacted before saving: nothing matched the rules"
	if st.Total() > 0 {
		msg = fmt.Sprintf("Redacted before saving: %d value(s) (%s)", st.Total(), st.String())
	}
	if rules.DefaultsOff {
		msg += ". WARNING: built-in redaction is OFF (.agnt.kdl replaytest.redact defaults \"off\"): tokens, cookies and secret fields were saved as recorded"
	}
	return msg
}

// firstReplayFailure is the first failure the report names: an error, a
// crash, or a failed seed's first failure.
func firstReplayFailure(r *replaytest.Report) string {
	if r.Error != "" {
		return r.Error
	}
	for _, c := range r.Crashes {
		return c.Error
	}
	for _, sd := range r.Seeds {
		if !sd.Passed && len(sd.Failures) > 0 {
			return sd.Failures[0]
		}
	}
	return ""
}

// countUnusedDocuments counts the documents in an unused-recordings list
// (replaytest.UnusedLabel names a document "document ...").
func countUnusedDocuments(unused []string) int {
	n := 0
	for _, u := range unused {
		if strings.HasPrefix(u, replaytest.KindDocument+" ") {
			n++
		}
	}
	return n
}
