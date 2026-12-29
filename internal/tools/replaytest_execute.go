package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/go-sdk/mcp"
)

// headlessCompareRunners is compare's production pair: headless Chrome against
// the real backend, and headless Chrome with the replay bundle. A step that
// cannot run fails that run instead of ending the measurement.
func headlessCompareRunners(o laneOptions) (live, replay replaytest.SeedRunner) {
	l := replaytest.NewDriver("")
	l.Live, l.StepErrorsFail, l.NoSandbox, l.Auth, l.ChromePath = true, true, o.NoSandbox, o.Auth, o.ChromePath
	// Both lanes wait for the requests each step started and report the
	// ones that never came the same way.
	l.FailOnUnused = o.FailOnUnused
	r := replaytest.NewDriver("")
	r.StepErrorsFail, r.NoSandbox, r.StaticBaseURL, r.Auth, r.ChromePath = true, o.NoSandbox, o.StaticBase, o.Auth, o.ChromePath
	r.FailOnUnused = o.FailOnUnused
	return l, r
}

// laneOptions configures compare's two lanes.
type laneOptions struct {
	NoSandbox    bool
	StaticBase   string
	Auth         *replaytest.Auth
	ChromePath   string
	FailOnUnused bool
}

// replayAuth resolves the call's credentials for sc (nil when none were
// given). Environment references are read from the MCP server's environment.
func replayAuth(in ReplaytestInput, sc *replaytest.Scenario) (*replaytest.Auth, error) {
	return replaytest.ResolveAuth(replaytest.AuthInput{
		Headers: in.Headers, HeaderEnv: in.HeaderEnv, HeaderOrigins: in.HeaderOrigins,
		Cookies: in.Cookies, StorageState: in.StorageState,
		Fields: in.Fields, FieldEnv: in.FieldEnv,
	}, sc.BaseURL, in.Directory, os.Getenv)
}

// chromeNoSandbox resolves the --no-sandbox opt-in: the explicit argument
// when given, else AGNT_CHROME_NO_SANDBOX=1. Never on by default.
func chromeNoSandbox(in ReplaytestInput) bool {
	if in.ChromeNoSandbox != nil {
		return *in.ChromeNoSandbox
	}
	return replaytest.NoSandboxFromEnv()
}

