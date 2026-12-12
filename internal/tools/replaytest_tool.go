package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/aichannel"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/go-sdk/mcp"
)

// replaytestLogClient is the minimal daemon-client surface record/stop need:
// a full-fidelity proxy log pull (response bodies intact) and a proxy status
// lookup (to derive the scenario BaseURL). *daemonclient.Client satisfies it; tests
// inject a fake.
type replaytestLogClient interface {
	ProxyLogQueryFull(proxyID string, filter protocol.LogQueryFilter) ([]proxy.LogEntry, int64, int64, error)
	ProxyStatus(id string) (map[string]interface{}, error)
	// ProxyExec runs JavaScript in the proxied page; record and stop use it
	// to switch the page's cross-origin capture on and off.
	ProxyExec(id, code string, frameID ...string) (map[string]interface{}, error)
	// ProxyReplayStart / ProxyReplayStop run the proxy's replay recording:
	// whole, decoded documents and API/data responses, as the upstream sent
	// them, without static assets.
	ProxyReplayStart(id, name string) error
	ProxyReplayStop(id, name string) (*proxy.ReplayRecording, error)
}

// recordingSession is the in-process state of an active replaytest recording.
// It survives between the `record` and `stop` tool calls because the handler is
// registered once per MCP process and persists across calls.
type recordingSession struct {
	ProxyID   string
	Directory string
	BaseURL   string
	Start     time.Time
	// ProxyCapture is set when the proxy's replay recording started; stop
	// assembles from it. False with an older daemon: stop falls back to the
	// traffic log.
	ProxyCapture bool
	dropped      int64
	stopping     bool
	pending      *replaytest.Scenario
	result       ReplaytestOutput
}

// ReplaytestInput drives the replaytest MCP tool. Action selects the operation;
// the remaining fields supply per-action parameters.
type ReplaytestInput struct {
	Action        string                 `json:"action" jsonschema:"Operation to perform: record, stop, cancel, refine, replay, compare, explore, edit, undo, list, or show."`
	Name          string                 `json:"name,omitempty" jsonschema:"Scenario name to record, show, refine, or replay."`
	ProxyID       string                 `json:"proxy_id,omitempty" jsonschema:"Proxy id the scenario records or replays against."`
	Preset        string                 `json:"preset,omitempty" jsonschema:"Optional fuzz preset to run alongside the baseline on replay: empty_array, http_error, truncated_json, null_fields, reordered, or type_flip. When empty, replay runs the baseline only."`
	ExploreAgents int                    `json:"explore_agents,omitempty" jsonschema:"Number of exploration seeds to partition the scenario into for the explore action."`
	Directory     string                 `json:"directory,omitempty" jsonschema:"Project directory whose .agnt/replaytests store to use. Required by record, replay, compare, refine, edit and undo unless AGNT_PROJECT_PATH is set (agnt run sets it); never the process working directory. list and show default to the session project."`
	Runs          int                    `json:"runs,omitempty" jsonschema:"compare: runs per lane (live and replay), interleaved. Default 3; at least 3 and at most 20."`
	Grid          *replaytest.GridInputs `json:"grid,omitempty" jsonschema:"compare: optional cloud-grid estimate inputs, all required when given: price_per_parallel_month (USD, from the vendor's public page), price_source (URL and date read), runs_per_month, minutes_per_parallel_month (usable minutes one parallel gives in your CI window)."`
	// ChromeNoSandbox is a pointer so an explicit false overrides the
	// environment opt-in.
	// Operations and Variant drive edit.
	Operations      []replaytest.EditOp      `json:"operations,omitempty" jsonschema:"edit: targeted changes, applied in order. Each is {op, ...}: set {recording, path, value}; remove {recording, path}; repeat {recording, path, count}; set_status {recording, value}; drop_recording {recording}; set_step {step, selector?, input?}; set_ignore_body_fields {fields} (request-body fields whose values replay does not compare: a name at any depth, or a dot path from the root; [] clears); set_ignore_query {fields} (query parameters whose values replay does not compare; cache-busters such as _ and ver, and nonces, are never compared; [] clears); set_ignore_errors {fields} (substrings of page errors that do not fail a run, besides the built-in benign ones such as an aborted view transition; [] clears); set_dom_similarity {value} (the page-skeleton similarity a step needs, above 0 and at most 1; default 0.9). recording is the key show lists (METHOD [origin]/path [?query-keys] [#body-sig]); occurrence (1-based) picks among recordings with the same key. path is a dot path into the JSON body (items.0.email), * matches every element or field, empty is the whole body."`
	Variant         string                   `json:"variant,omitempty" jsonschema:"edit: save the result as this new scenario name and leave the original as it is (for an edge-case copy such as checkout-empty-cart)."`
	BaseURL         string                   `json:"base_url,omitempty" jsonschema:"replay/compare: where the replay lane fetches static assets (scripts, styles, images, fonts), in place of the recorded app URL: a static server for the built front end, so replay needs no app server. Documents and API calls still come from the recording."`
	ChromePath      string                   `json:"chrome_path,omitempty" jsonschema:"replay/compare: the Chrome or Chromium binary to run (a Playwright-installed Chromium, Chrome for Testing). Default: AGNT_CHROME in the MCP server's environment, else the first Chrome on PATH."`
	Headers         map[string]string        `json:"headers,omitempty" jsonschema:"replay/compare: request headers for the live lane, sent only to the app's origin (the scenario's base_url) and header_origins, e.g. {\"Authorization\": \"Bearer ...\"}. Never saved; redacted from every result. Prefer header_env so the value stays out of the conversation."`
	HeaderEnv       map[string]string        `json:"header_env,omitempty" jsonschema:"replay/compare: request headers whose values are read from environment variables of the MCP server, by name: {\"Authorization\": \"APP_TOKEN\"} sends the value of APP_TOKEN. Same scope as headers."`
	HeaderOrigins   []string                 `json:"header_origins,omitempty" jsonschema:"replay/compare: more origins (scheme://host:port) that get headers and header_env, such as an API on another port. Default: the app's origin only."`
	Cookies         []replaytest.CookieInput `json:"cookies,omitempty" jsonschema:"replay/compare: cookies set in the browser before the first navigation, in both lanes: [{name, value or value_env (an environment variable name), domain?, path?, secure?, http_only?}]. Domain defaults to the app's host. Never saved; redacted from every result."`
	StorageState    string                   `json:"storage_state,omitempty" jsonschema:"replay/compare: path to a Playwright storage state file (cookies and localStorage by origin, as storageState() writes it), relative to directory. Applied before the first navigation in both lanes. Never copied into the scenario."`
	Fields          map[string]string        `json:"fields,omitempty" jsonschema:"replay/compare: values to type into the scenario's input steps, by the step's selector, in both lanes: {\"input[name=\\\"pwd\\\"]\": \"...\"}. A password is never recorded, so a flow that logs in through its own steps needs it here (or in field_env) for the live lane. Never saved; redacted from every result. A selector no input step has is an error."`
	FieldEnv        map[string]string        `json:"field_env,omitempty" jsonschema:"replay/compare: like fields, with each value read from an environment variable of the MCP server, by name: {\"input[name=\\\"pwd\\\"]\": \"APP_PASSWORD\"}. Prefer it to fields so the value stays out of the conversation."`
	FailOnUnused    bool                     `json:"fail_on_unused,omitempty" jsonschema:"replay/compare: fail a replay run that never asked for one of the scenario's recordings (a document it never loaded, a call it never made), and a replay or compare run in which a step's expected requests never came. Off by default: the run lists them under unused_recordings and says so in its notes."`
	ChromeNoSandbox *bool                    `json:"chrome_no_sandbox,omitempty" jsonschema:"replay/compare: launch headless Chrome with --no-sandbox. Only for hosts where Chrome's sandbox cannot start (AppArmor restricting user namespaces, Chrome as root in a CI container); off by default. AGNT_CHROME_NO_SANDBOX=1 in the MCP server's environment turns it on; an explicit false here wins."`
}

