package chromedp

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// launchArgs starts a session against a stand-in browser that records its
// command line and exits, and returns that command line. It is what Chrome
// itself would have been given.
func launchArgs(t *testing.T, cfg SessionConfig) []string {
	t.Helper()
	if runtime.GOOS != "linux" {
		t.Skip("stand-in browser is found through PATH on Linux only")
	}
	dir := t.TempDir()
	argsFile := filepath.Join(dir, "args")
	// headless_shell is the first name chromedp looks for, and PATH holds
	// only this directory, so no real browser can be picked instead.
	script := "#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done > " + argsFile + "\nexit 1\n"
	if err := os.WriteFile(filepath.Join(dir, "headless_shell"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	cfg.ID = "nosandbox-test"
	cfg.Timeout = 5 * time.Second
	s := NewSession(cfg)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := s.Start(ctx); err == nil {
		t.Fatal("the stand-in browser exits at once; Start must fail")
	}
	data, err := os.ReadFile(argsFile)
	if err != nil {
		t.Fatalf("the stand-in browser was never launched: %v", err)
	}
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func hasArg(args []string, want string) bool {
	for _, a := range args {
		if a == want {
			return true
		}
	}
	return false
}

func TestNoSandboxIsOffByDefault(t *testing.T) {
	args := launchArgs(t, SessionConfig{Headless: true})
	if !hasArg(args, "--headless") {
		t.Fatalf("stand-in did not receive the session's flags: %v", args)
	}
	if hasArg(args, "--no-sandbox") {
		t.Fatalf("--no-sandbox reached Chrome without an opt-in: %v", args)
	}
}

func TestNoSandboxReachesChromeWhenSet(t *testing.T) {
	args := launchArgs(t, SessionConfig{Headless: true, NoSandbox: true})
	if !hasArg(args, "--no-sandbox") {
		t.Fatalf("--no-sandbox missing from Chrome's command line: %v", args)
	}
}
