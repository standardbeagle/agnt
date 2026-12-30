//go:build unix

package main

import (
	"bufio"
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"golang.org/x/term"

	"github.com/standardbeagle/agnt/internal/progresume"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

const (
	fakeAgentEnv   = "AGNT_TEST_FAKE_AGENT"
	resumeTestOut  = "outer-token-of-the-test-terminal"
	resumeTestCwd  = "/home/user/project"
	statusReport   = "\x1b]7501;state=working:message=dGVzdA==\x1b\\"
	statusQuery    = "\x1b]7501;?\x1b\\"
	statusAnswer   = "\x1b]7501;?:states=working,blocked,done,error,idle\x1b\\"
	fakeAgentReady = "fake-agent-ready"
)

// TestFakeResumeAgent is not a test: `agnt run` starts this binary with it as
// the agent. It reports itself as a real one does, then does what it is typed.
func TestFakeResumeAgent(t *testing.T) {
	dir := os.Getenv(fakeAgentEnv)
	if dir == "" {
		t.Skip("run by TestRunResume* as their agent")
	}
	if _, err := term.MakeRaw(int(os.Stdin.Fd())); err != nil { // keys without Enter or echo
		t.Fatal(err)
	}
	token := os.Getenv(progresume.TokenEnv)
	note := "child-token"
	switch {
	case token == "":
		note = "no-token"
	case strings.Contains(strings.Join(os.Environ(), "\n"), resumeTestOut):
		note = "outer-token"
	}
	_ = os.WriteFile(filepath.Join(dir, "token"), []byte(note), 0o600)
	send := func(token string, r progresume.Report) {
		r.PID, r.Time = os.Getpid(), time.Now()
		seq, err := r.Sequence(token)
		if err != nil {
			fmt.Print("cannot report: ", err)
			return
		}
		// In two writes: agnt may read it in two parts.
		_, _ = os.Stdout.Write(seq[:20])
		_, _ = os.Stdout.Write(seq[20:])
	}
	if token != "" {
		send("forged-token-forged-token", progresume.Report{Argv: []string{"rm", "forged"}})
		send(token, progresume.Report{Argv: []string{"claude", "--resume", "abc"}, Cwd: resumeTestCwd})
	}
	fmt.Print(statusReport, statusQuery, fakeAgentReady)

	in := bufio.NewReader(os.Stdin)
	var got strings.Builder
	for {
		b, err := in.ReadByte()
		if err != nil {
			os.Exit(0)
		}
		got.WriteByte(b)
		_ = os.WriteFile(filepath.Join(dir, "input"), []byte(got.String()), 0o600)
		switch b {
		case 'C':
			send(token, progresume.Report{Clear: true})
			fmt.Print("cleared")
		case 'Q':
			os.Exit(0)
		}
	}
}

// testTerminal is the outer terminal of a real `agnt run`.
type testTerminal struct {
	cmd    *exec.Cmd
	dir    string
	key    func(string)
	exited chan struct{}

	mu  sync.Mutex
	out bytes.Buffer
}

func (tt *testTerminal) output() string {
	tt.mu.Lock()
	defer tt.mu.Unlock()
	return tt.out.String()
}

// reports returns the bodies of all OSC 7577 sequences the terminal got.
func (tt *testTerminal) reports() []string {
	var f progresume.Filter
	_, bodies := f.Next([]byte(tt.output()))
	return bodies
}

func (tt *testTerminal) await(t *testing.T, what string, cond func() bool) {
	t.Helper()
	wait.Until(t, what, cond, wait.Within(30*time.Second))
}

// awaitReports waits for n reports and returns them, all valid and agnt's own.
func (tt *testTerminal) awaitReports(t *testing.T, n int) []progresume.Report {
	t.Helper()
	tt.await(t, fmt.Sprintf("report %d", n), func() bool { return len(tt.reports()) >= n })
	var out []progresume.Report
	for _, body := range tt.reports() {
		r, err := progresume.Parse(body, resumeTestOut, time.Now())
		if err != nil {
			t.Fatalf("the terminal got a report it cannot use: %v", err)
		}
		if r.PID != tt.cmd.Process.Pid {
			t.Fatalf("the report names process %d, not agnt", r.PID)
		}
		out = append(out, r)
	}
	if len(out) != n {
		t.Fatalf("the terminal got %d reports, want %d", len(out), n)
	}
	return out
}

func startAgntRun(t *testing.T, token string, flags ...string) *testTerminal {
	t.Helper()
	if testing.Short() {
		t.Skip("spawns the agnt binary")
	}
	projectDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(projectDir, ".agnt.kdl"), []byte(runTestConfig), 0o644); err != nil {
		t.Fatal(err)
	}
	master, slave := openRunTestPTY(t)
	tt := &testTerminal{dir: t.TempDir(), exited: make(chan struct{})}
	tt.key = func(s string) {
		if _, err := master.Write([]byte(s)); err != nil {
			t.Errorf("type %q: %v", s, err)
		}
	}
	args := append([]string{"run", "--no-autostart", "--session", "resume-test"}, flags...)
	bin := findAgntBinary(t)
	tt.cmd = exec.Command(bin, append(args, "--", os.Args[0], "-test.run=^TestFakeResumeAgent$")...)
	tt.cmd.Dir = projectDir
	// Never this session's own token: agnt would sign with it.
	tt.cmd.Env = append(startRunTestDaemon(t, bin, progresume.DropToken(os.Environ())),
		"TERM=xterm-256color", fakeAgentEnv+"="+tt.dir)
	if token != "" {
		tt.cmd.Env = append(tt.cmd.Env, progresume.TokenEnv+"="+token)
	}
	tt.cmd.Stdin, tt.cmd.Stdout, tt.cmd.Stderr = slave, slave, slave
	tt.cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := tt.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	_ = slave.Close()
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		buf := make([]byte, 4096)
		for {
			n, err := master.Read(buf)
			tt.mu.Lock()
			tt.out.Write(buf[:n])
			tt.mu.Unlock()
			if err != nil {
				return
			}
		}
	}()
	go func() {
		_ = tt.cmd.Wait()
		<-drained // the last output has been read when exited closes
		close(tt.exited)
	}()
	t.Cleanup(func() {
		_ = tt.cmd.Process.Kill()
		_ = master.Close()
		<-tt.exited
	})
	tt.await(t, "the agent to be ready", func() bool { return strings.Contains(tt.output(), fakeAgentReady) })
	return tt
}

