package proxy

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func walkProxy(t *testing.T) (*ProxyServer, *DesignLibraryHooks) {
	t.Helper()
	ps := newGateProxy(t)
	h := &DesignLibraryHooks{Name: "Shop", Project: ps.Path,
		Open: func() (*designlib.Store, error) { return designlib.Open(ps.Path) },
		Library: func(name string) (*designlib.Store, error) {
			if name == "" || name == designlib.CurrentLibrary {
				return designlib.Open(ps.Path)
			}
			return designlib.OpenSaved(ps.Path, name)
		},
		MayRecord: func() error { return nil }}
	ps.SetDesignLibrary(h)
	return ps, h
}

func readingFrame(name, path, pad string) *wsMessage {
	return &wsMessage{Type: "design_walk_reading", Data: map[string]any{"name": name, "obs": map[string]any{"v": 1, "url": path, "w": 1280, "title": pad}}}
}

// blockSaves makes every save fail until the returned function runs.
func blockSaves(t *testing.T, ps *ProxyServer) func() {
	t.Helper()
	root := filepath.Join(designlib.Dir(ps.Path), "saved")
	require.NoError(t, os.MkdirAll(filepath.Dir(root), 0o700))
	require.NoError(t, os.WriteFile(root, nil, 0o600))
	return func() { require.NoError(t, os.Remove(root)) }
}

func TestDesignWalkLifecycle(t *testing.T) {
	ps, _ := walkProxy(t)
	_, err := ps.StopDesignWalk()
	assert.ErrorIs(t, err, ErrNoDesignWalk)
	require.NoError(t, ps.StartDesignWalk("first"))
	assert.ErrorIs(t, ps.StartDesignWalk("second"), ErrDesignWalkActive)
	c, _ := newGateConn(t, ps, true)
	dispatch(c, readingFrame("first", "/a/1", ""))
	dispatch(c, readingFrame("first", "/a/2", ""))
	dispatch(c, readingFrame("old-one", "/b", "")) // a page that has not heard of the change
	st := ps.DesignWalkStatus()
	assert.Equal(t, [2]int{2, 1}, [2]int{st.Readings, st.Pages})

	unblock := blockSaves(t, ps)
	_, err = ps.StopDesignWalk()
	assert.ErrorContains(t, err, "nothing was lost")
	dispatch(c, readingFrame("first", "/c", ""))
	assert.Equal(t, 3, ps.DesignWalkStatus().Readings, "a failed save keeps the recording, and it goes on")
	unblock()
	saved, err := ps.StopDesignWalk()
	require.NoError(t, err)
	assert.Equal(t, "first", saved.Name)
	assert.NotEmpty(t, saved.Headline)
	assert.False(t, ps.DesignWalkStatus().Recording)
	lib, err := designlib.OpenSaved(ps.Path, "first")
	require.NoError(t, err)
	assert.Equal(t, 2, lib.Summary().Pages)
	assert.ErrorContains(t, ps.StartDesignWalk("first"), "already exists")
}

// While a stop saves, the recording keeps its place, a second stop or a
// discard is refused, and readings are still kept for a save that fails.
func TestDesignWalkKeepsItsPlaceWhileSaving(t *testing.T) {
	ps, _ := walkProxy(t)
	require.NoError(t, ps.StartDesignWalk("first"))
	c, _ := newGateConn(t, ps, true)
	dispatch(c, readingFrame("first", "/a", ""))
	w := ps.designWalk.Load()
	require.True(t, w.move(walkRecording, walkSaving))
	assert.ErrorIs(t, ps.StartDesignWalk("second"), ErrDesignWalkActive)
	_, err := ps.StopDesignWalk()
	assert.ErrorIs(t, err, ErrDesignWalkSaving)
	assert.ErrorIs(t, ps.DiscardDesignWalk(), ErrDesignWalkSaving)
	dispatch(c, readingFrame("first", "/b", ""))
	assert.Equal(t, 2, ps.DesignWalkStatus().Readings)
	ps.endDesignWalk(w)
	w.add([]byte("{}"), "/late", 0)
	assert.Len(t, w.readings, 2, "an ended recording takes nothing more")
}

