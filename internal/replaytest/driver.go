package replaytest

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/chromedp"

	cdp "github.com/standardbeagle/agnt/internal/chromedp"
)

// errCollectorJS installs a tiny window.__rt_errors collector. It runs as a
// second addScriptToEvaluateOnNewDocument so uncaught errors and rejected
// promises are captured before any app code runs.
const errCollectorJS = `window.__rt_errors=[];` +
	`window.addEventListener('error',function(e){window.__rt_errors.push(String(e.message));});` +
	`window.addEventListener('unhandledrejection',function(e){window.__rt_errors.push(String(e.reason));});`

// Driver runs the chromedp seed lane: it intercepts the page's requests over
// CDP and answers them from the scenario (fetch_replay.go), drives a
// Scenario's Steps, evaluates Assertions, captures JS errors, and returns a
// *Report.
type Driver struct {
	proxyURL string
	// Live drives the scenario against the real backend: nothing is
	// intercepted, so every request goes to the network. It compares DOM
	// signatures the scenario already has and never captures one, so a flaky
	// live run cannot become the baseline. Used by Compare's live lane.
	Live bool
	// StepErrorsFail turns a step that cannot run (its element never
	// appeared, a navigation failed) into a failed run instead of an error,
	// so a flaky backend is measured rather than aborting the measurement.
	// Starting the browser or injecting the bundle still fails with an error.
	// A fuzz preset lane always counts such a step as a failure: the preset
	// broke the page on purpose.
	StepErrorsFail bool
	// AssertWait bounds how long a step's assertions (and its DOM signature)
	// may take to hold, and how long a click, input or submit waits for its
	// element; zero means DefaultAssertWait. A step whose checks still fail
	// then ends the run.
	AssertWait time.Duration
	// NoSandbox launches Chrome with --no-sandbox. Set only from an explicit
	// opt-in (the replaytest tool's chrome_no_sandbox, or
	// AGNT_CHROME_NO_SANDBOX=1; see ChromeNoSandboxEnv).
	NoSandbox bool
	// StaticBaseURL, when set, is where static assets (scripts, styles,
	// images, fonts) are fetched from during replay, in place of the
	// scenario's BaseURL: a static server for the built front end, so replay
	// needs no app server at all. For a scenario recorded without documents
	// it serves documents too.
	StaticBaseURL string
}

// ChromeNoSandboxEnv is the environment variable that opts replaytest's
// headless Chrome into --no-sandbox, for CI hosts where the sandbox cannot
// start. Only the exact value "1" turns it on.
const ChromeNoSandboxEnv = "AGNT_CHROME_NO_SANDBOX"

// NoSandboxFromEnv reports whether ChromeNoSandboxEnv is set to "1".
func NoSandboxFromEnv() bool { return os.Getenv(ChromeNoSandboxEnv) == "1" }

// withSandboxHint adds the opt-in to a Chrome start failure caused by a
// sandbox the host cannot provide, so the caller learns the fix from the
// error instead of from Chrome's stack trace.
func withSandboxHint(err error) error {
	if err == nil || !strings.Contains(err.Error(), "No usable sandbox") {
		return err
	}
	return fmt.Errorf("%w — Chrome's sandbox cannot start on this host (AppArmor restricting unprivileged user namespaces, or Chrome running as root in a container). "+
		"If the host is a disposable CI runner, opt in with chrome_no_sandbox: true or %s=1", err, ChromeNoSandboxEnv)
}

// NewDriver returns a seed-lane driver. proxyURL may be "" (the default: replay
// answers requests itself); when set, it is the proxy's address (not its id —
// the caller resolves that) and the chromedp session is routed through it.
func NewDriver(proxyURL string) *Driver {
	return &Driver{proxyURL: proxyURL}
}