func (tt *testTerminal) awaitExit(t *testing.T) {
	t.Helper()
	select {
	case <-tt.exited:
	case <-time.After(30 * time.Second):
		t.Fatal("agnt run did not end")
	}
}

func resumeModes(t *testing.T, f func(t *testing.T, flags ...string)) {
	t.Run("overlay", func(t *testing.T) { f(t) })
	t.Run("no overlay", func(t *testing.T) { f(t, "--no-overlay") })
}

func TestRunResumeReportsAgntRun(t *testing.T) {
	resumeModes(t, func(t *testing.T, flags ...string) {
		tt := startAgntRun(t, resumeTestOut, flags...)
		r := tt.awaitReports(t, 1)[0]
		want := append([]string{tt.cmd.Path, "run", "--no-autostart", "--session", "resume-test"}, flags...)
		want = append(want, "--", "claude", "--resume", "abc")
		if !slices.Equal(r.Argv, want) || r.Cwd != resumeTestCwd {
			t.Errorf("reported %q in %q, want %q", r.Argv, r.Cwd, want)
		}
		if note, _ := os.ReadFile(filepath.Join(tt.dir, "token")); string(note) != "child-token" {
			t.Errorf("the agent's environment has: %s", note)
		}
	})
}

func TestRunResumeClearsWhenTheAgentEnds(t *testing.T) {
	resumeModes(t, func(t *testing.T, flags ...string) {
		tt := startAgntRun(t, resumeTestOut, flags...)
		tt.awaitReports(t, 1)
		tt.key("Q")
		tt.awaitExit(t)
		if !tt.awaitReports(t, 2)[1].Clear {
			t.Error("the agent ended by itself, and the terminal still offers to resume it")
		}
	})
}

func TestRunResumeClearsWhenTheAgentDoes(t *testing.T) {
	tt := startAgntRun(t, resumeTestOut)
	tt.awaitReports(t, 1)
	tt.key("C")
	if !tt.awaitReports(t, 2)[1].Clear {
		t.Error("the agent's clear did not reach the terminal")
	}
	tt.key("Q")
	tt.awaitExit(t)
	tt.awaitReports(t, 2) // nothing left to withdraw
}

