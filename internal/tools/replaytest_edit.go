package tools

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"

	"github.com/standardbeagle/agnt/internal/aichannel"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/go-sdk/mcp"
)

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
	sc, loaded, err := store.LoadScenarioContent(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
	}
	if err := replaytest.Refine(ctx, sc, refiner); err != nil {
		return fail[ReplaytestOutput]("refine failed: " + err.Error())
	}
	saved, err := h.finishWorkedOn(store, sc, loaded, true)
	if err != nil {
		return fail[ReplaytestOutput](err.Error())
	}
	if !saved {
		return fail[ReplaytestOutput]("the DOM baselines of " + sc.Name + " changed while refine ran (a replay saved its own, or an edit or undo changed them), so the refined version was not saved over them; run refine again")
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
	h.versions.Lock()
	defer h.versions.Unlock()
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
	if _, err := store.LoadScenario(target); err != nil && !os.IsNotExist(err) {
		return fail[ReplaytestOutput]("failed to read the previous version, nothing was written: " + err.Error())
	}
	if err := store.SaveKeepingPrevious(edited); err != nil {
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

// handleUndo swaps a scenario with the version its last edit or stop replaced, so a
// second undo redoes the edit.
func (h *replaytestHandler) handleUndo(in ReplaytestInput) (*mcp.CallToolResult, ReplaytestOutput, error) {
	if in.Name == "" {
		return fail[ReplaytestOutput]("provide the scenario name to undo")
	}
	h.versions.Lock()
	defer h.versions.Unlock()
	store := replaytest.NewStore(in.Directory)
	prev, err := store.LoadPrevious(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("no previous version of " + in.Name + " to restore: " + err.Error())
	}
	cur, err := store.LoadScenario(in.Name)
	if err != nil {
		return fail[ReplaytestOutput]("failed to load scenario: " + err.Error())
	}
	if err := h.restoreVersion(store, prev); err != nil {
		return fail[ReplaytestOutput]("failed to restore the previous version: " + err.Error())
	}
	if err := store.SavePrevious(cur); err != nil {
		if rollback := store.SaveScenario(cur); rollback != nil {
			return fail[ReplaytestOutput](fmt.Sprintf("failed to save redo: %v; rollback failed: %v", err, rollback))
		}
		return fail[ReplaytestOutput]("undo rolled back: " + err.Error())
	}
	msg := "restored the previous version of " + in.Name + "; undo again to go back"
	return replaytestOK(msg), ReplaytestOutput{Message: msg, Success: true}, nil
}