// RunSeed serves the scenario's recordings to the page (with the given fuzz
// preset applied to data responses), drives the scenario's steps once, and
// records a single SeedResult labeled by preset ("baseline" when preset=="").
// It fails fast on browser errors. A request replay could not answer fails the
// run, named in its failures.
//
// The baseline lane owns the DOM signatures: a step that carries one is
// compared against it, and a step that carries none has the observed signature
// written into sc as its baseline (counted in Report.BaselineCaptured — the
// caller persists sc). Fuzz presets mutate responses, so their DOM is expected
// to differ and is not compared.
func (d *Driver) RunSeed(ctx context.Context, sc *Scenario, preset string) (*Report, error) {
	// The clock covers what a CI job pays for: browser start, every step and
	// its settle, and teardown.
	started := time.Now()
	var rs *replayServer
	if !d.Live {
		if preset != "" {
			if _, ok := Preset(preset); !ok {
				return nil, fmt.Errorf("unknown preset %q", preset)
			}
		}
		var staticBase *url.URL
		if d.StaticBaseURL != "" {
			u, err := url.Parse(d.StaticBaseURL)
			if err != nil || u.Scheme == "" || u.Host == "" {
				return nil, fmt.Errorf("static base url %q is not an absolute URL", d.StaticBaseURL)
			}
			staticBase = u
		}
		rs = newReplayServer(sc, preset, staticBase)
	}

	rep := NewReport(sc.Name)

	label := preset
	switch {
	case d.Live:
		label = "live"
	case label == "":
		label = "baseline"
	}

	sess := cdp.NewSession(cdp.SessionConfig{
		ID:        "replay-seed-" + label,
		Headless:  true,
		ProxyURL:  d.proxyURL,
		Timeout:   30 * time.Second,
		NoSandbox: d.NoSandbox,
	})
	if err := sess.Start(ctx); err != nil {
		return nil, withSandboxHint(fmt.Errorf("start chromedp session: %w", err))
	}
	stopped := false
	stop := func() {
		if stopped {
			return
		}
		stopped = true
		stopCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = sess.Stop(stopCtx)
	}
	defer stop()

	// Intercept requests and install the error collector BEFORE navigation,
	// so the first document is already served from the recording.
	if rs != nil {
		if err := rs.enable(sess.Context()); err != nil {
			return nil, fmt.Errorf("enable request interception: %w", err)
		}
	}
	if err := sess.Run(chromedp.ActionFunc(func(ctx context.Context) error {
		_, err := page.AddScriptToEvaluateOnNewDocument(errCollectorJS).Do(ctx)
		return err
	})); err != nil {
		return nil, fmt.Errorf("install error collector: %w", err)
	}

	var failures []string
	currentRoute := sc.BaseURL

	// A scenario that does not open with a navigate (hand-written, or recorded
	// before the recorder emitted one) would act on a blank page.
	if len(sc.Steps) > 0 && sc.Steps[0].Kind != StepNavigate {
		if err := sess.Run(chromedp.Navigate(sc.BaseURL)); err != nil {
			if !d.StepErrorsFail {
				return nil, fmt.Errorf("navigate %s: %w", sc.BaseURL, err)
			}
			failures = append(failures, fmt.Sprintf("navigate %s: %v", sc.BaseURL, err))
		}
	}

	// The baseline lane compares DOM skeletons and records missing ones; the
	// live lane only compares; fuzz lanes do neither (their DOM should differ).
	compareSig := preset == "" || d.Live
	captureSig := preset == "" && !d.Live
	for i := range sc.Steps {
		step := &sc.Steps[i]
		hadSkeleton := len(step.DOMSkeleton) > 0
		route, stepFailures, err := d.runStep(sess, sc, step, compareSig, captureSig)
		if err != nil {
			// A fuzz preset mutates the responses on purpose, so a page that
			// can no longer be driven is what the preset found: a failed
			// seed, not a broken replay.
			if !d.StepErrorsFail && preset == "" {
				return nil, err
			}
			failures = append(failures, fmt.Sprintf("step %d: %v", step.Index, err))
			break
		}
		if !hadSkeleton && len(step.DOMSkeleton) > 0 {
			rep.BaselineCaptured++
		}
		if route != "" {
			currentRoute = route
		}
		failures = append(failures, stepFailures...)
		// A step's checks are what the next step needs (a recorded step
		// asserts that the element the next one acts on is present). Once
		// they have failed for the whole AssertWait, the next action can
		// only wait out the browser timeout, so the run ends here, failed.
		if len(stepFailures) > 0 {
			if rest := len(sc.Steps) - i - 1; rest > 0 {
				failures = append(failures, fmt.Sprintf("step %d: checks failed; %d remaining step(s) not run", step.Index, rest))
			}
			break
		}
	}

	// A request replay could not answer is the run's failure, named; a
	// speculative prefetch it could not answer is only a note.
	var notes []string
	if rs != nil {
		failures = append(failures, rs.Failures()...)
		notes = rs.Notes()
	}

	// Collect JS errors accumulated across the run.
	var jsErrors []string
	if err := sess.Run(chromedp.Evaluate(`window.__rt_errors || []`, &jsErrors)); err != nil {
		return nil, fmt.Errorf("read js errors: %w", err)
	}
	for _, e := range jsErrors {
		rep.AddCrash(currentRoute, "", e)
	}

	stop()
	rep.AddSeedResult(label, len(failures) == 0 && len(jsErrors) == 0, failures)
	rep.Seeds[len(rep.Seeds)-1].DurationMs = time.Since(started).Milliseconds()
	rep.Seeds[len(rep.Seeds)-1].Notes = notes
	return rep, nil
}

