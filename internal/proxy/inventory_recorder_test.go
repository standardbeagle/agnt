package proxy

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeInventory struct {
	licensed bool
	saveErr  error
	saved    *InventoryRecording
	onSave   func()
	asked    []string
	path     string
}

func (f *fakeInventory) Authorize() error {
	if !f.licensed {
		return errors.New("needs whole_site")
	}
	return nil
}
func (f *fakeInventory) CheckName(name string) error {
	if name == "" {
		return errors.New("name needed")
	}
	return nil
}
func (f *fakeInventory) Save(rec *InventoryRecording) (any, error) {
	if f.onSave != nil {
		f.onSave()
	}
	if f.saveErr != nil {
		return nil, f.saveErr
	}
	f.saved = rec
	return map[string]string{"name": rec.Name}, nil
}
func (f *fakeInventory) Request(action string, _ map[string]any) (any, error) {
	f.asked = append(f.asked, action)
	return map[string]string{"did": action}, nil
}
func (f *fakeInventory) Page(name, file string) ([]byte, string, error) {
	f.asked = append(f.asked, "page "+name+"/"+file)
	return []byte("<p>catalogue</p>"), "default-src 'none'", nil
}
func (f *fakeInventory) Locate(_, _ string) (string, string, error) {
	f.asked = append(f.asked, "locate")
	return f.path, "#buy", nil
}

func inventoryProxy(t *testing.T) (*ProxyServer, *fakeInventory) {
	t.Helper()
	ps, f := newGateProxy(t), &fakeInventory{licensed: true, path: "/cart"}
	ps.SetInventoryBackend(f)
	return ps, f
}

func captureFrame(name, path, pad string) *wsMessage {
	return &wsMessage{Type: "inventory_capture", Data: map[string]any{"name": name, "capture": map[string]any{"v": 1, "path": path, "pad": pad}}}
}

func TestInventoryLifecycle(t *testing.T) {
	ps, f := inventoryProxy(t)
	_, err := ps.StopInventory()
	assert.ErrorIs(t, err, ErrNoInventory)
	require.NoError(t, ps.StartInventory("first"))
	assert.ErrorIs(t, ps.StartInventory("second"), ErrInventoryActive)
	c, _ := newGateConn(t, ps, true)
	dispatch(c, captureFrame("first", "/a", ""))
	dispatch(c, captureFrame("first", "/a", "x"))
	dispatch(c, captureFrame("old-one", "/b", "")) // a page that has not heard of the change
	st := ps.InventoryStatus()
	assert.Equal(t, [2]int{2, 1}, [2]int{st.Captures, st.Pages})

	f.saveErr = errors.New("disk full")
	_, err = ps.StopInventory()
	assert.ErrorContains(t, err, "nothing was lost")
	assert.Equal(t, 2, ps.InventoryStatus().Captures, "a failed save keeps the recording")
	f.saveErr = nil
	_, err = ps.StopInventory()
	require.NoError(t, err)
	assert.Len(t, f.saved.Captures, 2)
	assert.False(t, ps.InventoryStatus().Recording)
}

// While a stop saves, the recording keeps its place: no other can start and
// take it, a second stop does not save twice, and a failed save keeps what was
// measured meanwhile.
func TestInventoryKeepsItsPlaceWhileSaving(t *testing.T) {
	ps, f := inventoryProxy(t)
	require.NoError(t, ps.StartInventory("first"))
	c, _ := newGateConn(t, ps, true)
	dispatch(c, captureFrame("first", "/a", ""))
	f.saveErr = errors.New("disk full")
	f.onSave = func() {
		assert.ErrorIs(t, ps.StartInventory("second"), ErrInventoryActive)
		_, err := ps.StopInventory()
		assert.ErrorIs(t, err, ErrInventoryStopping)
		dispatch(c, captureFrame("first", "/b", ""))
	}
	_, err := ps.StopInventory()
	assert.ErrorContains(t, err, "disk full")
	st := ps.InventoryStatus()
	assert.Equal(t, "first", st.Name)
	assert.Equal(t, 2, st.Captures)
	f.saveErr, f.onSave = nil, nil
	_, err = ps.StopInventory()
	require.NoError(t, err)
	assert.Len(t, f.saved.Captures, 2)
}

// A recording that measured nothing has nothing to keep: stop ends it.
func TestInventoryStopEndsAnEmptyRecording(t *testing.T) {
	ps, f := inventoryProxy(t)
	require.NoError(t, ps.StartInventory("x"))
	_, err := ps.StopInventory()
	assert.ErrorIs(t, err, ErrInventoryEmpty)
	assert.Nil(t, f.saved)
	assert.False(t, ps.InventoryStatus().Recording)
	require.NoError(t, ps.StartInventory("x"))
}

