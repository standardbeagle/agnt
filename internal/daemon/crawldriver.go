package daemon

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/crawlmodel"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

type instanceKey struct{ machine, instance string }
type crawlScenario struct {
	Number          int             `json:"number"`
	Model           string          `json:"model"`
	Fixture         string          `json:"fixture"`
	Steps           []string        `json:"steps"`
	Stages          []string        `json:"stages"`
	Observations    []crawlEvidence `json:"observations"`
	Outbox          int             `json:"outbox_cursor"`
	ResetTime       time.Time       `json:"mock_reset_time"`
	persona         string
	urls, predicted map[instanceKey]string
	staged          map[string]crawlCapture
}

type crawlEvidence struct {
	Machine  string `json:"machine"`
	Instance string `json:"instance"`
	crawlmodel.Observation
}

type crawlDriver struct {
	run            *crawlRun
	env            driverEnv
	bindings       *crawlmodel.Bindings
	aliases        map[instanceKey]string
	scenarios      []*crawlScenario
	active         *crawlScenario
	published      map[string]crawlCapture
	resetAttempted bool
	resetErr       error
}

func newCrawlDriver(r *crawlRun) *crawlDriver {
	return &crawlDriver{run: r, env: &liveDriverEnv{r.browser, r}, published: map[string]crawlCapture{}}
}

func (d *crawlDriver) stage(s string) {
	if d.active != nil {
		d.active.Stages = append(d.active.Stages, s)
	}
}

func (d *crawlDriver) drive(ctx context.Context, q proto.Request) (reply proto.Reply) {
	r := d.run
	defer func() {
		if reply.Result == "fault" || reply.Result == "unsupported" || reply.Result == "refused" {
			d.stage(q.Op + " " + reply.Result + " " + reply.Code + " " + reply.Message)
		}
	}()
	if f := r.failure(); f != nil {
		return proto.Fault("run stopped: " + f.reason)
	}
	switch q.Op {
	case "hello":
		if q.Protocol == nil || *q.Protocol != 1 {
			return proto.Fault("requires protocol 1")
		}
		d.bindings = nil
		if err := d.load(ctx, q.Model); err != nil {
			return proto.Fault(err.Error())
		}
		h := proto.OK()
		h.Driver = "agnt"
		h.Adapters = []string{"ui"}
		if r.mocks != nil {
			for _, m := range d.bindings.Machines {
				for _, a := range m.Actions {
					if a.Clock != nil {
						h.Capabilities = []string{"clock"}
					}
				}
			}
		}
		return h
	case "bye":
		if err := d.closeScenario(false); err != nil {
			return proto.Fault(err.Error())
		}
		return proto.OK()
	}
	if r.report.State != crawlsafe.Breakable {
		msg := "needs breakable"
		for _, c := range r.report.Results {
			if !c.OK {
				msg += ": " + c.ID + " " + c.Refusal
				break
			}
		}
		if q.Op == "observe" {
			return proto.Fault(msg)
		}
		return proto.Unsupported(msg)
	}
	if d.bindings == nil {
		return proto.Fault("hello required")
	}
	if q.Op == "reset" {
		return d.reset(ctx, q.Fixture)
	}
	if d.active == nil {
		return proto.Fault("reset required")
	}
	d.stage(q.Op)
	switch q.Op {
	case "observe":
		key := instanceKey{q.Machine, q.Instance}
		o, v, err := d.observe(ctx, key, true)
		if err == nil {
			err = d.stageCapture(ctx, key, o, v, d.active.predicted[key])
		}
		if err != nil {
			return proto.Fault(err.Error())
		}
		return proto.Observed(o.State, o.Fields)
	case "advance", "perform":
		d.active.Steps = append(d.active.Steps, pathStep(q))
		return d.perform(ctx, q)
	}
	return proto.Fault("unknown op " + q.Op)
}

func pathStep(q proto.Request) string {
	text := q.Action + " " + q.Instance + " by " + q.Actor
	if len(q.Args) > 0 {
		text += " with"
	}
	for _, k := range slices.Sorted(maps.Keys(q.Args)) {
		text += " " + k + "=" + q.Args[k]
	}
	return text
}

// Cleanup has its own deadline, including after cancellation; only the end of
// the daemon cuts it short (endCrawlRuns). Always attempt mock cleanup, even if
// the application's reset failed.
func (d *crawlDriver) clean() error {
	d.resetAttempted = true
	// A changed receipt forbids further work, but the stopping reset must
	// still use the original approved script.
	d.run.checkReceipt(d.run.ctx)
	if d.run.mocks != nil {
		d.run.mocks.StopLeasedPlaybook(d.run.id)
	}
	d.stage("reset hook")
	r := d.run
	err := d.env.RunScript(r.resetCtx, r.cfg.Crawl.Reset, 120*time.Second)
	if cut := context.Cause(r.resetCtx); err != nil && cut != nil {
		err = fmt.Errorf("%w: %w", cut, err)
		r.d.startupLog(r.project).Error(r.cfg.Crawl.Reset, "crawl_reset_cut_off", "the app may not be reset: "+err.Error())
	}
	d.stage("mock reset")
	err = errors.Join(err, d.env.MockReset(d.run.seed))
	if err != nil {
		d.stage("reset failed: " + err.Error())
		d.resetErr = err
		d.run.stop("reset", err.Error())
	}
	return err
}

