package main

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/project"
)

// launchableAgents lists the coding agents a bare `agnt` can start, in the
// order they are offered. The command is the executable looked up on PATH and
// passed to `agnt run`; every entry has a registered adapter. Gemini CLI is
// not offered (no longer maintained); `agnt run gemini` still works.
var launchableAgents = []struct{ Command, Label string }{
	{"claude", "Claude Code"},
	{"codex", "Codex"},
	{"opencode", "OpenCode"},
	{"cursor-agent", "Cursor Agent"},
	{"copilot", "GitHub Copilot CLI"},
	{"aider", "Aider"},
	{"auggie", "Auggie"},
	{"qwen", "Qwen Code"},
	{"crush", "Crush"},
	{"kimi", "Kimi CLI"},
}

// detectInstalledAgents returns the launchable agents lookPath can resolve, in
// offer order. lookPath is exec.LookPath in production.
func detectInstalledAgents(lookPath func(string) (string, error)) []string {
	var found []string
	for _, a := range launchableAgents {
		if _, err := lookPath(a.Command); err == nil {
			found = append(found, a.Command)
		}
	}
	return found
}

func agentLabel(command string) string {
	for _, a := range launchableAgents {
		if a.Command == command {
			return a.Label
		}
	}
	return command
}

// chooseAgent picks the agent to launch: the first installed one, in offer
// order, without asking. The line it prints names the others, because choosing
// silently would hide that `agnt run <command>` starts them.
func chooseAgent(installed []string, out io.Writer) (string, error) {
	if len(installed) == 0 {
		return "", fmt.Errorf("no supported coding agent found on PATH (looked for %s); install one, or run `agnt run <command>`", agentNames())
	}
	fmt.Fprintf(out, "Starting %s with agnt\n", agentLabel(installed[0]))
	if others := installed[1:]; len(others) > 0 {
		fmt.Fprintf(out, "Also installed: %s. Start one with `agnt run <command>`.\n", strings.Join(others, ", "))
	}
	return installed[0], nil
}

func agentNames() string {
	names := make([]string, len(launchableAgents))
	for i, a := range launchableAgents {
		names[i] = a.Command
	}
	return strings.Join(names, ", ")
}

// launchInteractive is what a bare `agnt` does in a terminal: find the
// installed coding agents, take the first, and hand off to `agnt run`.
func launchInteractive(cmd *cobra.Command) {
	agent, err := chooseAgent(detectInstalledAgents(exec.LookPath), os.Stdout)
	if err != nil {
		fmt.Fprintf(os.Stderr, "agnt: %v\n\n", err)
		cmd.Help()
		os.Exit(1)
	}
	runCommand(runCmd, []string{agent})
}

// emptyProjectNotice is the status-bar line shown when the agent starts in a
// directory agnt recognizes as no project (a fresh checkout, nothing scaffolded
// yet). Empty for any detected project, and for a directory with an .agnt.kdl:
// that project is configured even when its type is unknown or the file is not
// approved yet, and calling it empty would contradict the approval notice.
func emptyProjectNotice(projectPath string) string {
	if _, err := os.Stat(filepath.Join(projectPath, config.AgntConfigFileName)); err == nil {
		return ""
	}
	detected, err := project.Detect(projectPath)
	if err != nil || detected.Type != project.ProjectUnknown {
		return ""
	}
	return "empty project: tell the agent what to build and it will set up the dev server and proxy"
}
