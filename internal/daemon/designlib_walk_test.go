package daemon

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// walkBrowser is a page's control connection, as the developer's own browser
// opens it.
func walkBrowser(t *testing.T, addr string) *websocket.Conn {
	t.Helper()
	port := addr[strings.LastIndex(addr, ":")+1:]
	d := websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	ws, _, err := d.Dial("ws://127.0.0.1:"+port+"/__devtool_metrics", http.Header{"Origin": {"http://127.0.0.1:" + port}})
	require.NoError(t, err)
	t.Cleanup(func() { _ = ws.Close() })
	require.NoError(t, ws.SetReadDeadline(time.Now().Add(20*time.Second)))
	return ws
}

func untilFrame(t *testing.T, ws *websocket.Conn, match func(map[string]any) bool) map[string]any {
	t.Helper()
	for {
		var m map[string]any
		require.NoError(t, ws.ReadJSON(&m))
		if match(m) {
			return m
		}
	}
}

func sendReading(t *testing.T, ws *websocket.Conn, name, path, radius string, count int) {
	t.Helper()
	require.NoError(t, ws.WriteJSON(map[string]any{"type": "design_walk_reading", "data": map[string]any{"name": name, "obs": map[string]any{
		"v": 1, "url": path, "w": 1280, "h": 800,
		"components": []any{map[string]any{"fp": "aaaa000" + radius, "family": "fa000001", "kind": "button", "name": "buy", "n": 1, "sel": "#buy",
			"style": map[string]any{"bg": "#2563eb", "radius": radius + "px"}}}}}}))
	untilFrame(t, ws, func(m map[string]any) bool {
		p, _ := m["payload"].(map[string]any)
		return m["type"] == "design_walk_state" && p["readings"] == float64(count)
	})
}

func startApp(t *testing.T, c *daemonclient.Client, id, dir string) string {
	t.Helper()
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) }))
	t.Cleanup(app.Close)
	res, err := c.ProxyStart(id, app.URL, 0, 0, dir)
	require.NoError(t, err)
	return res["listen_addr"].(string)
}

