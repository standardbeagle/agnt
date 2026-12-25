package tools

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/standardbeagle/agnt/internal/aichannel"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/go-sdk/mcp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// baselineRunner is a passing seed run that captures the DOM baseline, as the
// headless driver does. during runs while the browser would be.
type baselineRunner struct {
	during    func()
	noCapture bool
}

func (r baselineRunner) RunSeed(_ context.Context, sc *replaytest.Scenario, _ string) (*replaytest.Report, error) {
	r.during()
	rep := replaytest.NewReport(sc.Name)
	rep.AddSeedResult("x", true, nil)
	if !r.noCapture {
		sc.Steps[0].DOMSignature = "captured"
		rep.BaselineCaptured = 1
	}
	return rep, nil
}

// maskingProvider answers refine with every step masked.
type maskingProvider struct{ during func() }

func (maskingProvider) IsConfigured() bool { return true }

func (p maskingProvider) Complete(_ context.Context, _, prompt string) (*aichannel.Response, error) {
	p.during()
	var steps []replaytest.Step
	if err := json.Unmarshal([]byte(prompt), &steps); err != nil {
		return nil, err
	}
	steps[0].DOMSignature = "refined"
	out, err := json.Marshal(steps)
	return &aichannel.Response{Result: string(out)}, err
}

// longActions load a scenario, work on it for seconds to minutes, and save it.
var longActions = map[string]func(h *replaytestHandler, dir string, during func()) (*mcp.CallToolResult, ReplaytestOutput, error){
	"replay": func(h *replaytestHandler, dir string, during func()) (*mcp.CallToolResult, ReplaytestOutput, error) {
		h.replayRunner = func(*replaytest.Driver) replaytest.SeedRunner { return baselineRunner{during: during} }
		return h.handle(context.Background(), ReplaytestInput{Action: "replay", Name: "cart", Directory: dir})
	},
	"compare": func(h *replaytestHandler, dir string, during func()) (*mcp.CallToolResult, ReplaytestOutput, error) {
		h.compareRunners = func(laneOptions) (live, replay replaytest.SeedRunner) {
			return baselineRunner{during: func() {}, noCapture: true}, baselineRunner{during: during}
		}
		return h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "cart", Runs: 3, Directory: dir})
	},
	"refine": func(h *replaytestHandler, dir string, during func()) (*mcp.CallToolResult, ReplaytestOutput, error) {
		return h.refineWith(context.Background(), ReplaytestInput{Name: "cart", Directory: dir}, &anthropicRefiner{p: maskingProvider{during}})
	},
}

func cartVersion(base string) *replaytest.Scenario {
	return &replaytest.Scenario{Name: "cart", Version: 1, BaseURL: base, Blobs: map[string]string{},
		Steps: []replaytest.Step{{Kind: replaytest.StepNavigate, Selector: "/cart"}}}
}

// A recording stopped while a replay, compare or refine of the same name runs
// survives it. The long action saved the version it had loaded over the new
// one, and stop had moved that old version to .prev.json, so no copy was left.
func TestReplaytestLongActionKeepsANewerRecording(t *testing.T) {
	for action, run := range longActions {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			store := replaytest.NewStore(dir)
			require.NoError(t, store.SaveScenario(cartVersion("http://old.test")))
			fake := &fakeLogClient{target: "http://new.test"}
			h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
			_, _, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "cart", ProxyID: "px", Directory: dir})
			require.NoError(t, err)

			stopped := false
			res, _, err := run(h, dir, func() {
				if stopped {
					return
				}
				stopped = true
				res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "cart", Directory: dir})
				require.NoError(t, err)
				require.False(t, res.IsError, resultText(res))
			})
			require.NoError(t, err)
			require.True(t, stopped)

			cur, err := store.LoadScenario("cart")
			require.NoError(t, err)
			assert.Equal(t, "http://new.test", cur.BaseURL, "the new recording")
			prev, err := store.LoadPrevious("cart")
			require.NoError(t, err)
			assert.Equal(t, "http://old.test", prev.BaseURL, "the version undo restores")
			assert.True(t, res.IsError)
			assert.Contains(t, resultText(res), "cart changed while this ran")
			// No result of the old version is left beside the new recording as its own.
			assert.NoFileExists(t, filepath.Join(dir, ".agnt", "replaytests", "cart.compare.json"))
			if action == "replay" {
				data, err := os.ReadFile(filepath.Join(dir, ".agnt", "replaytests", "cart.report.json"))
				require.NoError(t, err)
				assert.Contains(t, string(data), "cart changed while this ran")
			}
		})
	}
}