func (d *crawlDriver) closeScenario(stopping bool) error {
	if d.active == nil {
		if stopping && !d.resetAttempted {
			return d.clean()
		}
		return nil
	}
	defer func() { d.active.staged = nil; d.active = nil }()
	d.stage("close")
	if err := d.clean(); err != nil {
		return err
	}
	if stopping {
		return nil
	}
	if err := d.run.checkReceipt(d.run.ctx); err != nil {
		return err
	}
	if err := d.publish(); err != nil {
		d.stage("publish failed: " + err.Error())
		d.run.stop("publish", err.Error())
		return err
	}
	d.stage("closed")
	return nil
}

func (d *crawlDriver) reset(ctx context.Context, fixture string) proto.Reply {
	if err := d.run.checkReceipt(ctx); err != nil {
		return proto.Fault(err.Error())
	}
	if err := d.closeScenario(false); err != nil {
		return proto.Fault(err.Error())
	}
	f, ok := d.bindings.Fixtures[fixture]
	if !ok {
		return proto.Unsupported("unbound fixture " + fixture)
	}
	first := len(d.scenarios) == 0
	s := &crawlScenario{Number: len(d.scenarios) + 1, Fixture: fixture, Model: d.bindings.Model, urls: map[instanceKey]string{}, predicted: map[instanceKey]string{}, staged: map[string]crawlCapture{}}
	d.scenarios = append(d.scenarios, s)
	d.active = s
	if first {
		if err := d.clean(); err != nil {
			d.active = nil
			return proto.Fault(err.Error())
		}
	}
	if err := context.Cause(d.run.ctx); err != nil {
		d.active = nil
		return proto.Fault(err.Error())
	}
	d.resetAttempted = false
	s.Outbox, s.ResetTime = d.env.OutboxCount(), d.env.MockNow()
	d.stage("clear")
	if err := d.env.ClearState(ctx); err != nil {
		return proto.Fault(err.Error())
	}
	d.stage("seed " + f.Seed)
	if err := d.run.checkReceipt(ctx); err != nil {
		return proto.Fault(err.Error())
	}
	if err := d.env.RunScript(ctx, f.Seed, time.Duration(d.run.cfg.Crawl.SeedTimeout)*time.Second); err != nil {
		return proto.Fault(err.Error())
	}
	d.stage("navigate " + f.Start)
	if err := d.open(ctx, f.Start); err != nil {
		return proto.Fault(err.Error())
	}
	return proto.OK()
}

// open loads a page and waits until the app has drawn it. An app that draws
// after a request is still empty when the document has loaded. A page that never
// goes quiet is read as it is, as in settle.
func (d *crawlDriver) open(ctx context.Context, path string) error {
	if err := d.env.Navigate(ctx, path); err != nil {
		return err
	}
	if err := d.env.WaitQuiet(ctx, 10*time.Second); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return ctx.Err()
}