// ReplaytestSeed is one exploration seed in the computed breadth partition. The
// calling agent fans these out to browser-debugger subagents itself — a Go MCP
// server cannot spawn Claude subagents in-process.
type ReplaytestSeed struct {
	Index int    `json:"index"`
	Route string `json:"route"`
}

// ReplaytestOutput is the structured result of a replaytest operation.
type ReplaytestOutput struct {
	Scenarios []string         `json:"scenarios,omitempty"`
	Seeds     []ReplaytestSeed `json:"seeds,omitempty"`
	Report    string           `json:"report,omitempty"`
	Message   string           `json:"message,omitempty"`
	Success   bool             `json:"success"`
	// Recorded summarises what stop saved: the app's own calls, calls to
	// other origins, and the keys whose body is not the whole response.
	Recorded *replaytest.RecordingStats `json:"recorded,omitempty"`
	// Redacted counts the values stop or edit redacted before writing, by
	// kind. It never carries a value.
	Redacted replaytest.RedactionStats `json:"redacted,omitempty"`
	// Keys lists a scenario's recording keys (show), the names edit takes.
	Keys []string `json:"keys,omitempty"`
	// Comparison is compare's result (also saved as <name>.compare.json).
	Comparison *replaytest.Comparison `json:"comparison,omitempty"`
	// LicenseWarning is the grace-period renewal notice, when the license
	// has expired but Pro still works.
	LicenseWarning string `json:"license_warning,omitempty"`
}

// replaytestHandler holds the dependencies for the replaytest MCP tool. Gated
// actions consult the license manager before doing any work.
type replaytestHandler struct {
	lic *license.Manager
	// clientFn lazily resolves a connected daemon client for record/stop. It is
	// nil in the legacy (non-daemon) MCP path, in which case stop reports that
	// it requires daemon mode rather than panicking.
	clientFn func() (replaytestLogClient, error)

	mu       sync.Mutex
	sessions map[string]recordingSession
	// now is the clock seam for recording expiry.
	now func() time.Time
	// compareRunners builds compare's live and replay lanes; tests script them.
	compareRunners func(o laneOptions) (live, replay replaytest.SeedRunner)
	// replayRunner turns replay's configured driver into the runner it uses;
	// production runs the driver itself, tests substitute a failing one.
	replayRunner func(d *replaytest.Driver) replaytest.SeedRunner
}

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

// noSandboxNote is appended to a replay/compare result that ran Chrome
// without its sandbox, so the choice is never silent.
func noSandboxNote(in ReplaytestInput) string {
	if in.ChromeNoSandbox != nil {
		return " Chrome ran with --no-sandbox (chrome_no_sandbox: true)."
	}
	return " Chrome ran with --no-sandbox (" + replaytest.ChromeNoSandboxEnv + "=1)."
}