// A scenario deleted while the action runs stays deleted.
func TestReplaytestLongActionDoesNotBringBackADeletedScenario(t *testing.T) {
	for action, run := range longActions {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			require.NoError(t, replaytest.NewStore(dir).SaveScenario(cartVersion("http://old.test")))
			path := filepath.Join(dir, ".agnt", "replaytests", "cart.json")
			res, _, err := run(newReplaytestHandler(grantingManager(t), nil), dir, func() { _ = os.Remove(path) })
			require.NoError(t, err)
			assert.True(t, res.IsError)
			assert.NoFileExists(t, path)
		})
	}
}

// With nothing else touching the scenario, the long action's result is saved.
func TestReplaytestLongActionSavesItsResult(t *testing.T) {
	for action, run := range longActions {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			store := replaytest.NewStore(dir)
			require.NoError(t, store.SaveScenario(cartVersion("http://old.test")))
			res, _, err := run(newReplaytestHandler(grantingManager(t), nil), dir, func() {})
			require.NoError(t, err)
			require.False(t, res.IsError, resultText(res))
			sc, err := store.LoadScenario("cart")
			require.NoError(t, err)
			assert.NotEmpty(t, sc.Steps[0].DOMSignature)
		})
	}
}

// An edit or undo made meanwhile survives too.
func TestReplaytestLongActionKeepsAnEditOrUndo(t *testing.T) {
	for action, run := range longActions {
		for _, change := range []string{"edit", "undo"} {
			t.Run(action+"/"+change, func(t *testing.T) {
				dir := t.TempDir()
				store := replaytest.NewStore(dir)
				require.NoError(t, store.SaveScenario(cartVersion("http://before.test")))
				require.NoError(t, store.SaveKeepingPrevious(cartVersion("http://old.test")))
				h := newReplaytestHandler(grantingManager(t), nil)
				var after []byte
				path := filepath.Join(dir, ".agnt", "replaytests", "cart.json")
				res, _, err := run(h, dir, func() {
					if after != nil {
						return
					}
					in := ReplaytestInput{Action: change, Name: "cart", Directory: dir}
					if change == "edit" {
						in.Operations = []replaytest.EditOp{{Op: "set_dom_similarity", Value: 0.5}}
					}
					res, _, err := h.handle(context.Background(), in)
					require.NoError(t, err)
					require.False(t, res.IsError, resultText(res))
					after, err = os.ReadFile(path)
					require.NoError(t, err)
				})
				require.NoError(t, err)
				assert.True(t, res.IsError)
				got, err := os.ReadFile(path)
				require.NoError(t, err)
				assert.Equal(t, string(after), string(got))
			})
		}
	}
}

