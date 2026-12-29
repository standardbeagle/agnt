package tools

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const toolPlantedJWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJQTEFOVEVEIn0.c2lnUExBTlRFRA"

// recordPlanted records and stops a scenario whose traffic carries secrets,
// through the tool, and returns the stop output.
func recordPlanted(t *testing.T, h *replaytestHandler, dir string) ReplaytestOutput {
	t.Helper()
	_, _, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "login", ProxyID: "px", Directory: dir})
	require.NoError(t, err)
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "login", Directory: dir})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	return out
}

func plantedClient() *fakeLogClient {
	return &fakeLogClient{
		target: "http://localhost:3000",
		entries: []proxy.LogEntry{
			{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
				Method: "GET", URL: "http://localhost:3000/api/me", StatusCode: 200,
				ResponseHeaders: map[string]string{"Content-Type": "application/json", "Set-Cookie": "sid=PLANTED-sid"},
				ResponseBody:    `{"name":"alice","email":"alice@corp.test","session_token":"PLANTED-session","jwt":"` + toolPlantedJWT + `"}`,
			}},
		},
	}
}

// TestReplaytestStopRedactsBeforeSaving: stop's file holds no secret, and
// stop reports counts by kind, never a value. With a project email pattern
// in .agnt.kdl, the email goes too.
func TestReplaytestStopRedactsBeforeSaving(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(`replaytest {
    redact {
        patterns {
            email "[a-z]+@corp\\.test"
        }
    }
}
`), 0o644))
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return plantedClient(), nil })
	out := recordPlanted(t, h, dir)

	data, err := os.ReadFile(filepath.Join(dir, ".agnt", "replaytests", "login.json"))
	require.NoError(t, err)
	for _, secret := range []string{"PLANTED", toolPlantedJWT, "alice@corp.test"} {
		assert.NotContains(t, string(data), secret)
		assert.NotContains(t, out.Message, secret)
	}
	assert.Equal(t, replaytest.RedactionStats{"header": 1, "secret_field": 1, "jwt": 1, "pattern:email": 1}, out.Redacted)
	assert.Contains(t, out.Message, "Redacted before saving: 4 value(s) (header 1, jwt 1, pattern:email 1, secret_field 1)")
	assert.NotContains(t, out.Message, "OFF")
}

// TestReplaytestStopDefaultsOffIsLoud: turning the built-in rules off is
// honoured and said on the call that saves.
func TestReplaytestStopDefaultsOffIsLoud(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte("replaytest {\n redact {\n  defaults \"off\"\n }\n}\n"), 0o644))
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return plantedClient(), nil })
	out := recordPlanted(t, h, dir)
	assert.Contains(t, out.Message, "WARNING: built-in redaction is OFF")
	data, err := os.ReadFile(filepath.Join(dir, ".agnt", "replaytests", "login.json"))
	require.NoError(t, err)
	assert.Contains(t, string(data), "PLANTED-session")
}

func TestReplaytestEditPreservesUnreadableTarget(t *testing.T) {
	dir := t.TempDir()
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return plantedClient(), nil })
	recordPlanted(t, h, dir)
	file := filepath.Join(dir, ".agnt", "replaytests", "variant.json")
	require.NoError(t, os.WriteFile(file, []byte("broken"), 0600))
	res, _, _ := h.handleEdit(ReplaytestInput{Name: "login", Variant: "variant", Directory: dir,
		Operations: []replaytest.EditOp{{Op: "set_status", Recording: "GET /api/me", Value: 503}}})
	assert.True(t, res.IsError, "overwrote a variant without a backup")
	data, err := os.ReadFile(file)
	require.NoError(t, err)
	assert.Equal(t, "broken", string(data))
}