// recordingMaxAge is how long an unstopped recording keeps its name reserved.
// Recording state lives only in this MCP process, so a `record` whose `stop`
// never came (the agent moved on, the turn was interrupted) would otherwise
// block that scenario name until the process restarts. Past this age a new
// `record` on the same name replaces it; `cancel` releases it immediately.
const recordingMaxAge = proxy.ReplayMaxAge

func newReplaytestHandler(lic *license.Manager, clientFn func() (replaytestLogClient, error)) *replaytestHandler {
	return &replaytestHandler{
		lic:            lic,
		clientFn:       clientFn,
		sessions:       make(map[string]recordingSession),
		now:            time.Now,
		compareRunners: headlessCompareRunners,
		replayRunner:   func(d *replaytest.Driver) replaytest.SeedRunner { return d },
	}
}

var replaytestGatedActions = map[string]bool{
	"edit":    true,
	"undo":    true,
	"record":  true,
	"stop":    true,
	"cancel":  true,
	"refine":  true,
	"replay":  true,
	"explore": true,
	"compare": true,
}

var replaytestFreeActions = map[string]bool{
	"list": true,
	"show": true,
}

// replaytestWriteActions are the actions that persist scenario/report files to
// the store. Their destination must be caller-supplied — never resolved from
// the process working directory. (stop also writes, but to the directory
// captured at record time, so it is validated at record, not on the stop call.)
var replaytestWriteActions = map[string]bool{
	"edit":    true,
	"undo":    true,
	"record":  true,
	"replay":  true,
	"refine":  true,
	"compare": true,
}

// replaytestDir resolves the directory whose .agnt/replaytests store this tool
// reads and writes, from an EXPLICIT source only: the `directory` argument, or
// AGNT_PROJECT_PATH (set by `agnt run`). It deliberately does NOT fall back to
// os.Getwd() the way getProjectPath() does. That ambient fallback let a daemon
// running in some unrelated tree — e.g. this repo during tests — get
// .agnt/replaytests/*.json written into its working tree, dirtying the tree and
// breaking scope-check gates that read the whole tree (the AGNT.md leak class).
// getProjectPath() keeps its cwd fallback for the read/filter callers (process/
// proxy scoping, where cwd is a reasonable last resort and the precedence test
// pins it); the write destination is a separate concern and must be explicit.
// Returns "" when no explicit source is present so write actions error rather
// than writing to an ambient location.
func replaytestDir(explicit string) string {
	if explicit != "" {
		return explicit
	}
	if envPath := os.Getenv("AGNT_PROJECT_PATH"); envPath != "" {
		if abs, err := filepath.Abs(envPath); err == nil {
			return abs
		}
		return envPath
	}
	return ""
}

// replaytestReadDir resolves the store directory for a read-only action
// (list/show), which — unlike record/replay/refine — is allowed a cwd
// fallback. explicit has already been through replaytestDir once in handle(),
// so it is either a caller-supplied directory or an AGNT_PROJECT_PATH
// resolution; only when both are absent does this fall through to
// getProjectPath(), the same resolver every other read/filter tool in this
// package uses. Constructing NewStore(explicit) directly when explicit=="" —
// the bug this replaces — silently handed Store a relative ".agnt/replaytests"
// that resolved against the daemon process's own cwd at file-open time,
// never audited or logged.
func replaytestReadDir(explicit string) string {
	if explicit != "" {
		return explicit
	}
	return getProjectPath()
}

func (h *replaytestHandler) handle(ctx context.Context, in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if !replaytestGatedActions[in.Action] && !replaytestFreeActions[in.Action] {
		return fail[ReplaytestOutput]("unknown action: " + in.Action)
	}

	// Resolve the store directory from an explicit source only (arg or
	// AGNT_PROJECT_PATH); never the process cwd. See replaytestDir — the cwd
	// fallback is the defect that dirtied the working tree with scenario files.
	in.Directory = replaytestDir(in.Directory)

	licenseWarning := ""
	if replaytestGatedActions[in.Action] {
		warning, err := h.lic.Check(license.CapAdvancedTesting)
		if err != nil {
			return fail[ReplaytestOutput](replaytestGateMessage(in.Action, err))
		}
		licenseWarning = warning
	}

	// Write actions must have a caller-supplied destination — refuse rather
	// than fall back to an ambient location. Checked after the license gate so
	// an unlicensed caller still gets the license message first.
	if replaytestWriteActions[in.Action] && in.Directory == "" {
		return fail[ReplaytestOutput]("replaytest " + in.Action + " needs a project directory: pass `directory` or run under `agnt` so AGNT_PROJECT_PATH is set — the scenario store is never written to the process working directory")
	}

	if replaytestGatedActions[in.Action] {
		var (
			res *mcp.CallToolResult
			out ReplaytestOutput
			err error
		)
		switch in.Action {
		case "replay":
			res, out, err = h.handleReplay(ctx, in)
		case "explore":
			res, out, err = h.handleExplore(in)
		case "refine":
			res, out, err = h.handleRefine(ctx, in)
		case "record":
			res, out, err = h.handleRecord(in)
		case "stop":
			res, out, err = h.handleStop(in)
		case "cancel":
			res, out, err = h.handleCancel(in)
		case "compare":
			res, out, err = h.handleCompare(ctx, in)
		case "edit":
			res, out, err = h.handleEdit(in)
		case "undo":
			res, out, err = h.handleUndo(in)
		}
		if licenseWarning != "" && res != nil && !res.IsError {
			out.LicenseWarning = licenseWarning
			res.Content = append(res.Content, &mcp.TextContent{Text: "License: " + licenseWarning})
		}
		return res, out, err
	}

	switch in.Action {
	case "list":
		// Unlike write actions, list is allowed a cwd fallback — but that
		// fallback must go through getProjectPath(), the same explicit,
		// audited resolver every other read/filter tool in this package
		// uses, never an implicit relative path handed to Store.
		names, err := replaytest.NewStore(replaytestReadDir(in.Directory)).List()
		if err != nil {
			return fail[ReplaytestOutput]("failed to list scenarios: " + err.Error())
		}
		out := ReplaytestOutput{Scenarios: names, Success: true}
		return replaytestOK("listed scenarios"), out, nil
	case "show":
		if in.Name == "" {
			return fail[ReplaytestOutput]("provide a scenario name to show")
		}
		sc, err := replaytest.NewStore(replaytestReadDir(in.Directory)).LoadScenario(in.Name)
		if err != nil {
			return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
		}
		data, err := sc.MarshalJSON()
		if err != nil {
			return fail[ReplaytestOutput]("failed to encode scenario: " + err.Error())
		}
		out := ReplaytestOutput{Report: string(data), Success: true, Keys: replaytest.RecordingKeys(sc)}
		return replaytestOK("loaded scenario " + in.Name), out, nil
	}

	return fail[ReplaytestOutput]("unknown action: " + in.Action)
}

