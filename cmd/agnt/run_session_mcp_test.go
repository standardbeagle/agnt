package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"

	"github.com/standardbeagle/agnt/internal/agentadapter"
)

// fakeProbe answers `claude mcp get <name>` from a table: exit 0 for a known
// server, 1 for an unknown one, or the given error.
func fakeProbe(registered map[string]bool, err error) (mcpProbe, *[]string) {
	var mu sync.Mutex
	var asked []string
	return func(_ context.Context, claude, dir, name string) (int, error) {
		mu.Lock()
		asked = append(asked, claude+"|"+dir+"|"+name)
		mu.Unlock()
		if err != nil {
			return -1, err
		}
		if registered[name] {
			return 0, nil
		}
		return 1, nil
	}, &asked
}

func TestClaudeSessionMCPArgs_AddsServerOnlyWhenClaudeHasNone(t *testing.T) {
	probe, asked := fakeProbe(nil, nil)
	args, notice := claudeSessionMCPArgs("claude", "/proj", "/opt/agnt", probe)
	if notice != "" {
		t.Fatalf("unexpected notice %q", notice)
	}
	if len(args) != 2 || args[0] != "--mcp-config" {
		t.Fatalf("args = %q, want --mcp-config <json>", args)
	}
	var cfg struct {
		MCPServers map[string]struct {
			Command string   `json:"command"`
			Args    []string `json:"args"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(args[1]), &cfg); err != nil {
		t.Fatalf("config is not JSON: %v (%s)", err, args[1])
	}
	s, ok := cfg.MCPServers["agnt"]
	if !ok || s.Command != "/opt/agnt" || strings.Join(s.Args, " ") != "mcp" {
		t.Fatalf("server = %+v, want /opt/agnt mcp", cfg.MCPServers)
	}
	// Both names were checked, with the user's claude command, in the project.
	got := strings.Join(*asked, ",")
	for _, want := range []string{"claude|/proj|agnt", "claude|/proj|plugin:agnt:agnt"} {
		if !strings.Contains(got, want) {
			t.Fatalf("probe calls %q missing %q", got, want)
		}
	}
}

func TestClaudeSessionMCPArgs_RegisteredByHandOrPluginAddsNothing(t *testing.T) {
	for _, name := range claudeAgntServerNames {
		probe, _ := fakeProbe(map[string]bool{name: true}, nil)
		args, notice := claudeSessionMCPArgs("claude", "/proj", "/opt/agnt", probe)
		if args != nil || notice != "" {
			t.Fatalf("%s registered: args %q notice %q, want neither", name, args, notice)
		}
	}
}

// A check that cannot finish must not add a possibly duplicate server, and
// must not fail silently either: the user gets the command to run.
func TestClaudeSessionMCPArgs_ProbeFailureAddsNothingAndSaysSo(t *testing.T) {
	probe, _ := fakeProbe(nil, errors.New("context deadline exceeded"))
	args, notice := claudeSessionMCPArgs("claude", "/proj", "/opt/agnt", probe)
	if args != nil {
		t.Fatalf("args = %q after a failed check, want none", args)
	}
	for _, want := range []string{"could not check", "context deadline exceeded", "claude mcp add agnt"} {
		if !strings.Contains(notice, want) {
			t.Fatalf("notice %q missing %q", notice, want)
		}
	}
}

func TestWantsSessionMCP(t *testing.T) {
	inj := func(base ...string) []string {
		return append(append([]string{}, base...), "--append-system-prompt", "p")
	}
	cases := []struct {
		name    string
		adapter string
		base    []string
		built   []string
		want    bool
	}{
		{"claude with injection", "claude", nil, inj(), true},
		{"claude with user args", "claude", []string{"--model", "opus"}, inj("--model", "opus"), true},
		{"other adapter", "gemini", nil, inj(), false},
		{"adapter disabled: nothing injected", "claude", []string{"--x"}, []string{"--x"}, false},
		{"user passes --mcp-config", "claude", []string{"--mcp-config", "a.json"}, inj("--mcp-config", "a.json"), false},
		{"user passes --mcp-config=", "claude", []string{"--mcp-config=a.json"}, inj("--mcp-config=a.json"), false},
		{"user passes --strict-mcp-config", "claude", []string{"--strict-mcp-config"}, inj("--strict-mcp-config"), false},
	}
	for _, c := range cases {
		if got := wantsSessionMCP(c.adapter, c.base, c.built); got != c.want {
			t.Errorf("%s: wantsSessionMCP = %v, want %v", c.name, got, c.want)
		}
	}
}

// fakeList answers a tool's MCP listing with canned JSON (or an error) and
// records how it was called.
func fakeList(out string, err error) (listProbe, *[]string) {
	var calls []string
	return func(_ context.Context, dir, command string, args ...string) ([]byte, error) {
		calls = append(calls, dir+"|"+command+" "+strings.Join(args, " "))
		if err != nil {
			return nil, err
		}
		return []byte(out), nil
	}, &calls
}

func TestCodexSessionMCP_AddsOverridesOnlyWhenNoAgntServer(t *testing.T) {
	probe, calls := fakeList(`[{"name":"slop-mcp","transport":{"command":"slop-mcp","args":["serve"]}}]`, nil)
	got := codexSessionMCP("codex", "/proj", nil, `C:\Program Files\agnt.exe`, probe)
	if got.Notice != "" || len(got.Append) != 0 || len(got.Env) != 0 {
		t.Fatalf("unexpected %+v", got)
	}
	want := []string{"-c", `mcp_servers.agnt.command="C:\\Program Files\\agnt.exe"`, "-c", `mcp_servers.agnt.args=["mcp"]`}
	if strings.Join(got.Prepend, "\x00") != strings.Join(want, "\x00") {
		t.Fatalf("prepend = %q, want %q", got.Prepend, want)
	}
	if (*calls)[0] != "/proj|codex mcp list --json" {
		t.Fatalf("probe call = %q", (*calls)[0])
	}

	for _, registered := range []string{
		`[{"name":"agnt","transport":{"command":"whatever"}}]`,
		`[{"name":"browser","transport":{"command":"/usr/local/bin/agnt","args":["mcp"]}}]`,
		`[{"name":"b","transport":{"command":"npx","args":["-y","@standardbeagle/agnt@latest","mcp"]}}]`,
	} {
		probe, _ := fakeList(registered, nil)
		if got := codexSessionMCP("codex", "/proj", nil, "/opt/agnt", probe); len(got.injected()) != 0 || got.Notice != "" {
			t.Fatalf("%s: got %+v, want nothing added", registered, got)
		}
	}
}

func TestCodexSessionMCP_UserOverridesAndFailedChecks(t *testing.T) {
	probe, calls := fakeList(`[]`, nil)
	if got := codexSessionMCP("codex", "/proj", []string{"-c", "mcp_servers.x.command=y"}, "/opt/agnt", probe); len(got.injected()) != 0 || len(*calls) != 0 {
		t.Fatalf("user mcp_servers override: got %+v calls %q, want nothing and no probe", got, *calls)
	}
	for _, p := range []listProbe{
		func() listProbe { p, _ := fakeList("", errors.New("exec: codex: not found")); return p }(),
		func() listProbe { p, _ := fakeList("not json", nil); return p }(),
	} {
		got := codexSessionMCP("codex", "/proj", nil, "/opt/agnt", p)
		if len(got.injected()) != 0 || !strings.Contains(got.Notice, "codex mcp add agnt") {
			t.Fatalf("failed check: got %+v", got)
		}
	}
}

func TestOpencodeSessionMCP(t *testing.T) {
	cfg := func(env []string) map[string]any {
		t.Helper()
		if len(env) != 1 || !strings.HasPrefix(env[0], "OPENCODE_CONFIG_CONTENT=") {
			t.Fatalf("env = %q", env)
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(strings.TrimPrefix(env[0], "OPENCODE_CONFIG_CONTENT=")), &m); err != nil {
			t.Fatal(err)
		}
		return m
	}

	probe, calls := fakeList(`{"mcp":{"slop-mcp":{"type":"local","command":["slop-mcp","serve"]}}}`, nil)
	got := opencodeSessionMCP("opencode", "/proj", "", "/opt/agnt", probe)
	if len(got.injected()) != 0 || got.Notice != "" {
		t.Fatalf("opencode takes no args: %+v", got)
	}
	agnt := cfg(got.Env)["mcp"].(map[string]any)["agnt"].(map[string]any)
	if cmd, _ := json.Marshal(agnt["command"]); string(cmd) != `["/opt/agnt","mcp"]` || agnt["type"] != "local" {
		t.Fatalf("agnt server = %v", agnt)
	}
	if (*calls)[0] != "/proj|opencode debug config" {
		t.Fatalf("probe call = %q", (*calls)[0])
	}

	// The user's own inline config is kept, with agnt's server merged in.
	got = opencodeSessionMCP("opencode", "/proj", `{"model":"x/y","mcp":{"other":{"type":"remote"}}}`, "/opt/agnt", probe)
	m := cfg(got.Env)
	servers := m["mcp"].(map[string]any)
	if m["model"] != "x/y" || servers["other"] == nil || servers["agnt"] == nil {
		t.Fatalf("merged config = %v", m)
	}

	// Inline config that is not a JSON object is left alone, and said so.
	got = opencodeSessionMCP("opencode", "/proj", `// jsonc`, "/opt/agnt", probe)
	if len(got.Env) != 0 || !strings.Contains(got.Notice, "OPENCODE_CONFIG_CONTENT") {
		t.Fatalf("non-object content: %+v", got)
	}

	// Already registered, under any name: nothing added.
	probe, _ = fakeList(`{"mcp":{"devtools":{"type":"local","command":["agnt","mcp"]}}}`, nil)
	if got := opencodeSessionMCP("opencode", "/proj", "", "/opt/agnt", probe); len(got.Env) != 0 || got.Notice != "" {
		t.Fatalf("registered: %+v", got)
	}

	// A check that cannot finish adds nothing and tells the user how.
	probe, _ = fakeList("", errors.New("context deadline exceeded"))
	if got := opencodeSessionMCP("opencode", "/proj", "", "/opt/agnt", probe); len(got.Env) != 0 || !strings.Contains(got.Notice, "opencode.json") {
		t.Fatalf("failed check: %+v", got)
	}
}

func TestIsAgntServer(t *testing.T) {
	cases := []struct {
		name string
		cmd  []string
		want bool
	}{
		{"agnt", nil, true},
		{"x", []string{"agnt", "mcp"}, true},
		{"x", []string{`C:\tools\AGNT.EXE`, "mcp"}, true},
		{"x", []string{"/usr/bin/agnt-daemon", "mcp"}, true},
		{"x", []string{"devtool-mcp", "mcp"}, true},
		{"x", []string{"npx", "-y", "@standardbeagle/agnt", "mcp"}, true},
		{"x", []string{"agnt", "serve"}, false},
		{"x", []string{"magnt", "mcp"}, false},
		{"x", []string{"slop-mcp", "serve"}, false},
	}
	for _, c := range cases {
		if got := isAgntServer(c.name, c.cmd); got != c.want {
			t.Errorf("isAgntServer(%q, %q) = %v, want %v", c.name, c.cmd, got, c.want)
		}
	}
}

// A disabled adapter means "leave this tool alone": no session server, and no
// probe runs. A tool agnt has no per-session mechanism for gets nothing.
func TestSessionMCPFor_DisabledAndUnsupportedAdaptersAddNothing(t *testing.T) {
	probeRan := false
	saved := mcpListProbe
	mcpListProbe = func(context.Context, string, string, ...string) ([]byte, error) {
		probeRan = true
		return []byte("[]"), nil
	}
	t.Cleanup(func() { mcpListProbe = saved })

	r := agentadapter.DefaultRegistry()
	r.SetOverrides(map[string]agentadapter.Override{"codex": {Disabled: true}})
	if got := sessionMCPFor(r.Lookup("codex"), "codex", "/proj", nil, nil, "/opt/agnt"); len(got.injected()) != 0 || probeRan {
		t.Fatalf("disabled codex: %+v probeRan=%v", got, probeRan)
	}
	if got := sessionMCPFor(r.Lookup("aider"), "aider", "/proj", nil, nil, "/opt/agnt"); len(got.injected())+len(got.Env) != 0 || probeRan {
		t.Fatalf("aider: %+v probeRan=%v", got, probeRan)
	}
	if got := sessionMCPFor(agentadapter.DefaultRegistry().Lookup("codex"), "codex", "/proj", nil, nil, "/opt/agnt"); len(got.Prepend) != 4 || !probeRan {
		t.Fatalf("enabled codex: %+v probeRan=%v", got, probeRan)
	}
}