func TestReplaytestUndoKeepsRestorePointOnWriteFailure(t *testing.T) {
	dir := t.TempDir()
	store := replaytest.NewStore(dir)
	require.NoError(t, store.SaveScenario(&replaytest.Scenario{Name: "s", BaseURL: "http://old.test"}))
	require.NoError(t, store.SaveKeepingPrevious(&replaytest.Scenario{Name: "s", BaseURL: "http://new.test"}))
	// Only the restore fails; writing the previous version would work.
	h := newReplaytestHandler(nil, nil)
	h.restoreVersion = func(*replaytest.Store, *replaytest.Scenario) error { return errors.New("disk full") }
	res, _, _ := h.handleUndo(ReplaytestInput{Name: "s", Directory: dir})
	require.True(t, res.IsError)
	require.Contains(t, resultText(res), "disk full")
	prev, err := store.LoadPrevious("s")
	require.NoError(t, err)
	assert.Equal(t, "http://old.test", prev.BaseURL)
	cur, err := store.LoadScenario("s")
	require.NoError(t, err)
	assert.Equal(t, "http://new.test", cur.BaseURL)
}

// Undo of a scenario copied by hand writes the copy, not the original whose
// name the kept version still carries.
func TestReplaytestUndoOfACopyLeavesTheOriginal(t *testing.T) {
	dir := t.TempDir()
	store := replaytest.NewStore(dir)
	root := filepath.Join(dir, ".agnt", "replaytests")
	require.NoError(t, store.SaveScenario(cartVersion("http://old.test")))
	old, err := os.ReadFile(filepath.Join(root, "cart.json"))
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(root, "copy.json"), old, 0o600))
	require.NoError(t, store.SaveScenario(cartVersion("http://new.test")))
	h := newReplaytestHandler(grantingManager(t), nil)
	for _, in := range []ReplaytestInput{
		{Action: "edit", Operations: []replaytest.EditOp{{Op: "set_dom_similarity", Value: 0.5}}},
		{Action: "undo"},
	} {
		in.Name, in.Directory = "copy", dir
		res, _, err := h.handle(context.Background(), in)
		require.NoError(t, err)
		require.False(t, res.IsError, resultText(res))
	}
	cart, err := store.LoadScenario("cart")
	require.NoError(t, err)
	assert.Equal(t, "http://new.test", cart.BaseURL)
	undone, err := store.LoadScenario("copy")
	require.NoError(t, err)
	assert.Zero(t, undone.DOMSimilarity)
}

func TestReplaytestEditReportsKeptBaselines(t *testing.T) {
	dir := t.TempDir()
	sc := replaytest.AssembleScenario("s", "http://h", nil)
	sc.Steps[0].DOMSignature = "baseline"
	require.NoError(t, replaytest.NewStore(dir).SaveScenario(sc))
	h := newReplaytestHandler(grantingManager(t), nil)
	res, _, _ := h.handleEdit(ReplaytestInput{Name: "s", Directory: dir,
		Operations: []replaytest.EditOp{{Op: "set_ignore_query", Fields: []string{"nonce"}}}})
	assert.Contains(t, resultText(res), "DOM baselines were kept")
}

