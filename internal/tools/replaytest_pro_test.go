package tools

import (
	"context"
	"errors"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

func managerWith(t *testing.T, expiry time.Time, caps ...license.Capability) *license.Manager {
	t.Helper()
	var cs []string
	for _, c := range caps {
		cs = append(cs, string(c))
	}
	p := &license.Payload{Email: "test@example.com", IssuedAt: expiry.Add(-365 * 24 * time.Hour), Expiry: expiry, Capabilities: cs}
	return license.NewManagerForTest(license.Evaluate(p, time.Now()))
}

// The refusal names the license state and its fix (the GateError text, which
// the handler used to drop for one fixed line), and says what stays free.
func TestReplaytestGateMessageNamesStateAndFix(t *testing.T) {
	cases := []struct {
		name string
		mgr  *license.Manager
		want string
	}{
		{"missing", license.NewManagerForTest(license.Status{State: license.StateMissing}), "no license installed"},
		{"invalid", license.NewManagerForTest(license.Status{State: license.StateInvalid}), "installed license is invalid"},
		{"expired", managerWith(t, time.Now().Add(-30*24*time.Hour), license.CapAdvancedTesting), "expired more than 14 days ago"},
		{"not in plan", managerWith(t, time.Now().Add(24*time.Hour), license.CapWholeSite), "not included in your current license plan"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newReplaytestHandler(tc.mgr, nil)
			res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "x", Directory: t.TempDir()})
			require.NoError(t, err)
			require.True(t, res.IsError)
			text := resultText(res)
			assert.Contains(t, text, "replaytest compare is part of agnt Pro (advanced_testing)")
			assert.Contains(t, text, tc.want)
			assert.Contains(t, text, "`list` and `show` stay free")
			assert.Contains(t, text, "agnt license status")
		})
	}
}

func TestReplaytestGateMessageDoesNotBlameActivationForReadErrors(t *testing.T) {
	msg := replaytestGate("replay").refusal(errors.New("reading license: permission denied"))
	assert.Contains(t, msg, "could not read the installed license")
	assert.NotContains(t, msg, "agnt activate")
}

// During the grace period Pro works and the renewal notice reaches the caller.
func TestReplaytestGraceWarningReachesCaller(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000"}
	mgr := managerWith(t, time.Now().Add(-2*24*time.Hour), license.CapAdvancedTesting)
	h := newReplaytestHandler(mgr, func() (replaytestLogClient, error) { return fake, nil })
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "g", ProxyID: "px", Directory: t.TempDir()})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	assert.Contains(t, out.LicenseWarning, "license expired")
	assert.Contains(t, resultText(res), "License: license expired")
}

// A recording running when the license ends can still be saved or discarded.
func TestReplaytestStopAndCancelAfterTheLicenseEnds(t *testing.T) {
	for _, action := range []string{"stop", "cancel"} {
		t.Run(action, func(t *testing.T) {
			fake := &fakeLogClient{target: "http://localhost:3000", entries: []proxy.LogEntry{
				{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/cart", StatusCode: 200, ResponseBody: `{"items":[]}`}},
			}}
			h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
			dir := t.TempDir()
			res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "cart", ProxyID: "px", Directory: dir})
			require.NoError(t, err)
			require.False(t, res.IsError, resultText(res))

			h.lic = managerWith(t, time.Now().Add(-60*24*time.Hour), license.CapAdvancedTesting)
			res, _, err = h.handle(context.Background(), ReplaytestInput{Action: action, Name: "cart"})
			require.NoError(t, err)
			require.False(t, res.IsError, resultText(res))
			assert.Equal(t, 1, fake.replayStops, "the proxy's recording is ended")
			assert.Empty(t, h.sessions, "the name is released")

			sc, err := replaytest.NewStore(dir).LoadScenario("cart")
			if action == "cancel" {
				require.Error(t, err, "cancel saves nothing")
			} else {
				require.NoError(t, err)
				assert.Equal(t, []string{"GET /api/cart"}, replaytest.RecordingKeys(sc))
			}

			res, _, err = h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "more", ProxyID: "px", Directory: dir})
			require.NoError(t, err)
			require.True(t, res.IsError, "a new recording is Pro work")
		})
	}
}

