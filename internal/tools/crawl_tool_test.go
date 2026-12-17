package tools

import (
	"encoding/json"
	"testing"

	"github.com/standardbeagle/agnt/internal/license"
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
	var in CrawlInput
	require.NoError(t, json.Unmarshal([]byte(`{"action":"verify","seed":42}`), &in))
	require.Equal(t, uint64(42), in.Seed)
}