// replaytestGateMessage explains a refused Pro action: the license state and
// the command that fixes it (from license.GateError), what stays free, and how
// to see what is installed. A license file that cannot be read is reported as
// that, since activating again would not fix a disk error.
func replaytestGateMessage(action string, err error) string {
	var gate *license.GateError
	if !errors.As(err, &gate) {
		return "replaytest " + action + ": could not read the installed license: " + err.Error() +
			" — `agnt license status` shows what is installed."
	}
	return "replaytest " + action + " is part of agnt Pro (advanced_testing). " + gate.Error() +
		" `list` and `show` stay free; `agnt license status` shows what is installed."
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
	sc, err := store.LoadScenario(in.Name)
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
	if agg.BaselineCaptured > 0 {
		if err := store.SaveScenario(sc); err != nil {
			return fail[ReplaytestOutput]("failed to save captured DOM baseline: " + err.Error())
		}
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
	return ". " + strings.ToUpper(parts[0][:1]) + parts[0][1:] + strings.Join(append([]string{""}, parts[1:]...), "; also ")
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
	sc, err := store.LoadScenario(in.Name)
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
	if cmp.BaselineCaptured > 0 {
		if err := store.SaveScenario(sc); err != nil {
			return fail[ReplaytestOutput]("failed to save captured DOM baseline: " + err.Error())
		}
	}
	data, err := json.MarshalIndent(cmp, "", "  ")
	if err != nil {
		return fail[ReplaytestOutput]("failed to encode comparison: " + err.Error())
	}
	if err := store.SaveComparison(sc.Name, data); err != nil {
		return fail[ReplaytestOutput]("failed to save comparison: " + err.Error())
	}
	msg := compareSummary(cmp)
	if noSandbox {
		msg += noSandboxNote(in)
	}
	out := ReplaytestOutput{Message: msg, Success: true, Comparison: cmp}
	return replaytestOK(msg), out, nil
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

// refinerProvider is the subset of aichannel.Provider the refine adapter needs.
type refinerProvider interface {
	IsConfigured() bool
	Complete(ctx context.Context, systemPrompt, userPrompt string) (*aichannel.Response, error)
}

// handleRefine refines a scenario's auto-captured assertions with an LLM: the
// model decides which assertions to mask (volatile content) vs keep. It uses the
// in-process Anthropic provider, which reads ANTHROPIC_API_KEY / CLAUDE_KEY from
// the environment. When no key is configured it returns honest guidance rather
// than failing.
func (h *replaytestHandler) handleRefine(ctx context.Context, in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide a scenario name to refine")
	}
	provider := aichannel.NewAnthropicProvider(aichannel.ProviderConfig{})
	return h.refineWith(ctx, in, &anthropicRefiner{p: provider})
}

// refineWith is the testable core of handleRefine, parameterized over the LLM
// provider so unit tests can inject a stub.
func (h *replaytestHandler) refineWith(ctx context.Context, in ReplaytestInput, refiner *anthropicRefiner) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if !refiner.p.IsConfigured() {
		// The provider is built in THIS process — the agnt MCP server the agent
		// launched — not in the daemon, so that is the environment to set.
		return fail[ReplaytestOutput]("refine needs an LLM API key — set ANTHROPIC_API_KEY or CLAUDE_KEY in the environment of the agnt MCP server process (the `agnt mcp` your agent launches, not the daemon), restart it, then re-run")
	}

	store := replaytest.NewStore(in.Directory)
	sc, err := store.LoadScenario(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
	}
	if err := replaytest.Refine(ctx, sc, refiner); err != nil {
		return fail[ReplaytestOutput]("refine failed: " + err.Error())
	}
	if err := store.SaveScenario(sc); err != nil {
		return fail[ReplaytestOutput]("failed to save refined scenario: " + err.Error())
	}
	data, err := sc.MarshalJSON()
	if err != nil {
		return fail[ReplaytestOutput]("failed to encode scenario: " + err.Error())
	}
	out := ReplaytestOutput{Report: string(data), Success: true}
	return replaytestOK("refined scenario " + sc.Name), out, nil
}

// anthropicRefiner adapts an aichannel provider to replaytest.LLMClient. It asks
// the model to return the same step array with each assertion's `mask` set
// appropriately, then parses the JSON back.
type anthropicRefiner struct{ p refinerProvider }