// record switches the page's cross-origin capture on with an expiry; stop
// switches it off and reports what was recorded by kind.
func TestReplaytestRecordStopSwitchCaptureAndCountExternal(t *testing.T) {
	now := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	fake := &fakeLogClient{target: "http://localhost:3000"}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	h.now = func() time.Time { return now }
	dir := t.TempDir()

	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "pay", ProxyID: "px", Directory: dir})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	require.Len(t, fake.execCodes, 1)
	assert.Contains(t, fake.execCodes[0], "localStorage.setItem('__agnt_replay_capture'")
	assert.Contains(t, fake.execCodes[0], "'"+strconv.FormatInt(now.Add(recordingMaxAge).UnixMilli(), 10)+"'")
	assert.Contains(t, out.Message, "calls to other origins are captured")

	fake.entries = []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/cart", StatusCode: 200, ResponseBody: `{"items":[]}`}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/catalog", StatusCode: 200,
			ResponseBody: `[{"id":1}` + proxy.TruncatedBodySuffix, ResponseBodyIncomplete: true}},
		{Type: proxy.LogTypeReplayCapture, ReplayCapture: &proxy.ReplayCaptureEntry{Method: "POST", URL: "https://pay.example/v1/charges", Status: 201, Body: `{"id":"ch_1"}`}},
	}
	res, out, err = h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "pay"})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	require.Len(t, fake.execCodes, 2)
	assert.Contains(t, fake.execCodes[1], "localStorage.removeItem('__agnt_replay_capture')")
	require.NotNil(t, out.Recorded)
	assert.Equal(t, 2, out.Recorded.SameOrigin)
	assert.Equal(t, 1, out.Recorded.External)
	assert.Equal(t, []string{"GET /api/catalog"}, out.Recorded.Truncated)
	assert.Contains(t, out.Message, "2 from the app's own origin, 1 from other origins")
	assert.Contains(t, out.Message, "1 recording(s) hold only part of the response body")
	assert.Contains(t, out.Message, "GET /api/catalog")
}

// With no page connected the recording still opens, and says plainly that
// calls to other origins are not being captured, why, and what to do.
func TestReplaytestRecordWithoutPageSaysExternalNotCaptured(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000", execErr: errors.New("no connected clients")}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "p", ProxyID: "px", Directory: t.TempDir()})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	assert.True(t, out.Success)
	assert.Contains(t, out.Message, "Calls to other origins (third-party APIs) are NOT being captured")
	assert.Contains(t, out.Message, "no page of the app was connected to the proxy when record ran")
	assert.Contains(t, out.Message, "The app's own documents and API calls are recorded by the proxy either way")
	assert.Contains(t, out.Message, "cancel p, open the app through the proxy (or reload its tab so it reconnects), wait for the page to finish loading, then run record again")

	// stop with the page still gone: the switch stays set; say why and
	// whether it matters.
	res, out, err = h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "p"})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	assert.Contains(t, out.Message, "The page's cross-origin capture switch is still set")
	assert.Contains(t, out.Message, "no page of the app is connected to the proxy (the tab was closed or navigated away)")
	assert.Contains(t, out.Message, "The recording itself is unaffected")
	assert.Contains(t, out.Message, "nothing leaves this machine")
	assert.NotContains(t, out.Message, "could not be cleared")
}

// A page that is connected but refuses the switch is named as such.
func TestReplaytestRecordCaptureRefusedNamesTheError(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000", execErr: errors.New("SecurityError: localStorage is disabled")}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	_, out, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "q", ProxyID: "px", Directory: t.TempDir()})
	require.NoError(t, err)
	assert.Contains(t, out.Message, "the page did not accept the switch (SecurityError: localStorage is disabled)")
	assert.NotContains(t, out.Message, "no page of the app was connected")
}

func TestReplaytestCancelClearsCapture(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000"}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	dir := t.TempDir()
	_, _, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "c", ProxyID: "px", Directory: dir})
	require.NoError(t, err)
	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "cancel", Name: "c"})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	require.Len(t, fake.execCodes, 2)
	assert.Contains(t, fake.execCodes[1], "removeItem")
}

// scriptedRunner returns one seed result per call from a fixed script.
type scriptedRunner struct {
	durations []int64
	pass      []bool
	n         int
}

