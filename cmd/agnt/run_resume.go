package main

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/term"

	"github.com/standardbeagle/agnt/internal/agentadapter"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/progresume"
)

// `agnt run` is a terminal inside a terminal, also for OSC 7577, the sequence in
// which a program says which command brings it back. The wrapped agent gets a
// token of agnt's making and signs its reports with that. agnt takes them out of
// the output, and tells the outer terminal, signed with the outer token and as
// its own, that `agnt run -- <what the agent said>` brings both back. Passed on
// as they are, the reports would bring the agent back without agnt.
//
// Only on Unix (run.go sets it up): on Windows ConPTY stands between the agent
// and agnt and may swallow sequences it does not know, so there the agent gets
// no token and nothing is reported.

// terminalResumeToken is what the outer terminal gave this process; main takes
// it out of the environment. Empty when the terminal does not support resuming.
// A secret: never log it.
var terminalResumeToken string

// runOwnArgs are agnt's own flags of this `agnt run`, as they were given.
var runOwnArgs []string

const (
	// resumeOwnerPoll is how often agnt looks whether the programs that
	// reported still run. One that is gone twice in a row has ended by itself.
	resumeOwnerPoll = time.Second
	// maxResumeOwners bounds the programs one session keeps reports of.
	maxResumeOwners = 32
)

// canRelayResume reports whether a report could reach a terminal that wants it.
// Never into a pipe or a file, which is where stdout may go.
func canRelayResume() bool {
	return runtime.GOOS != "windows" && progresume.ValidToken(terminalResumeToken) && term.IsTerminal(int(os.Stdout.Fd()))
}

// resumeRelay turns the wrapped agent's reports into agnt's own. A nil relay
// does nothing.
type resumeRelay struct {
	outerToken, childToken string
	command                []string // what goes before the child's command
	injected               []string // args agnt added to the child's command line
	cwd                    string
	childPID               int
	asked                  chan os.Signal // SIGTERM: someone else is ending the session

	mu       sync.Mutex // orders everything that reaches the terminal
	filter   progresume.Filter
	next     io.Writer // the rest of the output, 7577 taken out
	emit     func([]byte)
	owners   map[int]*resumeOwner
	reported bool   // the terminal holds a command of ours
	pending  []byte // waits for the output to be at a boundary
	stopping bool
}

type resumeOwner struct {
	last   time.Time // of the newest report accepted
	report progresume.Report
	has    bool // report holds a command
	birth  string
	missed int
}

// newResumeRelay returns nil when there is no terminal to report to, and in the
// setup phase, which is not a session anyone resumes.
func newResumeRelay(setupPhase bool, cwd string) *resumeRelay {
	if setupPhase || !canRelayResume() {
		return nil
	}
	token, err := progresume.NewToken()
	if err != nil {
		debug.Warn("run", "no resume reports in this session: %v", err)
		return nil
	}
	r := &resumeRelay{
		outerToken: terminalResumeToken, childToken: token, cwd: cwd,
		command: append(append([]string{agntProgram(), "run"}, runOwnArgs...), "--"),
		asked:   make(chan os.Signal, 1), owners: map[int]*resumeOwner{},
	}
	signal.Notify(r.asked, syscall.SIGTERM)
	return r
}

// agntProgram is how this agnt can be started again from any directory.
func agntProgram() string {
	if progresume.ValidProgram(os.Args[0]) {
		return os.Args[0]
	}
	return agntExecutable()
}

// childEnv is what the child needs to report: a token of its own, never the
// outer one.
func (r *resumeRelay) childEnv() []string {
	if r == nil {
		return nil
	}
	return []string{progresume.TokenEnv + "=" + r.childToken}
}

// started tells the relay about the child, before its output is read.
func (r *resumeRelay) started(pid int, injected []string) {
	if r != nil {
		r.childPID, r.injected = pid, injected
	}
}

// wrap puts the relay in front of next, which gets the child's output. emit
// writes to the terminal past everything that may hold output back or drop it,
// as an open menu does. It returns when done is closed.
func (r *resumeRelay) wrap(next io.Writer, emit func([]byte), done <-chan struct{}) io.Writer {
	if r == nil {
		return next
	}
	r.next, r.emit = next, emit
	go r.watchOwners(done)
	return r
}