// A recording nothing can save must still have a way out: an unreadable one
// ends by itself, and any other can be discarded.
func TestInventoryAlwaysHasAWayOut(t *testing.T) {
	ps, f := inventoryProxy(t)
	record := func() {
		require.NoError(t, ps.StartInventory("x"))
		ps.inventory.Load().add([]byte("{}"), "/")
	}
	record()
	f.saveErr = ErrInventoryUnreadable
	_, err := ps.StopInventory()
	assert.ErrorIs(t, err, ErrInventoryUnreadable)
	assert.False(t, ps.InventoryStatus().Recording)

	record()
	f.saveErr = errors.New("read-only")
	_, err = ps.inventoryRequest("stop", nil)
	assert.ErrorContains(t, err, "discard it")
	assert.True(t, ps.InventoryStatus().Recording)
	_, err = ps.inventoryRequest("discard", nil)
	require.NoError(t, err)
	assert.False(t, ps.InventoryStatus().Recording)
	assert.ErrorIs(t, ps.DiscardInventory(), ErrNoInventory)
	assert.Nil(t, f.saved)
}

// A page that missed the stop hears on connecting that nothing records.
func TestInventoryGreetingSaysNothingIsRecording(t *testing.T) {
	ps, _ := inventoryProxy(t)
	c, stub := newGateConn(t, ps, true)
	ps.greetInventory(c.asyncConn, true)
	require.NoError(t, c.asyncConn.Close())
	frames := stub.frames(t)
	require.Len(t, frames, 1)
	assert.Equal(t, "inventory_state", frames[0]["type"])
	assert.Equal(t, false, frames[0]["payload"].(map[string]any)["recording"])
}

func TestInventoryCapsAreCounted(t *testing.T) {
	ir := &InventoryRecorder{pages: map[string]bool{}}
	ir.add(make([]byte, InventoryMaxCapture+1), "/")
	for range InventoryMaxCaptures + 2 {
		ir.add([]byte("{}"), "/")
	}
	assert.Equal(t, 1, ir.rec.TooLarge)
	assert.Equal(t, 2, ir.rec.Dropped)
	assert.Len(t, ir.rec.Captures, InventoryMaxCaptures)

	ir = &InventoryRecorder{pages: map[string]bool{}}
	for range InventoryMaxTotal/InventoryMaxCapture + 1 {
		ir.add(make([]byte, InventoryMaxCapture), "/")
	}
	assert.Equal(t, 1, ir.rec.Dropped, "the total budget holds")
	assert.LessOrEqual(t, ir.rec.TotalSize, int64(InventoryMaxTotal))
}

// The panel path has no MCP tool in front of it: the gate is Authorize.
func TestInventoryPanelNeedsALicence(t *testing.T) {
	ps, f := inventoryProxy(t)
	f.licensed = false
	_, err := ps.inventoryRequest("start", map[string]any{"name": "x"})
	assert.ErrorContains(t, err, "whole_site")
	assert.False(t, ps.InventoryStatus().Recording)
	for _, a := range []string{"list", "compare", "findings"} {
		_, err := ps.inventoryRequest(a, nil)
		require.NoError(t, err, "what was saved stays readable: %s", a)
	}
	assert.Equal(t, []string{"list", "compare", "findings"}, f.asked)
	// A licence that ends mid-recording must not strand the recording.
	require.NoError(t, ps.StartInventory("x"))
	ps.inventory.Load().add([]byte("{}"), "/")
	_, err = ps.inventoryRequest("stop", nil)
	require.NoError(t, err)
}