func (r *scriptedRunner) RunSeed(_ context.Context, sc *replaytest.Scenario, _ string) (*replaytest.Report, error) {
	i := r.n
	r.n++
	rep := replaytest.NewReport(sc.Name)
	var failures []string
	if !r.pass[i] {
		failures = []string{"step 2: click #pay: timeout"}
	}
	rep.AddSeedResult("x", r.pass[i], failures)
	rep.Seeds[0].DurationMs = r.durations[i]
	return rep, nil
}

func TestReplaytestCompareReportsMeasuredLanesAndEstimate(t *testing.T) {
	dir := t.TempDir()
	store := replaytest.NewStore(dir)
	require.NoError(t, store.SaveScenario(&replaytest.Scenario{Name: "checkout", Version: 1, BaseURL: "http://localhost:3000", Blobs: map[string]string{}}))

	live := &scriptedRunner{durations: []int64{12000, 30000, 12400}, pass: []bool{true, false, true}}
	replay := &scriptedRunner{durations: []int64{2000, 2100, 1900}, pass: []bool{true, true, true}}
	h := newReplaytestHandler(grantingManager(t), nil)
	h.compareRunners = func(laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) { return live, replay }

	grid := &replaytest.GridInputs{PricePerParallelMonth: 99, PriceSource: "https://www.browserstack.com/pricing (read 2026-12-09)", RunsPerMonth: 1000, MinutesPerParallelMonth: 100}
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "checkout", Runs: 3, Directory: dir, Grid: grid})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	c := out.Comparison
	require.NotNil(t, c)
	assert.Equal(t, int64(12400), c.Live.MedianMs)
	assert.Equal(t, int64(2000), c.Replay.MedianMs)
	assert.Equal(t, 1, c.Live.Failures)
	assert.InDelta(t, 6.2, c.Speedup, 1e-9)
	assert.Equal(t, int64(54400), c.Live.TotalMs)
	assert.Equal(t, int64(18133), c.Live.MeanMs)
	require.NotNil(t, c.Grid)
	// The failed 30s run counts at its length: 54.4s/3 runs/60 × 1000 runs ×
	// (1 + 1/3) = 402.96 min → ceil(4.03) = 5 parallels × $99. The median
	// (12.4s) would have priced it at 3.
	assert.InDelta(t, 402.963, c.Grid.GridMinutesPerMonth, 0.01)
	assert.Equal(t, 5, c.Grid.ParallelsNeeded)
	assert.InDelta(t, 495.0, c.Grid.EstimatedMonthlyCostUSD, 1e-9)
	assert.Equal(t, int64(54400), c.Grid.LiveTotalMs)

	text := resultText(res)
	assert.Contains(t, text, "live median 12.40s, mean 18.13s, total 54.4s")
	assert.Contains(t, text, "1/3 failed")
	assert.Contains(t, text, "by median replay is 6.2× faster")
	assert.Contains(t, text, "by mean 9.1×")
	assert.Contains(t, text, "fresh headless Chrome")
	assert.Contains(t, text, "Estimate (inputs: $99.00 per parallel per month from https://www.browserstack.com/pricing")
	assert.Contains(t, text, "54.4s over 3 runs, failures included")
	assert.Contains(t, text, "5 parallel(s), about $495.00/month")
	assert.Contains(t, text, "does not replace cross-browser or real-device coverage")

	saved, err := os.ReadFile(filepath.Join(dir, ".agnt", "replaytests", "checkout.compare.json"))
	require.NoError(t, err)
	assert.Contains(t, string(saved), `"parallels_needed": 5`)
	names, err := store.List()
	require.NoError(t, err)
	assert.Equal(t, []string{"checkout"}, names, "a compare file is not a scenario")
}

func TestReplaytestCompareRejectsIncompleteGridBeforeRunning(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(&replaytest.Scenario{Name: "s", Version: 1, Blobs: map[string]string{}}))
	ran := false
	h := newReplaytestHandler(grantingManager(t), nil)
	h.compareRunners = func(laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) { ran = true; return nil, nil }
	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "s", Directory: dir,
		Grid: &replaytest.GridInputs{PricePerParallelMonth: 99, RunsPerMonth: 10, MinutesPerParallelMonth: 100}})
	require.NoError(t, err)
	require.True(t, res.IsError)
	assert.Contains(t, resultText(res), "price_source is required")
	assert.False(t, ran, "no browser starts for invalid inputs")
}