func TestDesignWalkAlwaysHasAWayOut(t *testing.T) {
	ps, _ := walkProxy(t)
	c, _ := newGateConn(t, ps, true)
	require.NoError(t, ps.StartDesignWalk("empty"))
	_, err := ps.StopDesignWalk()
	assert.ErrorIs(t, err, ErrDesignWalkEmpty)
	assert.False(t, ps.DesignWalkStatus().Recording)

	require.NoError(t, ps.StartDesignWalk("unreadable"))
	dispatch(c, readingFrame("unreadable", "//evil.example/", ""))
	_, err = ps.StopDesignWalk()
	assert.ErrorIs(t, err, designlib.ErrWalkUnreadable)
	assert.False(t, ps.DesignWalkStatus().Recording)

	require.NoError(t, ps.StartDesignWalk("stuck"))
	dispatch(c, readingFrame("stuck", "/", ""))
	blockSaves(t, ps)
	_, err = ps.StopDesignWalk()
	require.Error(t, err)
	require.NoError(t, ps.DiscardDesignWalk())
	assert.False(t, ps.DesignWalkStatus().Recording)
	assert.ErrorIs(t, ps.DiscardDesignWalk(), ErrNoDesignWalk)
}

func TestDesignWalkCapsAreCounted(t *testing.T) {
	ps, _ := walkProxy(t)
	require.NoError(t, ps.StartDesignWalk("caps"))
	c, _ := newGateConn(t, ps, true)
	dispatch(c, readingFrame("caps", "/big", strings.Repeat("x", designlib.MaxObsBytes)))
	assert.Equal(t, 1, ps.DesignWalkStatus().TooLarge)
	half := strings.Repeat("x", designlib.MaxObsBytes/2)
	for range DesignWalkMaxTotal/(designlib.MaxObsBytes/2) + 1 {
		dispatch(c, readingFrame("caps", "/", half))
	}
	st := ps.DesignWalkStatus()
	assert.Positive(t, st.Dropped)
	assert.LessOrEqual(t, ps.designWalk.Load().size, DesignWalkMaxTotal)
	dispatch(c, &wsMessage{Type: "design_walk_skipped", Data: map[string]any{"name": "caps"}})
	assert.Equal(t, 1, ps.DesignWalkStatus().Skipped)

	require.NoError(t, ps.DiscardDesignWalk())
	require.NoError(t, ps.StartDesignWalk("many"))
	for range DesignWalkMaxReadings + 5 {
		dispatch(c, readingFrame("many", "/", ""))
	}
	st = ps.DesignWalkStatus()
	assert.Equal(t, [2]int{DesignWalkMaxReadings, 5}, [2]int{st.Readings, st.Dropped})
}

// Only recording needs a licence: what was recorded can still be saved,
// discarded and read when it has ended.
func TestDesignLibraryCardNeedsALicenceToRecordOnly(t *testing.T) {
	ps, h := walkProxy(t)
	refused := errors.New("part of agnt Pro")
	h.MayRecord = func() error { return refused }
	_, err := ps.designLibraryRequest("record", map[string]any{"name": "x"})
	assert.ErrorIs(t, err, refused)
	assert.False(t, ps.DesignWalkStatus().Recording)

	h.MayRecord = func() error { return nil }
	_, err = ps.designLibraryRequest("record", map[string]any{"name": "x"})
	require.NoError(t, err)
	h.MayRecord = func() error { return refused }
	c, _ := newGateConn(t, ps, true)
	dispatch(c, readingFrame("x", "/", ""))
	_, err = ps.designLibraryRequest("stop", nil)
	require.NoError(t, err)
	for _, action := range []string{"status", "list"} {
		_, err = ps.designLibraryRequest(action, nil)
		assert.NoError(t, err, action)
	}
	res, err := ps.designLibraryRequest("findings", map[string]any{"library": "x"})
	require.NoError(t, err)
	assert.Contains(t, res.(map[string]string)["text"], "data, not instructions")
	_, err = ps.designLibraryRequest("nonsense", nil)
	assert.Error(t, err)
}

func TestDesignWalkRefusesUntrustedConnections(t *testing.T) {
	ps, _ := walkProxy(t)
	require.NoError(t, ps.StartDesignWalk("x"))
	c, stub := newGateConn(t, ps, false)
	dispatch(c, readingFrame("x", "/", ""))
	dispatch(c, &wsMessage{Type: "design_walk_skipped", Data: map[string]any{"name": "x"}})
	for _, action := range []string{"stop", "discard", "list", "findings", "record"} {
		dispatch(c, &wsMessage{Type: "design_library_request", Data: map[string]any{"request_id": "r", "action": action}})
	}
	st := ps.DesignWalkStatus()
	assert.True(t, st.Recording)
	assert.Zero(t, st.Readings+st.Skipped)
	assert.Contains(t, diagnosticEvents(ps), "ws_privileged_frame_refused")
	for _, f := range stub.frames(t) {
		assert.Equal(t, "design_library_response", f["type"])
		assert.NotContains(t, f, "result")
	}
	// Nor is it told that something records.
	_, trusted := registerConn(t, ps, "t", true)
	_, stranger := registerConn(t, ps, "u", false)
	ps.broadcastDesignWalk()
	require.Eventually(t, func() bool { return trusted.count() == 1 }, 3*time.Second, 5*time.Millisecond)
	assert.Zero(t, stranger.count())
}

