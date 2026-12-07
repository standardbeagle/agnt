package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/agentadapter"
)

// `agnt run <tool>` tells the AI to call agnt's MCP tools, but registering the
// agnt MCP server used to be a separate manual step. On a machine without it,
// the AI had no agnt tools and the first "check this page" went nowhere. When
// the tool has no agnt server, agnt now hands it one for this session only,
// through the tool's own documented per-session mechanism:
//
//	Claude Code  --mcp-config '<inline JSON>'
//	Codex        -c mcp_servers.agnt.command=… -c mcp_servers.agnt.args=["mcp"]
//	opencode     OPENCODE_CONFIG_CONTENT (merged over the user's config)
//
// It never writes the user's config files.

// sessionMCPProbeTimeout bounds the registration checks at launch. Each takes
// well under a second; a stalled one must not hold the session's start.
const sessionMCPProbeTimeout = 5 * time.Second

// claudeMCPProbeTimeout is kept as the Claude-specific name for the same bound.
const claudeMCPProbeTimeout = sessionMCPProbeTimeout

// sessionMCP is what a launch adds so the tool gets agnt's MCP server.
type sessionMCP struct {
	Prepend []string // args placed before the user's args
	Append  []string // args placed after everything else
	Env     []string // KEY=value entries added to the child's environment
	Notice  string   // shown to the user when the check could not finish
}

// injected returns every arg the session MCP adds, for the exit report.
func (s sessionMCP) injected() []string {
	return append(append([]string{}, s.Prepend...), s.Append...)
}

// sessionMCPFor decides what, if anything, this launch adds. built is the
// argv after the adapter's own injection.
func sessionMCPFor(adapter agentadapter.Adapter, command, projectDir string, cmdArgs, built []string, agntExe string) sessionMCP {
	if adapter == nil || agentadapter.InjectionDisabled(adapter) {
		return sessionMCP{}
	}
	switch adapter.Name() {
	case "claude":
		if !wantsSessionMCP("claude", cmdArgs, built) {
			return sessionMCP{}
		}
		args, notice := claudeSessionMCPArgs(command, projectDir, agntExe, claudeMCPProbe)
		return sessionMCP{Append: args, Notice: notice}
	case "codex":
		return codexSessionMCP(command, projectDir, cmdArgs, agntExe, mcpListProbe)
	case "opencode":
		return opencodeSessionMCP(command, projectDir, os.Getenv(opencodeConfigContentEnv), agntExe, mcpListProbe)
	}
	return sessionMCP{}
}

// ---- Claude Code -----------------------------------------------------------

// claudeAgntServerNames are the names under which Claude Code may already know
// agnt's server: registered by hand (`claude mcp add agnt`) or by the agnt
// plugin, whose server key "agnt" Claude Code lists as plugin:agnt:agnt.
var claudeAgntServerNames = []string{"agnt", "plugin:agnt:agnt"}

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
		return nil, couldNotCheckNotice("Claude Code", probeErr, "claude mcp add agnt -s user -- agnt mcp")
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

// ---- Codex and opencode ----------------------------------------------------

// listProbe runs a tool's documented "list my MCP servers as JSON" command in
// dir and returns its stdout. Tests replace it.
type listProbe func(ctx context.Context, dir, command string, args ...string) ([]byte, error)

