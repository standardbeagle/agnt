package tools

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/go-sdk/mcp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// grantingManager builds a license.Manager that grants advanced_testing.
func grantingManager(t *testing.T) *license.Manager {
	t.Helper()
	p := &license.Payload{
		Email:        "test@example.com",
		IssuedAt:     time.Now(),
		Expiry:       time.Now().Add(24 * time.Hour),
		Capabilities: []string{string(license.CapAdvancedTesting)},
	}
	return license.NewManagerForTest(license.Evaluate(p, time.Now()))
}

// resultText concatenates the text from a CallToolResult's content blocks.
func resultText(res *mcp.CallToolResult) string {
	var b strings.Builder
	for _, c := range res.Content {
		if tc, ok := c.(*mcp.TextContent); ok {
			b.WriteString(tc.Text)
		}
	}
	return b.String()
}

func TestReplaytestGate(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir()) // not the license of the machine it runs on
	gated := []string{"record", "refine", "replay", "explore", "compare", "edit", "undo"}
	free := []string{"list", "show"}

	missing := newReplaytestHandler(license.NewManager(), nil) // unloaded => capability NOT granted
	for _, a := range gated {
		res, _, err := missing.handle(context.Background(), ReplaytestInput{Action: a, Name: "x"})
		require.NoError(t, err)
		require.NotNil(t, res)
		assert.True(t, res.IsError, "action %s should be license-blocked", a)
		assert.Contains(t, resultText(res), "activate")
	}
	for _, a := range free {
		res, _, err := missing.handle(context.Background(), ReplaytestInput{Action: a})
		require.NoError(t, err)
		require.NotNil(t, res)
		// Free actions are not license-gated: they never emit the activate
		// prompt (a missing-name validation error is fine — it is not the
		// license block being asserted here).
		assert.NotContains(t, resultText(res), "activate", "action %s should not be license-blocked", a)
	}

	// stop and cancel reach their own work: with nothing recording they say so.
	for _, a := range []string{"stop", "cancel"} {
		res, _, err := missing.handle(context.Background(), ReplaytestInput{Action: a, Name: "x"})
		require.NoError(t, err)
		assert.Contains(t, resultText(res), "no active recording for x", a)
	}

	res, _, err := missing.handle(context.Background(), ReplaytestInput{Action: "bogus"})
	require.NoError(t, err)
	assert.True(t, res.IsError)
}

// TestReplaytestShowWithLicense saves a scenario to a temp-dir store and shows it
// under a granting license, asserting the scenario name round-trips.
func TestReplaytestShowWithLicense(t *testing.T) {
	dir := t.TempDir()
	sc := &replaytest.Scenario{
		Name:    "checkout",
		Version: 1,
		BaseURL: "http://localhost:3000",
		Steps: []replaytest.Step{
			{Index: 0, Kind: replaytest.StepNavigate, Selector: "/cart"},
		},
	}
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(sc))

	h := newReplaytestHandler(grantingManager(t), nil)
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "show", Name: "checkout", Directory: dir})
	require.NoError(t, err)
	assert.False(t, res.IsError)
	assert.True(t, out.Success)
	assert.Contains(t, out.Report, "checkout")
}

// TestReplaytestExploreSeedPartition verifies that explore partitions a scenario
// with two navigate steps into exactly explore_agents seeds, cycling routes.
func TestReplaytestExploreSeedPartition(t *testing.T) {
	dir := t.TempDir()
	sc := &replaytest.Scenario{
		Name:    "tour",
		Version: 1,
		BaseURL: "http://localhost:3000",
		Steps: []replaytest.Step{
			{Index: 0, Kind: replaytest.StepNavigate, Selector: "/home"},
			{Index: 1, Kind: replaytest.StepClick, Selector: "#go"},
			{Index: 2, Kind: replaytest.StepNavigate, Selector: "/account"},
		},
	}
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(sc))

	h := newReplaytestHandler(grantingManager(t), nil)
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "explore", Name: "tour", Directory: dir, ExploreAgents: 3})
	require.NoError(t, err)
	assert.False(t, res.IsError)
	require.True(t, out.Success)
	require.Len(t, out.Seeds, 3)
	// Two distinct navigate routes, padded to 3 by cycling.
	assert.Equal(t, "/home", out.Seeds[0].Route)
	assert.Equal(t, "/account", out.Seeds[1].Route)
	assert.Equal(t, "/home", out.Seeds[2].Route)
	assert.Equal(t, 2, out.Seeds[2].Index)
}

