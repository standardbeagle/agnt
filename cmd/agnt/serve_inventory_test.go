package main

import (
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/tools"
	"github.com/standardbeagle/go-sdk/mcp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// inventoryClient is connected to the server `agnt serve` builds, with every
// optional tool registered.
func inventoryClient(t *testing.T) *mcp.ClientSession {
	t.Helper()
	// Include channel_reply and isolate the snapshot store and license lookup.
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	enabled := true
	server := newMCPServer(&tools.DaemonTools{}, &config.ChannelConfig{Enabled: &enabled}, nil)
	ct, st := mcp.NewInMemoryTransports()
	ss, err := server.Connect(t.Context(), st, nil)
	require.NoError(t, err)
	t.Cleanup(func() { ss.Close() })
	client := mcp.NewClient(&mcp.Implementation{Name: "inventory"}, nil)
	cs, err := client.Connect(t.Context(), ct, nil)
	require.NoError(t, err)
	t.Cleanup(func() { cs.Close() })
	return cs
}

func TestMCPToolInventory(t *testing.T) {
	cs := inventoryClient(t)
	var registered []string
	for tool, err := range cs.Tools(t.Context(), nil) {
		require.NoError(t, err)
		registered = append(registered, tool.Name)
	}
	doc, err := os.ReadFile("../../docs/mcp-tools.md")
	require.NoError(t, err)
	_, catalog, found := strings.Cut(string(doc), "## Tool Catalog")
	require.True(t, found, "docs/mcp-tools.md has no \"## Tool Catalog\" section")
	catalog, _, _ = strings.Cut(catalog, "\n## ")
	names := func(text, pattern string) []string {
		var names []string
		for _, match := range regexp.MustCompile(pattern).FindAllStringSubmatch(text, -1) {
			names = append(names, match[1])
		}
		return names
	}
	assert.ElementsMatch(t, registered, names(cs.InitializeResult().Instructions, `(?m)^- ([\w-]+):`), "registered tools vs the Available tools list in newMCPServer Instructions (cmd/agnt/serve.go)")
	assert.ElementsMatch(t, registered, names(catalog, "(?m)^\\| `([^`]+)` \\|"), "registered tools vs the Tool Catalog table in docs/mcp-tools.md")
}
