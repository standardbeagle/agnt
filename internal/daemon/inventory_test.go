package daemon

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/uiinventory"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestInventoryVerbs_EndToEnd drives PROXY INVENTORY-START/STATUS/STOP over
// the socket and a capture over the proxy's own control WebSocket: the daemon
// must have wired the proxy to its project's store.
func TestInventoryVerbs_EndToEnd(t *testing.T) {
	d, client, project := newBootedDaemonWithClient(t)
	attachProjectSession(t, client, project)
	d.inventoryLicense = license.NewManagerForTest(license.Status{}) // no licence
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) }))
	t.Cleanup(app.Close)
	res, err := client.ProxyStart("inv", app.URL, 0, 0, project)
	require.NoError(t, err)
	addr := res["listen_addr"].(string)

	_, err = client.ProxyInventoryStop("inv", false)
	assert.ErrorContains(t, err, "no UI inventory is recording")
	assert.Error(t, client.ProxyInventoryStart("inv", "../escape"), "the store's name rule applies")
	require.NoError(t, client.ProxyInventoryStart("inv", "first"))
	assert.ErrorContains(t, client.ProxyInventoryStart("inv", "second"), `"first"`)
	sum, err := client.ProxyInventoryStop("inv", true)
	require.NoError(t, err)
	assert.Equal(t, uiinventory.Summary{Name: "first"}, *sum, "discarded, not saved")
	require.NoError(t, client.ProxyInventoryStart("inv", "first"))

	_, port, _ := strings.Cut(addr, "]:")
	if port == "" {
		port = addr[strings.LastIndex(addr, ":")+1:]
	}
	origin := "http://127.0.0.1:" + port
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	ws, _, err := websocket.DefaultDialer.DialContext(ctx, "ws://127.0.0.1:"+port+"/__devtool_metrics", http.Header{"Origin": {origin}})
	require.NoError(t, err)
	t.Cleanup(func() { _ = ws.Close() })
	require.NoError(t, ws.WriteJSON(map[string]any{"type": "inventory_capture", "data": map[string]any{
		"name": "first", "capture": map[string]any{"v": 1, "path": "/", "vw": 1280, "vh": 800}}}))
	require.Eventually(t, func() bool {
		st, err := client.ProxyInventoryStatus("inv")
		return err == nil && st.Recording && st.Captures == 1
	}, 10*time.Second, 20*time.Millisecond)

	// The panel's start asks the licence; this one has none.
	require.NoError(t, ws.WriteJSON(map[string]any{"type": "inventory_request", "data": map[string]any{
		"request_id": "r1", "action": "start", "params": map[string]any{"name": "first"}}}))
	require.NoError(t, ws.SetReadDeadline(time.Now().Add(10*time.Second)))
	for {
		var m map[string]any
		require.NoError(t, ws.ReadJSON(&m))
		if m["type"] == "inventory_response" {
			assert.Contains(t, fmt.Sprint(m["error"]), "whole_site")
			break
		}
	}

	sum, err = client.ProxyInventoryStop("inv", false)
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(normalizePath(project), ".agnt", "inventory", "first"), sum.Dir)
	assert.FileExists(t, filepath.Join(sum.Dir, "index.html"))
	st, err := client.ProxyInventoryStatus("inv")
	require.NoError(t, err)
	assert.False(t, st.Recording)
}
