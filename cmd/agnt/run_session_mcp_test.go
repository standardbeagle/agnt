package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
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
