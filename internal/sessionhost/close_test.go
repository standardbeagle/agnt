//go:build unix

package sessionhost

import (
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// TestClose_UnblocksReadInProgress pins the hang behind the
// TestClose_MarksExitedAndClosesDone flake: Close called while readLoop is
// already parked in read(2) on the PTY master. The round trip through cat
// proves readLoop has delivered a chunk and gone back into Read before Close.
//
// closeKillGrace is pushed out of reach so the kill fallback cannot mask a
// master that Close failed to close.
func TestClose_UnblocksReadInProgress(t *testing.T) {
	setCloseKillGrace(t, time.Hour)
	s := mustCreate(t, CreateConfig{Command: "sh", Args: []string{"-c", "cat"}})
	ch, id, _ := s.Attach(64)
	defer s.Detach(id)

	if err := s.WriteStdin([]byte("ping-close\n")); err != nil {
		t.Fatalf("WriteStdin: %v", err)
	}
	waitForStdoutContains(t, ch, "ping-close", 30*time.Second)
	time.Sleep(50 * time.Millisecond) // let readLoop re-enter Read

	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	// Deadlock ceiling only.
	select {
	case <-s.Done():
	case <-time.After(30 * time.Second):
		t.Fatalf("Done() never closed after Close with a read in progress")
	}
}

func setCloseKillGrace(t *testing.T, d time.Duration) {
	t.Helper()
	prev := closeKillGrace
	closeKillGrace = d
	t.Cleanup(func() { closeKillGrace = prev })
}

// TestCreate_MasterIsPollable pins the mechanism: only a non-blocking,
// poller-registered master lets Close interrupt a parked Read. (A deadline
// probe is no test: a file os.File.Fd switched to blocking still accepts
// deadlines, which then never interrupt read(2).)
func TestCreate_MasterIsPollable(t *testing.T) {
	s := mustCreate(t, CreateConfig{})
	raw, err := s.ptmx.SyscallConn()
	if err != nil {
		t.Fatalf("SyscallConn: %v", err)
	}
	var flags int
	var flErr error
	if err := raw.Control(func(fd uintptr) { flags, flErr = unix.FcntlInt(fd, unix.F_GETFL, 0) }); err != nil {
		t.Fatalf("Control: %v", err)
	}
	if flErr != nil {
		t.Fatalf("F_GETFL: %v", flErr)
	}
	if flags&unix.O_NONBLOCK == 0 {
		t.Fatalf("PTY master is a blocking fd; Close cannot interrupt readLoop")
	}
}

// TestClose_KillsChildIgnoringHangup: a child that ignores SIGHUP and never
// reads its terminal survives the hangup, so only the post-Close kill can
// make Done() close.
func TestClose_KillsChildIgnoringHangup(t *testing.T) {
	setCloseKillGrace(t, 100*time.Millisecond)
	s := mustCreate(t, CreateConfig{Command: "sh", Args: []string{"-c", "trap '' HUP; echo armed; exec sleep 600"}})
	waitForScrollbackContains(t, s, "armed", 30*time.Second)

	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	// Deadlock ceiling only.
	select {
	case <-s.Done():
	case <-time.After(30 * time.Second):
		t.Fatalf("Done() never closed after Close of a child ignoring SIGHUP")
	}
	if s.Status() != StatusExited {
		t.Fatalf("expected StatusExited, got %s", s.Status())
	}
}