// TestReplaytestRefineNoKeyGuidance verifies refine fails loud (IsError, per the
// handler contract) with guidance that names the right process when no LLM API
// key is configured.
func TestReplaytestRefineNoKeyGuidance(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "")
	t.Setenv("CLAUDE_KEY", "")
	dir := t.TempDir()
	sc := &replaytest.Scenario{Name: "r", Version: 1, BaseURL: "http://x", Steps: []replaytest.Step{{Kind: replaytest.StepNavigate}}}
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(sc))

	h := newReplaytestHandler(grantingManager(t), nil)
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "refine", Name: "r", Directory: dir})
	require.NoError(t, err)
	assert.True(t, res.IsError)
	assert.False(t, out.Success)
	assert.Contains(t, resultText(res), "API key")
	assert.Contains(t, resultText(res), "MCP server", "the key is read by the MCP process, not the daemon")
	assert.NotContains(t, resultText(res), "daemon's environment")
}

// A missing required parameter is a failure on every action, not a successful
// result that happens to carry success:false.
func TestReplaytestMissingParamsAreErrors(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000"}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	dir := t.TempDir()
	for _, in := range []ReplaytestInput{
		{Action: "record", Directory: dir},
		{Action: "record", Name: "x", Directory: dir},
		{Action: "stop", Directory: dir},
		{Action: "cancel", Directory: dir},
		{Action: "show", Directory: dir},
		{Action: "replay", Directory: dir},
		{Action: "refine", Directory: dir},
		{Action: "explore", Directory: dir},
	} {
		res, _, err := h.handle(context.Background(), in)
		require.NoError(t, err)
		assert.True(t, res.IsError, "%+v must be IsError", in)
	}
}

// An unstopped recording must not reserve its name forever: cancel releases it
// at once, and one abandoned past recordingMaxAge is replaced by a new record.
func TestReplaytestRecordingCancelAndExpiry(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000"}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	now := time.Now()
	h.now = func() time.Time { return now }
	rec := ReplaytestInput{Action: "record", Name: "checkout", ProxyID: "px", Directory: t.TempDir()}
	call := func(in ReplaytestInput) *mcp.CallToolResult {
		t.Helper()
		res, _, err := h.handle(context.Background(), in)
		require.NoError(t, err)
		return res
	}

	require.False(t, call(rec).IsError)
	dup := call(rec)
	require.True(t, dup.IsError)
	assert.Contains(t, resultText(dup), "cancel", "the rejection names the way out")

	require.False(t, call(ReplaytestInput{Action: "cancel", Name: "checkout"}).IsError)
	assert.True(t, call(ReplaytestInput{Action: "cancel", Name: "checkout"}).IsError, "nothing left to cancel")
	require.False(t, call(rec).IsError, "cancel released the name")

	now = now.Add(recordingMaxAge - time.Second)
	assert.True(t, call(rec).IsError, "still reserved just inside the max age")
	now = now.Add(2 * time.Second)
	assert.False(t, call(rec).IsError, "an abandoned recording past the max age is replaced")
}

// TestComputeExploreSeedsFallback verifies the BaseURL fallback when a scenario
// has no navigate steps and a default agent count.
func TestComputeExploreSeedsFallback(t *testing.T) {
	sc := &replaytest.Scenario{Name: "n", BaseURL: "http://localhost:8080"}
	seeds := computeExploreSeeds(sc, 0)
	require.Len(t, seeds, 1)
	assert.Equal(t, "http://localhost:8080", seeds[0].Route)
}

