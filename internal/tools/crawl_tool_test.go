package tools

import (
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/stretchr/testify/require"
	"testing"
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
