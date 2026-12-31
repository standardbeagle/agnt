package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawldrive"
	"github.com/standardbeagle/agnt/internal/crawlmodel"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/stretchr/testify/require"
)

type fakeCrawlEnv struct {
	*liveDriverEnv
	scripts                         []string
	resets, views, shots, mutations int
	fail                            bool
	view                            crawlPage
}

func (e *fakeCrawlEnv) RunScript(_ context.Context, name string, _ time.Duration) error {
	e.scripts = append(e.scripts, name)
	if e.fail {
		return errors.New("reset exited 1")
	}
	return nil
}

func (e *fakeCrawlEnv) MockReset(seed uint64) error {
	e.resets++
	return e.liveDriverEnv.MockReset(seed)
}

func (e *fakeCrawlEnv) MockTrigger(s, n string, p map[string]any) error {
	e.mutations++
	return e.liveDriverEnv.MockTrigger(s, n, p)
}

func (e *fakeCrawlEnv) ClearState(context.Context) error               { return nil }
func (e *fakeCrawlEnv) Navigate(context.Context, string) error         { return nil }
func (e *fakeCrawlEnv) WaitQuiet(context.Context, time.Duration) error { return nil }
func (e *fakeCrawlEnv) View(context.Context, string, []string) (crawlmodel.PageView, error) {
	e.views++
	return e.view, nil
}

func (e *fakeCrawlEnv) URL(context.Context) string { return "/cart" }
func (e *fakeCrawlEnv) Screenshot(context.Context) ([]byte, error) {
	e.shots++
	return []byte(fmt.Sprint(e.shots)), nil
}

func testCrawlDriver(t *testing.T) (*crawlDriver, *fakeCrawlEnv) {
	t.Helper()
	daemon := NewForTest(t, DaemonConfig{})
	r := newCrawlRun(context.Background(), 42)
	r.d = daemon
	r.project = normalizePath(t.TempDir()) // as startCrawl does; Windows lowercases it
	r.dir = r.project
	r.cfg = &config.AgntConfig{Crawl: &config.CrawlConfig{Reset: "reset", SeedTimeout: 60, NoSignIn: true}}
	r.report = crawlsafe.Report{State: crawlsafe.Breakable}
	set, err := mocks.Open(mocks.Options{NoListen: true, Services: []mocks.ServiceConfig{{Name: "stripe"}}, Advanced: func() bool { return true }})
	require.NoError(t, err)
	r.mocks = newProjectMocks(set, nil)
	r.unlease, err = set.Lease(r.id, 2*time.Minute)
	require.NoError(t, err)
	r.driver = newCrawlDriver(r)
	d := r.driver
	env := &fakeCrawlEnv{liveDriverEnv: d.env.(*liveDriverEnv), view: crawlPage{Address: "/cart", Route: "/cart", Found: 1}}
	d.env = env
	d.bindings = &crawlmodel.Bindings{Model: "cart", Fixtures: map[string]crawlmodel.Fixture{"empty": {Seed: "seed", Start: "/cart"}}, Instants: map[string]crawlmodel.Instant{"deadline": {AfterReset: "P1D"}}, Machines: map[string]crawlmodel.Machine{
		"Cart": {States: map[string]crawlmodel.State{"Empty": {DOM: &crawlmodel.Predicate{Route: "/cart"}}}, Actions: map[string]crawlmodel.Action{"tick": {Clock: &crawlmodel.Clock{Service: "stripe", Default: "PT1H"}}}},
	}}
	daemon.crawlRuns.Store(r.id, r)
	daemon.crawlProjects.Store(r.project, r)
	t.Cleanup(func() {
		defer set.Close()
		_, err := daemon.crawlCommand(context.Background(), r.project, "END", r.id, proto.Request{})
		require.NoError(t, err)
		release, err := set.Lease("next", time.Minute)
		require.NoError(t, err)
		release()
		if r.browser != nil {
			require.NoDirExists(t, r.browser.profile)
		}
	})
	return d, env
}

func resetDriver(t *testing.T, d *crawlDriver) {
	t.Helper()
	reply := d.drive(t.Context(), proto.Request{Op: "reset", Fixture: "empty"})
	require.Equal(t, "ok", reply.Result, "%+v", reply)
}

