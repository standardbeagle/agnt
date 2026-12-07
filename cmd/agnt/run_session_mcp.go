package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"strings"
	"time"
)

// `agnt run claude` injects a prompt telling Claude to call agnt's MCP tools,
// but registering the agnt MCP server used to be a separate manual step. On a
// machine without it, Claude had no agnt tools and the first "check this page"
// went nowhere. When Claude Code has no agnt server, agnt now hands it one for
// this session only (--mcp-config with an inline server). It never writes the
// user's Claude config.

// claudeAgntServerNames are the names under which Claude Code may already know
// agnt's server: registered by hand (`claude mcp add agnt`) or by the agnt
// plugin, whose server key "agnt" Claude Code lists as plugin:agnt:agnt.
var claudeAgntServerNames = []string{"agnt", "plugin:agnt:agnt"}

// claudeMCPProbeTimeout bounds the `claude mcp get` checks at launch. Each
// takes about half a second; a stalled one must not hold the session's start.
const claudeMCPProbeTimeout = 5 * time.Second

// mcpProbe runs `<claude> mcp get <name>` in dir and returns its exit code. An
// error means the check itself could not complete (not found on PATH, timed
// out), not that the server is missing.
type mcpProbe func(ctx context.Context, claude, dir, name string) (int, error)

// claudeMCPProbe is the production probe; tests replace it.
var claudeMCPProbe mcpProbe = func(ctx context.Context, claude, dir, name string) (int, error) {
	c := exec.CommandContext(ctx, claude, "mcp", "get", name)
	c.Dir = dir
	err := c.Run()
	if ctx.Err() != nil {
		return -1, ctx.Err()
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) {
		return exitErr.ExitCode(), nil
	}
	if err != nil {
		return -1, err
	}
	return 0, nil
}

// claudeSessionMCPArgs returns the args that give this Claude session agnt's
// MCP server, or nil when Claude Code already has one. When the check cannot
// finish it returns nil and a notice for the user: adding a second agnt server
// next to a registered one is worse than asking the user to check.
func claudeSessionMCPArgs(claude, dir, agntExe string, probe mcpProbe) (args []string, notice string) {
	ctx, cancel := context.WithTimeout(context.Background(), claudeMCPProbeTimeout)
	defer cancel()

	type result struct {
		code int
		err  error
	}
	results := make(chan result, len(claudeAgntServerNames))
	for _, name := range claudeAgntServerNames {
		go func(name string) {
			code, err := probe(ctx, claude, dir, name)
			results <- result{code, err}
		}(name)
	}
	var probeErr error
	for range claudeAgntServerNames {
		r := <-results
		switch {
		case r.err != nil:
			probeErr = r.err
		case r.code == 0:
			return nil, "" // already registered: nothing to add
		}
	}
	if probeErr != nil {
		return nil, "agnt could not check whether Claude Code has agnt's MCP server (" + probeErr.Error() +
			"). If Claude reports no agnt tools, run: claude mcp add agnt -s user -- agnt mcp"
	}
	cfg, _ := json.Marshal(map[string]any{
		"mcpServers": map[string]any{
			"agnt": map[string]any{"command": agntExe, "args": []string{"mcp"}},
		},
	})
	return []string{"--mcp-config", string(cfg)}, ""
}

// wantsSessionMCP reports whether to offer Claude a session MCP server: the
// claude adapter injected its prompt (a disabled adapter appends nothing and
// means "leave my claude args alone"), and the user did not pass MCP flags of
// their own.
func wantsSessionMCP(adapter string, base, built []string) bool {
	if adapter != "claude" || len(injectedArgs(base, built)) == 0 {
		return false
	}
	for _, a := range base {
		if a == "--mcp-config" || a == "--strict-mcp-config" || strings.HasPrefix(a, "--mcp-config=") {
			return false
		}
	}
	return true
}

// agntExecutable is the binary Claude should start for the session's MCP
// server: this one, so the server matches the agnt that launched the session.
func agntExecutable() string {
	if exe, err := os.Executable(); err == nil {
		return exe
	}
	return "agnt"
}
