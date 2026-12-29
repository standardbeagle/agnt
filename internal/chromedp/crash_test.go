package chromedp

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

func onExit(m *SessionManager) <-chan *AutomationSession {
	reported := make(chan *AutomationSession, 4)
	m.OnUnexpectedExit(func(s *AutomationSession) { reported <- s })
	return reported
}

func startFake(t *testing.T, m *SessionManager, ctx context.Context, id string) *AutomationSession {
	t.Helper()
	s, err := m.Start(ctx, id, SessionConfig{ID: id, Headless: true, Path: "/work/proj", Owner: "session-1"})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	return s
}

// TestManager_LostChromeIsRecordedAndReported: a session whose Chrome went
// away used to disappear from the manager. It is reported once, frees its
// slot, and stays on record until dismissed.
func TestManager_LostChromeIsRecordedAndReported(t *testing.T) {
	m := NewSessionManagerWithMax(1)
	UseFakeLauncherForTest(t, m)
	reported := onExit(m)
	s := startFake(t, m, context.Background(), "auto")

	CrashForTest(t, s)
	if got := wait.For(t, "the crash report", reported); got != s {
		t.Fatalf("reported %p, want %p", got, s)
	}
	if s.State() != StateFailed || s.Exit() == nil || !s.Exit().Crashed {
		t.Errorf("state %s, exit %+v; want failed with a crash record", s.State(), s.Exit())
	}
	if got, err := m.Get("auto"); err != nil || got.Info().State != "crashed" {
		t.Errorf("STATUS after a crash = %v, %v", got, err)
	}
	if list := m.ListByPath("/work/proj"); len(list) != 1 || list[0].State != "crashed" {
		t.Errorf("LIST = %+v, want the crashed session", list)
	}
	if err := s.Run(); err == nil || !strings.Contains(err.Error(), "state: crashed") {
		t.Errorf("Run on a crashed session = %v, want its crash named", err)
	}

	// The slot is free: with a ceiling of 1 a second session starts.
	other := startFake(t, m, context.Background(), "other")
	if err := m.Stop(context.Background(), "auto"); err != nil {
		t.Fatalf("Stop of a crashed session = %v", err)
	}
	if _, err := m.Get("auto"); !errors.Is(err, ErrSessionNotFound) {
		t.Errorf("Get after dismissing = %v, want not found", err)
	}

	// A requested stop leaves no record.
	if err := m.Stop(context.Background(), "other"); err != nil {
		t.Fatal(err)
	}
	if other.Exit() != nil || other.State() != StateStopped {
		t.Errorf("a requested stop left state %s and exit %+v", other.State(), other.Exit())
	}
}

// TestManager_EndOfStartContextIsNotACrash: the daemon's shutdown ends the
// context a session was started with. That is a requested stop.
func TestManager_EndOfStartContextIsNotACrash(t *testing.T) {
	m := NewSessionManager()
	UseFakeLauncherForTest(t, m)
	ctx, cancel := context.WithCancel(context.Background())
	s := startFake(t, m, ctx, "auto")
	cancel()
	wait.For(t, "the session to end", s.Done())
	if s.Exit() != nil || s.State() != StateStopped {
		t.Errorf("state %s, exit %+v; want stopped with no record", s.State(), s.Exit())
	}
}