func TestCrawlDriver_HelloNeedsRun(t *testing.T) {
	daemon := NewForTest(t, DaemonConfig{})
	c := daemonclient.NewClientWithPath(daemon.hub.SocketPath())
	defer c.Close()
	var out bytes.Buffer
	code := crawldrive.Pipe(t.Context(), c, "unknown", strings.NewReader(`{"op":"hello","id":42,"protocol":1}`), &out, io.Discard)
	require.Equal(t, 3, code)
	var reply proto.Reply
	require.NoError(t, json.Unmarshal(out.Bytes(), &reply))
	require.Equal(t, 42, reply.ID)
	require.Equal(t, "fault", reply.Result)
	require.Contains(t, reply.Message, "agnt crawl run")
	require.Contains(t, reply.Message, "unknown crawl run")
}

func TestCrawlDriver_GuardedPerformUnsupported(t *testing.T) {
	d, e := testCrawlDriver(t)
	d.run.report = crawlsafe.Report{State: crawlsafe.Guarded, Results: []crawlsafe.Result{{ID: "B1", Status: "fail", Refusal: "opt in"}}}
	d.run.release()
	for _, op := range []string{"reset", "perform", "advance"} {
		reply := d.drive(t.Context(), proto.Request{Op: op, Fixture: "empty", Machine: "Cart", Action: "tick"})
		require.Equal(t, "unsupported", reply.Result)
		require.Contains(t, reply.Message, "needs breakable: B1")
	}
	require.Equal(t, "fault", d.drive(t.Context(), proto.Request{Op: "observe"}).Result)
	require.Empty(t, e.scripts)
	require.Zero(t, e.mutations+e.resets)
}

func TestCrawlDriver_ISO8601ClockConverted(t *testing.T) {
	d, e := testCrawlDriver(t)
	resetDriver(t, d)
	for s, w := range map[string]float64{"P7D": 604800, "P1W": 604800, "PT36H": 129600, "P1DT12H": 129600, "PT0.1S": 1, "": 3600} {
		got, err := d.clockSeconds(proto.Request{ClockBy: s}, &crawlmodel.Clock{Default: "PT1H"})
		require.NoError(t, err)
		require.Equal(t, w, got, s)
	}
	_, err := d.clockSeconds(proto.Request{ClockBy: "P1M"}, nil)
	require.ErrorContains(t, err, "P1M")
	for elapsed, w := range map[time.Duration]float64{time.Hour: 82800, 48 * time.Hour: 0} {
		d.active.ResetTime = e.MockNow().Add(-elapsed)
		got, err := d.clockSeconds(proto.Request{ClockTo: "deadline"}, nil)
		require.NoError(t, err)
		require.Equal(t, w, got)
	}
}

func TestCrawlDriver_AdvanceMovesMockClockOnly(t *testing.T) {
	d, e := testCrawlDriver(t)
	resetDriver(t, d)
	start := e.MockNow()
	reply := d.drive(t.Context(), proto.Request{Op: "advance", Machine: "Cart", Action: "tick", ClockBy: "P7D"})
	require.Equal(t, "done", reply.Result, "%+v", reply)
	require.WithinDuration(t, start.Add(7*24*time.Hour), e.MockNow(), time.Second)
	require.Equal(t, []string{"reset", "seed"}, e.scripts)
	require.Zero(t, e.views+e.shots)
	require.Equal(t, 1, e.mutations)
}

func TestCrawlDriver_UnboundStepIsUnsupported(t *testing.T) {
	d, _ := testCrawlDriver(t)
	resetDriver(t, d)
	d.bindings.Unbound = []crawlmodel.Unbound{{Element: "Cart.checkout", Reason: "API only"}}
	reply := d.drive(t.Context(), proto.Request{Op: "perform", Machine: "Cart", Action: "checkout"})
	require.Equal(t, "unsupported", reply.Result)
}

func TestCrawlDriver_ScenarioClosesOnNextResetAndBye(t *testing.T) {
	d, e := testCrawlDriver(t)
	for n := 1; n <= 2; n++ {
		resetDriver(t, d)
		require.Equal(t, n, e.resets)
		require.NoError(t, e.MockTrigger("stripe", "advance_time", map[string]any{"by": float64(3600)}))
	}
	require.Equal(t, "ok", d.drive(t.Context(), proto.Request{Op: "bye"}).Result)
	require.Equal(t, 3, e.resets)
	require.Equal(t, []string{"reset", "seed", "reset", "seed", "reset"}, e.scripts)
	require.WithinDuration(t, time.Now(), e.MockNow(), time.Minute)
}