func (r *resumeRelay) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	out, bodies := r.filter.Next(p)
	var err error
	if len(out) > 0 {
		_, err = r.next.Write(out)
	}
	for _, body := range bodies {
		r.accept(body)
	}
	r.flush()
	return len(p), err
}

// accept handles one report of a program inside. Forged and stale ones change
// nothing and leave no trace but a debug line without their content.
func (r *resumeRelay) accept(body string) {
	report, err := progresume.Parse(body, r.childToken, time.Now())
	if errors.Is(err, progresume.ErrIgnored) {
		debug.Log("run", "ignored a resume report that is not signed for this session")
		return
	}
	o := r.owners[report.PID]
	if o == nil {
		if len(r.owners) >= maxResumeOwners {
			debug.Warn("run", "ignored a resume report: %d programs have reported already", maxResumeOwners)
			return
		}
		o = &resumeOwner{}
		o.birth, _ = platform.ProcessBirthID(report.PID)
		r.owners[report.PID] = o
	}
	if report.Time.Before(o.last) {
		return
	}
	if err != nil {
		debug.Warn("run", "resume report of process %d: %v", report.PID, err)
	}
	if (report.Clear || err != nil) && r.toldToStop() {
		return // the end of the session is not the end of what it can resume
	}
	o.last, o.report, o.has = report.Time, report, err == nil && !report.Clear
	r.update()
}

// current is the report that stands for the session: the child's own, else the
// newest of the programs it started.
func (r *resumeRelay) current() (progresume.Report, bool) {
	if o := r.owners[r.childPID]; o != nil && o.has {
		return o.report, true
	}
	var best *resumeOwner
	for _, o := range r.owners {
		if o.has && (best == nil || o.last.After(best.last)) {
			best = o
		}
	}
	if best == nil {
		return progresume.Report{}, false
	}
	return best.report, true
}

// update tells the terminal what now resumes the session.
func (r *resumeRelay) update() {
	report, ok := r.current()
	if ok {
		seq, err := r.outer(report).Sequence(r.outerToken)
		if err == nil {
			r.pending, r.reported = seq, true
			return
		}
		debug.Warn("run", "this session cannot be resumed: %v", err)
	}
	r.withdraw()
}

func (r *resumeRelay) withdraw() {
	if !r.reported {
		return
	}
	seq, err := progresume.Report{PID: os.Getpid(), Time: time.Now(), Clear: true}.Sequence(r.outerToken)
	if err == nil {
		r.pending, r.reported = seq, false
	}
}

// outer is report as agnt's own.
func (r *resumeRelay) outer(report progresume.Report) progresume.Report {
	cwd := report.Cwd
	if cwd == "" {
		cwd = r.cwd
	}
	return progresume.Report{
		PID: os.Getpid(), Time: time.Now(), Cwd: cwd,
		Argv: append(slices.Clone(r.command), withoutInjected(report.Argv, r.injected)...),
	}
}

// withoutInjected takes the args agnt added out of argv. The next agnt adds its
// own, and would otherwise pile them up. injected is a list of flags, each with
// the values after it; a program may report them with others in between.
func withoutInjected(argv, injected []string) []string {
	out := slices.Clone(argv)
	for i := 0; i < len(injected); {
		end := i + 1
		for end < len(injected) && !strings.HasPrefix(injected[end], "-") {
			end++
		}
		group := injected[i:end]
		for at := 1; at+len(group) <= len(out); at++ {
			if slices.Equal(out[at:at+len(group)], group) {
				out = slices.Delete(out, at, at+len(group))
				break
			}
		}
		i = end
	}
	return out
}

// flush writes the pending report if it would not land inside another sequence
// or character; else the next Write does.
func (r *resumeRelay) flush() {
	if len(r.pending) > 0 && r.filter.AtBoundary() {
		r.emit(r.pending)
		r.pending = nil
	}
}

