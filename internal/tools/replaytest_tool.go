package tools

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/go-sdk/mcp"
)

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
	// versions is held while a scenario and its previous version change together.
	versions sync.Mutex
	// now is the clock seam for recording expiry.
	now           func() time.Time
	saveRecording func(*replaytest.Store, *replaytest.Scenario) error
	// restoreVersion writes the version undo brings back; tests make it fail.
	restoreVersion func(*replaytest.Store, *replaytest.Scenario) error
	// compareRunners builds compare's live and replay lanes; tests script them.
	compareRunners func(o laneOptions) (live, replay replaytest.SeedRunner)
	// replayRunner turns replay's configured driver into the runner it uses;
	// production runs the driver itself, tests substitute a failing one.
	replayRunner func(d *replaytest.Driver) replaytest.SeedRunner
}

func newReplaytestHandler(lic *license.Manager, clientFn func() (replaytestLogClient, error)) *replaytestHandler {
	return &replaytestHandler{
		lic:            lic,
		clientFn:       clientFn,
		sessions:       make(map[string]recordingSession),
		now:            time.Now,
		saveRecording:  saveKeepingPrevious,
		restoreVersion: (*replaytest.Store).SaveScenario,
		compareRunners: headlessCompareRunners,
		replayRunner:   func(d *replaytest.Driver) replaytest.SeedRunner { return d },
	}
}

var replaytestGatedActions = map[string]bool{
	"edit":    true,
	"record":  true,
	"refine":  true,
	"replay":  true,
	"explore": true,
	"compare": true,
}

// replaytestEndingActions finish or take back work. They are never refused for
// the license: a recording running when it ends must still be saved or
// discarded, and undo, which only swaps two saved versions, is how the recording
// that stop replaced comes back. Only record and edit begin Pro work.
var replaytestEndingActions = map[string]bool{
	"stop":   true,
	"cancel": true,
	"undo":   true,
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
	ending := replaytestEndingActions[in.Action]
	if !replaytestGatedActions[in.Action] && !ending && !replaytestFreeActions[in.Action] {
		return fail[ReplaytestOutput]("unknown action: " + in.Action)
	}

	// Resolve the store directory from an explicit source only (arg or
	// AGNT_PROJECT_PATH); never the process cwd. See replaytestDir — the cwd
	// fallback is the defect that dirtied the working tree with scenario files.
	in.Directory = replaytestDir(in.Directory)

	licenseWarning := ""
	if replaytestGatedActions[in.Action] || ending {
		warning, err := h.lic.Check(license.CapAdvancedTesting)
		if err != nil && !ending {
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

	if replaytestGatedActions[in.Action] || ending {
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
		" `list` and `show` stay free, and `stop`, `cancel` and `undo` always work. `agnt license status` shows what is installed."
}

func replaytestOK(msg string) *mcp.CallToolResult {
	return &mcp.CallToolResult{
		Content: []mcp.Content{&mcp.TextContent{Text: msg}},
	}
}

// RegisterReplaytestTool registers the replaytest MCP tool. The license manager
// gates the record/refine/replay/explore/compare/edit actions on the
// advanced_testing capability; list/show are free, and stop/cancel/undo always
// work.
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
           by kind, never values. Requires daemon mode. Works without a
           license, as cancel does.
  cancel:  Discard an open recording window (cancel + name) without saving. An
           unstopped recording also stops reserving its name after 2h.
  edit:    Change a recording on purpose (edit + name + operations): set or
           remove a value at a path in a recorded response, grow an array
           (repeat), set a status, drop a recording, or change a step's
           selector or typed value. The result is validated (nothing is
           written if any operation fails), redacted again, and saved; the
           version it replaced is kept for undo. variant saves the result as
           a new scenario and leaves the original alone.
  undo:    Swap a scenario with the version its last edit or stop replaced.
           Works without a license.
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