// compare needs three runs per lane to report a median or a flake rate.
func TestReplaytestCompareRejectsFewerThanThreeRuns(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(&replaytest.Scenario{Name: "s", Version: 1, Blobs: map[string]string{}}))
	for _, runs := range []int{-1, 1, 2, replaytest.MaxCompareRuns + 1} {
		ran := false
		h := newReplaytestHandler(grantingManager(t), nil)
		h.compareRunners = func(laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) { ran = true; return nil, nil }
		res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "s", Directory: dir, Runs: runs})
		require.NoError(t, err)
		require.True(t, res.IsError, "runs=%d", runs)
		assert.Contains(t, resultText(res), "runs must be between 3 and 20 per lane")
		assert.False(t, ran, "runs=%d: no browser starts", runs)
	}
}

// --no-sandbox is off unless asked for, by argument or by
// AGNT_CHROME_NO_SANDBOX=1; an explicit false beats the environment, and a
// run without the sandbox says so.
func TestReplaytestCompareSandboxOptIn(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(&replaytest.Scenario{Name: "s", Version: 1, Blobs: map[string]string{}}))
	yes, no := true, false
	cases := []struct {
		name   string
		env    string
		arg    *bool
		want   bool
		inText string
	}{
		{"default", "", nil, false, ""},
		{"env", "1", nil, true, "--no-sandbox (AGNT_CHROME_NO_SANDBOX=1)"},
		{"env other value", "true", nil, false, ""},
		{"arg", "", &yes, true, "--no-sandbox (chrome_no_sandbox: true)"},
		{"arg false beats env", "1", &no, false, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(replaytest.ChromeNoSandboxEnv, tc.env)
			var got *bool
			h := newReplaytestHandler(grantingManager(t), nil)
			h.compareRunners = func(o laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) {
				ns := o.NoSandbox
				got = &ns
				r := func() *scriptedRunner {
					return &scriptedRunner{durations: []int64{1, 1, 1}, pass: []bool{true, true, true}}
				}
				return r(), r()
			}
			res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "s", Directory: dir, ChromeNoSandbox: tc.arg})
			require.NoError(t, err)
			require.False(t, res.IsError, resultText(res))
			require.NotNil(t, got)
			assert.Equal(t, tc.want, *got)
			if tc.inText != "" {
				assert.Contains(t, resultText(res), tc.inText)
			} else {
				assert.NotContains(t, resultText(res), "no-sandbox")
			}
		})
	}
}

type erroringRunner struct{ err error }

func (r erroringRunner) RunSeed(context.Context, *replaytest.Scenario, string) (*replaytest.Report, error) {
	return nil, r.err
}

// A replay that errors writes its own report with the error, so the saved
// .report.json is never an older, passing run's.
func TestReplaytestReplayErrorReplacesStaleReport(t *testing.T) {
	dir := t.TempDir()
	store := replaytest.NewStore(dir)
	require.NoError(t, store.SaveScenario(&replaytest.Scenario{Name: "s", Version: 2, BaseURL: "http://localhost:3000", Blobs: map[string]string{}}))
	stale := `{"scenario":"s","seeds":[{"preset":"baseline","passed":true}],"crashes":null}`
	require.NoError(t, store.SaveReport("s", []byte(stale)))

	h := newReplaytestHandler(grantingManager(t), nil)
	h.replayRunner = func(*replaytest.Driver) replaytest.SeedRunner {
		return erroringRunner{err: errors.New("start chromedp session: chrome not found")}
	}
	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "replay", Name: "s", Directory: dir})
	require.NoError(t, err)
	require.True(t, res.IsError)
	assert.Contains(t, resultText(res), "chrome not found")

	data, err := os.ReadFile(filepath.Join(dir, ".agnt", "replaytests", "s.report.json"))
	require.NoError(t, err)
	assert.NotEqual(t, stale, string(data))
	assert.Contains(t, string(data), `"error": "replay failed: start chromedp session: chrome not found"`)
	assert.NotContains(t, string(data), `"passed": true`)
}

// A replay whose scenario cannot load runs nothing; the report it would have
// replaced is removed rather than left to read as this run's.
func TestReplaytestReplayLoadFailureClearsStaleReport(t *testing.T) {
	dir := t.TempDir()
	store := replaytest.NewStore(dir)
	require.NoError(t, store.SaveReport("gone", []byte(`{"scenario":"gone","seeds":[{"passed":true}]}`)))
	h := newReplaytestHandler(grantingManager(t), nil)
	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "replay", Name: "gone", Directory: dir})
	require.NoError(t, err)
	require.True(t, res.IsError)
	_, statErr := os.Stat(filepath.Join(dir, ".agnt", "replaytests", "gone.report.json"))
	assert.True(t, os.IsNotExist(statErr), "stale report removed: %v", statErr)
}

