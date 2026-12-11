package replaytest

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/chromedp"

	cdp "github.com/standardbeagle/agnt/internal/chromedp"
)

// errCollectorJS gives each document a window.__rt_errors list for errors
// that are not exceptions (the worker bundle reports a broken service worker
// there). Exceptions and rejections come from the browser (page_errors.go).
const errCollectorJS = `window.__rt_errors=window.__rt_errors||[];`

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
	// Auth is the run's credentials (auth.go): cookies and localStorage in
	// both lanes, request headers to the app's origin in the live lane and,
	// in replay, on static assets fetched live from that origin.
	// Every value is redacted from the run's failures, notes and errors.
	Auth *Auth
	// ChromePath is the Chrome or Chromium binary to run; empty uses
	// AGNT_CHROME (ChromePathEnv), else the first Chrome on PATH.
	ChromePath string
	// FailOnUnused fails a replay run that left a recording unused
	// (unused.go), and a run of either lane in which a step's expected
	// requests never came (expect.go). Off, the run lists them and says so
	// in a note.
	FailOnUnused bool
}

// ChromePathEnv names the environment variable that points replaytest at a
// Chrome or Chromium binary (a Playwright-installed Chromium, Chrome for
// Testing) when none is on PATH.
const ChromePathEnv = "AGNT_CHROME"

// replayDisabledFeatures are the Chrome features a replay session turns off:
// Local Network Access (and its Private Network Access predecessors, for an
// older Chrome), which judges a page replay served as public. See RunSeed.
var replayDisabledFeatures = []string{"LocalNetworkAccessChecks", "BlockInsecurePrivateNetworkRequests", "PrivateNetworkAccessSendPreflights"}

// replayPreferences is the profile a replay browser starts with: Chrome's
// "Preload pages" setting off (net.network_prediction_options 2, "no
// preloading"). Speculation rules prefetch and prerender in the browser
// process, outside the page's Fetch interception, so with preloading on a
// page that carries them (WordPress 6.8+ writes them on every page) loads
// later pages from the live server and the navigation is served from that
// prefetch: the recordings go unused and the run still passes. The setting
// is the documented switch for every kind of preloading; Chrome reports an
// attempt it stops as PrefetchNotEligiblePreloadingDisabled.
var replayPreferences = `{"net":{"network_prediction_options":2}}`

// newReplayProfile writes a Chrome profile directory with replayPreferences.
// The caller removes it once the browser has stopped.
func newReplayProfile() (string, error) {
	dir, err := os.MkdirTemp("", "agnt-replay-profile-")
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Join(dir, "Default"), 0o700); err != nil {
		_ = os.RemoveAll(dir)
		return "", err
	}
	if err := os.WriteFile(filepath.Join(dir, "Default", "Preferences"), []byte(replayPreferences), 0o600); err != nil {
		_ = os.RemoveAll(dir)
		return "", err
	}
	return dir, nil
}

// chromePath resolves the binary: the driver's ChromePath, else
// AGNT_CHROME, else "" (chromedp's search of PATH).
func (d *Driver) chromePath() (string, error) {
	p := d.ChromePath
	from := "chrome_path"
	if p == "" {
		p, from = os.Getenv(ChromePathEnv), ChromePathEnv
	}
	if p == "" {
		return "", nil
	}
	if fi, err := os.Stat(p); err != nil || fi.IsDir() {
		return "", fmt.Errorf("%s %q is not a Chrome binary: %v", from, p, statErr(err, fi))
	}
	return p, nil
}