// fakeLogClient is an in-memory replaytestLogClient for record/stop tests.
type fakeLogClient struct {
	entries   []proxy.LogEntry
	target    string
	pullCalls int
	dropped   int64
	readPanel bool
	lastSince string
	// execCodes records every ProxyExec; execErr makes it fail (no page).
	execCodes []string
	execErr   error
	// capture is what ProxyReplayStop returns; replayStartErr makes
	// ProxyReplayStart fail (an older daemon).
	capture        *proxy.ReplayRecording
	replayStartErr error
	replayStarts   []string
	replayStops    int
}

func (f *fakeLogClient) ProxyReplayStart(id, name string) error {
	f.replayStarts = append(f.replayStarts, id+"/"+name)
	return f.replayStartErr
}

func (f *fakeLogClient) ProxyReplayStop(id, name string) (*proxy.ReplayRecording, error) {
	f.replayStops++
	if f.capture == nil {
		// No proxy recording to return: stop falls back to the log.
		return nil, proxy.ErrNoReplay
	}
	return f.capture, nil
}

func (f *fakeLogClient) ProxyExec(id, code string, frameID ...string) (map[string]interface{}, error) {
	f.execCodes = append(f.execCodes, code)
	if f.execErr != nil {
		return nil, f.execErr
	}
	return map[string]interface{}{"result": true}, nil
}

func (f *fakeLogClient) ProxyLogQueryFull(proxyID string, filter protocol.LogQueryFilter) ([]proxy.LogEntry, int64, int64, error) {
	f.pullCalls++
	f.lastSince = filter.Since
	f.readPanel = len(filter.Types) == 0 || slices.Contains(filter.Types, "panel_message")
	return f.entries, int64(len(f.entries)), f.dropped, nil
}

func (f *fakeLogClient) ProxyStatus(id string) (map[string]interface{}, error) {
	return map[string]interface{}{"target_url": f.target, "log_stats": map[string]any{"dropped": float64(f.dropped)}}, nil
}

func TestReplaytestLogLossDuringRecording(t *testing.T) {
	f := plantedClient()
	f.dropped = 7
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return f, nil })
	in := ReplaytestInput{Name: "a", ProxyID: "px", Directory: t.TempDir()}
	h.handleRecord(in)
	f.dropped += 3
	_, out, _ := h.handleStop(in)
	sc, err := replaytest.NewStore(in.Directory).LoadScenario("a")
	require.NoError(t, err)
	assert.Contains(t, sc.LogWarning, "dropped 3")
	assert.Contains(t, out.Message, "dropped 3")
}

func TestReplaytestStopLeavesPanelUnread(t *testing.T) {
	f := plantedClient()
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return f, nil })
	recordPlanted(t, h, t.TempDir())
	assert.False(t, f.readPanel, "stop read panel messages")
}

// TestReplaytestStopWithoutRecord asserts stop with no prior record is an error
// and never touches the daemon client.
func TestReplaytestStopWithoutRecord(t *testing.T) {
	fake := &fakeLogClient{}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })

	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "ghost"})
	require.NoError(t, err)
	require.NotNil(t, res)
	assert.True(t, res.IsError)
	assert.Contains(t, resultText(res), "no active recording")
	assert.Equal(t, 0, fake.pullCalls, "stop without record must not call the client")
}

func TestReplaytestRecordRequiresDaemonMode(t *testing.T) {
	h := newReplaytestHandler(grantingManager(t), nil)

	res, _, err := h.handle(context.Background(), ReplaytestInput{
		Action: "record", Name: "checkout", ProxyID: "px", Directory: t.TempDir(),
	})
	require.NoError(t, err)
	require.NotNil(t, res)
	assert.True(t, res.IsError)
	assert.Contains(t, resultText(res), "require daemon mode")
}