// runStep performs a single step's action, settles the DOM, recomputes the
// DOM skeleton, and evaluates the step's assertions. It returns the route after
// the action (non-empty only for navigate), and any assertion failure strings.
// With compareSig set it checks the step's DOM skeleton; with captureSig set
// it records one into step when it has none.
func (d *Driver) runStep(sess *cdp.AutomationSession, sc *Scenario, step *Step, compareSig, captureSig bool) (route string, failures []string, err error) {
	// An element action waits for its element to appear. It gets the same
	// bound as a check (AssertWait), not the browser's 30s action timeout:
	// an element that has not appeared by then is a failed step.
	wait := d.AssertWait
	if wait <= 0 {
		wait = DefaultAssertWait
	}
	switch step.Kind {
	case StepNavigate:
		route = joinURL(sc.BaseURL, step.Selector)
		if err = sess.Run(chromedp.Navigate(route)); err != nil {
			return "", nil, fmt.Errorf("navigate %s: %w", route, err)
		}
	case StepClick:
		if err = sess.RunWithTimeout(wait, chromedp.Click(step.Selector, chromedp.ByQuery)); err != nil {
			return "", nil, fmt.Errorf("click %s: %w", step.Selector, err)
		}
	case StepInput:
		// Value is the field's whole recorded content, so replace, not append.
		// chromedp.Clear fails on an empty <textarea> ("node does not have
		// child #text node"), so the field is emptied in the page instead,
		// through the prototype's value setter so React-style controlled
		// inputs see the change.
		if err = sess.RunWithTimeout(wait, chromedp.WaitVisible(step.Selector, chromedp.ByQuery), chromedp.Evaluate(clearFieldJS(step.Selector), nil), chromedp.SendKeys(step.Selector, step.Value, chromedp.ByQuery)); err != nil {
			return "", nil, fmt.Errorf("input %s: %w", step.Selector, err)
		}
	case StepSubmit:
		if err = d.submit(sess, sc, step, wait); err != nil {
			return "", nil, err
		}
	default:
		return "", nil, fmt.Errorf("unknown step kind %q", step.Kind)
	}

	// Wait for the DOM to settle: body ready, then a short async-network drain.
	if err = sess.Run(chromedp.WaitReady("body", chromedp.ByQuery)); err != nil {
		return "", nil, fmt.Errorf("wait body: %w", err)
	}
	if err = sess.Run(chromedp.Sleep(300 * time.Millisecond)); err != nil {
		return "", nil, fmt.Errorf("settle: %w", err)
	}

	// The page reaches the asserted state when its data arrives: instantly
	// from the replay worker, after real round trips live. Checking once after
	// a fixed settle failed every live run whose API took longer than the
	// settle, so the check is retried until it holds or AssertWait runs out.
	// A skeleton the scenario already has is part of the check; a missing one
	// is captured once the assertions hold and the page has stopped changing.
	threshold := sc.domThreshold()
	check := func() []string {
		fs := d.evalAssertions(sess, *step)
		if compareSig && len(step.DOMSkeleton) > 0 {
			if got, e := d.domSkeleton(sess); e != nil {
				fs = append(fs, fmt.Sprintf("dom skeleton: read body: %v", e))
			} else if diff := CompareSkeleton(step.DOMSkeleton, got); !diff.OK(threshold) {
				fs = append(fs, "dom skeleton changed: "+diff.String(threshold))
			}
		}
		return fs
	}
	deadline := time.Now().Add(wait)
	for {
		failures = check()
		if len(failures) == 0 || !time.Now().Before(deadline) {
			break
		}
		if err = sess.Run(chromedp.Sleep(assertPollInterval)); err != nil {
			return "", nil, fmt.Errorf("settle: %w", err)
		}
	}
	if captureSig && len(step.DOMSkeleton) == 0 && len(failures) == 0 {
		got, e := d.settledSkeleton(sess, deadline)
		if e != nil {
			failures = append(failures, fmt.Sprintf("dom skeleton: read body: %v", e))
		} else {
			step.DOMSkeleton = got
			// A scenario saved with an exact hash moves to a skeleton.
			step.DOMSignature = ""
		}
	}
	return route, failures, nil
}

