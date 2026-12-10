package daemon

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/go-cli-server/process"
)

// statusDLLInitFailed and statusDLLNotFound are the exit codes go-cli-server
// reports for a process Windows killed in loader initialisation: the 32-bit
// NTSTATUS stored in an int32.
const (
	statusDLLInitFailed = -1073741502 // 0xC0000142
	statusDLLNotFound   = -1073741515 // 0xC0000135
)

func exitedDuringStartup(code int) *StartupError {
	return &StartupError{
		ProcessID: "test-proc",
		ErrorType: "startup_failed",
		Message:   startupExitMessage(code),
		ExitCode:  code,
	}
}

// scriptedLauncher returns one scripted outcome per call and records when each
// call happened.
type scriptedLauncher struct {
	outcomes []launchOutcome
	calls    []time.Time
}

type launchOutcome struct {
	proc *process.ManagedProcess
	err  *StartupError
}

func (l *scriptedLauncher) launch() (*process.ManagedProcess, *StartupError) {
	l.calls = append(l.calls, time.Now())
	o := l.outcomes[len(l.calls)-1]
	return o.proc, o.err
}

func newProc(id string) *process.ManagedProcess {
	return process.NewManagedProcess(process.ProcessConfig{ID: id, Command: "unused"})
}

func TestStartupExitMessage_NamesWindowsLoaderStatus(t *testing.T) {
	got := startupExitMessage(statusDLLInitFailed)
	want := "process exited during startup: Windows could not initialise the process (STATUS_DLL_INIT_FAILED, 0xC0000142); this is usually desktop-heap or resource exhaustion (exit code -1073741502)"
	if got != want {
		t.Errorf("startupExitMessage(0xC0000142)\n got: %q\nwant: %q", got, want)
	}
	if got := startupExitMessage(statusDLLNotFound); !strings.Contains(got, "STATUS_DLL_NOT_FOUND, 0xC0000135") {
		t.Errorf("startupExitMessage(0xC0000135) = %q, want it to name STATUS_DLL_NOT_FOUND", got)
	}
	if got, want := startupExitMessage(1), "process exited with code 1 during startup"; got != want {
		t.Errorf("startupExitMessage(1) = %q, want %q (ordinary codes unchanged)", got, want)
	}
	if got := startupExitMessage(int(int32(-1073741819))); !strings.Contains(got, "0xC0000005 STATUS_ACCESS_VIOLATION") {
		t.Errorf("startupExitMessage(0xC0000005) = %q, want the decoded status", got)
	}
}

func TestLaunchRetryingLoaderInit_RelaunchesOnceAfterDLLInitFailed(t *testing.T) {
	first, second := newProc("first"), newProc("second")
	l := &scriptedLauncher{outcomes: []launchOutcome{
		{first, exitedDuringStartup(statusDLLInitFailed)},
		{second, nil},
	}}
	var discarded []*process.ManagedProcess
	const backoff = 20 * time.Millisecond

	proc, err := launchRetryingLoaderInit(context.Background(), backoff, l.launch,
		func(failed *process.ManagedProcess, _ *StartupError) { discarded = append(discarded, failed) })

	if err != nil {
		t.Fatalf("want the relaunch to succeed, got %v", err)
	}
	if proc != second {
		t.Fatalf("want the relaunched process, got %v", proc.ID)
	}
	if len(l.calls) != 2 {
		t.Fatalf("launch called %d times, want 2", len(l.calls))
	}
	if len(discarded) != 1 || discarded[0] != first {
		t.Fatalf("want the dead first lifetime discarded exactly once, got %v", discarded)
	}
	if gap := l.calls[1].Sub(l.calls[0]); gap < backoff {
		t.Errorf("relaunch came %v after the first launch, want at least the %v backoff", gap, backoff)
	}
}