// A run with no baseline to save, the usual one, does not report a result of
// the old version as the new recording's.
func TestReplaytestRunWithoutBaselineNoticesTheChange(t *testing.T) {
	for _, action := range []string{"replay", "compare"} {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			store := replaytest.NewStore(dir)
			require.NoError(t, store.SaveScenario(cartVersion("http://old.test")))
			h := newReplaytestHandler(grantingManager(t), nil)
			r := baselineRunner{noCapture: true, during: func() {
				require.NoError(t, store.SaveKeepingPrevious(cartVersion("http://new.test")))
			}}
			h.replayRunner = func(*replaytest.Driver) replaytest.SeedRunner { return r }
			h.compareRunners = func(laneOptions) (live, replay replaytest.SeedRunner) { return r, r }
			res, _, err := h.handle(context.Background(), ReplaytestInput{Action: action, Name: "cart", Directory: dir})
			require.NoError(t, err)
			assert.True(t, res.IsError)
			assert.Contains(t, resultText(res), "cart changed while this ran")
			assert.NoFileExists(t, filepath.Join(dir, ".agnt", "replaytests", "cart.compare.json"))
		})
	}
}

// Two runs of a new scenario at once both capture the baseline. The first one
// saved is kept, and the other still reports its own result.
func TestReplaytestSecondBaselineIsNotAChange(t *testing.T) {
	for _, action := range []string{"replay", "compare"} {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			store := replaytest.NewStore(dir)
			require.NoError(t, store.SaveScenario(cartVersion("http://old.test")))
			first := cartVersion("http://old.test")
			first.Steps[0].DOMSkeleton = []string{"first"}
			res, out, err := longActions[action](newReplaytestHandler(grantingManager(t), nil), dir, func() {
				require.NoError(t, store.SaveScenario(first))
			})
			require.NoError(t, err)
			require.False(t, res.IsError, resultText(res))
			assert.True(t, out.Success)
			assert.Contains(t, resultText(res), "DOM baselines changed while this ran")
			assert.NotContains(t, resultText(res), "captured the DOM baseline")
			assert.NotContains(t, out.Report, "baseline_captured")
			sc, err := store.LoadScenario("cart")
			require.NoError(t, err)
			assert.Equal(t, []string{"first"}, sc.Steps[0].DOMSkeleton)
		})
	}
}

// A scenario file copied by hand carries the name of the one it came from.
// What an action saves goes into the file it was asked for.
func TestReplaytestCopiedScenarioSavesIntoItsOwnFile(t *testing.T) {
	for action, run := range longActions {
		t.Run(action, func(t *testing.T) {
			dir := t.TempDir()
			store := replaytest.NewStore(dir)
			original := cartVersion("http://old.test")
			original.Name = "original"
			require.NoError(t, store.SaveScenario(original))
			files := filepath.Join(dir, ".agnt", "replaytests")
			before, err := os.ReadFile(filepath.Join(files, "original.json"))
			require.NoError(t, err)
			require.NoError(t, os.WriteFile(filepath.Join(files, "cart.json"), before, 0o600))
			res, _, err := run(newReplaytestHandler(grantingManager(t), nil), dir, func() {})
			require.NoError(t, err)
			require.False(t, res.IsError, resultText(res))
			after, err := os.ReadFile(filepath.Join(files, "original.json"))
			require.NoError(t, err)
			assert.Equal(t, string(before), string(after))
			sc, err := store.LoadScenario("cart")
			require.NoError(t, err)
			assert.NotEmpty(t, sc.Steps[0].DOMSignature)
		})
	}
}

// Refined masks are not saved over a baseline captured meanwhile, and the
// reason given is that one.
func TestReplaytestRefineKeepsABaselineCapturedMeanwhile(t *testing.T) {
	dir := t.TempDir()
	store := replaytest.NewStore(dir)
	require.NoError(t, store.SaveScenario(cartVersion("http://old.test")))
	first := cartVersion("http://old.test")
	first.Steps[0].DOMSkeleton = []string{"first"}
	res, _, err := longActions["refine"](newReplaytestHandler(grantingManager(t), nil), dir, func() {
		require.NoError(t, store.SaveScenario(first))
	})
	require.NoError(t, err)
	require.True(t, res.IsError)
	assert.Contains(t, resultText(res), "DOM baselines of cart changed")
	sc, err := store.LoadScenario("cart")
	require.NoError(t, err)
	assert.Equal(t, []string{"first"}, sc.Steps[0].DOMSkeleton)
}
