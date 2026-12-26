//go:build unix

package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"

	acp "github.com/coder/acp-go-sdk"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

func TestAcpTerminalWriteTruncation(t *testing.T) {
	// limit chosen so the front gets dropped; payload is multibyte so the
	// rune-boundary trim is exercised.
	tm := &acpTerminal{limit: 10}
	// "héllo" is 6 bytes (é = 2 bytes); write enough to overflow.
	for i := 0; i < 5; i++ {
		if _, err := tm.Write([]byte("héllo")); err != nil {
			t.Fatalf("write: %v", err)
		}
	}
	out, truncated, exit := tm.snapshot()
	if !truncated {
		t.Fatalf("expected truncated=true after overflow")
	}
	if exit != nil {
		t.Fatalf("expected nil exit status while running")
	}
	if len(out) > tm.limit {
		t.Fatalf("retained %d bytes exceeds limit %d", len(out), tm.limit)
	}
	if !utf8.ValidString(out) {
		t.Fatalf("retained output is not valid UTF-8 (rune boundary not honored): %q", out)
	}
}

func TestAcpTerminalWriteUnderLimit(t *testing.T) {
	tm := &acpTerminal{limit: 1024}
	_, _ = tm.Write([]byte("hello "))
	_, _ = tm.Write([]byte("world"))
	out, truncated, _ := tm.snapshot()
	if truncated {
		t.Fatalf("did not expect truncation under limit")
	}
	if out != "hello world" {
		t.Fatalf("got %q want %q", out, "hello world")
	}
}

func TestAcpTerminalSnapshotExit(t *testing.T) {
	tm := &acpTerminal{limit: 1024}
	_, _ = tm.Write([]byte("done\n"))
	code := 3
	tm.exited = true
	tm.exitCode = &code

	out, _, exit := tm.snapshot()
	if out != "done\n" {
		t.Fatalf("output: got %q", out)
	}
	if exit == nil {
		t.Fatalf("expected exit status once exited")
	}
	if exit.ExitCode == nil || *exit.ExitCode != 3 {
		t.Fatalf("exit code: got %v want 3", exit.ExitCode)
	}
	if exit.Signal != nil {
		t.Fatalf("expected nil signal for normal exit")
	}
}

func TestTerminalExitInfoNil(t *testing.T) {
	code, sig := terminalExitInfo(nil)
	if code != nil || sig != nil {
		t.Fatalf("nil ProcessState should yield (nil,nil); got (%v,%v)", code, sig)
	}
}

// TestGetTerminalUnknown verifies an unknown id is a loud error, not a panic.
func TestGetTerminalUnknown(t *testing.T) {
	c := newACPClient(true)
	if _, err := c.getTerminal("term-404"); err == nil {
		t.Fatalf("expected error for unknown terminal id")
	} else if !strings.Contains(err.Error(), "unknown terminal") {
		t.Fatalf("unexpected error: %v", err)
	}
}

// Sanity: the client satisfies the ACP Client interface (compile-time guard
// also exists in acp_client.go).
var _ acp.Client = (*acpClient)(nil)

// savingCommand saves on SIGTERM, a moment after it was asked.
const savingCommand = `trap 'sleep 0.3; echo done > "$0"; exit 0' TERM; echo ready; while :; do sleep 0.05; done`

func startSavingTerminal(t *testing.T, c *acpClient) (id, saved string) {
	t.Helper()
	saved = filepath.Join(t.TempDir(), "saved")
	dir := t.TempDir()
	resp, err := c.CreateTerminal(context.Background(), acp.CreateTerminalRequest{
		Command: "sh", Args: []string{"-c", savingCommand, saved}, Cwd: &dir,
	})
	if err != nil {
		t.Fatal(err)
	}
	wait.Until(t, "the command to be ready", func() bool {
		out, err := c.TerminalOutput(context.Background(), acp.TerminalOutputRequest{TerminalId: resp.TerminalId})
		return err == nil && strings.Contains(out.Output, "ready")
	})
	return resp.TerminalId, saved
}

func TestAcpTerminalKillLetsTheCommandSave(t *testing.T) {
	c := newACPClient(true)
	t.Cleanup(c.releaseAllTerminals)
	id, saved := startSavingTerminal(t, c)
	if _, err := c.KillTerminal(context.Background(), acp.KillTerminalRequest{TerminalId: id}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.WaitForTerminalExit(context.Background(), acp.WaitForTerminalExitRequest{TerminalId: id}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(saved); err != nil {
		t.Fatalf("the command was killed before it could save: %v", err)
	}
}

// The session's end waits for commands of terminals the agent released before.
func TestAcpSessionEndWaitsForReleasedTerminals(t *testing.T) {
	c := newACPClient(true)
	releasedID, released := startSavingTerminal(t, c)
	_, live := startSavingTerminal(t, c)
	if _, err := c.ReleaseTerminal(context.Background(), acp.ReleaseTerminalRequest{TerminalId: releasedID}); err != nil {
		t.Fatal(err)
	}
	c.releaseAllTerminals()
	for _, saved := range []string{released, live} {
		if _, err := os.Stat(saved); err != nil {
			t.Fatalf("a command was still running or was killed: %v", err)
		}
	}
}

// An agent works on while its commands stop. It must not start another then:
// nobody would stop that one.
func TestAcpNoNewTerminalOnceTheSessionEnds(t *testing.T) {
	c := newACPClient(true)
	c.releaseAllTerminals()
	if _, err := c.CreateTerminal(context.Background(), acp.CreateTerminalRequest{Command: "sh"}); err == nil {
		t.Fatal("a command was started after the session's end")
	}
}