func TestCrawlDriver_CaptureOnlyWhenObservationAgrees(t *testing.T) {
	d, e := testCrawlDriver(t)
	resetDriver(t, d)
	observe := func() {
		reply := d.drive(t.Context(), proto.Request{Op: "observe", Machine: "Cart", Instance: "cart"})
		require.Equal(t, "Empty", reply.State)
	}
	observe()
	k := instanceKey{"Cart", "cart"}
	d.active.predicted[k] = "Full"
	observe()
	require.Zero(t, e.shots)
	d.active.predicted[k] = "Empty"
	observe()
	observe()
	require.Len(t, d.active.staged, 1)
	dir := filepath.Join(d.run.dir, "captures")
	require.NoDirExists(t, dir)
	require.Equal(t, "ok", d.drive(t.Context(), proto.Request{Op: "bye"}).Result)
	require.Len(t, d.published, 1)
	require.FileExists(t, filepath.Join(dir, "captures.json"))
	data, err := os.ReadFile(filepath.Join(dir, d.captures()[0].File))
	require.NoError(t, err)
	require.Equal(t, "2", string(data))
}

func TestCrawlDriver_FailedCloseStopsRunAndPublishesNothing(t *testing.T) {
	d, e := testCrawlDriver(t)
	resetDriver(t, d)
	d.active.predicted[instanceKey{"Cart", "cart"}] = "Empty"
	d.drive(t.Context(), proto.Request{Op: "observe", Machine: "Cart", Instance: "cart"})
	require.Len(t, d.active.staged, 1)
	e.fail = true
	r := d.run
	for _, op := range []string{"bye", "reset"} {
		data, err := r.d.crawlCommand(t.Context(), r.project, "DRIVE", r.id, proto.Request{Op: op})
		require.NoError(t, err)
		require.Contains(t, string(data), "run stopped: reset exited 1")
		require.Equal(t, crawlsafe.Done, r.report.State)
	}
	require.Equal(t, 2, e.resets)
	require.NoDirExists(t, filepath.Join(r.dir, "captures"))
	require.FileExists(t, filepath.Join(r.dir, "run.json"))
}

func TestCrawlProbedBrowserPins(t *testing.T) {
	v := crawlVerification{dial: func(_ context.Context, _, addr string) (net.Conn, error) {
		if addr != "[::1]:8080" {
			return nil, errors.New("not listening")
		}
		a, b := net.Pipe()
		b.Close()
		return a, nil
	}}
	report := crawlsafe.Report{Pins: crawlsafe.Pins{"api.test": {"127.0.0.1", "::1"}}, Endpoints: []crawlsafe.Endpoint{{Host: "api.test", Port: 8080}}}
	dialed, err := v.dialPins(t.Context(), &report)
	require.NoError(t, err)
	g := breakableCrawl("http://localhost:8888", "http://localhost:8888", nil, []string{"http://api.test:8080"}, nil, nil)
	dialed["localhost"] = "127.0.0.17" // backend-only pin must not override proxy or issuer
	pins, err := g.probedPins(t.Context(), dialed)
	require.NoError(t, err)
	require.Equal(t, "::1", pins["api.test"])
	require.NotEmpty(t, pins["localhost"])
	require.NotEqual(t, "127.0.0.17", pins["localhost"])
}

func TestCrawlHubGuardedRun(t *testing.T) {
	d := NewForTest(t, DaemonConfig{WholeSite: func() bool { return true }})
	f := protocol.DirectoryFilter{Directory: t.TempDir()}
	c := daemonclient.NewClientWithPath(d.hub.SocketPath())
	defer c.Close()
	start, err := c.CrawlStart(f, "", 42, 10)
	require.NoError(t, err)
	id := start["run_id"].(string)
	defer c.CrawlEnd(f, id)
	require.Equal(t, "guarded", start["state"])
	v, _ := d.crawlRuns.Load(id)
	r := v.(*crawlRun)
	require.Nil(t, r.browser)
	require.Nil(t, r.unlease)
	require.NoError(t, c.CrawlAttach(f, id))
	require.ErrorContains(t, c.CrawlAttach(protocol.DirectoryFilter{Directory: t.TempDir()}, id), "another project")
	_, err = c.CrawlStart(f, "", 0, 0)
	require.ErrorContains(t, err, id)
	reply, err := c.CrawlDrive(f, id, proto.Request{ID: 12, Op: "reset"})
	require.NoError(t, err)
	require.Equal(t, "unsupported", reply.Result)
	require.Equal(t, 12, reply.ID)
	_, err = c.CrawlEnd(f, id)
	require.NoError(t, err)
	status, err := c.CrawlStatus(f, id)
	require.NoError(t, err)
	require.Equal(t, "done", status["state"])
	require.ErrorContains(t, c.CrawlAttach(f, id), "done")
}