func TestReplaytestCancelRetry(t *testing.T) {
	f := plantedClient()
	var offline error
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return f, offline })
	in := ReplaytestInput{Name: "a", ProxyID: "px", Directory: t.TempDir()}
	h.handleRecord(in)
	offline = context.Canceled
	res, _, _ := h.handleCancel(in)
	assert.True(t, res.IsError, "cancel succeeded offline")
	offline = nil
	res, _, _ = h.handleCancel(in)
	assert.False(t, res.IsError, resultText(res))
}

func TestReplaytestRetryStopKeepsCapture(t *testing.T) {
	f := plantedClient()
	f.capture = &proxy.ReplayRecording{Name: "a", Calls: []proxy.ReplayCall{{Method: "GET", URL: "/", Status: 200, Body: "whole"}}}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return f, nil })
	in := ReplaytestInput{Name: "a", ProxyID: "px", Directory: t.TempDir()}
	block := filepath.Join(in.Directory, ".agnt")
	require.NoError(t, os.WriteFile(block, nil, 0600))
	h.handleRecord(in)
	res, _, _ := h.handleStop(in)
	require.True(t, res.IsError)
	f.capture = nil
	require.NoError(t, os.Remove(block))
	res, _, _ = h.handleStop(in)
	require.False(t, res.IsError, resultText(res))
	sc, err := replaytest.NewStore(in.Directory).LoadScenario("a")
	require.NoError(t, err)
	assert.Equal(t, "whole", sc.Blobs["blob:0"])
}

func TestReplaytestStopClaim(t *testing.T) {
	f := plantedClient()
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return f, nil })
	in := ReplaytestInput{Name: "a", ProxyID: "px", Directory: t.TempDir()}
	res, _, _ := h.handleRecord(in)
	require.False(t, res.IsError)
	client := h.clientFn
	h.clientFn = func() (replaytestLogClient, error) {
		h.clientFn = client
		other, _, _ := h.handleStop(in)
		assert.True(t, other.IsError, "second stop also saved")
		return f, nil
	}
	res, _, _ = h.handleStop(in)
	assert.False(t, res.IsError)
}

func TestReplaytestConflictingProxyRecord(t *testing.T) {
	f := plantedClient()
	f.capture = &proxy.ReplayRecording{Name: "a"}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return f, nil })
	in := ReplaytestInput{Name: "a", ProxyID: "px", Directory: t.TempDir()}
	res, _, _ := h.handleRecord(in)
	require.False(t, res.IsError)
	f.replayStartErr = proxy.ErrReplayActive
	in.Name = "b"
	res, _, _ = h.handleRecord(in)
	assert.True(t, res.IsError, "second recording accepted")
	assert.Zero(t, f.replayStops, "first recording discarded")
	f.replayStartErr = nil
	in.ProxyID = "other"
	res, _, _ = h.handleRecord(in)
	assert.False(t, res.IsError, "refused start reserved the name")
}

func TestReplaytestDuplicateRecordRejected(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000"}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	in := ReplaytestInput{Action: "record", Name: "checkout", ProxyID: "px", Directory: t.TempDir()}

	first, _, err := h.handle(context.Background(), in)
	require.NoError(t, err)
	assert.False(t, first.IsError)

	second, _, err := h.handle(context.Background(), in)
	require.NoError(t, err)
	assert.True(t, second.IsError)
	assert.Contains(t, resultText(second), "already active")
}