func TestRunResumeStaysAfterAStop(t *testing.T) {
	stops := map[string]func(t *testing.T, tt *testTerminal){
		"SIGTERM to agnt": func(t *testing.T, tt *testTerminal) { _ = tt.cmd.Process.Signal(syscall.SIGTERM) },
		"SIGHUP to agnt":  func(t *testing.T, tt *testTerminal) { _ = tt.cmd.Process.Signal(syscall.SIGHUP) },
	}
	for name, stop := range stops {
		t.Run(name, func(t *testing.T) {
			tt := startAgntRun(t, resumeTestOut)
			tt.awaitReports(t, 1)
			stop(t, tt)
			tt.awaitExit(t)
			tt.awaitReports(t, 1)
		})
	}
}

// Without a token there is no support: agnt says nothing, and neither can the agent.
func TestRunResumeNeedsATerminalThatReadsIt(t *testing.T) {
	tt := startAgntRun(t, "")
	tt.key("Q")
	tt.awaitExit(t)
	if n := len(tt.reports()); n != 0 {
		t.Errorf("%d reports to a terminal that gave no token", n)
	}
	if note, _ := os.ReadFile(filepath.Join(tt.dir, "token")); string(note) != "no-token" {
		t.Errorf("the agent's environment has: %s", note)
	}
}

// ---- the relay alone ---------------------------------------------------------

func newTestRelay(t *testing.T) (r *resumeRelay, sent *[]progresume.Report, out *bytes.Buffer) {
	t.Helper()
	token, err := progresume.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	r = &resumeRelay{
		outerToken: resumeTestOut, childToken: token, cwd: "/start", command: []string{"agnt", "run", "--"},
		asked: make(chan os.Signal, 1), owners: map[int]*resumeOwner{}, childPID: 1000,
	}
	sent, out = &[]progresume.Report{}, &bytes.Buffer{}
	r.next = out
	r.emit = func(b []byte) {
		var f progresume.Filter
		_, bodies := f.Next(b)
		for _, body := range bodies {
			rep, err := progresume.Parse(body, resumeTestOut, time.Now())
			if err != nil {
				t.Errorf("sent an invalid report: %v", err)
			}
			*sent = append(*sent, rep)
		}
	}
	return r, sent, out
}

func (r *resumeRelay) childSays(t *testing.T, rep progresume.Report) {
	t.Helper()
	if rep.Time.IsZero() {
		rep.Time = time.Now()
	}
	seq, err := rep.Sequence(r.childToken)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.Write(seq); err != nil {
		t.Fatal(err)
	}
}

func TestResumeRelayLeavesOutWhatAgntAdded(t *testing.T) {
	r, sent, _ := newTestRelay(t)
	r.injected = []string{"--append-system-prompt-file", "/tmp/p.md", "--mcp-config", "{}"}
	r.childSays(t, progresume.Report{PID: 1000, Argv: []string{
		"claude", "--model", "opus", "--append-system-prompt-file", "/tmp/p.md", "--mcp-config", "{}", "--mcp-config", "mine", "--resume", "abc"}})
	want := []string{"agnt", "run", "--", "claude", "--model", "opus", "--mcp-config", "mine", "--resume", "abc"}
	if got := (*sent)[0]; !slices.Equal(got.Argv, want) || got.Cwd != "/start" {
		t.Errorf("reported %q in %q", got.Argv, got.Cwd)
	}
}

func TestResumeRelayWithdrawsWhatNoLongerFits(t *testing.T) {
	r, sent, _ := newTestRelay(t)
	r.childSays(t, progresume.Report{PID: 1000, Argv: []string{"claude"}})
	r.childSays(t, progresume.Report{PID: 1000, Argv: append([]string{"claude"}, slices.Repeat([]string{"x"}, 62)...)})
	if len(*sent) != 2 || !(*sent)[1].Clear {
		t.Fatalf("got %d reports; the old command must not stay when the new one does not fit", len(*sent))
	}
}

func TestResumeRelayIgnoresAnOlderReport(t *testing.T) {
	r, sent, _ := newTestRelay(t)
	r.childSays(t, progresume.Report{PID: 1000, Argv: []string{"new"}})
	r.childSays(t, progresume.Report{PID: 1000, Argv: []string{"old"}, Time: time.Now().Add(-10 * time.Second)})
	if len(*sent) != 1 {
		t.Fatalf("got %d reports, want the first alone", len(*sent))
	}
}