const refineSystemPrompt = `You refine browser replay-test assertions. You are given a JSON array of steps; ` +
	`each step has assertions with a "mask" boolean. Mask (set "mask": true) any assertion whose ` +
	`"expect" value is volatile across runs — timestamps, counts, ids, dates, relative times, ` +
	`session-specific strings. Keep (set "mask": false) stable, high-signal assertions. ` +
	`Do not add, remove, or reorder steps or assertions, and do not change any field other than "mask". ` +
	`Reply with ONLY the refined JSON array, no prose, no code fences.`

func (a *anthropicRefiner) RefineAssertions(ctx context.Context, steps []replaytest.Step) ([]replaytest.Step, error) {
	in, err := json.Marshal(steps)
	if err != nil {
		return nil, err
	}
	resp, err := a.p.Complete(ctx, refineSystemPrompt, string(in))
	if err != nil {
		return nil, err
	}
	raw := extractJSONArray(resp.Result)
	if raw == "" {
		return nil, fmt.Errorf("refine: model returned no JSON array")
	}
	var out []replaytest.Step
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, fmt.Errorf("refine: parse model output: %w", err)
	}
	if len(out) != len(steps) {
		return nil, fmt.Errorf("refine: model returned %d steps, want %d", len(out), len(steps))
	}
	return out, nil
}

// extractJSONArray pulls the first top-level JSON array out of a model response,
// tolerating surrounding prose or ```json fences.
func extractJSONArray(s string) string {
	start := strings.IndexByte(s, '[')
	end := strings.LastIndexByte(s, ']')
	if start < 0 || end < 0 || end < start {
		return ""
	}
	return s[start : end+1]
}

// handleRecord opens a recording window for a scenario: it stamps the start
// time and remembers which proxy to pull traffic from. The actual scenario is
// assembled on stop, from the full-fidelity proxy log captured since this
// moment. Recording state lives in-process and survives until stop.
func (h *replaytestHandler) handleRecord(in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide a scenario name to record")
	}
	if in.ProxyID == "" {
		return fail[ReplaytestOutput]("provide a proxy_id to record traffic from")
	}
	// Refuse a name the store cannot save now, not after the recording.
	if err := replaytest.ValidateName(in.Name); err != nil {
		return fail[ReplaytestOutput](err.Error())
	}
	if h.clientFn == nil {
		return fail[ReplaytestOutput]("record/stop require daemon mode — no daemon client is available to pull proxy traffic")
	}
	client, err := h.clientFn()
	if err != nil {
		return fail[ReplaytestOutput]("failed to reach daemon: " + err.Error())
	}
	status, err := client.ProxyStatus(in.ProxyID)
	if err != nil {
		return fail[ReplaytestOutput]("failed to inspect proxy " + in.ProxyID + ": " + err.Error())
	}
	baseURL, _ := status["target_url"].(string)
	if baseURL == "" {
		return fail[ReplaytestOutput]("proxy " + in.ProxyID + " has no target_url")
	}

	now := h.now()
	h.mu.Lock()
	defer h.mu.Unlock()
	if prev, exists := h.sessions[in.Name]; exists && (prev.stopping || prev.pending != nil || now.Sub(prev.Start) < recordingMaxAge) {
		return fail[ReplaytestOutput](fmt.Sprintf(
			"recording already active for %s (started %s ago against proxy %s) — `stop` it to save, or `cancel` it to discard",
			in.Name, now.Sub(prev.Start).Round(time.Second), prev.ProxyID))
	}
	// Either no recording, or an abandoned one past recordingMaxAge: replace it.
	stats, _ := status["log_stats"].(map[string]any)
	dropped, _ := stats["dropped"].(float64)
	sess := recordingSession{
		dropped:   int64(dropped),
		ProxyID:   in.ProxyID,
		Directory: in.Directory,
		BaseURL:   baseURL,
		Start:     now.UTC(),
	}

	msg := fmt.Sprintf("recording %s against proxy %s", in.Name, in.ProxyID)
	// The proxy keeps the app's documents and API/data responses whole and
	// decoded. Only the proxy knows whether another client is recording.
	perr := client.ProxyReplayStart(in.ProxyID, in.Name)
	if perr != nil && strings.Contains(perr.Error(), "already running") {
		return fail[ReplaytestOutput](perr.Error())
	}
	if perr != nil {
		msg += ". WARNING: the proxy's replay recording did not start (" + perr.Error() + "); stop will fall back to the traffic log, which keeps 10KB of each body, no documents and no compressed bodies"
	} else {
		sess.ProxyCapture = true
		msg += "; the proxy keeps the app's documents and API responses whole (static assets are served live at replay)"
	}
	h.sessions[in.Name] = sess
	if err := setReplayCapture(client, in.ProxyID, now.Add(recordingMaxAge)); err != nil {
		msg += ". " + captureOffNote(in.Name, err)
	} else {
		msg += "; calls to other origins are captured from every open tab of the app"
	}
	out := ReplaytestOutput{Message: msg, Success: true}
	return replaytestOK(out.Message), out, nil
}

// replayCaptureKey is the localStorage key api-tracker.js reads; its value is
// the capture's expiry in ms since the epoch.
const replayCaptureKey = "__agnt_replay_capture"

