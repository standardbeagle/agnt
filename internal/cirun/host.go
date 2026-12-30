package cirun

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/protocol"
)

// host is the private daemon of one run: it lives in this process, on a socket
// in a directory of its own, and runs the project's mocks and scripts. It
// shares nothing with the daemon a developer works with.
type host struct {
	d     *daemon.Daemon
	c     *daemonclient.Client
	tmp   string
	grace time.Duration
	scope protocol.DirectoryFilter
	// procs are the started scripts, by name.
	procs map[string]string
}

// openHost starts the daemon. The caller has checked the license.
func openHost(project string) (_ *host, err error) {
	tmp, err := os.MkdirTemp("", "agnt-ci-")
	if err != nil {
		return nil, err
	}
	cfg := daemon.DefaultDaemonConfig()
	cfg.SocketPath = filepath.Join(tmp, "d.sock")
	cfg.EnableStatePersistence = false
	cfg.EnableUpdateCheck = false
	cfg.Private = true
	cfg.PublishDir = filepath.Join(tmp, "publish")
	cfg.FeedbackDir = filepath.Join(tmp, "feedback")
	cfg.Advanced = func() bool { return true }
	h := &host{d: daemon.New(cfg), c: daemonclient.NewClientWithPath(cfg.SocketPath), tmp: tmp,
		grace: cfg.ProcessConfig.GracefulTimeout, scope: protocol.DirectoryFilter{Directory: project}, procs: map[string]string{}}
	if err := h.d.Start(); err != nil {
		return nil, errors.Join(fmt.Errorf("agnt's daemon did not start: %w", err), h.close())
	}
	if err := h.c.Connect(); err != nil {
		return nil, errors.Join(fmt.Errorf("agnt's daemon does not answer: %w", err), h.close())
	}
	return h, nil
}

// close stops the daemon and everything it started.
func (h *host) close() error {
	_ = h.c.Close()
	ctx, cancel := context.WithTimeout(context.Background(), daemonclient.DaemonShutdownBudget(h.grace))
	defer cancel()
	return errors.Join(h.d.Stop(ctx), os.RemoveAll(h.tmp))
}

// startMocks starts the project's mocks. It comes before the scripts, which are
// given the mocks' addresses.
func (h *host) startMocks() error {
	st, err := h.c.Mocks("STATUS", h.scope, nil)
	if err != nil {
		return fmt.Errorf("the mocks did not start: %w", err)
	}
	// The mocks run without a service that has a problem, and the app would then
	// call the real one.
	problems, err := h.logged("mocks_failed", "mocks_empty", "mock_problem")
	if err != nil {
		return err
	}
	if len(problems) == 0 && st["active"] != true {
		hint, _ := st["hint"].(string)
		problems = []string{hint}
	}
	if len(problems) > 0 {
		return errors.New("the mocks did not all start as .agnt.kdl says:\n" + strings.Join(problems, "\n"))
	}
	return nil
}

// logged reads the messages of these event types from the project's startup log.
func (h *host) logged(types ...string) ([]string, error) {
	log, err := h.c.StartupLog(1000, h.scope)
	if err != nil {
		return nil, fmt.Errorf("agnt's startup log cannot be read: %w", err)
	}
	b, err := json.Marshal(log["entries"])
	if err != nil {
		return nil, err
	}
	var entries []daemon.StartupLogEntry
	if err := json.Unmarshal(b, &entries); err != nil {
		return nil, fmt.Errorf("agnt's startup log cannot be read: %w", err)
	}
	var out []string
	for _, e := range entries {
		if slices.Contains(types, e.EventType) {
			out = append(out, e.Message)
		}
	}
	return out, nil
}

// startScript starts a script declared in .agnt.kdl. A crash is left visible:
// nothing restarts it.
func (h *host) startScript(name string) error {
	r, err := h.c.ProcRun(name, daemonclient.ProcRunConfig{ProjectPath: h.scope.Directory, FromConfig: true, NoAutoRestart: true})
	if err != nil {
		// One that ran and ended has output to save. This connection has no
		// session, so the short name finds it.
		if _, perr := h.c.ProcStatus(name); perr == nil {
			h.procs[name] = name
		}
		return fmt.Errorf("the script %s did not start: %w", name, err)
	}
	h.procs[name], _ = r["process_id"].(string)
	return nil
}

// died names a started script that ended with an error. One that finished with
// exit code 0 did its work, such as a build or a migration.
func (h *host) died() error {
	for name, id := range h.procs {
		st, err := h.c.ProcStatus(id)
		if err != nil {
			return fmt.Errorf("the script %s cannot be watched: %w", name, err)
		}
		if code, ended := st["exit_code"].(float64); ended && code != 0 {
			return fmt.Errorf("the script %s ended with exit code %d", name, int(code))
		}
	}
	return nil
}