// submit replays one user submit so the page's own handlers run: a click on
// the recorded submitter (its click handlers, then the form's submit event),
// or, for a form submitted with Enter, form.requestSubmit(), which fires the
// submit event a framework listens for. chromedp.Submit calls form.submit(),
// which fires no submit event: a React onSubmit never ran and the browser
// posted the form natively, reloading the page.
//
// A scenario recorded before submits were one step has the click and the
// submit as two: the click already submitted, so the submit step only
// settles and checks (submittedByPreviousClick).
func (d *Driver) submit(sess *cdp.AutomationSession, sc *Scenario, step *Step, wait time.Duration) error {
	if step.Submitter != "" {
		if err := sess.RunWithTimeout(wait, chromedp.Click(step.Submitter, chromedp.ByQuery)); err != nil {
			return fmt.Errorf("submit %s (click %s): %w", step.Selector, step.Submitter, err)
		}
		return nil
	}
	if submittedByPreviousClick(sc, step) {
		return nil
	}
	var res string
	expr := fmt.Sprintf(`(function(){var f=document.querySelector(%s);`+
		`if(!f)return 'missing';if(f.tagName!=='FORM'&&f.form)f=f.form;if(!f||f.tagName!=='FORM')return 'not a form';`+
		`if(typeof f.requestSubmit==='function'){f.requestSubmit();}else{f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));}return 'ok';})()`,
		jsString(step.Selector))
	if err := sess.RunWithTimeout(wait, chromedp.WaitReady(step.Selector, chromedp.ByQuery), chromedp.Evaluate(expr, &res)); err != nil {
		return fmt.Errorf("submit %s: %w", step.Selector, err)
	}
	if res != "ok" {
		return fmt.Errorf("submit %s: %s", step.Selector, res)
	}
	return nil
}

// submittedByPreviousClick reports whether step is the second half of a
// legacy click+submit pair: the step before it clicked an element inside
// this form.
func submittedByPreviousClick(sc *Scenario, step *Step) bool {
	for i := range sc.Steps {
		if &sc.Steps[i] != step {
			continue
		}
		if i == 0 {
			return false
		}
		prev := sc.Steps[i-1]
		return prev.Kind == StepClick && strings.HasPrefix(prev.Selector, step.Selector+" ")
	}
	return false
}

// DefaultAssertWait bounds how long a step's assertions may take to hold.
const DefaultAssertWait = 5 * time.Second

// assertPollInterval is the gap between assertion checks while waiting.
const assertPollInterval = 100 * time.Millisecond

