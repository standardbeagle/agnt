package browser

import (
	"context"
	"errors"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// startExiting starts, under m, a fake browser that ends on its own at once
// with exitCode after writing stderrLine. Tests here start real processes, so
// none use t.Parallel().
func startExiting(t *testing.T, m *Manager, id string, exitCode int, stderrLine string) *Browser {
	t.Helper()
	t.Setenv(fakeBrowserExit, strconv.Itoa(exitCode))
	t.Setenv(fakeBrowserStderr, stderrLine)
	return startFake(t, m, id)
}

// startFake starts a fake browser under m; it runs until it is stopped unless
// fakeBrowserExit is set.
func startFake(t *testing.T, m *Manager, id string) *Browser {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(fakeBrowserEnv, "1")
	b, err := m.Start(context.Background(), id, Config{BinaryPath: exe, Path: "/work/proj", Owner: "session-1"})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	return b
}

func onExit(m *Manager) <-chan *Browser {
	reported := make(chan *Browser, 64)
	m.OnUnexpectedExit(func(b *Browser) { reported <- b })
	return reported
}

func waitInactive(t *testing.T, m *Manager) {
	t.Helper()
	wait.Until(t, "the manager to retire every ended browser", func() bool { return m.ActiveCount() == 0 }, wait.Within(lifecycleCeiling))
}

// TestManager_CrashIsRecordedAndReported: a crashed browser's entry used to be
// deleted the moment it exited, so STATUS said "not found" and nothing reached
// the agent. The crash is reported once, with its exit code and stderr tail,
// and stays on record for STATUS and LIST until it is dismissed.
func TestManager_CrashIsRecordedAndReported(t *testing.T) {
	m := NewManager()
	reported := onExit(m)
	b := startExiting(t, m, "crashy", 3, "Received signal 11 SEGV_MAPERR")

	if got := wait.For(t, "the crash report", reported, wait.Within(lifecycleCeiling)); got != b {
		t.Fatalf("reported browser %p, want the one that crashed %p", got, b)
	}
	rec := b.Exit()
	if rec == nil {
		t.Fatal("crashed browser has no exit record")
	}
	if !rec.Crashed || rec.ExitCode != 3 || rec.Status != "exit status 3" {
		t.Errorf("exit record = %+v, want a crash with exit status 3", rec)
	}
	if !strings.Contains(rec.StderrTail, "SEGV_MAPERR") {
		t.Errorf("stderr tail %q does not carry what the browser wrote", rec.StderrTail)
	}

	got, err := m.Get("crashy")
	if err != nil {
		t.Fatalf("STATUS after a crash: %v", err)
	}
	info := got.Info()
	if info.State != "crashed" || !strings.Contains(info.Error, "crashed: exit status 3") {
		t.Errorf("Info = state %q error %q, want crashed: exit status 3", info.State, info.Error)
	}
	if got.State() != StateFailed {
		t.Errorf("State() = %s, want failed", got.State())
	}
	if list := m.ListByPath("/work/proj"); len(list) != 1 || list[0].State != "crashed" {
		t.Errorf("LIST = %+v, want the crashed browser", list)
	}
	if m.ActiveCount() != 0 {
		t.Errorf("ActiveCount = %d, want 0: a crashed browser is not running", m.ActiveCount())
	}

	if err := m.Stop(context.Background(), "crashy"); err != nil {
		t.Fatalf("Stop of a crashed browser = %v, want nil", err)
	}
	if _, err := m.Get("crashy"); !errors.Is(err, ErrBrowserNotFound) {
		t.Errorf("Get after dismissing = %v, want not found", err)
	}
}

// TestManager_UnrequestedCleanExitIsNotACrash: a browser that quits with code
// 0 without being asked (the user closed its window) is reported as an
// unexpected exit.
func TestManager_UnrequestedCleanExitIsNotACrash(t *testing.T) {
	m := NewManager()
	reported := onExit(m)
	b := startExiting(t, m, "quitter", 0, "")
	wait.For(t, "the exit report", reported, wait.Within(lifecycleCeiling))

	rec := b.Exit()
	if rec == nil || rec.Crashed || rec.ExitCode != 0 {
		t.Fatalf("exit record = %+v, want an uncrashed exit with code 0", rec)
	}
	if info := b.Info(); info.State != "exited" || !strings.Contains(info.Error, "exited unexpectedly") {
		t.Errorf("Info = state %q error %q", info.State, info.Error)
	}
}

// TestManager_RestartUnderSameIDRetiresRecord: a new browser under the id of a
// crashed one replaces its record, and its own requested stop leaves none.
func TestManager_RestartUnderSameIDRetiresRecord(t *testing.T) {
	m := NewManager()
	reported := onExit(m)
	startExiting(t, m, "again", 3, "")
	wait.For(t, "the crash report", reported, wait.Within(lifecycleCeiling))

	t.Setenv(fakeBrowserExit, "")
	fresh := startFake(t, m, "again")
	if got, _ := m.Get("again"); got != fresh {
		t.Error("Get returned the crashed record, not the running browser")
	}
	if err := stop(t, fresh); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	waitInactive(t, m)
	if fresh.Exit() != nil || fresh.State() != StateStopped {
		t.Errorf("a requested stop left state %s and exit record %+v", fresh.State(), fresh.Exit())
	}
	if _, err := m.Get("again"); !errors.Is(err, ErrBrowserNotFound) {
		t.Errorf("after a requested stop Get = %v, want not found", err)
	}
}

// TestManager_EndOfStartContextIsNotACrash: the daemon's shutdown ends the
// context a browser was started with. That is a requested stop.
func TestManager_EndOfStartContextIsNotACrash(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	b := fakeBrowser(t, Config{})
	if err := b.Start(ctx); err != nil {
		t.Fatal(err)
	}
	cancel()
	waitDone(t, b)
	if b.Exit() != nil || b.State() != StateStopped {
		t.Errorf("state %s, exit record %+v; want stopped with none", b.State(), b.Exit())
	}
}

// TestManager_StopRacingACrash: whichever of the two claims the browser first
// decides, and the report always agrees with the record.
func TestManager_StopRacingACrash(t *testing.T) {
	m := NewManager()
	reported := onExit(m)
	for i := range 20 {
		id := "race-" + strconv.Itoa(i)
		b := startExiting(t, m, id, 3, "")
		if err := stop(t, b); err != nil {
			t.Fatalf("Stop: %v", err)
		}
		waitDone(t, b)
		waitInactive(t, m)
		if b.Exit() == nil {
			if b.State() != StateStopped {
				t.Fatalf("stopped browser is %s", b.State())
			}
			continue
		}
		if b.State() != StateFailed {
			t.Fatalf("crashed browser is %s", b.State())
		}
		if got := wait.For(t, "the crash report", reported, wait.Within(lifecycleCeiling)); got != b {
			t.Fatalf("reported %s, want %s", got.ID(), id)
		}
	}
	if len(reported) != 0 {
		t.Errorf("%d reports without an exit record", len(reported))
	}
}