// setReplayCapture switches the page's cross-origin capture on until expiry,
// or off when expiry is zero.
func setReplayCapture(client replaytestLogClient, proxyID string, expiry time.Time) error {
	code := "localStorage.removeItem('" + replayCaptureKey + "'); true"
	if !expiry.IsZero() {
		code = fmt.Sprintf("localStorage.setItem('%s', '%d'); true", replayCaptureKey, expiry.UnixMilli())
	}
	res, err := client.ProxyExec(proxyID, code)
	if err != nil {
		return err
	}
	if e, ok := res["error"].(string); ok && e != "" {
		return errors.New(e)
	}
	return nil
}

// noPageConnected reports whether a proxy exec failed because no page of the
// app was connected to the proxy (proxy.ExecuteJavaScript's error).
func noPageConnected(err error) bool {
	return err != nil && strings.Contains(err.Error(), "no connected clients")
}

// captureOffNote explains, at record, why calls to other origins are not
// being captured and what to do about it.
func captureOffNote(name string, err error) string {
	why := "no page of the app was connected to the proxy when record ran, and record switches capture on inside the page"
	if !noPageConnected(err) {
		why = "the page did not accept the switch (" + err.Error() + ")"
	}
	return "Calls to other origins (third-party APIs) are NOT being captured: " + why +
		". The app's own documents and API calls are recorded by the proxy either way. " +
		"If this flow calls another origin: cancel " + name + ", open the app through the proxy (or reload its tab so it reconnects), " +
		"wait for the page to finish loading, then run record again"
}

// captureLeftOnNote explains, at stop or cancel, that the page's capture
// switch is still on, why, and what that means.
func captureLeftOnNote(err error, started time.Time) string {
	why := "no page of the app is connected to the proxy (the tab was closed or navigated away)"
	if !noPageConnected(err) {
		why = "the page did not answer (" + err.Error() + ")"
	}
	return "The page's cross-origin capture switch is still set in the browser's storage for this app: stop clears it inside the page, and " + why +
		". The recording itself is unaffected. Until the switch expires (" + started.Add(recordingMaxAge).Local().Format("15:04") +
		", 2h after record), a tab of this app opened through the proxy keeps reporting the responses it reads from other origins " +
		"(up to 32 KB each) to the proxy's local traffic log; nothing leaves this machine, and no scenario uses them unless you record again"
}

// handleStop closes the recording window: it pulls the full-fidelity proxy log
// captured since record, assembles a scenario (interactions → steps, HTTP →
// recordings with response bodies preserved), and persists it.
func (h *replaytestHandler) handleStop(in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide a scenario name to stop")
	}

	h.mu.Lock()
	sess, ok := h.sessions[in.Name]
	if !ok || sess.stopping {
		h.mu.Unlock()
		return fail[ReplaytestOutput]("no active recording for " + in.Name)
	}
	sess.stopping = true
	h.sessions[in.Name] = sess
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if sess.stopping {
			sess.stopping = false
			h.sessions[in.Name] = sess
		} else {
			delete(h.sessions, in.Name)
		}
	}()

	store := replaytest.NewStore(sess.Directory)
	if sess.pending != nil {
		if err := store.SaveScenario(sess.pending); err != nil {
			return fail[ReplaytestOutput]("failed to save scenario: " + err.Error())
		}
		sess.stopping = false
		return replaytestOK(sess.result.Message), sess.result, nil
	}
	client, err := h.clientFn()
	if err != nil {
		return fail[ReplaytestOutput]("failed to reach daemon: " + err.Error())
	}

	filter := protocol.LogQueryFilter{Since: sess.Start.Format(time.RFC3339Nano), Types: []string{"http", "interaction", "replay_capture"}}
	entries, _, dropped, err := client.ProxyLogQueryFull(sess.ProxyID, filter)
	if err != nil {
		return fail[ReplaytestOutput]("failed to pull proxy traffic: " + err.Error())
	}

	var capture *proxy.ReplayRecording
	captureNote := ""
	if sess.ProxyCapture {
		if capture, err = client.ProxyReplayStop(sess.ProxyID, in.Name); err != nil {
			if !strings.Contains(err.Error(), proxy.ErrNoReplay.Error()) {
				return fail[ReplaytestOutput]("failed to stop recording: " + err.Error())
			}
			capture = nil
			captureNote = ". WARNING: the proxy's replay recording was lost (" + err.Error() + "); the scenario was assembled from the traffic log, which keeps 10KB of each body and no documents, so replay loads documents live"
		} else if capture.Name != in.Name {
			return fail[ReplaytestOutput]("unexpected recording: " + capture.Name)
		}
	} else {
		captureNote = ". WARNING: assembled from the traffic log (the proxy's replay recording was not running), which keeps 10KB of each body and no documents, so replay loads documents live"
	}
	sc := replaytest.Assemble(in.Name, sess.BaseURL, entries, capture)
	if lost := dropped - sess.dropped; lost > 0 {
		sc.LogWarning = fmt.Sprintf("WARNING: proxy log dropped %d entries during recording; steps or calls may be missing", lost)
		captureNote += ". " + sc.LogWarning
	}
	// Redact before anything reaches the store.
	rules, ruleNote := replaytestRedactRules(sess.Directory)
	redacted := replaytest.Redact(sc, rules)
	st := sc.Stats()
	if capture != nil {
		st.StaticSkipped = capture.StaticSkipped
		st.Canceled = capture.Canceled
	}
	msg := stopSummary(sc, st, capture) + captureNote
	msg += ". " + redactionSummary(redacted, rules) + ruleNote
	if err := setReplayCapture(client, sess.ProxyID, time.Time{}); err != nil {
		msg += ". " + captureLeftOnNote(err, sess.Start)
	}
	out := ReplaytestOutput{Message: msg, Success: true, Recorded: &st, Redacted: redacted}
	if err := store.SaveScenario(sc); err != nil {
		sess.pending, sess.result = sc, out
		return fail[ReplaytestOutput]("failed to save scenario; retry stop: " + err.Error())
	}
	sess.stopping = false
	return replaytestOK(out.Message), out, nil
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