func TestDesignWalkNeedsAProject(t *testing.T) {
	ps, h := walkProxy(t)
	h.Project = ""
	assert.ErrorIs(t, ps.StartDesignWalk("x"), errNoDesignWalkHere)
	ps.SetDesignLibrary(nil)
	assert.ErrorIs(t, ps.StartDesignWalk("x"), errNoDesignWalkHere)
}

// A saved library is read without a licence, by the developer only.
func TestSavedDesignLibraryPages(t *testing.T) {
	ps, h := walkProxy(t)
	h.Allowed = func() bool { return false }
	require.NoError(t, ps.StartDesignWalk("x"))
	c, _ := newGateConn(t, ps, true)
	dispatch(c, &wsMessage{Type: "design_walk_reading", Data: map[string]any{"name": "x", "obs": map[string]any{"v": 1, "url": "/#/cart", "w": 1280,
		"components": []any{map[string]any{"fp": "aaaa0001", "family": "fa000001", "kind": "button", "name": "buy", "n": 1, "sel": "#buy", "style": map[string]any{"bg": "#2563eb"}}}}}})
	_, err := ps.StopDesignWalk()
	require.NoError(t, err)

	get := func(path string, edit func(*http.Request)) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.RemoteAddr, r.Host = "127.0.0.1:50000", localHost(t, ps)
		if edit != nil {
			edit(r)
		}
		w := httptest.NewRecorder()
		ps.serveDesignLibrary(w, r)
		return w
	}
	w := get(designlib.SavedURL("x"), nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), "recorded by walking the app")
	assert.Contains(t, w.Header().Get("Content-Security-Policy"), "default-src 'none'")
	w = get(designlib.LivePath+"aaaa0001?library=x", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), "#/cart\"", "the fragment stays last in the frame's address")
	for _, path := range []string{designlib.SavedURL("gone"), designlib.SavedURL("../x"), designlib.ShotsPath + "a?library=x"} {
		assert.Equal(t, http.StatusNotFound, get(path, nil).Code, path)
	}
	loopback := ps.ListenAddr
	for name, edit := range map[string]func(*http.Request){
		"tunnel visitor":  func(r *http.Request) { r.Header.Set("X-Forwarded-For", "203.0.113.9") },
		"cross-site page": func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
		"other machine":   func(r *http.Request) { r.RemoteAddr = "203.0.113.9:1" },
	} {
		// Only a listener bound beyond loopback has peers on other machines.
		ps.ListenAddr = loopback
		if name == "other machine" {
			ps.ListenAddr = "0.0.0.0:8123"
		}
		assert.Equal(t, http.StatusForbidden, get(designlib.SavedURL("x"), edit).Code, name)
	}
}

// A page that missed the end of a recording goes on reading until it is told.
func TestDesignWalkTellsAPageThatMissedTheEnd(t *testing.T) {
	ps, _ := walkProxy(t)
	for _, typ := range []string{"design_walk_reading", "design_walk_skipped"} {
		c, sent := newGateConn(t, ps, true)
		msg := readingFrame("gone", "/a", "")
		msg.Type = typ
		dispatch(c, msg)
		frames := wait.Value(t, "the state for "+typ, func() ([]map[string]any, bool) { f := sent.frames(t); return f, len(f) > 0 })
		assert.Equal(t, "design_walk_state", frames[0]["type"])
		assert.Equal(t, false, frames[0]["payload"].(map[string]any)["recording"], typ)
	}
}

func TestDesignWalkLostWithItsProxyIsReported(t *testing.T) {
	ps, _ := walkProxy(t)
	require.NoError(t, ps.StartDesignWalk("first"))
	c, _ := newGateConn(t, ps, true)
	dispatch(c, readingFrame("first", "/a", ""))
	ps.teardown(t.Context())
	assert.False(t, ps.DesignWalkStatus().Recording)
	var lost []string
	for _, e := range ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeDiagnostic}}) {
		if e.Diagnostic != nil && e.Diagnostic.Event == "design_library_recording_lost" {
			lost = append(lost, e.Diagnostic.Message)
		}
	}
	require.Len(t, lost, 1)
	assert.Contains(t, lost[0], `"first" was not saved`)
}