// handleReplay runs the baseline (and an optional preset) seed lane against a
// stored scenario, aggregates the seed results into one report, persists it, and
// returns the report JSON. The Driver mocks the network in-page, so no daemon or
// live dev server is required — but it does drive a real headless browser.
func (h *replaytestHandler) handleReplay(ctx context.Context, in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide a scenario name to replay")
	}
	store := replaytest.NewStore(in.Directory)
	sc, loaded, err := store.LoadScenarioContent(in.Name)
	if err != nil {
		// No run happened: an older report must not read as this one's.
		msg := "failed to load scenario: " + err.Error()
		if cerr := store.ClearReport(in.Name); cerr != nil {
			msg += "; the previous report could not be removed: " + cerr.Error()
		}
		return fail[ReplaytestOutput](msg)
	}
	agg := replaytest.NewReport(sc.Name)
	// failRun ends a replay that could not run to the end. It still writes
	// the report (with what ran and the error), so <name>.report.json is
	// always this run's.
	failRun := func(msg string) (*mcp.CallToolResult, ReplaytestOutput, error) {
		agg.Error = msg
		if data, jerr := agg.JSON(); jerr == nil {
			if serr := store.SaveReport(sc.Name, data); serr != nil {
				msg += "; the report could not be saved: " + serr.Error()
			}
		}
		return fail[ReplaytestOutput](msg)
	}

	// Always run the baseline; add the requested preset when set. Running all
	// presets on every call is heavy, so it is opt-in via in.Preset.
	presets := []string{""}
	if in.Preset != "" {
		if _, ok := replaytest.Preset(in.Preset); !ok {
			return failRun(fmt.Sprintf("unknown preset %q; available: %s", in.Preset, strings.Join(replaytest.PresetNames(), ", ")))
		}
		presets = append(presets, in.Preset)
	}

	// proxy_id is a daemon proxy id; Chrome needs the address it listens on.
	proxyURL := ""
	if in.ProxyID != "" {
		if h.clientFn == nil {
			return failRun("replay with proxy_id requires daemon mode — no daemon client is available to resolve proxy " + in.ProxyID)
		}
		client, err := h.clientFn()
		if err != nil {
			return failRun("failed to reach daemon: " + err.Error())
		}
		status, err := client.ProxyStatus(in.ProxyID)
		if err != nil {
			return failRun("failed to inspect proxy " + in.ProxyID + ": " + err.Error())
		}
		if proxyURL, _ = status["url"].(string); proxyURL == "" {
			return failRun("proxy " + in.ProxyID + " has no listen url")
		}
	}

	auth, err := replayAuth(in, sc)
	if err != nil {
		return failRun(err.Error())
	}
	driver := replaytest.NewDriver(proxyURL)
	noSandbox := chromeNoSandbox(in)
	driver.NoSandbox = noSandbox
	driver.StaticBaseURL = in.BaseURL
	driver.Auth = auth
	driver.ChromePath = in.ChromePath
	driver.FailOnUnused = in.FailOnUnused
	runner := h.replayRunner(driver)
	for _, p := range presets {
		rep, err := runner.RunSeed(ctx, sc, p)
		if err != nil {
			return failRun("replay failed: " + auth.Redact(err.Error()))
		}
		agg.Seeds = append(agg.Seeds, rep.Seeds...)
		agg.Crashes = append(agg.Crashes, rep.Crashes...)
		agg.BaselineCaptured += rep.BaselineCaptured
		agg.BaselineWithheld += rep.BaselineWithheld
		if rep.StaticAssets != nil {
			if agg.StaticAssets == nil {
				agg.StaticAssets = &replaytest.StaticAssetOutcome{}
			}
			agg.StaticAssets.Add(*rep.StaticAssets)
		}
		if p == "" {
			agg.UnusedRecordings = rep.UnusedRecordings
		}
	}
	// The baseline run filled in DOM skeletons the scenario did not have yet;
	// persist them so later replays compare against this run.
	saved, err := h.finishWorkedOn(store, sc, loaded, agg.BaselineCaptured > 0)
	otherBaselines := agg.BaselineCaptured > 0 && !saved
	if !saved {
		agg.BaselineCaptured = 0
	}
	if err != nil {
		return failRun(err.Error())
	}

	data, err := agg.JSON()
	if err != nil {
		return fail[ReplaytestOutput]("failed to encode report: " + err.Error())
	}
	if err := store.SaveReport(sc.Name, data); err != nil {
		return fail[ReplaytestOutput]("failed to save report: " + err.Error())
	}

	out := ReplaytestOutput{Report: string(data), Success: agg.Passed()}
	// The text says pass or fail: a reader of the text alone must not take a
	// failed replay for a pass.
	msg := "replay of scenario " + sc.Name + ": PASSED"
	if !agg.Passed() {
		msg = "replay of scenario " + sc.Name + ": FAILED"
		if first := firstReplayFailure(agg); first != "" {
			msg += " — " + first
		}
		msg += staticAssetHint(agg.StaticAssets, in.BaseURL, sc.BaseURL)
		msg += ". See the report for every failure"
	}
	if agg.BaselineCaptured > 0 {
		msg += fmt.Sprintf(" — captured the DOM baseline for %d step(s); later replays compare against it", agg.BaselineCaptured)
	}
	if otherBaselines {
		msg += otherBaselinesNote
	}
	if n := len(agg.UnusedRecordings); n > 0 && agg.Passed() {
		msg += fmt.Sprintf(" — but %d of %d recording(s) were never requested (unused_recordings in the report): this run did not test everything that was recorded", n, len(sc.Recordings))
		if docs := countUnusedDocuments(agg.UnusedRecordings); docs > 0 {
			msg += fmt.Sprintf(", including %d page(s) it never loaded; the steps that reach them are missing from the scenario", docs)
		}
	}
	if agg.BaselineWithheld > 0 {
		msg += fmt.Sprintf(" — no DOM baseline saved for %d step(s): a run with any failure never becomes the baseline; fix the failure and replay again", agg.BaselineWithheld)
	}
	if noSandbox {
		msg += "." + noSandboxNote(in)
	}
	out.Message = msg
	return replaytestOK(msg), out, nil
}

