package proxy

import (
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/figmaexport"
	"github.com/stretchr/testify/require"
)

func TestFigmaRequestPrivileged(t *testing.T) {
	ps := newGateProxy(t)
	url := "https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv"
	params := map[string]any{"name": "Card", "fileUrl": url, "snapshot": map[string]any{"v": "agnt.figma.snapshot/1", "root": map[string]string{"id": "n1"}, "width": 1024, "path": "/"}, "plan": map[string]any{"v": "agnt.figma/1", "name": "Card", "root": map[string]any{"id": "s1", "type": "FRAME", "role": "direct", "name": "Card", "box": map[string]int{"w": 100, "h": 50}}}}
	call := func(trusted bool, action string) map[string]any {
		c, stub := newGateConn(t, ps, trusted)
		dispatch(c, &wsMessage{Type: "figma_request", Data: map[string]any{"action": action, "request_id": "f1", "params": params}})
		require.Eventually(t, func() bool { return stub.count() > 0 }, time.Second, time.Millisecond)
		frames := framesOfType(t, stub, "figma_response")
		require.Len(t, frames, 1)
		require.Equal(t, "f1", frames[0]["request_id"])
		return frames[0]
	}
	require.Equal(t, privilegedRefusalMessage, call(false, "save")["error"])
	list, err := figmaexport.List(ps.Path)
	require.NoError(t, err)
	require.Empty(t, list)
	require.Equal(t, "", call(true, "last")["result"].(map[string]any)["fileUrl"])
	res := call(true, "save")
	require.Empty(t, res["error"])
	require.NotEmpty(t, res["result"])
	require.Equal(t, privilegedRefusalMessage, call(false, "last")["error"])
	require.Equal(t, url, call(true, "last")["result"].(map[string]any)["fileUrl"])
}
