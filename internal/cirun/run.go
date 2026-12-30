// Package cirun is `agnt ci run`: it plays the failure playbooks and recorded
// replays that a project's ci block names against the running app, and leaves a
// report and an exit code for a build job. docs/ci.md is its user's guide.
package cirun

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	stdlog "log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/standardbeagle/agnt/internal/replaytest"
)

// Options is one run.
type Options struct {
	Dir string // the project
	// License authorizes the run once, before anything starts. Its texts go
	// to the build log and the report, so they must name no person or key.
	License func() (notice string, err error)
	JSON    bool // print report.json to Out instead of the summary

	// replayer builds the browser lane; tests replace it.
	replayer func(app string) replaytest.SeedRunner
}

// Run plays everything and returns the exit code: 0 when every selected item
// ran to its end and passed, 2 could not run, 1 a check failed, 3 incomplete.
func (o Options) Run(ctx context.Context, out, log io.Writer) int {
	began := time.Now()
	rep := &Report{ID: runID(began), Started: began.UTC().Format(time.RFC3339), Items: []Item{}}
	dir := filepath.Join(o.Dir, ".agnt", "ci", "runs", rep.ID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fmt.Fprintln(log, "agnt ci run: the report has no place to go:", err)
		return CouldNotRun.ExitCode()
	}
	said := Passed
	if err := o.play(ctx, rep, dir, log); err != nil {
		said, rep.Problem = CouldNotRun, err.Error()
	}
	if ctx.Err() != nil {
		said, rep.Problem = Incomplete, "the run was stopped before it ended"
	}
	rep.Millis = time.Since(began).Milliseconds()
	rep.settle(said)
	data, err := save(rep, dir)
	if err != nil {
		fmt.Fprintln(log, "agnt ci run: the report could not be written:", err)
		return CouldNotRun.ExitCode()
	}
	if o.JSON {
		_, err = out.Write(data)
	} else {
		rep.print(out)
	}
	if err != nil {
		fmt.Fprintln(log, "agnt ci run: the report could not be printed:", err)
		return CouldNotRun.ExitCode()
	}
	fmt.Fprintln(log, "Report:", dir)
	return rep.ExitCode
}

func runID(at time.Time) string {
	b := make([]byte, 3)
	_, _ = rand.Read(b) // never fails
	return at.UTC().Format("20060102-150405-") + hex.EncodeToString(b)
}

func save(rep *Report, dir string) ([]byte, error) {
	data, err := rep.JSON()
	if err != nil {
		return nil, err
	}
	junit, err := rep.JUnit()
	if err != nil {
		return nil, err
	}
	return data, errors.Join(
		os.WriteFile(filepath.Join(dir, "report.json"), data, 0o600),
		os.WriteFile(filepath.Join(dir, "junit.xml"), junit, 0o600))
}

// play fills in rep.Items. An error means the run could not start; items that
// did not run say so.
func (o Options) play(ctx context.Context, rep *Report, dir string, log io.Writer) (err error) {
	ci, err := loadConfig(o.Dir)
	if err != nil {
		return err
	}
	for _, p := range ci.Playbooks {
		rep.Items = append(rep.Items, Item{Kind: "playbook", Name: p.Name, Service: p.Service, Seed: p.Seed, Result: Incomplete, Reason: "it did not run"})
	}
	for _, name := range ci.Replays {
		rep.Items = append(rep.Items, Item{Kind: "replay", Name: name, Result: Incomplete, Reason: "it did not run"})
	}
	if len(rep.Items) == 0 {
		return nil // settle says so
	}
	warn := func(texts ...string) {
		for _, text := range nonEmpty(texts...) {
			rep.Warnings = append(rep.Warnings, text)
			fmt.Fprintln(log, "agnt ci run:", text)
		}
	}
	notice, err := o.License()
	if err != nil {
		return err
	}
	warn(notice)
	if len(ci.Scripts) > 0 && answers(ctx, ci.App) {
		return fmt.Errorf("something already answers on %s, and would be tested in place of this build. Stop it first", ci.App)
	}
	restore, err := daemonLog(filepath.Join(dir, "agnt.log"))
	if err != nil {
		return err
	}
	defer restore()
	h, err := openHost(o.Dir)
	if err != nil {
		return err
	}
	defer func() {
		err = errors.Join(err, h.saveOutput(dir))
		if cerr := h.close(); cerr != nil {
			fmt.Fprintln(log, "agnt ci run: stopping what it started:", cerr)
		}
	}()
	if len(ci.Playbooks) > 0 || ci.mocked {
		if err := h.startMocks(); err != nil {
			return err
		}
	}
	for _, s := range ci.Scripts {
		if err := h.startScript(s); err != nil {
			return err
		}
	}
	overridden, err := h.logged("mocks_env_overridden", "mocks_unreachable_from_windows")
	if err != nil {
		return err
	}
	warn(overridden...)
	if err := h.awaitApp(ctx, ci.CIConfig); err != nil {
		return err
	}
	for i := range rep.Items {
		if ctx.Err() != nil {
			return nil // Run says so
		}
		it := &rep.Items[i]
		if it.Kind == "playbook" {
			*it = h.playbook(ctx, ci.Playbooks[i])
		} else {
			*it = o.replay(ctx, it.Name, ci.App, dir)
		}
	}
	return h.died() // an app that crashed on the way did not pass
}

