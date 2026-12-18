package tools

import (
	"encoding/json"
	"testing"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/go-sdk/mcp"
	"github.com/stretchr/testify/require"
)

func TestCrawlToolGate(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	// nil daemon tools ensure that even connection setup is unreachable.
	h := makeCrawlHandler(license.NewManager(), nil)
	for action, reason := range map[string]string{"verify": "whole_site", "run": "check or verify"} {
		res, _, err := h(t.Context(), nil, CrawlInput{Action: action})
		require.NoError(t, err)
		require.True(t, res.IsError)
		require.Contains(t, mocksText(res), reason)
	}
}

func TestCrawlToolSeed(t *testing.T) {
	for token, want := range map[string]uint64{"42": 42, "9007199254740992": 1 << 53, "\"18446744073709551615\"": 1<<64 - 1, "\"0\"": 0} {
		raw := []byte("{\"seed\":" + token + "}")
		var in CrawlInput
		require.NoError(t, json.Unmarshal(raw, &in))
		n, err := in.seed(&mcp.CallToolRequest{Params: &mcp.CallToolParamsRaw{Arguments: raw}})
		require.NoError(t, err)
		require.Equal(t, want, n)
	}
	for _, token := range []string{"1.1", "-1", "9007199254740993", "\"18446744073709551616\"", "\"1.2\""} {
		raw := []byte("{\"seed\":" + token + "}")
		var in CrawlInput
		require.NoError(t, json.Unmarshal(raw, &in))
		req := &mcp.CallToolRequest{Params: &mcp.CallToolParamsRaw{Arguments: raw}}
		res, _, err := makeCrawlHandler(nil, nil)(t.Context(), req, in)
		require.NoError(t, err)
		require.True(t, res.IsError)
		require.Contains(t, mocksText(res), "decimal string")
	}
}