// watchOwners forgets programs that ended by themselves, as the terminal does
// with its own. The child is not among them: finish knows how it ended.
func (r *resumeRelay) watchOwners(done <-chan struct{}) {
	tick := time.NewTicker(resumeOwnerPoll)
	defer tick.Stop()
	for {
		select {
		case <-done:
			return
		case <-tick.C:
			r.dropEndedOwners()
		}
	}
}

func (r *resumeRelay) dropEndedOwners() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.toldToStop() {
		return
	}
	for pid, o := range r.owners {
		if pid == r.childPID {
			continue
		}
		if birth, _ := platform.ProcessBirthID(pid); birth != "" && birth == o.birth {
			o.missed = 0
			continue
		}
		if o.missed++; o.missed < 2 {
			continue
		}
		had := o.has
		delete(r.owners, pid)
		if had {
			r.update()
		}
	}
	r.flush()
}

// toldToStop reports whether a SIGTERM has come for this process.
func (r *resumeRelay) toldToStop() bool {
	select {
	case <-r.asked:
		r.stopping = true
	default:
	}
	return r.stopping
}

// finish withdraws the command if the session ended because its user or the
// agent ended it. After a SIGTERM, a SIGHUP or a lost terminal the command
// stays: that is what it is for. A SIGHUP ends agnt itself before this.
// quit says that agnt was asked to end the session.
func (r *resumeRelay) finish(waitErr error, quit bool) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	signal.Stop(r.asked)
	if r.emit == nil || r.toldToStop() || (!quit && endedByStopSignal(waitErr)) {
		return
	}
	r.pending = nil
	r.withdraw()
	if len(r.pending) > 0 {
		r.emit(r.pending)
		r.pending = nil
	}
}

// endedByStopSignal reports whether the child died of SIGTERM or SIGHUP, or
// caught one and exited with the status a shell gives for it. Whoever ends all
// of a terminal's programs at once may reach the child first.
func endedByStopSignal(waitErr error) bool {
	var exit *exec.ExitError
	if !errors.As(waitErr, &exit) {
		return false
	}
	if ws, ok := exit.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		return ws.Signal() == syscall.SIGTERM || ws.Signal() == syscall.SIGHUP
	}
	code := exit.ExitCode()
	return code == 128+int(syscall.SIGTERM) || code == 128+int(syscall.SIGHUP)
}

// ---- Claude Code's system prompt --------------------------------------------

const (
	claudeAppendFlag     = "--append-system-prompt"
	claudeAppendFileFlag = "--append-system-prompt-file"
	claudeHelpTimeout    = 5 * time.Second
)

// promptThroughFile hands Claude Code agnt's prompt in a file instead of on the
// command line. A resume report is made from Claude's command line and cannot
// hold kilobytes of text with line breaks, so with the prompt on it Claude's
// hook reports nothing. It changes nothing where no report is wanted, or where
// this Claude does not know the flag. remove deletes the file.
func promptThroughFile(adapter agentadapter.Adapter, command, prompt string, args []string) (out []string, remove func()) {
	at := len(args) - 2
	if adapter == nil || adapter.Name() != "claude" || !canRelayResume() ||
		at < 0 || args[at] != claudeAppendFlag || args[at+1] != prompt || !claudeReadsPromptFile(command) {
		return args, func() {}
	}
	path, err := writePromptFile(prompt)
	if err != nil {
		debug.Warn("run", "Claude cannot be resumed in this session: %v", err)
		return args, func() {}
	}
	return append(slices.Clone(args[:at]), claudeAppendFileFlag, path), func() { _ = os.Remove(path) }
}

func writePromptFile(prompt string) (string, error) {
	f, err := os.CreateTemp("", "agnt-prompt-*.md")
	if err != nil {
		return "", err
	}
	_, err = f.WriteString(prompt)
	if err = errors.Join(err, f.Close()); err != nil {
		_ = os.Remove(f.Name())
		return "", err
	}
	return filepath.Abs(f.Name())
}

func claudeReadsPromptFile(command string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), claudeHelpTimeout)
	defer cancel()
	help, err := exec.CommandContext(ctx, command, "--help").Output()
	return err == nil && (strings.Contains(string(help), claudeAppendFileFlag) ||
		strings.Contains(string(help), claudeAppendFlag+"[-file]"))
}