// domSkeleton reads the current body's structural skeleton.
func (d *Driver) domSkeleton(sess *cdp.AutomationSession) ([]string, error) {
	var html string
	if err := sess.Run(chromedp.OuterHTML("body", &html, chromedp.ByQuery)); err != nil {
		return nil, err
	}
	return DOMSkeleton(html), nil
}

// skeletonSettleReads bounds the reads settledSkeleton takes.
const skeletonSettleReads = 8

// settledSkeleton captures a baseline skeleton from a page that has stopped
// changing: it reads until two consecutive reads agree. A page still changing
// when the reads (or the step's deadline, with at least two reads) run out
// keeps only what its last two reads share, so a widget that comes and goes
// is not part of the baseline.
func (d *Driver) settledSkeleton(sess *cdp.AutomationSession, deadline time.Time) ([]string, error) {
	last, err := d.domSkeleton(sess)
	if err != nil {
		return nil, err
	}
	stable := last
	for i := 1; i < skeletonSettleReads; i++ {
		if err := sess.Run(chromedp.Sleep(skeletonSettleGap)); err != nil {
			return nil, err
		}
		cur, err := d.domSkeleton(sess)
		if err != nil {
			return nil, err
		}
		if equalSkeleton(last, cur) {
			return cur, nil
		}
		stable = stableSkeleton(last, cur)
		last = cur
		if !time.Now().Before(deadline) {
			break
		}
	}
	return stable, nil
}

// skeletonSettleGap is the pause between baseline reads.
const skeletonSettleGap = 250 * time.Millisecond

// evalAssertions evaluates a step's assertions against the live DOM and returns
// a failure string per failed assertion. Masked assertions are skipped.
func (d *Driver) evalAssertions(sess *cdp.AutomationSession, step Step) []string {
	var failures []string
	for _, a := range step.Assertions {
		switch a.Type {
		case AssertText:
			if a.Mask {
				continue
			}
			var got string
			expr := fmt.Sprintf(
				`(function(){var el=document.querySelector(%s);return el?(el.textContent||''):null;})()`,
				jsString(a.Selector))
			if err := sess.Run(chromedp.Evaluate(expr, &got)); err != nil {
				failures = append(failures, fmt.Sprintf("assert text %s: eval error: %v", a.Selector, err))
				continue
			}
			if got != a.Expect {
				failures = append(failures, fmt.Sprintf("assert text %s: want %q got %q", a.Selector, a.Expect, got))
			}
		case AssertPresent:
			var present bool
			expr := fmt.Sprintf(`(document.querySelector(%s) !== null)`, jsString(a.Selector))
			if err := sess.Run(chromedp.Evaluate(expr, &present)); err != nil {
				failures = append(failures, fmt.Sprintf("assert present %s: eval error: %v", a.Selector, err))
				continue
			}
			if !present {
				failures = append(failures, fmt.Sprintf("assert present %s: element missing", a.Selector))
			}
		default:
			failures = append(failures, fmt.Sprintf("unknown assertion type %q on %s", a.Type, a.Selector))
		}
	}
	return failures
}

// joinURL joins a base URL with a step selector treated as a path/href. A blank
// or "/" selector yields the base URL unchanged.
func joinURL(base, sel string) string {
	if sel == "" || sel == "/" {
		return base
	}
	if strings.HasPrefix(sel, "http://") || strings.HasPrefix(sel, "https://") {
		return sel
	}
	return strings.TrimRight(base, "/") + "/" + strings.TrimLeft(sel, "/")
}

// jsString returns a JSON-quoted JS string literal safe for embedding in an
// evaluated expression.
func jsString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

// clearFieldJS empties an input or textarea the way a user would: through the
// element prototype's value setter, then an input event, so framework state
// (React's value tracker) follows.
func clearFieldJS(selector string) string {
	sel, _ := json.Marshal(selector)
	return `(() => {
  const el = document.querySelector(` + string(sel) + `);
  if (!el || !("value" in el) || el.value === "") return true;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, "value").set;
  set.call(el, "");
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`
}