// TestReplaytestEditUndoAndReRedaction covers the edit path end to end: an
// edit that would write a token is redacted again, the replaced version is
// kept, undo swaps back (and again), a variant leaves the original alone,
// and a refused edit writes nothing.
func TestReplaytestEditUndoAndReRedaction(t *testing.T) {
	dir := t.TempDir()
	h := newReplaytestHandler(grantingManager(t), func() (replaytestLogClient, error) { return plantedClient(), nil })
	recordPlanted(t, h, dir)
	store := replaytest.NewStore(dir)
	file := filepath.Join(dir, ".agnt", "replaytests", "login.json")
	original, err := os.ReadFile(file)
	require.NoError(t, err)

	// show lists the keys edit takes.
	_, shown, err := h.handle(context.Background(), ReplaytestInput{Action: "show", Name: "login", Directory: dir})
	require.NoError(t, err)
	assert.Equal(t, []string{"GET /api/me"}, shown.Keys)

	// An edit that pastes a token is redacted on the way in.
	res, out, err := h.handle(context.Background(), ReplaytestInput{Action: "edit", Name: "login", Directory: dir, Operations: []replaytest.EditOp{
		{Op: "set", Recording: "GET /api/me", Path: "name", Value: "bob"},
		{Op: "set", Recording: "GET /api/me", Path: "refresh_token", Value: "PLANTED-new-refresh"},
		{Op: "set", Recording: "GET /api/me", Path: "note", Value: "Bearer " + toolPlantedJWT},
	}})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	assert.Equal(t, 2, out.Redacted.Total(), "the pasted refresh token and the bearer JWT")
	edited, err := os.ReadFile(file)
	require.NoError(t, err)
	assert.NotContains(t, string(edited), "PLANTED")
	assert.NotContains(t, string(edited), toolPlantedJWT)
	sc, err := store.LoadScenario("login")
	require.NoError(t, err)
	assert.Contains(t, sc.Blobs[sc.Recordings[0].BodyRef], `"name":"bob"`)

	// undo restores the recorded version byte for byte; undo again redoes.
	res, _, err = h.handle(context.Background(), ReplaytestInput{Action: "undo", Name: "login", Directory: dir})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	now, _ := os.ReadFile(file)
	assert.Equal(t, string(original), string(now))
	_, _, err = h.handle(context.Background(), ReplaytestInput{Action: "undo", Name: "login", Directory: dir})
	require.NoError(t, err)
	now, _ = os.ReadFile(file)
	assert.Equal(t, string(edited), string(now))

	// A variant is a new scenario; the original is untouched.
	res, _, err = h.handle(context.Background(), ReplaytestInput{Action: "edit", Name: "login", Variant: "login-down", Directory: dir, Operations: []replaytest.EditOp{
		{Op: "set_status", Recording: "GET /api/me", Value: 503},
	}})
	require.NoError(t, err)
	require.False(t, res.IsError, resultText(res))
	names, _ := store.List()
	assert.Equal(t, []string{"login", "login-down"}, names)
	down, err := store.LoadScenario("login-down")
	require.NoError(t, err)
	assert.Equal(t, 503, down.Recordings[0].Status)
	now, _ = os.ReadFile(file)
	assert.Equal(t, string(edited), string(now))

	// A refused edit writes nothing, and says so.
	res, _, err = h.handle(context.Background(), ReplaytestInput{Action: "edit", Name: "login", Directory: dir, Operations: []replaytest.EditOp{
		{Op: "set", Recording: "GET /api/me", Path: "name", Value: "carol"},
		{Op: "drop_recording", Recording: "GET /api/missing"},
	}})
	require.NoError(t, err)
	assert.True(t, res.IsError)
	assert.True(t, strings.Contains(resultText(res), "nothing was written"), resultText(res))
	now, _ = os.ReadFile(file)
	assert.Equal(t, string(edited), string(now))
}

// TestReplaytestEditIsGated: edit is Pro, like record; undo is free.
func TestReplaytestEditIsGated(t *testing.T) {
	assert.True(t, replaytestGatedActions["edit"])
	assert.False(t, replaytestGatedActions["undo"], "undo only swaps two saved versions")
	assert.True(t, replaytestWriteActions["edit"])
}

// TestReplaytestRedactRulesKeepQuery: keep-query in .agnt.kdl reaches the
// redaction rules, and a parameter it names keeps its long token.
func TestReplaytestRedactRulesKeepQuery(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte("replaytest {\n redact {\n  keep-query \"build\"\n }\n}\n"), 0o644))
	rules, note := replaytestRedactRules(dir)
	require.Empty(t, note)
	assert.Equal(t, []string{"build"}, rules.KeepQuery)

	const tok = "Q7vK2mZp9XwL4rT8nB3yH6dF1sJ5gC0aE"
	sc := &replaytest.Scenario{Name: "k", BaseURL: "http://app.test",
		Steps: []replaytest.Step{{Kind: replaytest.StepNavigate, Selector: "/x?build=" + tok + "&device=" + tok + "z"}}}
	replaytest.Redact(sc, rules)
	assert.Contains(t, sc.Steps[0].Selector, "build="+tok, "a kept parameter is left")
	assert.NotContains(t, sc.Steps[0].Selector, tok+"z", "another parameter's token is redacted")
}