func TestLaunchRetryingLoaderInit_SecondDLLInitFailureIsReported(t *testing.T) {
	second := newProc("second")
	l := &scriptedLauncher{outcomes: []launchOutcome{
		{newProc("first"), exitedDuringStartup(statusDLLInitFailed)},
		{second, exitedDuringStartup(statusDLLInitFailed)},
	}}

	proc, err := launchRetryingLoaderInit(context.Background(), 0, l.launch,
		func(*process.ManagedProcess, *StartupError) {})

	if len(l.calls) != 2 {
		t.Fatalf("launch called %d times, want exactly 2 (retry once, not more)", len(l.calls))
	}
	if err == nil {
		t.Fatal("want a startup error after two loader failures")
	}
	if proc != second {
		t.Errorf("want the second lifetime returned for exit handling, got %v", proc)
	}
	if !err.Retried {
		t.Error("want Retried set on the second failure")
	}
	for _, part := range []string{"STATUS_DLL_INIT_FAILED", "0xC0000142", "desktop-heap or resource exhaustion", "launched a second time"} {
		if !strings.Contains(err.Message, part) {
			t.Errorf("message %q lacks %q", err.Message, part)
		}
	}
}

func TestLaunchRetryingLoaderInit_OtherFailuresAreNotRetried(t *testing.T) {
	cases := map[string]*StartupError{
		"dll not found":   exitedDuringStartup(statusDLLNotFound),
		"exit 1":          exitedDuringStartup(1),
		"access violated": exitedDuringStartup(int(int32(-1073741819))),
		"eaddrinuse":      {ErrorType: "EADDRINUSE", Port: 3000, Message: "port 3000 already in use"},
		// The code alone is not enough: only a process that died in the
		// startup window is a loader failure.
		"start failed": {ErrorType: "start_failed", ExitCode: statusDLLInitFailed, Message: "failed to start process"},
	}
	for name, failure := range cases {
		t.Run(name, func(t *testing.T) {
			first := newProc("first")
			l := &scriptedLauncher{outcomes: []launchOutcome{{first, failure}, {newProc("second"), nil}}}
			discards := 0

			proc, err := launchRetryingLoaderInit(context.Background(), 0, l.launch,
				func(*process.ManagedProcess, *StartupError) { discards++ })

			if len(l.calls) != 1 || discards != 0 {
				t.Fatalf("launch called %d times, discard %d times; want 1 and 0", len(l.calls), discards)
			}
			if proc != first || err != failure || err.Retried {
				t.Fatalf("want the first attempt returned untouched, got proc=%v err=%+v", proc, err)
			}
		})
	}
}

func TestLaunchRetryingLoaderInit_SuccessIsNotRetried(t *testing.T) {
	first := newProc("first")
	l := &scriptedLauncher{outcomes: []launchOutcome{{first, nil}}}
	proc, err := launchRetryingLoaderInit(context.Background(), 0, l.launch,
		func(*process.ManagedProcess, *StartupError) { t.Fatal("discard called on success") })
	if err != nil || proc != first || len(l.calls) != 1 {
		t.Fatalf("got proc=%v err=%v calls=%d, want first, nil, 1", proc, err, len(l.calls))
	}
}

func TestLaunchRetryingLoaderInit_CancelledDuringBackoffDoesNotRelaunch(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	first := newProc("first")
	failure := exitedDuringStartup(statusDLLInitFailed)
	l := &scriptedLauncher{outcomes: []launchOutcome{{first, failure}, {newProc("second"), nil}}}
	launch := func() (*process.ManagedProcess, *StartupError) {
		p, e := l.launch()
		cancel() // the caller goes away while the backoff is pending
		return p, e
	}

	proc, err := launchRetryingLoaderInit(ctx, time.Hour, launch,
		func(*process.ManagedProcess, *StartupError) { t.Fatal("discard called after cancellation") })

	if len(l.calls) != 1 {
		t.Fatalf("launch called %d times, want 1", len(l.calls))
	}
	if proc != first || err != failure {
		t.Fatalf("want the first attempt returned, got proc=%v err=%+v", proc, err)
	}
}