func TestCrawlAfterB7Failure(t *testing.T) {
	for _, id := range []string{"receipt", "live-key"} {
		t.Run(id, func(t *testing.T) {
			d, e := testCrawlDriver(t)
			r := d.run
			r.release()
			px := &recordingCrawlProxy{}
			verify := crawlVerification{proxy: px, dial: func(context.Context, string, string) (net.Conn, error) { a, b := net.Pipe(); b.Close(); return a, nil }, current: func(context.Context) (crawlsafe.Receipt, error) {
				if id == "live-key" {
					r.stop(id, "live key rejected by stripe")
					return r.receipt, nil
				}
				return crawlsafe.Receipt{ConfigHash: "changed"}, nil
			}}
			r.report = crawlsafe.Report{State: crawlsafe.Verifying, Pins: crawlsafe.Pins{"localhost": {"127.0.0.1"}}, Endpoints: []crawlsafe.Endpoint{{Host: "localhost", Port: 8080}}}
			verify.verify(t.Context(), r, r.cfg.Crawl, &r.report)
			r.end()
			require.True(t, px.cleared)
			require.Equal(t, crawlsafe.Done, r.report.State)
			require.Len(t, r.result.Checks, 2)
			require.Equal(t, "B7", r.result.Checks[0].ID)
			require.Equal(t, "pass", r.result.Checks[0].Status)
			require.Equal(t, id, r.result.Checks[1].ID)
			require.Equal(t, "fail", r.result.Checks[1].Status)
			require.Equal(t, r.result.StopReason, r.result.Checks[1].Refusal)
			require.Equal(t, []string{"reset"}, e.scripts)
		})
	}
}

func TestCrawlShutdownAndIdle(t *testing.T) {
	for _, shutdown := range []bool{false, true} {
		t.Run(fmt.Sprint(shutdown), func(t *testing.T) {
			d, e := testCrawlDriver(t)
			resetDriver(t, d)
			r := d.run
			r.last = time.Now().Add(-time.Hour)
			r.idle = time.Millisecond
			reason := "idle"
			if shutdown {
				reason = "daemon shutdown"
				r.idle = 24 * time.Hour
			}
			require.True(t, r.d.goTracked(r.monitor))
			if shutdown {
				require.NoError(t, r.d.Stop(t.Context()))
			}
			select {
			case <-r.finished:
			case <-time.After(5 * time.Second):
				t.Fatal("crawl cleanup did not finish")
			}
			require.Equal(t, reason, r.result.StopReason)
			require.Equal(t, 2, e.resets)
			require.FileExists(t, filepath.Join(r.dir, "run.json"))
		})
	}
}

func TestCrawlManagedScript(t *testing.T) {
	if _, err := exec.LookPath("sh"); err != nil {
		t.Skip("requires sh:", err)
	}
	d, e := testCrawlDriver(t)
	r := d.run
	r.cfg.Scripts = map[string]*config.ScriptConfig{
		"seed":  {Command: "sh", Args: []string{"-c", `echo "$SEED" > seeded`}, Env: map[string]string{"SEED": "cart"}},
		"reset": {Run: "exit 1", Shell: "sh"},
	}
	require.NoError(t, e.liveDriverEnv.RunScript(t.Context(), "seed", 5*time.Second))
	data, err := os.ReadFile(filepath.Join(r.project, "seeded"))
	require.NoError(t, err)
	require.Equal(t, "cart", strings.TrimSpace(string(data)))
	require.ErrorContains(t, e.liveDriverEnv.RunScript(t.Context(), "reset", 5*time.Second), "exited 1")
}