func statErr(err error, fi os.FileInfo) string {
	if err != nil {
		return err.Error()
	}
	if fi != nil && fi.IsDir() {
		return "it is a directory"
	}
	return "not found"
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
		rs.auth = d.Auth
	}

	rep := NewReport(sc.Name)

	label := preset
	switch {
	case d.Live:
		label = "live"
	case label == "":
		label = "baseline"
	}

	execPath, err := d.chromePath()
	if err != nil {
		return nil, err
	}
	if err := d.Auth.checkFields(sc); err != nil {
		return nil, err
	}
	var profile string
	if rs != nil {
		if profile, err = newReplayProfile(); err != nil {
			return nil, fmt.Errorf("make the replay browser's profile: %w", err)
		}
		// Deferred before stop, so it runs after the browser has exited.
		defer os.RemoveAll(profile)
	}
	sess := cdp.NewSession(cdp.SessionConfig{
		ID:          "replay-seed-" + label,
		UserDataDir: profile,
		Headless:    true,
		ProxyURL:    d.proxyURL,
		Timeout:     30 * time.Second,
		NoSandbox:   d.NoSandbox,
		ExecPath:    execPath,
		// Replay answers documents itself (Fetch.fulfillRequest), so Chrome
		// cannot tell the page came from a loopback address and treats a
		// request to another loopback or LAN origin (a dev server on another
		// port) as public-to-local: Local Network Access denies it without a
		// prompt. Live, through agnt's loopback proxy, that request is
		// allowed, so replay turns the check off to load what the live page
		// loaded. Browsing sessions keep it.
		DisableFeatures: replayDisabledFeatures,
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
	if d.Auth != nil {
		if err := sess.Run(chromedp.ActionFunc(d.Auth.apply)); err != nil {
			return nil, fmt.Errorf("apply credentials: %v", d.Auth.Redact(err.Error()))
		}
	}
	// After each step, both lanes wait for the requests the recording saw
	// follow it (expect.go): replay counts its answers from the recordings,
	// live the page's own requests, watched from before the first
	// navigation.
	var counter requestCounter
	if rs != nil {
		counter = rs
	} else {
		lr := watchLiveRequests(sess.Context(), sc)
		if err := enableLiveFetch(sess.Context(), lr, d.Auth); err != nil {
			return nil, fmt.Errorf("watch the live page's requests (and add request headers): %v", d.Auth.Redact(err.Error()))
		}
		counter = lr
	}
	docs := watchDocuments(sess.Context())
	pageErrs := watchErrors(sess.Context())

	var failures []string
	currentRoute := sc.BaseURL

	// A scenario that does not open with a navigate (hand-written, or recorded
	// before the recorder emitted one) would act on a blank page.
	if len(sc.Steps) > 0 && sc.Steps[0].Kind != StepNavigate {
		if err := d.navigate(sess, docs, sc.BaseURL); err != nil {
			if !d.StepErrorsFail {
				return nil, err
			}
			failures = append(failures, err.Error())
		}
	}

	// The baseline lane compares DOM skeletons and records missing ones; the
	// live lane only compares; fuzz lanes do neither (their DOM should differ).
	compareSig := preset == "" || d.Live
	captureSig := preset == "" && !d.Live
	// Skeletons this run observed for steps that had none. They become the
	// baseline only if the whole run passes (keepBaselines).
	captured := map[int][]string{}
	// A step's expected request that never came is a failure under
	// FailOnUnused, else a note naming the step.
	var expectFailures, expectNotes []string
	ledger := newExpectLedger()
	settle := func(step *Step) {
		missing, waited := ledger.await(sess.Context(), counter, step)
		if len(missing) == 0 {
			return
		}
		msg := expectedMissingMessage(step, missing, waited, counter)
		if d.FailOnUnused {
			expectFailures = append(expectFailures, msg)
		} else {
			expectNotes = append(expectNotes, msg+" (fail_on_unused: true makes this a failure)")
		}
	}
	for i := range sc.Steps {
		step := &sc.Steps[i]
		route, stepFailures, skel, err := d.runStep(sess, docs, sc, step, compareSig, captureSig, settle)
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
		if len(skel) > 0 {
			captured[i] = skel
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
	failures = append(failures, expectFailures...)
	notes := expectNotes
	var unused []string
	if rs != nil {
		// A request still held (UnmatchedHold) is answered or canceled
		// before the run is judged.
		rs.settle(rs.hold + 2*time.Second)
		failures = append(failures, rs.Failures()...)
		notes = append(notes, rs.Notes()...)
		if st := rs.StaticAssets(); !st.Empty() {
			rep.StaticAssets = &st
		}
		unused = rs.Unused()
		if note := unusedNote(unused, len(sc.Recordings)); note != "" {
			if d.FailOnUnused {
				failures = append(failures, note)
			} else {
				notes = append(notes, note)
			}
		}
	}

	// Page errors from every document of the run; a benign or ignored one
	// is a note. errCollectorJS's list holds the last document's reports.
	var reported []string
	if err := sess.Run(chromedp.Evaluate(`window.__rt_errors || []`, &reported)); err != nil {
		return nil, fmt.Errorf("read js errors: %w", err)
	}
	failing, ignoredNotes := pageErrs.split(sc.IgnoreErrors, currentRoute)
	notes = append(notes, ignoredNotes...)
	jsErrors := 0
	for _, e := range failing {
		rep.AddCrash(e.url, "", e.msg)
		jsErrors++
	}
	for _, msg := range reported {
		if errorIgnored(msg, sc.IgnoreErrors) {
			continue
		}
		rep.AddCrash(currentRoute, "", msg)
		jsErrors++
	}

	stop()
	// No credential value leaves the run.
	failures = d.Auth.RedactAll(failures)
	notes = d.Auth.RedactAll(notes)
	for i := range rep.Crashes {
		rep.Crashes[i].Error = d.Auth.Redact(rep.Crashes[i].Error)
	}
	passed := len(failures) == 0 && jsErrors == 0
	rep.BaselineCaptured, rep.BaselineWithheld = keepBaselines(sc, captured, passed)
	rep.AddSeedResult(label, passed, failures)
	rep.Seeds[len(rep.Seeds)-1].DurationMs = time.Since(started).Milliseconds()
	rep.Seeds[len(rep.Seeds)-1].Notes = notes
	rep.Seeds[len(rep.Seeds)-1].Unused = unused
	if preset == "" {
		rep.UnusedRecordings = unused
	}
	return rep, nil
}

// runStep performs a single step's action, settles the DOM, recomputes the
// DOM skeleton, and evaluates the step's assertions. It returns the route after
// the action (non-empty only for navigate), and any assertion failure strings.
// With compareSig set it checks the step's DOM skeleton; with captureSig set
// it returns the settled skeleton of a step that has none (captured), which
// the caller keeps only if the whole run passes.
func (d *Driver) runStep(sess *cdp.AutomationSession, docs *documentWatch, sc *Scenario, step *Step, compareSig, captureSig bool, settle func(*Step)) (route string, failures []string, captured []string, err error) {
	// An element action waits for its element to appear. It gets the same
	// bound as a check (AssertWait), not the browser's 30s action timeout:
	// an element that has not appeared by then is a failed step.
	wait := d.AssertWait
	if wait <= 0 {
		wait = DefaultAssertWait
	}
	// A click or submit the recording saw load a new document: note the
	// document it starts on, so the wait after it can tell the new one.
	var navFrom string
	nav := step.Navigation
	if nav != nil && (step.Kind == StepClick || step.Kind == StepSubmit) && nav.Kind == NavDocument {
		if navFrom, err = mainLoaderID(sess); err != nil {
			return "", nil, nil, fmt.Errorf("read the page's document before step %d: %w", step.Index, err)
		}
	}
	switch step.Kind {
	case StepNavigate:
		route = joinURL(sc.BaseURL, step.Selector)
		if err = d.navigate(sess, docs, route); err != nil {
			return "", nil, nil, err
		}
	case StepClick:
		q, by := query(step.Selector)
		if err = sess.RunWithTimeout(wait, chromedp.Click(q, by)); err != nil {
			return "", nil, nil, fmt.Errorf("click %s: %w", step.Selector, err)
		}
	case StepInput:
		// Value is the field's whole recorded content, so replace, not append.
		// chromedp.Clear fails on an empty <textarea> ("node does not have
		// child #text node"), so the field is emptied in the page instead,
		// through the prototype's value setter so React-style controlled
		// inputs see the change.
		// A value the call supplied for this field (a password, which is
		// never recorded) replaces the recorded one.
		value := step.Value
		if v, ok := d.Auth.fieldValue(step.Selector); ok {
			value = v
		}
		q, by := query(step.Selector)
		if err = sess.RunWithTimeout(wait, chromedp.WaitVisible(q, by), chromedp.Evaluate(clearFieldJS(step.Selector), nil), chromedp.SendKeys(q, value, by)); err != nil {
			return "", nil, nil, fmt.Errorf("input %s: %w", step.Selector, err)
		}
	case StepSubmit:
		if err = d.submit(sess, sc, step, wait); err != nil {
			return "", nil, nil, err
		}
	default:
		return "", nil, nil, fmt.Errorf("unknown step kind %q", step.Kind)
	}

	// The navigation the step started, when the recording saw one: the next
	// step must act on the new page, not on the old one still showing while
	// the request is in flight. Affirmative: a new main-frame document
	// (another loader id) that has parsed, or the route the recording moved
	// to. A click the recording saw stay on its page does not wait.
	if nav != nil && (step.Kind == StepClick || step.Kind == StepSubmit) {
		if msg := d.waitNavigation(sess, step, navFrom, navigationWait(wait)); msg != "" {
			return "", []string{msg}, nil, nil
		}
	}

	// Wait for the DOM to settle: body ready, then the requests the
	// recording saw follow this step (settle), and at least minSettle.
	if err = sess.Run(chromedp.WaitReady("body", chromedp.ByQuery)); err != nil {
		return "", nil, nil, fmt.Errorf("wait body: %w", err)
	}
	settleStart := time.Now()
	if settle != nil {
		settle(step)
	}
	if rest := minSettle - time.Since(settleStart); rest > 0 {
		if err = sess.Run(chromedp.Sleep(rest)); err != nil {
			return "", nil, nil, fmt.Errorf("settle: %w", err)
		}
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
			return "", nil, nil, fmt.Errorf("settle: %w", err)
		}
	}
	if captureSig && len(step.DOMSkeleton) == 0 && len(failures) == 0 {
		got, e := d.settledSkeleton(sess, deadline)
		if e != nil {
			failures = append(failures, fmt.Sprintf("dom skeleton: read body: %v", e))
		} else {
			captured = got
		}
	}
	return route, failures, captured, nil
}

// navigate loads url and fails, saying why, when the document is answered
// 401 or 403: the page is a sign-in wall, not the app. Chrome reports an
// error status with an empty body only as net::ERR_HTTP_RESPONSE_CODE_FAILURE,
// and one with a body as a success.
func (d *Driver) navigate(sess *cdp.AutomationSession, docs *documentWatch, url string) error {
	docs.reset()
	err := sess.Run(chromedp.Navigate(url))
	if status, at := docs.last(); status == 401 || status == 403 {
		hint := "the live backend wants credentials: pass headers or header_env (an Authorization header), cookies, or storage_state"
		if !d.Live {
			hint = "the recording holds that answer: record again signed in, or edit the recording"
		}
		if d.Live && d.Auth != nil {
			hint = "the credentials given were refused: check they are current and for this app"
		}
		return fmt.Errorf("navigate %s: the server answered %d %s for %s; %s", url, status, http.StatusText(int(status)), at, hint)
	}
	if err != nil {
		return fmt.Errorf("navigate %s: %w", url, err)
	}
	return nil
}

// documentWatch keeps the status of the last document response the page
// got, from the Network domain chromedp enables on every target.
type documentWatch struct {
	mu     sync.Mutex
	status int64
	url    string
}

func watchDocuments(ctx context.Context) *documentWatch {
	w := &documentWatch{}
	chromedp.ListenTarget(ctx, func(ev interface{}) {
		if e, ok := ev.(*network.EventResponseReceived); ok && e.Type == network.ResourceTypeDocument && e.Response != nil {
			// The first document answered after a reset is the
			// navigation's own (a redirect is not a response); iframes
			// load after it.
			w.mu.Lock()
			if w.status == 0 {
				w.status, w.url = e.Response.Status, e.Response.URL
			}
			w.mu.Unlock()
		}
	})
	return w
}

func (w *documentWatch) reset() {
	w.mu.Lock()
	w.status, w.url = 0, ""
	w.mu.Unlock()
}

func (w *documentWatch) last() (int64, string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.status, w.url
}

// keepBaselines writes the skeletons a run captured into sc as the steps'
// baselines, only when the run passed: a run with any failure (an unmatched
// request, a failed check, a JS error) shows a page the app was not meant
// to show, and every healthy run would then be compared against it. It
// returns how many baselines were kept and how many were withheld.
func keepBaselines(sc *Scenario, captured map[int][]string, passed bool) (kept, withheld int) {
	if !passed {
		return 0, len(captured)
	}
	for i, skel := range captured {
		sc.Steps[i].DOMSkeleton = skel
		// A scenario saved with an exact hash moves to a skeleton.
		sc.Steps[i].DOMSignature = ""
		kept++
	}
	return kept, 0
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
		q, by := query(step.Submitter)
		if err := sess.RunWithTimeout(wait, chromedp.Click(q, by)); err != nil {
			return fmt.Errorf("submit %s (click %s): %w", step.Selector, step.Submitter, err)
		}
		return nil
	}
	if submittedByPreviousClick(sc, step) {
		return nil
	}
	var res string
	expr := fmt.Sprintf(`(function(){var f=%s;`+
		`if(!f)return 'missing';if(f.tagName!=='FORM'&&f.form)f=f.form;if(!f||f.tagName!=='FORM')return 'not a form';`+
		`if(typeof f.requestSubmit==='function'){f.requestSubmit();}else{f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));}return 'ok';})()`,
		elementJS(step.Selector))
	q, by := query(step.Selector)
	if err := sess.RunWithTimeout(wait, chromedp.WaitReady(q, by), chromedp.Evaluate(expr, &res)); err != nil {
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
	html, err := readFresh(func() (string, error) {
		var h string
		err := sess.Run(chromedp.OuterHTML("body", &h, chromedp.ByQuery))
		return h, err
	}, domReadAttempts, domReadGap)
	if err != nil {
		return nil, err
	}
	return DOMSkeleton(html), nil
}

// domReadAttempts and domReadGap bound readFresh.
const (
	domReadAttempts = 5
	domReadGap      = 100 * time.Millisecond
)

// readFresh runs read, and again (up to attempts times in all, gap apart)
// while it fails because the document changed under it: the node it found
// was replaced before its markup was read ("No node with given id found"),
// or the page's context went with a navigation. Each retry finds the body
// afresh. Any other error, or the last one, is returned.
func readFresh(read func() (string, error), attempts int, gap time.Duration) (string, error) {
	var err error
	for i := 0; i < attempts; i++ {
		var out string
		if out, err = read(); err == nil {
			return out, nil
		}
		if !documentReplaced(err) {
			return "", err
		}
		if i+1 < attempts {
			time.Sleep(gap)
		}
	}
	return "", err
}

// documentReplaced reports whether a CDP error means the node or context
// read from is gone because the document changed.
func documentReplaced(err error) bool {
	msg := err.Error()
	for _, s := range []string{"No node with given id", "Could not find node with given id", "does not belong to the document",
		"Cannot find context with specified id", "Execution context was destroyed", "Inspected target navigated or closed"} {
		if strings.Contains(msg, s) {
			return true
		}
	}
	return false
}

// navigationWait bounds the wait for a step's navigation: twice the step's
// wait, so a slow form post and its redirect have room.
func navigationWait(wait time.Duration) time.Duration { return 2 * wait }

// navPollInterval is the gap between checks while a navigation is awaited.
const navPollInterval = 50 * time.Millisecond

// mainLoaderID is the loader id of the main frame's current document: a new
// document (a navigation, a form post and its redirect) has another.
func mainLoaderID(sess *cdp.AutomationSession) (string, error) {
	var id string
	err := sess.Run(chromedp.ActionFunc(func(ctx context.Context) error {
		tree, err := page.GetFrameTree().Do(ctx)
		if err != nil {
			return err
		}
		if tree == nil || tree.Frame == nil {
			return fmt.Errorf("no main frame")
		}
		id = string(tree.Frame.LoaderID)
		return nil
	}))
	return id, err
}

// currentPath is the page's path and query, or "" when it cannot be read
// (mid-navigation).
func currentPath(sess *cdp.AutomationSession) string {
	var p string
	if err := sess.Run(chromedp.Evaluate(`location.pathname + location.search`, &p)); err != nil {
		return ""
	}
	return p
}

// waitNavigation waits, up to limit, for the navigation step started: for a
// document navigation, a main-frame document other than from (its loader
// id) whose parsing has finished (readyState not "loading"); for a
// same-document one, the page's path matching the recorded path (templated,
// so another id in it still matches). It returns "" once it has, else the
// failure: "step N expected navigation to <path>; stayed on <path>".
func (d *Driver) waitNavigation(sess *cdp.AutomationSession, step *Step, from string, limit time.Duration) string {
	nav := step.Navigation
	want := TemplatePath(pathOnly(nav.Path))
	deadline := time.Now().Add(limit)
	for {
		if nav.Kind == NavDocument {
			if id, err := mainLoaderID(sess); err == nil && id != "" && id != from {
				var state string
				if sess.Run(chromedp.Evaluate(`document.readyState`, &state)) == nil && state != "" && state != "loading" {
					return ""
				}
			}
		} else if cur := currentPath(sess); cur != "" && TemplatePath(pathOnly(cur)) == want {
			return ""
		}
		if !time.Now().Before(deadline) {
			break
		}
		time.Sleep(navPollInterval)
	}
	stayed := currentPath(sess)
	if stayed == "" {
		stayed = "(unreadable)"
	}
	what := "navigation"
	if nav.Kind != NavDocument {
		what = "a route change"
	}
	return fmt.Sprintf("step %d expected %s to %s; stayed on %s after %s", step.Index, what, nav.Path, stayed, limit)
}

// pathOnly drops a path's query and fragment.
func pathOnly(p string) string {
	if i := strings.IndexAny(p, "?#"); i >= 0 {
		return p[:i]
	}
	return p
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
				`(function(){var el=%s;return el?(el.textContent||''):null;})()`,
				elementJS(a.Selector))
			if err := sess.Run(chromedp.Evaluate(expr, &got)); err != nil {
				failures = append(failures, fmt.Sprintf("assert text %s: eval error: %v", a.Selector, err))
				continue
			}
			if got != a.Expect {
				failures = append(failures, fmt.Sprintf("assert text %s: want %q got %q", a.Selector, a.Expect, got))
			}
		case AssertPresent:
			var present bool
			expr := fmt.Sprintf(`(%s !== null)`, elementJS(a.Selector))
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

// clearFieldJS empties an input or textarea the way a user would: through the
// element prototype's value setter, then an input event, so framework state
// (React's value tracker) follows.
func clearFieldJS(selector string) string {
	return `(() => {
  const el = ` + elementJS(selector) + `;
  if (!el || !("value" in el) || el.value === "") return true;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const set = Object.getOwnPropertyDescriptor(proto, "value").set;
  set.call(el, "");
  el.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`
}