// saveOutput writes what each script printed to <dir>/<script>.log.
func (h *host) saveOutput(dir string) error {
	var errs []error
	for name, id := range h.procs {
		text, err := h.c.ProcOutput(id, protocol.OutputFilter{})
		if err == nil {
			err = os.WriteFile(filepath.Join(dir, url.PathEscape(name)+".log"), []byte(text), 0o600)
		}
		if err != nil {
			errs = append(errs, fmt.Errorf("the output of the script %s was not saved: %w", name, err))
		}
	}
	return errors.Join(errs...)
}

// answers reports whether something already listens on the app's address.
func answers(ctx context.Context, app string) bool {
	u, err := url.Parse(app)
	if err != nil {
		return false
	}
	port := u.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443"}[u.Scheme]
	}
	d := net.Dialer{Timeout: 2 * time.Second}
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(u.Hostname(), port))
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// awaitApp waits until the app answers below 500 on its ready path.
func (h *host) awaitApp(ctx context.Context, ci *config.CIConfig) error {
	limit := time.Duration(ci.ReadyTimeout) * time.Second
	ctx, cancel := context.WithTimeoutCause(ctx, limit, fmt.Errorf("the app did not come up on %s within %s", ci.App+ci.Ready, limit))
	defer cancel()
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	last := "nothing answered"
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, ci.App+ci.Ready, nil)
		if err != nil {
			return err
		}
		if resp, err := client.Do(req); err == nil {
			resp.Body.Close()
			if resp.StatusCode < 500 {
				return h.died()
			}
			last = "it answered " + resp.Status
		}
		if err := h.died(); err != nil {
			return err
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("%w: %s", context.Cause(ctx), last)
		case <-tick.C:
		}
	}
}

// playbook runs one playbook to its end.
func (h *host) playbook(ctx context.Context, p config.CIPlaybook) Item {
	it := Item{Kind: "playbook", Name: p.Name, Service: p.Service, Seed: p.Seed}
	began := time.Now()
	rep, err := h.playbookReport(ctx, p)
	it.Millis = time.Since(began).Milliseconds()
	if rep != nil {
		it.Service, it.Seed, it.Steps, it.Reason = rep.Service, rep.Seed, rep.Steps, rep.Reason
		for _, c := range rep.Checks {
			it.Checks = append(it.Checks, playbookCheck(c))
		}
	}
	switch {
	case ctx.Err() != nil:
		it.Reason = "the run was stopped before the playbook ended"
		it.settle(Incomplete)
	case err != nil:
		it.Reason = err.Error()
		it.settle(CouldNotRun)
	default:
		it.settle(playbookResult(rep.Result))
	}
	return it
}

// playbookLimit is longer than a playbook may take (mocks stops it after 10
// minutes): past it the daemon itself is stuck.
const playbookLimit = 11 * time.Minute

func (h *host) playbookReport(ctx context.Context, p config.CIPlaybook) (*mocks.Report, error) {
	r, err := h.c.Mocks("RUN", h.scope, map[string]any{"id": p.Name, "service": p.Service, "seed": p.Seed})
	for deadline := time.Now().Add(playbookLimit); ; {
		if err != nil {
			return nil, err
		}
		b, err2 := json.Marshal(r)
		if err2 != nil {
			return nil, err2
		}
		rep := &mocks.Report{}
		if err := json.Unmarshal(b, rep); err != nil {
			return nil, err
		}
		if rep.Playbook != p.Name {
			return nil, fmt.Errorf("agnt answered with the report of %q", rep.Playbook)
		}
		if rep.Result != "running" || ctx.Err() != nil {
			return rep, nil
		}
		if time.Now().After(deadline) {
			return rep, fmt.Errorf("the playbook did not end within %s", playbookLimit)
		}
		// Short, so that an interrupted run ends soon.
		r, err = h.c.Mocks("REPORT", h.scope, map[string]any{"wait_ms": 2000})
	}
}

// playbookResult reads the result of a mocks.Report. What it does not know
// could not run.
func playbookResult(s string) Result {
	switch s {
	case "passed":
		return Passed
	case "failed":
		return Failed
	case "incomplete", "stopped", "running":
		return Incomplete
	}
	return CouldNotRun
}

func playbookCheck(c mocks.Check) Check {
	out := Check{Name: c.Name, Detail: strings.Join(nonEmpty(c.Why, c.Saw), "\nSaw: ")}
	switch {
	case c.Result == "passed":
		out.Result, out.Detail = Passed, c.Saw
	case c.Result == "failed":
		out.Result = Failed
	case c.Result == "not_checked" && c.NotApplicable:
		out.Result = NotApplicable
	case c.Result == "not_checked":
		out.Result = Incomplete
	default:
		out.Result = CouldNotRun
	}
	return out
}

func nonEmpty(parts ...string) []string {
	var out []string
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}