// handleCancel discards an open recording window without saving anything, so
// the scenario name can be recorded again.
func (h *replaytestHandler) handleCancel(in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide a scenario name to cancel")
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	sess, ok := h.sessions[in.Name]
	if !ok || sess.stopping {
		return fail[ReplaytestOutput]("no active recording for " + in.Name)
	}
	msg := "cancelled recording " + in.Name + "; nothing was saved"
	if sess.pending == nil {
		client, err := h.clientFn()
		if err != nil {
			return fail[ReplaytestOutput]("failed to reach daemon: " + err.Error())
		}
		if sess.ProxyCapture {
			if _, err := client.ProxyReplayStop(sess.ProxyID, in.Name); err != nil && !strings.Contains(err.Error(), proxy.ErrNoReplay.Error()) {
				return fail[ReplaytestOutput]("failed to cancel recording: " + err.Error())
			}
		}
		if err := setReplayCapture(client, sess.ProxyID, time.Time{}); err != nil {
			msg += ". " + captureLeftOnNote(err, sess.Start)
		}
	}
	delete(h.sessions, in.Name)
	out := ReplaytestOutput{Message: msg, Success: true}
	return replaytestOK(out.Message), out, nil
}

func replaytestOK(msg string) *mcp.CallToolResult {
	return &mcp.CallToolResult{
		Content: []mcp.Content{&mcp.TextContent{Text: msg}},
	}
}

// RegisterReplaytestTool registers the replaytest MCP tool. The license manager
// gates the record/stop/cancel/refine/replay/explore actions on the advanced_testing
// capability; list/show are free.
func RegisterReplaytestTool(server *mcp.Server, lic *license.Manager, clientFn func() (replaytestLogClient, error)) {
	h := newReplaytestHandler(lic, clientFn)
	addLenientTool(server, &mcp.Tool{
		Name: "replaytest",
		Description: `Record, refine, and replay deterministic browser replay-tests (Pro: advanced_testing).

Actions:
  list:    List saved scenarios (free)
  show:    Print a saved scenario's JSON (free)
  replay:  Run the baseline seed lane (and an optional fuzz preset) against a saved
           scenario, mocking the network in-page; persists and returns a report.
  explore: Compute the breadth-exploration seed partition for a scenario. Returns
           N seeds (explore_agents) for the calling agent to fan out to
           browser-debugger subagents.
  refine:  Use an LLM to mask volatile auto-captured assertions. Requires
           ANTHROPIC_API_KEY or CLAUDE_KEY in the agnt MCP server's environment
           (the process your agent launched, not the daemon).
  record:  Open a recording window against a proxy (record + proxy_id). Captures
           traffic from this moment until stop.
  stop:    Close the recording window (stop + name): pulls the full-fidelity
           proxy log captured since record, assembles a scenario with response
           bodies preserved, redacts credentials (auth and cookie headers,
           URL query credentials, JWTs, secret-named fields, plus the
           project's replaytest.redact rules), and saves it. Reports counts
           by kind, never values. Requires daemon mode.
  cancel:  Discard an open recording window (cancel + name) without saving. An
           unstopped recording also stops reserving its name after 2h.
  edit:    Change a recording on purpose (edit + name + operations): set or
           remove a value at a path in a recorded response, grow an array
           (repeat), set a status, drop a recording, or change a step's
           selector or typed value. The result is validated (nothing is
           written if any operation fails), redacted again, and saved; the
           version it replaced is kept for undo. variant saves the result as
           a new scenario and leaves the original alone.
  undo:    Swap a scenario with the version its last edit replaced.
  compare: Measure the scenario live (real backend) and from the recording,
           runs times each (3-20), interleaved: wall-clock per run, median,
           mean, total, failures, flake rate, speedup. It times agnt's own
           driver (a fresh headless Chrome per run). With grid inputs, adds a
           labelled cloud-grid cost estimate from the measured total time,
           failed runs included. Saves <name>.compare.json.

replay and compare launch headless Chrome with its sandbox. On a host where the
sandbox cannot start (AppArmor userns restriction, root in a CI container),
opt in with chrome_no_sandbox: true or AGNT_CHROME_NO_SANDBOX=1.

Recording captures the app's own calls at the proxy and calls to other origins
(third-party APIs) from the page. Replay answers both from an in-page web worker,
so the backend and third parties can be down.

Examples:
  replaytest {action: "list"}
  replaytest {action: "show", name: "checkout"}
  replaytest {action: "replay", name: "checkout"}
  replaytest {action: "replay", name: "checkout", preset: "http_error"}
  replaytest {action: "explore", name: "checkout", explore_agents: 4}
  replaytest {action: "refine", name: "checkout"}
  replaytest {action: "record", name: "checkout", proxy_id: "dev"}
  replaytest {action: "stop", name: "checkout"}
  replaytest {action: "cancel", name: "checkout"}
  replaytest {action: "edit", name: "checkout", variant: "checkout-empty-cart",
    operations: [{op: "set", recording: "GET /api/cart", path: "items", value: []}]}
  replaytest {action: "undo", name: "checkout"}
  replaytest {action: "compare", name: "checkout", runs: 5}
  replaytest {action: "compare", name: "checkout", runs: 5, grid: {price_per_parallel_month: 99,
    price_source: "https://www.browserstack.com/pricing (Automate Desktop, read 2026-12-09)",
    runs_per_month: 2000, minutes_per_parallel_month: 4800}}`,
	}, func(ctx context.Context, _ *mcp.CallToolRequest, in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
		return h.handle(ctx, in)
	})
}

