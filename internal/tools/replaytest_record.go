package tools

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/agnt/internal/seams"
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

// recordingMaxAge is how long an unstopped recording keeps its name reserved.
// Recording state lives only in this MCP process, so a `record` whose `stop`
// never came (the agent moved on, the turn was interrupted) would otherwise
// block that scenario name until the process restarts. Past this age a new
// `record` on the same name replaces it; `cancel` releases it immediately.
const recordingMaxAge = proxy.ReplayMaxAge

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

// saveKeepingPrevious saves a recording. One already saved under its name is
// kept as the previous version first, as edit does, so a stop that recorded
// little, such as after a daemon restart, loses nothing.
func saveKeepingPrevious(store *replaytest.Store, sc *replaytest.Scenario) error {
	if _, err := store.LoadScenario(sc.Name); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("the recording it would replace cannot be read and was left as it is; move %s.json away: %w", sc.Name, err)
	}
	return store.SaveKeepingPrevious(sc)
}

// saveStopped saves a stopped recording, never between the reads and writes of
// an edit or undo.
func (h *replaytestHandler) saveStopped(store *replaytest.Store, sc *replaytest.Scenario) error {
	if seams.Enabled {
		seams.At("replaytest.stop.begin")
	}
	h.versions.Lock()
	defer h.versions.Unlock()
	if seams.Enabled {
		seams.At("replaytest.stop.locked")
	}
	return h.saveRecording(store, sc)
}

// finishWorkedOn ends an action that loaded a scenario and worked on it for
// seconds to minutes: replay, compare and refine. A stop, edit or undo of the
// same name can finish in that time. Its version is the one to keep, and the
// action's result is for a version that is gone, so that is an error and
// nothing is saved. Otherwise, with save set, sc (a captured DOM baseline,
// refined masks) replaces the file, checked and written under the lock those
// actions take. When only the DOM baselines changed, as when two replays of a
// new scenario run at once, the file's are kept and saved is false.
//
// The lock covers this process; another agnt MCP server on the same directory
// can still save in the instant between the check and the write.
func (h *replaytestHandler) finishWorkedOn(store *replaytest.Store, sc *replaytest.Scenario, loaded replaytest.Content, save bool) (saved bool, err error) {
	if seams.Enabled {
		seams.At("replaytest.save.begin")
	}
	h.versions.Lock()
	defer h.versions.Unlock()
	if seams.Enabled {
		seams.At("replaytest.save.locked")
	}
	change, err := store.ChangeSince(sc.Name, loaded)
	switch {
	case err != nil:
		return false, fmt.Errorf("%s cannot be read again, so nothing was saved over it: %w", sc.Name, err)
	case change == replaytest.Replaced:
		return false, fmt.Errorf("%s changed while this ran (recorded again, edited, refined, undone or removed). It worked on the earlier version, so nothing was saved over the new one; run it again", sc.Name)
	case change == replaytest.BaselinesChanged || !save:
		return false, nil
	}
	if seams.Enabled {
		seams.At("replaytest.save.unchanged")
	}
	if err := store.SaveScenario(sc); err != nil {
		return false, fmt.Errorf("failed to save %s: %w", sc.Name, err)
	}
	return true, nil
}

// otherBaselinesNote is for a run whose captured DOM baselines were not saved.
const otherBaselinesNote = " — the scenario's DOM baselines changed while this ran (another replay saved its own, or an edit or undo changed them); those were kept, and this run was not compared against them"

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
		if err := h.saveStopped(store, sess.pending); err != nil {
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
		sc.Completeness.LogEntriesDropped = lost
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
	if _, err := store.LoadScenario(in.Name); err == nil {
		msg += ". The recording it replaced is kept as " + in.Name + ".prev.json: `undo` restores it"
	}
	out := ReplaytestOutput{Message: msg, Success: true, Recorded: &st, Redacted: redacted}
	if err := h.saveStopped(store, sc); err != nil {
		sess.pending, sess.result = sc, out
		return fail[ReplaytestOutput]("failed to save scenario; retry stop: " + err.Error())
	}
	sess.stopping = false
	return replaytestOK(out.Message), out, nil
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