// TestReplaytestRecordThenStop drives a full record→stop flow against a fake
// client and asserts the assembled scenario (with response body preserved as a
// recording) is saved and the client was pulled exactly once.
func TestReplaytestRecordThenStop(t *testing.T) {
	dir := t.TempDir()
	fake := &fakeLogClient{
		target: "http://localhost:3000",
		entries: []proxy.LogEntry{
			{
				Type: proxy.LogTypeHTTP,
				HTTP: &proxy.HTTPLogEntry{
					ID:           "r1",
					Method:       "GET",
					URL:          "http://localhost:3000/api/items",
					StatusCode:   200,
					ResponseBody: `{"items":[1,2,3]}`,
				},
			},
		},
	}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })

	rec, recOut, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "checkout", ProxyID: "px", Directory: dir})
	require.NoError(t, err)
	assert.False(t, rec.IsError)
	assert.True(t, recOut.Success)

	stop, stopOut, err := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "checkout", Directory: dir})
	require.NoError(t, err)
	assert.False(t, stop.IsError)
	require.True(t, stopOut.Success)
	assert.Equal(t, 1, fake.pullCalls)
	assert.NotEmpty(t, fake.lastSince, "stop must filter traffic since record start")

	// Scenario persisted with the response body preserved as a recording blob.
	sc, err := replaytest.NewStore(dir).LoadScenario("checkout")
	require.NoError(t, err)
	assert.Equal(t, "http://localhost:3000", sc.BaseURL)
	require.Len(t, sc.Recordings, 1)
	require.Len(t, sc.Blobs, 1)
	assert.Contains(t, sc.Blobs["blob:0"], "items")

	// Recording session is cleared; a second stop reports no active recording.
	again, _, err := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "checkout", Directory: dir})
	require.NoError(t, err)
	assert.True(t, again.IsError)
}

// TestReplaytestReadDir pins the read-path directory resolution: an explicit
// directory always wins, and an empty one falls through to getProjectPath()
// — the same explicit, audited resolver every other read/filter tool in this
// package uses — never an implicit relative path handed straight to
// replaytest.NewStore (the bug this replaced: NewStore("") silently resolved
// ".agnt/replaytests" against the daemon process's own cwd).
func TestReplaytestReadDir(t *testing.T) {
	assert.Equal(t, "/tmp/explicit-project", replaytestReadDir("/tmp/explicit-project"))
	assert.Equal(t, getProjectPath(), replaytestReadDir(""))
}

// With the proxy's replay recording running, stop assembles from it: the
// document is recorded, statics are counted, and an undecodable body is
// named loudly as unreplayable. cancel stops the proxy's recording too.
func TestReplaytestStopUsesProxyCaptureAndNamesUnreplayable(t *testing.T) {
	dir := t.TempDir()
	fake := &fakeLogClient{
		target: "http://localhost:3000",
		capture: &proxy.ReplayRecording{
			Name:          "home",
			TargetURL:     "http://localhost:3000",
			StaticSkipped: 7,
			Calls: []proxy.ReplayCall{
				{Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/", Status: 200, Headers: map[string]string{"Content-Type": "text/html"}, Body: "<!DOCTYPE html><p>hi"},
				{Kind: proxy.ReplayKindData, Method: "GET", URL: "/api/items", Status: 200, Body: `{"items":[]}`},
				{Kind: proxy.ReplayKindData, Method: "GET", URL: "/api/blob", Status: 200, Undecodable: `content coding "compress" has no decoder`},
			},
		},
	}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	_, recOut, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "home", ProxyID: "px", Directory: dir})
	require.NoError(t, err)
	assert.Contains(t, recOut.Message, "documents and API responses whole")
	assert.Equal(t, []string{"px/home"}, fake.replayStarts)

	stop, out, err := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "home", Directory: dir})
	require.NoError(t, err)
	require.False(t, stop.IsError, resultText(stop))
	assert.Equal(t, 1, fake.replayStops)
	assert.Contains(t, out.Message, "3 from the app's own origin (1 of them documents)")
	assert.Contains(t, out.Message, "7 static asset request(s) not recorded")
	assert.Contains(t, out.Message, "UNREPLAYABLE: 1 recording(s)")
	assert.Contains(t, out.Message, "GET /api/blob")
	assert.NotContains(t, out.Message, "WARNING")
	require.NotNil(t, out.Recorded)
	assert.Equal(t, 1, out.Recorded.Documents)

	_, _, err = h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "again", ProxyID: "px", Directory: dir})
	require.NoError(t, err)
	_, _, err = h.handle(context.Background(), ReplaytestInput{Action: "cancel", Name: "again", Directory: dir})
	require.NoError(t, err)
	assert.Equal(t, 2, fake.replayStops, "cancel stops the proxy's recording")
}