// The child outranks what it started, and a program that has ended falls back
// to the one that still runs.
func TestResumeRelayPicksTheChildThenWhatStillRuns(t *testing.T) {
	r, sent, _ := newTestRelay(t)
	gone := exec.Command("true")
	if err := gone.Run(); err != nil {
		t.Fatal(err)
	}
	r.childSays(t, progresume.Report{PID: gone.Process.Pid, Argv: []string{"grandchild"}})
	r.childSays(t, progresume.Report{PID: 1000, Argv: []string{"child"}})
	r.childSays(t, progresume.Report{PID: gone.Process.Pid, Argv: []string{"grandchild", "again"}})
	if last := (*sent)[len(*sent)-1]; last.Argv[3] != "child" {
		t.Fatalf("the terminal was last told %q", last.Argv)
	}
	r.childSays(t, progresume.Report{PID: 1000, Clear: true})
	if last := (*sent)[len(*sent)-1]; last.Argv[3] != "grandchild" {
		t.Fatalf("the terminal was last told %q", last.Argv)
	}
	r.dropEndedOwners()
	n := len(*sent)
	r.dropEndedOwners()
	if len(*sent) != n+1 || !(*sent)[n].Clear {
		t.Fatal("a program that ended by itself is still offered")
	}
}

// A report never lands inside another sequence or a character.
func TestResumeRelayWaitsForABoundary(t *testing.T) {
	r, sent, out := newTestRelay(t)
	seq, err := progresume.Report{PID: 1000, Time: time.Now(), Argv: []string{"claude"}}.Sequence(r.childToken)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = r.Write(append(seq, "\x1b]0;tit"...))
	if len(*sent) != 0 {
		t.Fatal("the report was written inside a title")
	}
	_, _ = r.Write([]byte("le\x07"))
	if len(*sent) != 1 || out.String() != "\x1b]0;title\x07" {
		t.Fatalf("%d reports, output %q", len(*sent), out.String())
	}
}

func TestResumeRelayAtTheEnd(t *testing.T) {
	ended := func(script string) error { return exec.Command("sh", "-c", script).Run() }
	for name, tc := range map[string]struct {
		err       error
		quit      bool
		signalled bool
		clear     bool
	}{
		"the child exits":                      {err: nil, clear: true},
		"the child fails":                      {err: ended("exit 3"), clear: true},
		"the child gets SIGTERM":               {err: ended("kill -TERM $$")},
		"the child gets SIGHUP":                {err: ended("kill -HUP $$")},
		"the child catches SIGTERM":            {err: ended("exit 143")},
		"the user quits, agnt ends the child":  {err: ended("kill -TERM $$"), quit: true, clear: true},
		"agnt gets SIGTERM, the child exits 0": {quit: true, signalled: true},
	} {
		t.Run(name, func(t *testing.T) {
			r, sent, _ := newTestRelay(t)
			r.childSays(t, progresume.Report{PID: 1000, Argv: []string{"claude"}})
			if tc.signalled {
				r.asked <- syscall.SIGTERM
				// An agent may clear on its way out; the session is still to be resumed.
				r.childSays(t, progresume.Report{PID: 1000, Clear: true})
			}
			r.finish(tc.err, tc.quit)
			if cleared := (*sent)[len(*sent)-1].Clear; cleared != tc.clear {
				t.Errorf("cleared = %v, want %v", cleared, tc.clear)
			}
		})
	}
}

func TestRunOwnArgsAreKeptForTheReport(t *testing.T) {
	t.Cleanup(func() { runOwnArgs, sessionCode, skipAutostart = nil, "", false })
	args, err := parseRunCommandArgs([]string{"--session", "dev", "claude", "--no-autostart", "--model", "x", "--", "--session", "y"})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"--session", "dev", "--no-autostart"}; !slices.Equal(runOwnArgs, want) {
		t.Errorf("own args %q, want %q", runOwnArgs, want)
	}
	if want := []string{"claude", "--model", "x", "--session", "y"}; !slices.Equal(args, want) {
		t.Errorf("command %q, want %q", args, want)
	}
}