// A walk is recorded, saved, read and compared over the verbs and the proxy's
// own control connection. Recording needs both licences, the rest none: the
// licences are taken away while it records.
func TestDesignLib_RecordAWalk(t *testing.T) {
	var lib, site atomic.Bool
	_, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	require.NoError(t, os.MkdirAll(dir, 0o700))
	_, err := c.SessionRegister("walk", "-", dir, "test", nil)
	require.NoError(t, err)
	scope := protocol.DirectoryFilter{Directory: dir}
	ws := walkBrowser(t, startApp(t, c, "app", dir))

	record := func(name string) error {
		_, err := c.DesignLibrary("RECORD", scope, map[string]any{"name": name})
		return err
	}
	assert.ErrorContains(t, record("before"), "component_extract")
	lib.Store(true)
	assert.ErrorContains(t, record("before"), "whole_site")
	// The panel asks the same gate.
	require.NoError(t, ws.WriteJSON(map[string]any{"type": "design_library_request", "data": map[string]any{
		"request_id": "r1", "action": "record", "params": map[string]any{"name": "before"}}}))
	refusal := untilFrame(t, ws, func(m map[string]any) bool { return m["type"] == "design_library_response" })
	assert.Contains(t, fmt.Sprint(refusal["error"]), "whole_site")

	site.Store(true)
	assert.Error(t, record("../escape"))
	require.NoError(t, record("before"))
	assert.ErrorContains(t, record("second"), `"before"`)
	sendReading(t, ws, "before", "/", "8", 1)
	sendReading(t, ws, "before", "/account/7", "6", 2)

	st, err := c.DesignLibrary("STATUS", scope, nil)
	require.NoError(t, err)
	assert.EqualValues(t, 2, st["recordings"].([]any)[0].(map[string]any)["readings"])
	lib.Store(false)
	site.Store(false)
	st, err = c.DesignLibrary("STATUS", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, map[string]any{"recording": true, "proxy_id": st["recordings"].([]any)[0].(map[string]any)["proxy_id"]}, st["recordings"].([]any)[0],
		"without a licence the status says only that one runs, and where")

	r, err := c.DesignLibrary("STOP", scope, nil)
	require.NoError(t, err)
	assert.Equal(t, "before", r["saved"].(map[string]any)["name"])
	assert.FileExists(t, filepath.Join(designlib.Dir(dir), "saved", "before", "index.html"))
	r, err = c.DesignLibrary("SUMMARY", scope, map[string]any{"library": "before"})
	require.NoError(t, err)
	assert.EqualValues(t, 2, r["pages"])
	r, err = c.DesignLibrary("SUMMARY", scope, map[string]any{"library": "before", "section": "pages", "name": "/account/:id"})
	require.NoError(t, err)
	assert.Contains(t, fmt.Sprint(r["page"]), "components:[buy] path:/account/:id", "an address with an id in it is not kept")
	_, err = c.DesignLibrary("EXPORT", scope, map[string]any{"library": "before"})
	require.NoError(t, err)
	assert.FileExists(t, filepath.Join(dir, "DESIGN.md"))
	_, err = c.DesignLibrary("SUMMARY", scope, map[string]any{"library": "gone"})
	assert.Error(t, err)

	lib.Store(true)
	site.Store(true)
	require.NoError(t, record("after"))
	sendReading(t, ws, "after", "/", "8", 1)
	_, err = c.DesignLibrary("STOP", scope, nil)
	require.NoError(t, err)
	require.NoError(t, record("unwanted"))
	r, err = c.DesignLibrary("STOP", scope, map[string]any{"discard": true})
	require.NoError(t, err)
	assert.Equal(t, true, r["discarded"])

	lib.Store(false)
	site.Store(false)
	r, err = c.DesignLibrary("LIST", scope, nil)
	require.NoError(t, err)
	assert.Len(t, r["saved"], 2, "the discarded one is not among them: %v", r)
	r, err = c.DesignLibrary("COMPARE", scope, map[string]any{"before": "before", "after": "after"})
	require.NoError(t, err)
	assert.Contains(t, fmt.Sprint(r), "button styles")
}

// Two proxies of a project can record at once. A stop that names none says
// which there are and ends neither; another project's are never among them.
func TestDesignLib_StopNamesTheRecordings(t *testing.T) {
	var lib, site atomic.Bool
	lib.Store(true)
	site.Store(true)
	d, c := designDaemon(t, &lib, &site)
	dir := normalizePath(t.TempDir())
	_, err := c.SessionRegister("two", "-", dir, "test", nil)
	require.NoError(t, err)
	scope := protocol.DirectoryFilter{Directory: dir}
	startApp(t, c, "one", dir)
	startApp(t, c, "two", dir)
	for _, id := range []string{"one", "two"} {
		_, err := c.DesignLibrary("RECORD", scope, map[string]any{"name": "lib-" + id, "proxy_id": id})
		require.NoError(t, err)
	}
	_, err = c.DesignLibrary("STOP", scope, map[string]any{"discard": true})
	assert.ErrorContains(t, err, "2 recordings are running")
	assert.Len(t, d.designWalks(dir), 2)

	other := protocol.DirectoryFilter{Directory: normalizePath(t.TempDir())}
	r, err := c.DesignLibrary("STOP", other, nil)
	require.NoError(t, err)
	assert.Equal(t, false, r["stopped"])
	assert.Len(t, d.designWalks(dir), 2)

	for _, verb := range []string{"STOP", "RECORD"} { // naming it does not reach another project's
		_, err = c.DesignLibrary(verb, other, map[string]any{"discard": verb == "STOP", "name": "x", "proxy_id": "one"})
		assert.ErrorContains(t, err, "belongs to another project", verb)
	}
	assert.Len(t, d.designWalks(dir), 2)

	_, err = c.DesignLibrary("STOP", scope, map[string]any{"discard": true, "proxy_id": "one"})
	require.NoError(t, err)
	assert.Len(t, d.designWalks(dir), 1)
}