// replaytestRedactRules reads the project's extra redaction rules from
// .agnt.kdl (replaytest.redact). The built-in rules always apply unless the
// file turns them off; a file that cannot be read keeps them on and the note
// says so.
func replaytestRedactRules(dir string) (replaytest.RedactRules, string) {
	cfg, err := config.LoadAgntConfig(dir)
	if err != nil {
		return replaytest.RedactRules{}, " Project redaction rules could not be read (" + err.Error() + "); only the built-in rules were applied."
	}
	var rules replaytest.RedactRules
	if cfg.Replaytest == nil || cfg.Replaytest.Redact == nil {
		return rules, ""
	}
	r := cfg.Replaytest.Redact
	rules.DefaultsOff = cfg.Replaytest.DefaultsOff()
	rules.Fields = append(rules.Fields, r.Fields...)
	rules.KeepQuery = append(rules.KeepQuery, r.KeepQuery...)
	names := make([]string, 0, len(r.Patterns))
	for n := range r.Patterns {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		// Validated at parse time, so this compiles.
		rules.Patterns = append(rules.Patterns, replaytest.RedactPattern{Name: n, Re: regexp.MustCompile(r.Patterns[n])})
	}
	return rules, ""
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

// handleEdit applies targeted operations to a scenario, validates the result,
// re-runs redaction, keeps the version it replaces as <name>.prev.json, and
// saves. With variant set, the result is a new scenario and the original is
// left alone. Nothing is written when any operation or the validation fails.
func (h *replaytestHandler) handleEdit(in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide the scenario name to edit")
	}
	if len(in.Operations) == 0 {
		return fail[ReplaytestOutput]("provide operations: [{op: \"set\", recording, path, value}, ...]")
	}
	target := in.Name
	if in.Variant != "" {
		if err := replaytest.ValidateName(in.Variant); err != nil {
			return fail[ReplaytestOutput](err.Error())
		}
		target = in.Variant
	}
	store := replaytest.NewStore(in.Directory)
	sc, err := store.LoadScenario(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
	}
	edited, notes, err := replaytest.ApplyEdits(sc, in.Operations)
	if err != nil {
		return fail[ReplaytestOutput]("edit refused, nothing was written: " + err.Error())
	}
	edited.Name = target
	rules, ruleNote := replaytestRedactRules(in.Directory)
	redacted := replaytest.Redact(edited, rules)
	if err := replaytest.ValidateScenario(edited); err != nil {
		return fail[ReplaytestOutput]("edit refused, nothing was written: " + err.Error())
	}
	if prev, err := store.LoadScenario(target); err == nil {
		if err := store.SavePrevious(prev); err != nil {
			return fail[ReplaytestOutput]("failed to keep the previous version, nothing was written: " + err.Error())
		}
	} else if !os.IsNotExist(err) {
		return fail[ReplaytestOutput]("failed to read the previous version, nothing was written: " + err.Error())
	}
	if err := store.SaveScenario(edited); err != nil {
		return fail[ReplaytestOutput]("failed to save the edited scenario: " + err.Error())
	}
	msg := "edited " + in.Name
	if target != in.Name {
		msg += " into the new scenario " + target + " (" + in.Name + " is unchanged)"
	}
	baselines := "No DOM baselines remain; the next replay captures new ones. "
	for _, step := range edited.Steps {
		if step.DOMSignature != "" || len(step.DOMSkeleton) > 0 {
			baselines = "DOM baselines were kept. "
			break
		}
	}
	msg += ": " + strings.Join(notes, "; ") + ". " + baselines + redactionSummary(redacted, rules) + ruleNote
	if target == in.Name {
		msg += ". The version it replaced is kept: `undo` restores it."
	}
	out := ReplaytestOutput{Message: msg, Success: true, Redacted: redacted, Keys: replaytest.RecordingKeys(edited)}
	return replaytestOK(msg), out, nil
}

// handleUndo swaps a scenario with the version its last edit replaced, so a
// second undo redoes the edit.
func (h *replaytestHandler) handleUndo(in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide the scenario name to undo")
	}
	store := replaytest.NewStore(in.Directory)
	prev, err := store.LoadPrevious(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("no previous version of " + in.Name + " to restore: " + err.Error())
	}
	cur, err := store.LoadScenario(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
	}
	if err := store.SaveScenario(prev); err != nil {
		return fail[ReplaytestOutput]("failed to restore the previous version: " + err.Error())
	}
	if err := store.SavePrevious(cur); err != nil {
		if rollback := store.SaveScenario(cur); rollback != nil {
			return fail[ReplaytestOutput](fmt.Sprintf("failed to save redo: %v; rollback failed: %v", err, rollback))
		}
		return fail[ReplaytestOutput]("undo rolled back: " + err.Error())
	}
	msg := "restored the previous version of " + in.Name + "; undo again to go back to the edited one"
	return replaytestOK(msg), ReplaytestOutput{Message: msg, Success: true}, nil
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