func TestCrawlDriver_RepeatedRefusal(t *testing.T) {
	d, env := testCrawlDriver(t)
	m := d.bindings.Machines["Cart"]
	m.Refusals = map[string]crawlmodel.Refusal{"locked": {DOM: &crawlmodel.Predicate{Present: []string{"[role=alert]"}}}}
	d.bindings.Machines["Cart"] = m
	env.view.DocumentID = "before"
	env.view.Values = map[string][]string{"[role=alert]": {"Locked"}}
	prior := refusals(m, "", env.view)
	q := proto.Request{Op: "perform", Machine: "Cart", Instance: "cart"}
	require.Equal(t, "done", d.settle(t.Context(), q, prior).Result)
	env.view.DocumentID = "after"
	reply := d.settle(t.Context(), q, prior)
	require.Equal(t, "refused", reply.Result)
	require.Equal(t, "locked", reply.Code)
}

type refusalProbeEnv struct {
	*fakeCrawlEnv
	visits []string
}

func (e *refusalProbeEnv) SignIn(_ context.Context, name string) error {
	e.visits = append(e.visits, name)
	return nil
}
func (e *refusalProbeEnv) Navigate(_ context.Context, path string) error {
	e.visits = append(e.visits, path)
	return nil
}
func (e *refusalProbeEnv) Step(context.Context, string, crawlmodel.Step) error {
	return errControlMissing
}

func TestCrawlDriver_InitialRefusalRestoresAnonymousView(t *testing.T) {
	d, fake := testCrawlDriver(t)
	resetDriver(t, d)
	env := &refusalProbeEnv{fakeCrawlEnv: fake}
	d.env = env
	d.bindings.Roles = map[string]crawlmodel.Role{"customer": {Persona: "member"}}
	m := d.bindings.Machines["Cart"]
	m.Actions["approve"] = crawlmodel.Action{Steps: []crawlmodel.Step{{Control: new("Approve")}}, AbsentIsRefusal: true}
	reply := d.drive(t.Context(), proto.Request{Op: "perform", Role: "customer", Machine: "Cart", Instance: "cart", Action: "approve"})
	require.Equal(t, "refused", reply.Result)
	require.Equal(t, []string{"member", "/cart", "anon", "/cart"}, env.visits)
	require.Empty(t, d.active.persona)
}

// lateCrawlEnv is an app that draws only once its first request is answered.
type lateCrawlEnv struct {
	*fakeCrawlEnv
	drawn crawlPage
	quiet error
}

func (e *lateCrawlEnv) SignIn(context.Context, string) error { return nil }
func (e *lateCrawlEnv) Navigate(context.Context, string) error {
	e.view = crawlPage{Address: "/cart", Route: "/loading", Found: 1}
	return nil
}
func (e *lateCrawlEnv) WaitQuiet(context.Context, time.Duration) error {
	e.view = e.drawn
	return e.quiet
}
func (e *lateCrawlEnv) Step(context.Context, string, crawlmodel.Step) error { return nil }

func TestCrawlDriver_WaitsForTheAppToDraw(t *testing.T) {
	d, fake := testCrawlDriver(t)
	env := &lateCrawlEnv{fakeCrawlEnv: fake, drawn: fake.view}
	d.env = env
	d.bindings.Roles = map[string]crawlmodel.Role{"customer": {Persona: "member"}}
	d.bindings.Machines["Cart"].Actions["add"] = crawlmodel.Action{Steps: []crawlmodel.Step{{Control: new("Add")}}}
	observe := func() string {
		return d.drive(t.Context(), proto.Request{Op: "observe", Machine: "Cart", Instance: "cart"}).State
	}
	resetDriver(t, d)
	require.Equal(t, "Empty", observe())
	// The precondition is read after the sign-in's page load.
	reply := d.drive(t.Context(), proto.Request{Op: "perform", Role: "customer", Machine: "Cart", Instance: "cart", Action: "add"})
	require.Equal(t, "done", reply.Result, "%+v", reply)
	// A page that is never quiet is read as it is; another error is a fault.
	env.quiet = context.DeadlineExceeded
	resetDriver(t, d)
	require.Equal(t, "Empty", observe())
	env.quiet = errors.New("browser gone")
	require.Equal(t, "fault", d.drive(t.Context(), proto.Request{Op: "reset", Fixture: "empty"}).Result)
}