var mcpListProbe listProbe = func(ctx context.Context, dir, command string, args ...string) ([]byte, error) {
	c := exec.CommandContext(ctx, command, args...)
	c.Dir = dir
	var out bytes.Buffer
	c.Stdout = &out
	err := c.Run()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// codexSessionMCP adds agnt's server to a Codex session with `-c` overrides
// (Codex's documented per-invocation config layer) unless `codex mcp list
// --json` already shows one, or the user passes mcp_servers overrides
// themselves. The overrides go first: -c is a root option, so it also holds
// in front of a subcommand such as `codex exec`.
func codexSessionMCP(command, dir string, cmdArgs []string, agntExe string, probe listProbe) sessionMCP {
	for _, a := range cmdArgs {
		if strings.Contains(a, "mcp_servers") {
			return sessionMCP{}
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), sessionMCPProbeTimeout)
	defer cancel()
	out, err := probe(ctx, dir, command, "mcp", "list", "--json")
	var servers []struct {
		Name      string `json:"name"`
		Transport struct {
			Command string   `json:"command"`
			Args    []string `json:"args"`
		} `json:"transport"`
	}
	if err == nil {
		err = json.Unmarshal(out, &servers)
	}
	if err != nil {
		return sessionMCP{Notice: couldNotCheckNotice("Codex", err, "codex mcp add agnt -- agnt mcp")}
	}
	for _, s := range servers {
		if isAgntServer(s.Name, append([]string{s.Transport.Command}, s.Transport.Args...)) {
			return sessionMCP{}
		}
	}
	// A JSON string is a valid TOML basic string, so the path survives
	// spaces and Windows backslashes.
	exe, _ := json.Marshal(agntExe)
	return sessionMCP{Prepend: []string{
		"-c", "mcp_servers.agnt.command=" + string(exe),
		"-c", `mcp_servers.agnt.args=["mcp"]`,
	}}
}

// opencodeConfigContentEnv is opencode's documented inline-config variable,
// merged over the user's own config files.
const opencodeConfigContentEnv = "OPENCODE_CONFIG_CONTENT"

// opencodeSessionMCP adds agnt's server to an opencode session through
// OPENCODE_CONFIG_CONTENT unless `opencode debug config` already shows one.
// When the user set OPENCODE_CONFIG_CONTENT themselves, agnt's server is
// merged into theirs; content that is not a JSON object is left alone.
func opencodeSessionMCP(command, dir, userContent, agntExe string, probe listProbe) sessionMCP {
	const register = `add "mcp": {"agnt": {"type": "local", "command": ["agnt", "mcp"]}} to opencode.json`
	ctx, cancel := context.WithTimeout(context.Background(), sessionMCPProbeTimeout)
	defer cancel()
	out, err := probe(ctx, dir, command, "debug", "config")
	var resolved struct {
		MCP map[string]struct {
			Command []string `json:"command"`
		} `json:"mcp"`
	}
	if err == nil {
		err = json.Unmarshal(out, &resolved)
	}
	if err != nil {
		return sessionMCP{Notice: couldNotCheckNotice("opencode", err, register)}
	}
	for name, s := range resolved.MCP {
		if isAgntServer(name, s.Command) {
			return sessionMCP{}
		}
	}

	content := map[string]any{}
	if strings.TrimSpace(userContent) != "" {
		if json.Unmarshal([]byte(userContent), &content) != nil {
			return sessionMCP{Notice: "agnt left your " + opencodeConfigContentEnv +
				" as it is (it is not a JSON object), so this session has no agnt MCP server. To add one, " + register}
		}
	}
	mcp, _ := content["mcp"].(map[string]any)
	if mcp == nil {
		mcp = map[string]any{}
	}
	mcp["agnt"] = map[string]any{"type": "local", "command": []string{agntExe, "mcp"}, "enabled": true}
	content["mcp"] = mcp
	merged, _ := json.Marshal(content)
	return sessionMCP{Env: []string{opencodeConfigContentEnv + "=" + string(merged)}}
}

// agntServerBinaries are the names agnt's MCP server runs under: the binary,
// its daemon copy, the legacy alias, and the npm package.
var agntServerBinaries = map[string]bool{
	"agnt": true, "agnt-daemon": true, "devtool-mcp": true, "@standardbeagle/agnt": true,
}

// isAgntServer reports whether a configured MCP server is agnt's, by name or
// by its command line (`agnt mcp`, `/opt/bin/agnt mcp`, `npx -y
// @standardbeagle/agnt mcp`), so a server the user registered under another
// name is not doubled.
func isAgntServer(name string, command []string) bool {
	if name == "agnt" {
		return true
	}
	var binary, sub bool
	for _, part := range command {
		// Split on both separators: a Windows path is matched on any host.
		base := strings.TrimSuffix(strings.ToLower(path.Base(strings.ReplaceAll(part, `\`, "/"))), ".exe")
		if strings.Contains(part, "@standardbeagle/agnt") {
			base = "@standardbeagle/agnt"
		} else if at := strings.Index(base, "@"); at > 0 {
			base = base[:at]
		}
		if agntServerBinaries[base] {
			binary = true
		}
		if part == "mcp" {
			sub = true
		}
	}
	return binary && sub
}

// couldNotCheckNotice explains a check that could not finish. No server is
// added then: a second agnt server next to a registered one is worse than
// asking the user to check.
func couldNotCheckNotice(tool string, err error, register string) string {
	return "agnt could not check whether " + tool + " has agnt's MCP server (" + err.Error() +
		"). If it reports no agnt tools, " + register
}

// agntExecutable is the binary the AI tool should start for the session's MCP
// server: this one, so the server matches the agnt that launched the session.
func agntExecutable() string {
	if exe, err := os.Executable(); err == nil {
		return exe
	}
	return "agnt"
}