// handleCompare measures the scenario against the live backend and from the
// recording, interleaved, and returns the timings, flake rates and (with grid
// inputs) the cloud-grid estimate. The live lane needs the app's backend up;
// the replay lane needs only the front end served. Like replay, it drives
// headless Chrome in this process.
func (h *replaytestHandler) handleCompare(ctx context.Context, in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide a scenario name to compare")
	}
	if in.Runs != 0 {
		if err := replaytest.ValidateCompareRuns(in.Runs); err != nil {
			return fail[ReplaytestOutput](err.Error())
		}
	}
	if in.Grid != nil {
		if err := in.Grid.Validate(); err != nil {
			return fail[ReplaytestOutput](err.Error())
		}
	}
	store := replaytest.NewStore(in.Directory)
	sc, loaded, err := store.LoadScenarioContent(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
	}
	auth, err := replayAuth(in, sc)
	if err != nil {
		return fail[ReplaytestOutput](err.Error())
	}
	noSandbox := chromeNoSandbox(in)
	live, replay := h.compareRunners(laneOptions{NoSandbox: noSandbox, StaticBase: in.BaseURL, Auth: auth, ChromePath: in.ChromePath, FailOnUnused: in.FailOnUnused})
	cmp, err := replaytest.Compare(ctx, sc, in.Runs, live, replay, in.Grid)
	if err != nil {
		return fail[ReplaytestOutput]("compare failed: " + auth.Redact(err.Error()))
	}
	saved, err := h.finishWorkedOn(store, sc, loaded, cmp.BaselineCaptured > 0)
	if err != nil {
		return fail[ReplaytestOutput](err.Error())
	}
	otherBaselines := cmp.BaselineCaptured > 0 && !saved
	if !saved {
		cmp.BaselineCaptured = 0
	}
	data, err := json.MarshalIndent(cmp, "", "  ")
	if err != nil {
		return fail[ReplaytestOutput]("failed to encode comparison: " + err.Error())
	}
	if err := store.SaveComparison(sc.Name, data); err != nil {
		return fail[ReplaytestOutput]("failed to save comparison: " + err.Error())
	}
	msg := compareSummary(cmp)
	if otherBaselines {
		msg += otherBaselinesNote
	}
	if noSandbox {
		msg += noSandboxNote(in)
	}
	out := ReplaytestOutput{Message: msg, Success: true, Comparison: cmp}
	return replaytestOK(msg), out, nil
}

// handleExplore computes the breadth-exploration seed partition from a scenario
// and returns it for the calling agent to fan out. This is a complete, useful
// implementation given the architecture: a Go MCP server cannot spawn Claude
// browser-debugger subagents in-process, so the agent (Claude) dispatches one
// subagent per returned seed.
func (h *replaytestHandler) handleExplore(in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide a scenario name to explore")
	}
	sc, err := replaytest.NewStore(in.Directory).LoadScenario(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
	}

	seeds := computeExploreSeeds(sc, in.ExploreAgents)
	out := ReplaytestOutput{
		Seeds:   seeds,
		Success: true,
		Message: fmt.Sprintf("computed %d exploration seed(s); dispatch one browser-debugger subagent per seed, then feed crashes/new assertions back via refine", len(seeds)),
	}
	return replaytestOK(out.Message), out, nil
}

// computeExploreSeeds derives distinct routes from the scenario's navigate steps
// and pads/truncates them to exactly `agents` seeds (cycling through the distinct
// routes). When agents <= 0 it produces one seed per distinct route. When the
// scenario has no navigate steps it falls back to the scenario BaseURL.
func computeExploreSeeds(sc *replaytest.Scenario, agents int) []ReplaytestSeed {
	var routes []string
	seen := map[string]bool{}
	for _, step := range sc.Steps {
		if step.Kind != replaytest.StepNavigate {
			continue
		}
		r := step.Selector
		if r == "" {
			r = sc.BaseURL
		}
		if !seen[r] {
			seen[r] = true
			routes = append(routes, r)
		}
	}
	if len(routes) == 0 {
		base := sc.BaseURL
		if base == "" {
			base = "/"
		}
		routes = []string{base}
	}

	n := agents
	if n <= 0 {
		n = len(routes)
	}
	seeds := make([]ReplaytestSeed, n)
	for i := 0; i < n; i++ {
		seeds[i] = ReplaytestSeed{Index: i, Route: routes[i%len(routes)]}
	}
	return seeds
}