// compare with a lane that failed every run reports no speedup, only the
// failure counts.
func TestReplaytestCompareNoValidComparisonText(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(&replaytest.Scenario{Name: "c", Version: 2, BaseURL: "http://localhost:3000", Blobs: map[string]string{}}))
	live := &scriptedRunner{durations: []int64{9000, 9000, 9000}, pass: []bool{true, true, true}}
	replay := &scriptedRunner{durations: []int64{300, 300, 300}, pass: []bool{false, false, false}}
	h := newReplaytestHandler(grantingManager(t), nil)
	h.compareRunners = func(laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) { return live, replay }
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "c", Runs: 3, Directory: dir})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	text := resultText(res)
	assert.Contains(t, text, "no valid comparison")
	assert.Contains(t, text, "replay 3/3 failed")
	assert.NotContains(t, text, "faster")
	assert.Zero(t, out.Comparison.Speedup)
}

// compare hands both lanes the call's credentials, read from the MCP
// server's environment; nothing of them is saved in the scenario or the
// comparison, and a missing variable is named without running anything.
func TestReplaytestCompareAuthFromEnvIsNeverSaved(t *testing.T) {
	dir := t.TempDir()
	store := replaytest.NewStore(dir)
	require.NoError(t, store.SaveScenario(&replaytest.Scenario{Name: "widgets", Version: replaytest.ScenarioVersion, BaseURL: "http://127.0.0.1:3000", Blobs: map[string]string{}}))
	t.Setenv("WIDGETS_TEST_TOKEN", "Bearer widgets-secret-token")

	var got laneOptions
	h := newReplaytestHandler(grantingManager(t), nil)
	h.compareRunners = func(o laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) {
		got = o
		r := func() *scriptedRunner {
			return &scriptedRunner{durations: []int64{1, 1, 1}, pass: []bool{true, true, true}}
		}
		return r(), r()
	}
	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "widgets", Directory: dir,
		HeaderEnv: map[string]string{"Authorization": "WIDGETS_TEST_TOKEN"}, ChromePath: "/opt/chromium/chrome"})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	require.NotNil(t, got.Auth)
	assert.True(t, got.Auth.HasHeaders())
	assert.Equal(t, "/opt/chromium/chrome", got.ChromePath)
	assert.Equal(t, "x [redacted:auth] y", got.Auth.Redact("x Bearer widgets-secret-token y"))
	assert.NotContains(t, resultText(res), "widgets-secret-token")
	for _, f := range []string{"widgets.json", "widgets.compare.json"} {
		data, err := os.ReadFile(filepath.Join(dir, ".agnt", "replaytests", f))
		require.NoError(t, err)
		assert.NotContains(t, string(data), "widgets-secret-token", f)
	}

	ran := false
	h.compareRunners = func(laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) { ran = true; return nil, nil }
	res, _, err = h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "widgets", Directory: dir,
		HeaderEnv: map[string]string{"Authorization": "WIDGETS_TEST_UNSET"}})
	require.NoError(t, err)
	require.True(t, res.IsError)
	assert.Contains(t, resultText(res), "WIDGETS_TEST_UNSET is not set")
	assert.False(t, ran)
}

type unusedRunner struct{ unused []string }

func (u unusedRunner) RunSeed(_ context.Context, sc *replaytest.Scenario, preset string) (*replaytest.Report, error) {
	rep := replaytest.NewReport(sc.Name)
	rep.AddSeedResult("baseline", true, nil)
	rep.Seeds[0].DurationMs = 10
	rep.Seeds[0].Unused = u.unused
	if preset == "" {
		rep.UnusedRecordings = u.unused
	}
	return rep, nil
}