// controlCallerTrusted is the control: an untrusted connection can neither
// drive an inventory nor put anything in one, and hears nothing of it.
func TestInventoryRefusesUntrustedConnections(t *testing.T) {
	for _, trusted := range []bool{true, false} {
		ps, _ := inventoryProxy(t)
		c, stub := newGateConn(t, ps, trusted)
		start := func() {
			dispatch(c, &wsMessage{Type: "inventory_request", Data: map[string]any{"request_id": "r", "action": "start", "params": map[string]any{"name": "x"}}})
		}
		start()
		assert.Equal(t, trusted, ps.InventoryStatus().Recording, "start")
		if !trusted {
			require.NoError(t, ps.StartInventory("x"))
		}
		dispatch(c, captureFrame("x", "/", ""))
		dispatch(c, &wsMessage{Type: "inventory_skipped", Data: map[string]any{}})
		want := 0
		if trusted {
			want = 1
		}
		assert.Equal(t, want, ps.InventoryStatus().Captures, "capture")
		assert.Equal(t, want, ps.InventoryStatus().Skipped, "skipped")

		ps.inventoryReveal.Store(&inventoryReveal{ID: "e1"})
		dispatch(c, &wsMessage{Type: "inventory_revealed", Data: map[string]any{"id": "e1"}})
		assert.Equal(t, trusted, ps.inventoryReveal.Load() == nil, "revealed")

		ps.greetInventory(c.asyncConn, trusted)
		require.NoError(t, c.asyncConn.Close())
		var types []string
		for _, f := range stub.frames(t) {
			types = append(types, f["type"].(string))
			if f["type"] == "inventory_response" && !trusted {
				assert.Equal(t, privilegedRefusalMessage, f["error"])
			}
		}
		if trusted {
			assert.Contains(t, types, "inventory_state")
		} else {
			assert.NotContains(t, types, "inventory_state")
		}
	}
}

func inventoryGet(ps *ProxyServer, path string, edit func(*http.Request)) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, "http://localhost:8123"+path, nil)
	r.RemoteAddr = "127.0.0.1:5000"
	if edit != nil {
		edit(r)
	}
	w := httptest.NewRecorder()
	ps.serveInventory(w, r)
	return w
}

// httpCallerTrusted is the control: the store is not even asked.
func TestInventoryCatalogueIsTheDevelopersOnly(t *testing.T) {
	ps, f := inventoryProxy(t)
	loopback := ps.ListenAddr
	for name, edit := range map[string]func(*http.Request){
		"another machine":        func(r *http.Request) { r.RemoteAddr = "203.0.113.9:5000" },
		"a tunnel's visitor":     func(r *http.Request) { r.Host = "demo.example.test"; r.Header.Set("X-Forwarded-For", "203.0.113.9") },
		"a page on another site": func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
	} {
		// Only a listener bound beyond loopback has peers on other machines.
		ps.ListenAddr = loopback
		if name == "another machine" {
			ps.ListenAddr = "0.0.0.0:8123"
		}
		for _, p := range []string{"first/", "first/goto?e=1"} {
			w := inventoryGet(ps, inventoryPrefix+p, edit)
			assert.Equal(t, http.StatusForbidden, w.Code, name)
			assert.Contains(t, w.Body.String(), "developer's own browser", name)
		}
	}
	assert.Empty(t, f.asked)
	assert.Nil(t, ps.inventoryReveal.Load())
	ps.ListenAddr = loopback

	w := inventoryGet(ps, inventoryPrefix+"first/fonts.html", nil)
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "default-src 'none'", w.Header().Get("Content-Security-Policy"))
	assert.Equal(t, "nosniff", w.Header().Get("X-Content-Type-Options"))
	assert.Equal(t, []string{"page first/fonts.html"}, f.asked)
	assert.Equal(t, http.StatusNotFound, inventoryGet(ps, inventoryPrefix, nil).Code, "no name, no redirect")
}

func TestInventoryGotoStaysOnTheApp(t *testing.T) {
	ps, f := inventoryProxy(t)
	f.path = "/app#/cart"
	w := inventoryGet(ps, inventoryPrefix+"first/goto?e=b.0", nil)
	assert.Equal(t, http.StatusFound, w.Code)
	assert.Equal(t, "/app#/cart", w.Header().Get("Location"))
	assert.Equal(t, "/app", ps.inventoryReveal.Load().Path)
	for _, bad := range []string{"//evil.test/", `/\evil.test`, "https://evil.test/", "", "/a\r\nSet-Cookie: x"} {
		f.path = bad
		w := inventoryGet(ps, inventoryPrefix+"first/goto?e=b.0", nil)
		assert.Equal(t, http.StatusNotFound, w.Code, bad)
		assert.Empty(t, w.Header().Get("Location"), bad)
	}
}

// Without the daemon's store the route and the panel say so.
func TestInventoryWithoutBackend(t *testing.T) {
	ps := newGateProxy(t)
	assert.Equal(t, http.StatusNotFound, inventoryGet(ps, inventoryPrefix+"x/", nil).Code)
	_, err := ps.inventoryRequest("status", nil)
	assert.ErrorIs(t, err, errNoInventoryBase)
	assert.True(t, strings.HasPrefix(inventoryPrefix, "/__agnt/"), "the app's paths stay the app's")
}
