// Package beagleterm integrates `agnt run` with the BeagleTerm terminal when
// agnt is started inside one.
//
// BeagleTerm already owns several surfaces agnt otherwise builds itself: an
// activity dock (needs-input / working / idle), a desktop notification path, a
// per-process mailbox, a built-in browser panel with localhost forwarding, and
// a tmux personality that opens panes as tiles in its window. This package
// drives those through the `beaglectl` CLI BeagleTerm ships, so agnt carries
// no copy of BeagleTerm's control protocol.
//
// Every call is best-effort for the session but never silent: the Bridge runs
// calls on one background worker so a slow or missing BeagleTerm cannot stall
// the PTY pipeline, and the first failure of each kind is reported through the
// caller's OnError (AGENTS.md "No silent failures").
package beagleterm

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// EnvProcessID is set by BeagleTerm in every terminal it hosts. Its presence
// is the detection signal: a terminal without it is not a BeagleTerm terminal.
const EnvProcessID = "BEAGLE_PROCESS_ID"

// Info describes the BeagleTerm terminal agnt is running in.
type Info struct {
	// ProcessID is this terminal's BeagleTerm process id (BEAGLE_PROCESS_ID).
	ProcessID string
	// Ctl is the absolute path of the beaglectl binary.
	Ctl string
}

// Detect reports whether agnt runs inside a BeagleTerm terminal and, if so,
// where beaglectl is. getenv and lookPath are injected for tests; production
// passes os.Getenv and exec.LookPath.
//
// beaglectl is found, in order, on PATH, through BROWSER (BeagleTerm sets
// BROWSER=beaglectl on Linux hosts), and in ~/.beagle-term. A BeagleTerm
// terminal with no reachable beaglectl is reported as not detected with a
// non-nil error, so the caller can say why the integration is off.
func Detect(getenv func(string) string, lookPath func(string) (string, error)) (Info, bool, error) {
	pid := strings.TrimSpace(getenv(EnvProcessID))
	if pid == "" {
		return Info{}, false, nil
	}
	if p, err := lookPath("beaglectl"); err == nil {
		return Info{ProcessID: pid, Ctl: p}, true, nil
	}
	if b := strings.TrimSpace(getenv("BROWSER")); b != "" && isBeaglectlName(b) {
		if p, err := lookPath(b); err == nil {
			return Info{ProcessID: pid, Ctl: p}, true, nil
		}
	}
	if home := getenv("HOME"); home != "" {
		cand := filepath.Join(home, ".beagle-term", ctlName())
		if p, err := lookPath(cand); err == nil {
			return Info{ProcessID: pid, Ctl: p}, true, nil
		}
	}
	return Info{}, false, fmt.Errorf("inside a BeagleTerm terminal (%s set) but beaglectl was not found on PATH, via BROWSER, or in ~/.beagle-term", EnvProcessID)
}

func isBeaglectlName(p string) bool {
	base := strings.ToLower(filepath.Base(p))
	return base == "beaglectl" || base == "beaglectl.exe"
}

// DetectFromOS runs Detect against the real environment.
func DetectFromOS() (Info, bool, error) {
	return Detect(os.Getenv, exec.LookPath)
}

// Runner executes beaglectl with args. It returns the command's combined
// output and an error for a non-zero exit. Injected so tests never need a
// live BeagleTerm.
type Runner func(ctx context.Context, ctl string, args ...string) ([]byte, error)

// ExecRunner runs the real beaglectl binary.
func ExecRunner(ctx context.Context, ctl string, args ...string) ([]byte, error) {
	out, err := exec.CommandContext(ctx, ctl, args...).CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg != "" {
			return out, fmt.Errorf("%w: %s", err, firstLine(msg))
		}
	}
	return out, err
}

// Activity is a BeagleTerm dock state.
type Activity string

const (
	ActivityWorking    Activity = "working"
	ActivityIdle       Activity = "idle"
	ActivityNeedsInput Activity = "needs-input"
)

// Client issues single beaglectl calls synchronously. Most callers want the
// asynchronous Bridge instead.
type Client struct {
	Info    Info
	Run     Runner
	Timeout time.Duration
}

func (c *Client) call(ctx context.Context, args ...string) error {
	if c == nil || c.Info.Ctl == "" {
		return errors.New("beagleterm: no beaglectl")
	}
	run := c.Run
	if run == nil {
		run = ExecRunner
	}
	timeout := c.Timeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	cctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	_, err := run(cctx, c.Info.Ctl, args...)
	return err
}

// OpenPanel opens url in a BeagleTerm browser panel. BeagleTerm forwards a
// localhost port of this host first, so a loopback proxy URL works from a
// WSL or SSH host too.
func (c *Client) OpenPanel(ctx context.Context, url string) error {
	return c.call(ctx, "open", "--panel", url)
}

// ReportActivity sets this terminal's dock state.
func (c *Client) ReportActivity(ctx context.Context, a Activity) error {
	return c.call(ctx, "activity", "report", "--state", string(a))
}

// ReportStatus sets this terminal's dock status text. Empty text is not sent.
func (c *Client) ReportStatus(ctx context.Context, text string) error {
	if text == "" {
		return nil
	}
	return c.call(ctx, "activity", "report", "--status", text)
}

// Notify raises a BeagleTerm notification for this terminal.
func (c *Client) Notify(ctx context.Context, title, text string) error {
	args := []string{"activity", "report", "--notify", text}
	if title != "" {
		args = append(args, "--notify-title", title)
	}
	return c.call(ctx, args...)
}

// SendMessage queues text in the mailbox of the process addressed by to
// (%N pane, processId, @N window, or a unique name). Mailbox delivery never
// types into the recipient's terminal.
func (c *Client) SendMessage(ctx context.Context, to, text string) error {
	return c.call(ctx, "msg", "send", to, text)
}

// OpenPane opens argv in a new, unfocused BeagleTerm pane next to this
// terminal, through BeagleTerm's tmux personality. argv is shell-quoted into
// the single command string tmux's split-window takes.
func (c *Client) OpenPane(ctx context.Context, argv []string) error {
	if len(argv) == 0 {
		return errors.New("beagleterm: empty pane command")
	}
	return c.call(ctx, "tmux", "split-window", "-d", ShellJoin(argv))
}

// ShellJoin quotes argv for a POSIX shell.
func ShellJoin(argv []string) string {
	parts := make([]string, len(argv))
	for i, a := range argv {
		parts[i] = shellQuote(a)
	}
	return strings.Join(parts, " ")
}

func shellQuote(s string) string {
	if s == "" {
		return "''"
	}
	safe := true
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("-_./:=@%+,", r)) {
			safe = false
			break
		}
	}
	if safe {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}
