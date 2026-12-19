package tools

import (
	"encoding/json"
	"testing"

	"github.com/standardbeagle/agnt/internal/figmaexport"
	"github.com/standardbeagle/go-sdk/mcp"
	"github.com/stretchr/testify/require"
)

func TestFigmaExportTool(t *testing.T) {
	root := t.TempDir()
	t.Setenv("AGNT_PROJECT_PATH", root)
	saved, err := figmaexport.Save(root, figmaexport.SaveRequest{Name: "Card", FileURL: "https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv", Snapshot: []byte(`{"v":"agnt.figma.snapshot/1","width":320,"path":"/","root":{"id":"n1"}}`), Plan: []byte(`{"v":"agnt.figma/1","name":"Card","root":{"type":"FRAME","id":"s1","name":"Card","role":"direct","box":{"w":100,"h":50}}}`)})
	require.NoError(t, err)
	ctx := t.Context()
	impl := &mcp.Implementation{Name: "figma-test", Version: "1"}
	server := mcp.NewServer(impl, nil)
	RegisterFigmaExportTool(server)
	ct, st := mcp.NewInMemoryTransports()
	ss, err := server.Connect(ctx, st, nil)
	require.NoError(t, err)
	defer ss.Close()
	cs, err := mcp.NewClient(impl, nil).Connect(ctx, ct, nil)
	require.NoError(t, err)
	defer cs.Close()
	call := func(action string) FigmaExportOutput {
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "figma_export", Arguments: FigmaExportInput{Action: action, Slug: saved.Slug}})
		require.NoError(t, err)
		var out FigmaExportOutput
		if action == "record" || action == "unknown" {
			require.True(t, res.IsError)
			return out
		}
		require.False(t, res.IsError, "%v", res.Content)
		raw, err := json.Marshal(res.StructuredContent)
		require.NoError(t, err)
		require.NoError(t, json.Unmarshal(raw, &out))
		return out
	}
	require.Len(t, call("list").Exports, 1)
	require.Equal(t, "building", call("status").Status)
	s := call("next")
	require.Equal(t, "begin", s.Step)
	require.Contains(t, s.Say, "whoami")
	require.NotEmpty(t, s.Code)
	call("unknown")
	call("record")
	require.Equal(t, "discard", call("discard").Step)
}
