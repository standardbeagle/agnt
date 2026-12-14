package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func fakeLookPath(installed ...string) func(string) (string, error) {
	set := map[string]bool{}
	for _, c := range installed {
		set[c] = true
	}
	return func(c string) (string, error) {
		if set[c] {
			return "/bin/" + c, nil
		}
		return "", errors.New("not found")
	}
}

func TestDetectInstalledAgents(t *testing.T) {
	got := detectInstalledAgents(fakeLookPath("aider", "claude", "unrelated"))
	if want := []string{"claude", "aider"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v (offer order, known agents only)", got, want)
	}
	if got := detectInstalledAgents(fakeLookPath()); len(got) != 0 {
		t.Fatalf("got %v, want none", got)
	}
}

func TestChooseAgent(t *testing.T) {
	tests := []struct {
		name      string
		installed []string
		want      string
		wantErr   bool
		wantOut   string
	}{
		{"none installed", nil, "", true, ""},
		{"single", []string{"codex"}, "codex", false, "Starting Codex with agnt\n"},
		{"several start the first without asking", []string{"claude", "codex", "aider"}, "claude", false,
			"Starting Claude Code with agnt\nAlso installed: codex, aider. Start one with `agnt run <command>`.\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var out bytes.Buffer
			got, err := chooseAgent(tt.installed, &out)
			if (err != nil) != tt.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tt.wantErr)
			}
			if got != tt.want {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
			if out.String() != tt.wantOut {
				t.Fatalf("output %q, want %q", out.String(), tt.wantOut)
			}
		})
	}
}

func TestEmptyProjectNotice(t *testing.T) {
	empty := t.TempDir()
	if emptyProjectNotice(empty) == "" {
		t.Fatal("empty directory should produce a notice")
	}
	web := t.TempDir()
	if err := os.WriteFile(filepath.Join(web, "package.json"), []byte(`{"name":"app","scripts":{"dev":"vite"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := emptyProjectNotice(web); got != "" {
		t.Fatalf("node project got notice %q, want none", got)
	}
	// A directory agnt cannot type but that has an .agnt.kdl is configured,
	// approved or not: no "empty project" line beside the approval notice.
	configured := t.TempDir()
	if err := os.WriteFile(filepath.Join(configured, "server.mjs"), []byte("// app\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if emptyProjectNotice(configured) == "" {
		t.Fatal("premise broken: an untyped directory without .agnt.kdl should get the notice")
	}
	if err := os.WriteFile(filepath.Join(configured, ".agnt.kdl"), []byte("scripts {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := emptyProjectNotice(configured); got != "" {
		t.Fatalf("directory with .agnt.kdl got notice %q, want none", got)
	}
}

// Gemini CLI is no longer maintained: a bare `agnt` does not offer it, even
// when it is installed. `agnt run gemini` keeps its adapter.
func TestLaunchableAgents_DoNotOfferGemini(t *testing.T) {
	for _, a := range launchableAgents {
		if a.Command == "gemini" {
			t.Fatalf("the launcher offers %q (%s)", a.Command, a.Label)
		}
	}
	look := func(cmd string) (string, error) {
		if cmd == "gemini" || cmd == "codex" {
			return "/usr/bin/" + cmd, nil
		}
		return "", errors.New("not found")
	}
	got := detectInstalledAgents(look)
	if len(got) != 1 || got[0] != "codex" {
		t.Fatalf("installed gemini and codex: offered %v, want [codex]", got)
	}
}
