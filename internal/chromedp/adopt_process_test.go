//go:build !windows

package chromedp

import (
	"context"
	"os/exec"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// startAdopted runs a stand-in for Chrome that exits with 5 when its input
// closes, ends its context as chromedp does, and closes the input once the
// context's end has been acted on. Starts a real process: no t.Parallel().
func startAdopted(t *testing.T, s *AutomationSession) {
	t.Helper()
	s.parentCtx = context.Background()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-c", "read _; exit 5")
	s.adoptProcess(cmd)
	cancelled := make(chan struct{})
	onCancel := cmd.Cancel
	cmd.Cancel = func() error {
		defer close(cancelled)
		return onCancel()
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	cancel()
	wait.For(t, "the context's end to be acted on", cancelled)
	stdin.Close()
	_ = cmd.Wait()
}

// TestAdoptProcess_LostConnectionKeepsChromesOwnStatus: chromedp kills Chrome
// when its connection drops, which made every ending read "signal: killed".
func TestAdoptProcess_LostConnectionKeepsChromesOwnStatus(t *testing.T) {
	s := NewSession(SessionConfig{ID: "a"})
	startAdopted(t, s)
	if rec := s.exitRecord(); rec.ExitCode != 5 || !rec.Crashed {
		t.Errorf("exit record = %+v, want Chrome's own exit status 5", rec)
	}
}

func TestAdoptProcess_RequestedStopKillsAtOnce(t *testing.T) {
	s := NewSession(SessionConfig{ID: "a"})
	s.ending.Store(true)
	startAdopted(t, s)
	if status := s.proc.Load().ProcessState.String(); status != "signal: killed" {
		t.Errorf("process ended with %q, want it killed", status)
	}
}