func (d *crawlDriver) perform(ctx context.Context, q proto.Request) proto.Reply {
	m := d.bindings.Machines[q.Machine]
	a, ok := m.Actions[q.Action]
	if !ok || (q.Op == "advance") != (a.Clock != nil) {
		return proto.Unsupported("unbound " + q.Machine + "." + q.Action)
	}
	key := instanceKey{q.Machine, q.Instance}
	i := m.Instances[q.Instance]
	ph := d.run.placeholders(q.Args)
	before := map[string]string{}
	for _, p := range a.Providers {
		before[p] = d.lastCall(p)
	}
	var prior refusalEvidence
	var err error
	switch {
	case a.Clock != nil:
		if q.ClockTo != "" {
			if _, ok := d.bindings.Instants[q.ClockTo]; !ok {
				return proto.Unsupported("unbound instant " + q.ClockTo)
			}
		}
		var by float64
		by, err = d.clockSeconds(q, a.Clock)
		if err == nil && by > 0 {
			err = d.env.MockTrigger(a.Clock.Service, "advance_time", map[string]any{"by": by})
		}
	case a.Mock != nil:
		if len(m.Refusals) > 0 {
			v, e := d.view(ctx, key)
			if e != nil {
				return proto.Fault(e.Error())
			}
			prior = refusals(m, i.Scope, v)
		}
		op := a.Mock
		switch {
		case op.Event != nil:
			err = d.env.MockTrigger(op.Event.Service, op.Event.Name, op.Event.Params)
		case op.Fault != nil:
			err = d.env.MockFault(op.Fault.Service, op.Fault.Spec)
		case op.Playbook != nil:
			err = d.env.MockPlaybook(op.Playbook.Name, op.Playbook.Service)
		}
	default:
		persona := d.bindings.Roles[q.Role].Persona
		if persona == "" {
			return proto.Fault("no persona for role " + q.Role)
		}
		firstLogin := d.active.persona == "" && persona != "anon"
		if d.active.persona != persona {
			d.stage("sign in " + persona)
			at := i.At
			if at == "" {
				at = d.active.urls[key]
				if at == "" {
					at = d.bindings.Fixtures[d.active.Fixture].Start
				}
			} else {
				at, err = crawlmodel.Resolve(at, ph)
				if err != nil {
					return proto.Fault(err.Error())
				}
			}
			d.active.persona = ""
			if err := d.env.SignIn(ctx, persona); err != nil {
				return proto.Fault(err.Error())
			}
			if err := d.open(ctx, at); err != nil {
				return proto.Fault(err.Error())
			}
			d.active.persona = persona
		}
		d.stage("precondition")
		o, v, e := d.observe(ctx, key, true)
		if e != nil {
			return proto.Fault(e.Error())
		}
		if strings.HasPrefix(o.State, "?") {
			return proto.Fault(fmt.Sprintf("%s.%s %s: %v", q.Machine, q.Instance, o.State, o.Evidence))
		}
		prior = refusals(m, i.Scope, v)
		for n, step := range a.Steps {
			label := fmt.Sprintf("%s.steps[%d]", q.Action, n)
			d.stage(label)
			if err := d.step(ctx, i.Scope, step, ph); err != nil {
				msg := label + ": " + err.Error()
				if errors.Is(err, errControlDisabled) || a.AbsentIsRefusal && errors.Is(err, errControlMissing) {
					// An initial refusal probe can require a lazy login just to
					// inspect the first control. No step ran, so restore the
					// signed-out fixture for statewalk's unchanged-state check.
					if firstLogin && n == 0 && len(q.Expect) == 0 {
						d.stage("restore anonymous view")
						d.active.persona = ""
						if err := d.env.SignIn(ctx, "anon"); err != nil {
							return proto.Fault(err.Error())
						}
						if err := d.open(ctx, d.bindings.Fixtures[d.active.Fixture].Start); err != nil {
							return proto.Fault(err.Error())
						}
					}
					return proto.RefusedUncoded(msg)
				}
				return proto.Fault(msg)
			}
		}
	}
	if err != nil {
		return proto.Fault(err.Error())
	}
	d.stage("settle")
	reply := d.settle(ctx, q, prior)
	if reply.Result != "done" {
		return reply
	}
	for _, p := range a.Providers {
		if d.lastCall(p) == before[p] {
			msg := "expected a call on " + p + "; none came"
			d.run.stop("provider", msg)
			return proto.Fault(msg)
		}
	}
	return reply
}

func (d *crawlDriver) lastCall(p string) string {
	if d.run.mocks != nil {
		if calls := d.run.mocks.Calls(p, false, 1); len(calls) > 0 {
			return calls[0].ID
		}
	}
	return ""
}

func (d *crawlDriver) clockSeconds(q proto.Request, c *crawlmodel.Clock) (float64, error) {
	value := q.ClockBy
	if q.ClockTo != "" {
		value = d.bindings.Instants[q.ClockTo].AfterReset
	} else if value == "" {
		value = c.Default
	}
	by, err := proto.ParseISODuration(value)
	if err != nil {
		return 0, err
	}
	if q.ClockTo != "" {
		by = max(0, by-d.env.MockNow().Sub(d.active.ResetTime))
	}
	seconds := by / time.Second
	if by%time.Second != 0 {
		seconds++
	}
	return float64(seconds), nil
}

func (d *crawlDriver) step(ctx context.Context, scope string, s crawlmodel.Step, ph crawlmodel.PlaceholderCtx) error {
	for _, ptr := range []**string{&s.Control, &s.Role, &s.Fill, &s.Value, &s.Select, &s.Option, &s.Check, &s.Uncheck, &s.Press, &s.Navigate} {
		if *ptr != nil {
			v, err := crawlmodel.Resolve(**ptr, ph)
			if err != nil {
				return err
			}
			*ptr = &v
		}
	}
	if s.OpenLink == nil {
		return d.env.Step(ctx, scope, s)
	}
	l := *s.OpenLink
	for _, ptr := range []*string{&l.To, &l.Subject, &l.Link, &l.As} {
		v, err := crawlmodel.Resolve(*ptr, ph)
		if err != nil {
			return err
		}
		*ptr = v
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for {
		messages, err := d.env.OutboxFind(d.active.Outbox, l.To, l.Subject)
		if err != nil {
			return err
		}
		if len(messages) > 0 {
			msg := messages[0]
			var links []string
			for _, raw := range mocks.MessageLinks(msg.HTML, msg.Text) {
				if u, e := url.Parse(raw); e == nil && strings.HasPrefix(u.Path, l.Link) {
					links = append(links, raw)
				}
			}
			if len(links) != 1 {
				return fmt.Errorf("open_link: %d matching links", len(links))
			}
			if err := d.env.OpenLink(ctx, links[0], l.As); err != nil {
				return err
			}
			if l.As != "scanner" {
				d.active.persona = l.As
			}
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("open_link: %w", ctx.Err())
		case <-time.After(100 * time.Millisecond):
		}
	}
}