// A passing replay and a compare that left recordings unused say so in
// their text; fail_on_unused reaches both drivers.
func TestReplaytestUnusedRecordingsAreInTheText(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(&replaytest.Scenario{Name: "u", Version: 2, BaseURL: "http://localhost:3000", Blobs: map[string]string{},
		Recordings: []replaytest.Recording{{}, {}, {}}}))
	unused := []string{"document GET /settings", "data GET /api/items"}
	h := newReplaytestHandler(grantingManager(t), nil)
	var failOnUnused bool
	h.replayRunner = func(d *replaytest.Driver) replaytest.SeedRunner {
		failOnUnused = d.FailOnUnused
		return unusedRunner{unused: unused}
	}
	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "replay", Name: "u", Directory: dir, FailOnUnused: true})
	require.NoError(t, err)
	assert.True(t, failOnUnused)
	assert.Contains(t, resultText(res), "2 of 3 recording(s) were never requested")
	assert.Contains(t, resultText(res), "1 page(s) it never loaded")

	var lanes laneOptions
	h.compareRunners = func(o laneOptions) (replaytest.SeedRunner, replaytest.SeedRunner) {
		lanes = o
		return unusedRunner{}, unusedRunner{unused: unused}
	}
	res, _, err = h.handle(context.Background(), ReplaytestInput{Action: "compare", Name: "u", Directory: dir, FailOnUnused: true})
	require.NoError(t, err)
	assert.True(t, lanes.FailOnUnused)
	assert.Contains(t, resultText(res), "2 recording(s) no replay run requested")
	assert.Contains(t, resultText(res), "1 page(s) never loaded")
}

// A stop that recorded little, as after a daemon restart, does not cost the
// good recording saved under the same name before.
func TestReplaytestStopKeepsTheRecordingItReplaces(t *testing.T) {
	fake := &fakeLogClient{target: "http://localhost:3000", entries: []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/cart", StatusCode: 200, ResponseBody: `{"items":[]}`}},
	}}
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return fake, nil })
	dir := t.TempDir()
	call := func(action string) ReplaytestOutput {
		t.Helper()
		res, out, err := h.handle(context.Background(), ReplaytestInput{Action: action, Name: "cart", ProxyID: "px", Directory: dir})
		require.NoError(t, err)
		require.False(t, res.IsError, "%s: %s", action, resultText(res))
		return out
	}
	keys := func() []string {
		t.Helper()
		sc, err := replaytest.NewStore(dir).LoadScenario("cart")
		require.NoError(t, err)
		return replaytest.RecordingKeys(sc)
	}
	call("record")
	assert.NotContains(t, call("stop").Message, "undo")
	require.Equal(t, []string{"GET /api/cart"}, keys())

	call("record")
	fake.entries = nil                                                                   // the daemon restarted: its log is empty
	h.lic = managerWith(t, time.Now().Add(-60*24*time.Hour), license.CapAdvancedTesting) // and the license ended
	assert.Contains(t, call("stop").Message, "`undo` restores it")
	require.Empty(t, keys())
	call("undo")
	require.Equal(t, []string{"GET /api/cart"}, keys())
	h.lic = grantingManager(t)

	// What cannot be read is not overwritten, and the new recording waits.
	path := filepath.Join(dir, ".agnt", "replaytests", "cart.json")
	require.NoError(t, os.WriteFile(path, []byte("{damaged"), 0o600))
	call("record")
	res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "cart"})
	require.NoError(t, err)
	require.True(t, res.IsError)
	require.Contains(t, resultText(res), "move cart.json away")
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Equal(t, "{damaged", string(raw))
	require.NoError(t, os.Rename(path, path+".damaged"))
	call("stop")
	require.Empty(t, keys())
}

// A stop whose save fails leaves the saved recording and the version before it.
func TestReplaytestFailedStopKeepsBothVersions(t *testing.T) {
	store := replaytest.NewStore(t.TempDir())
	version := func(base string) *replaytest.Scenario { return &replaytest.Scenario{Name: "cart", BaseURL: base} }
	require.NoError(t, store.SaveScenario(version("http://a.test")))
	require.NoError(t, saveKeepingPrevious(store, version("http://b.test")))

	unsavable := version("http://c.test")
	unsavable.DOMSimilarity = math.NaN()
	require.Error(t, saveKeepingPrevious(store, unsavable))

	cur, err := store.LoadScenario("cart")
	require.NoError(t, err)
	assert.Equal(t, "http://b.test", cur.BaseURL)
	prev, err := store.LoadPrevious("cart")
	require.NoError(t, err)
	assert.Equal(t, "http://a.test", prev.BaseURL)
}