// daemonLog sends the daemon's log lines, which go to the process's logger, to
// a file of the run.
func daemonLog(path string) (restore func(), err error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	before := stdlog.Writer()
	stdlog.SetOutput(f)
	return func() { stdlog.SetOutput(before); f.Close() }, nil
}

type loaded struct {
	*config.CIConfig
	mocked bool
}

func loadConfig(dir string) (*loaded, error) {
	cfg, err := config.LoadAllowedConfig(dir)
	switch {
	case errors.Is(err, config.ErrConfigNew), errors.Is(err, config.ErrConfigChanged):
		return nil, fmt.Errorf("this .agnt.kdl is not approved here (%w). Run `agnt allow %s` as a step of the job, before this one", err, platform.ShellQuote(dir))
	case err != nil:
		return nil, err
	case cfg.CI == nil:
		return nil, errors.New("there is no ci block in .agnt.kdl, so there is nothing to run")
	}
	return &loaded{cfg.CI, cfg.Mocks.IsEnabled()}, nil
}

// replay plays one recorded scenario. Unlike the replaytest tool it never
// writes to the scenario: a step without a baseline is not tested.
func (o Options) replay(ctx context.Context, name, app, dir string) Item {
	it := Item{Kind: "replay", Name: name}
	began := time.Now()
	stepless := errors.New("the scenario has no steps, so it tests nothing")
	empty := false
	var unchecked []string // steps that look at nothing
	res, err := replaytest.NewStore(o.Dir).Replay(ctx, name, replaytest.ReplayOptions{
		Runner: func(sc *replaytest.Scenario) (replaytest.SeedRunner, *replaytest.Auth, error) {
			if len(sc.Steps) == 0 {
				empty = true
				return nil, nil, stepless
			}
			for _, s := range sc.Steps {
				if len(s.DOMSkeleton) == 0 && len(s.Assertions) == 0 {
					unchecked = append(unchecked, strconv.Itoa(s.Index))
				}
			}
			return o.browser(app), nil, nil
		},
		Finish: func(*replaytest.Scenario, replaytest.Content, bool) (bool, error) { return false, nil },
	})
	it.Millis = time.Since(began).Milliseconds()
	said := Passed
	switch {
	case ctx.Err() != nil:
		said, it.Reason = Incomplete, "the run was stopped before the replay ended"
	case empty:
		said, it.Reason = Incomplete, stepless.Error()
	case err != nil:
		said, it.Reason = CouldNotRun, err.Error()
	default:
		it.Checks = replayChecks(res, unchecked)
		if werr := os.WriteFile(filepath.Join(dir, name+".replay.json"), res.ReportJSON, 0o600); werr != nil {
			said, it.Reason = CouldNotRun, "its report could not be written: "+werr.Error()
		}
	}
	it.settle(said)
	return it
}

func (o Options) browser(app string) replaytest.SeedRunner {
	if o.replayer != nil {
		return o.replayer(app)
	}
	d := replaytest.NewDriver("")
	d.NoSandbox = replaytest.NoSandboxFromEnv()
	// Scripts and styles come from this build, not from the address the
	// scenario was recorded on.
	d.StaticBaseURL = app
	d.StepErrorsFail = true
	d.FailOnUnused = true
	return d
}

const baselineCheck = "every step has a page baseline"

func replayChecks(res *replaytest.ReplayResult, unchecked []string) []Check {
	var out []Check
	for _, s := range res.Report.Seeds {
		c := Check{Name: s.Preset, Result: Passed}
		if !s.Passed {
			c.Result, c.Detail = Failed, strings.Join(s.Failures, "\n")
		}
		out = append(out, c)
	}
	for _, e := range res.Report.Crashes {
		out = append(out, Check{Name: "no error on " + e.Route, Result: Failed, Detail: e.Error})
	}
	// A page without its scripts and styles can still have the recorded text.
	if st := res.Report.StaticAssets; st != nil {
		why := st.Missing
		if st.Refused > 0 {
			why = append(why, fmt.Sprintf("%d refused with status %d", st.Refused, st.RefusedStatus))
		}
		if st.Unreachable > 0 {
			why = append(why, fmt.Sprintf("%d not answered: %s", st.Unreachable, st.UnreachableBy))
		}
		out = append(out, Check{Name: "the app serves the page's scripts and styles", Result: Failed, Detail: strings.Join(why, "\n")})
	}
	const again = "Replay the scenario once with the replaytest tool and commit its file"
	switch {
	case len(unchecked) > 0:
		out = append(out, Check{Name: baselineCheck, Result: Incomplete,
			Detail: "these steps have nothing to be compared with: " + strings.Join(unchecked, ", ") + ". " + again + ". A page without headings, buttons, links or fields gives no baseline: end the recording before it"})
	case res.OtherBaselines:
		out = append(out, Check{Name: baselineCheck, Result: Incomplete, Detail: "a step has nothing to be compared with. " + again})
	}
	return out
}
