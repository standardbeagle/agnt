package daemon

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"maps"
	"net/mail"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/crawlmodel"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/outbox"
	"github.com/standardbeagle/agnt/internal/statewalk"
	"github.com/standardbeagle/go-cli-server/process"
)

type driverEnv interface {
	ClearState(context.Context) error
	SignIn(context.Context, string) error
	Navigate(context.Context, string) error
	Step(context.Context, string, crawlmodel.Step) error
	OpenLink(context.Context, string, string) error
	View(context.Context, string, []string) (crawlmodel.PageView, error)
	URL(context.Context) string
	WaitQuiet(context.Context, time.Duration) error
	Screenshot(context.Context) ([]byte, error)
	RunScript(context.Context, string, time.Duration) error
	MockTrigger(string, string, map[string]any) error
	MockFault(string, mocks.FaultSpec) error
	MockPlaybook(string, string) error
	MockReset(uint64) error
	MockNow() time.Time
	OutboxCount() int
	OutboxFind(int, string, string) ([]outbox.Message, error)
}

type liveDriverEnv struct {
	*crawlBrowser
	r *crawlRun
}

// A hook is a one-shot managed process. Never reuse a developer's running
// script, apply an edited config, or run a port cleanup on its behalf.
func (e *liveDriverEnv) RunScript(ctx context.Context, name string, budget time.Duration) error {
	r := e.r
	s := r.cfg.Scripts[name]
	if s == nil {
		return fmt.Errorf("undeclared crawl script %q", name)
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	id := makeProcessID(r.project, "crawl-"+rand.Text())
	command, args := s.Command, s.Args
	if s.Run != "" {
		command, args = s.ResolveShell()
	}
	pm := r.d.hub.ProcessManager()
	if err := ctx.Err(); err != nil {
		return err
	}
	p, err := pm.StartCommand(ctx, process.ProcessConfig{
		ID: id, ProjectPath: r.project,
		WorkingDir: resolveWorkingDir(r.project, s.Cwd),
		Command:    command, Args: args,
		Env: r.d.launchEnviron(r.project, id, envMapToSlice(s.Env)),
	})
	defer r.d.dropMocksLaunch(id)
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}

	select {
	case <-ctx.Done():
		if err := r.d.stopManaged(context.Background(), p); err != nil && !p.IsDone() {
			// It stays registered, so it can still be seen and stopped.
			r.d.removeOnceDone(p)
			return fmt.Errorf("%s (%s): %w", name, budget, errors.Join(ctx.Err(), err))
		}
		pm.RemoveByPath(id, r.project)
		return fmt.Errorf("%s (%s): %w", name, budget, ctx.Err())
	case <-p.Done():
		pm.RemoveByPath(id, r.project)
		if p.ExitCode() != 0 {
			return fmt.Errorf("%s exited %d", name, p.ExitCode())
		}
		return nil
	}
}

func (e *liveDriverEnv) MockNow() time.Time {
	if e.r.mocks == nil {
		return time.Time{}
	}
	return e.r.mocks.Now()
}

func (e *liveDriverEnv) MockReset(seed uint64) error {
	if e.r.mocks == nil {
		return nil
	}
	return e.r.mocks.LeasedReset(e.r.id, seed)
}

func (e *liveDriverEnv) MockTrigger(service, event string, params map[string]any) error {
	_, err := e.r.mocks.LeasedTrigger(e.r.id, service, event, params)
	return err
}

func (e *liveDriverEnv) MockFault(service string, s mocks.FaultSpec) error {
	_, err := e.r.mocks.LeasedAddFault(e.r.id, service, s)
	return err
}

func (e *liveDriverEnv) MockPlaybook(id, service string) error {
	_, err := e.r.mocks.LeasedStart(e.r.id, id, service, e.r.seed)
	return err
}

func (e *liveDriverEnv) OutboxCount() int {
	if o := e.r.d.outboxFor(e.r.project); o != nil {
		return o.box.State().Count
	}
	return 0
}

func (e *liveDriverEnv) OutboxFind(after int, to, subject string) ([]outbox.Message, error) {
	o := e.r.d.outboxFor(e.r.project)
	if o == nil {
		return nil, errors.New("outbox unavailable")
	}
	list := o.box.List("", 0)
	for _, s := range list[:max(0, len(list)-after)] {
		if s.Subject != subject {
			continue
		}
		for _, addr := range s.To {
			if a, err := mail.ParseAddress(addr); err == nil {
				addr = a.Address
			}
			if strings.EqualFold(addr, to) {
				if msg, ok := o.box.Get(s.ID); ok {
					return []outbox.Message{*msg}, nil
				}
			}
		}
	}
	return nil, nil
}

func (r *crawlRun) placeholders(args map[string]string) crawlmodel.PlaceholderCtx {
	ph := crawlmodel.PlaceholderCtx{Args: args, Run: map[string]string{"run_id": r.id, "seed": strconv.FormatUint(r.seed, 10)}, Personas: map[string]map[string]string{}}
	if r.cfg != nil && r.cfg.DevOIDC != nil {
		for name, p := range r.cfg.DevOIDC.Personas {
			claims := map[string]string{}
			maps.Copy(claims, p.Claims)
			claims["email"], claims["name"] = p.Email, p.Name
			ph.Personas[name] = claims
		}
	}
	if r.mocks != nil {
		ph.Calls = func(service string) []crawlmodel.MockCall {
			var calls []crawlmodel.MockCall
			for _, summary := range r.mocks.Calls(service, false, 500) {
				if c, ok := r.mocks.CallByID(summary.ID); ok {
					calls = append(calls, crawlmodel.MockCall{Method: c.Method, Path: c.Path, Request: c.Request})
				}
			}
			return calls
		}
	}
	return ph
}

func (d *crawlDriver) load(ctx context.Context, model string) error {
	r := d.run
	if r.cfg == nil || r.cfg.Crawl == nil {
		return errors.New("no approved crawl configuration")
	}
	if r.report.State == crawlsafe.Breakable {
		if err := r.checkReceipt(ctx); err != nil {
			return err
		}
	}
	cfg := r.cfg.Crawl
	base, err := crawlmodel.ModelPath(r.project, cfg.Models, model)
	if err != nil {
		return err
	}
	exe := cfg.Statewalk
	if !filepath.IsAbs(exe) && strings.ContainsAny(exe, "/\\") {
		exe = filepath.Join(r.project, exe)
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	c, err := statewalk.Contract(ctx, exe, base+".kdl")
	if err != nil {
		return err
	}
	env := crawlmodel.LoadEnv{Crawl: *cfg, Scripts: slices.Collect(maps.Keys(r.cfg.Scripts)), Outbox: r.cfg.Outbox != nil}
	if r.cfg.DevOIDC != nil {
		env.Clients = slices.Collect(maps.Keys(r.cfg.DevOIDC.Clients))
		env.Personas = slices.Collect(maps.Keys(r.cfg.DevOIDC.Personas))
	}
	if r.mocks != nil {
		env.Services = r.mocks.Services()
		env.KnownMock = r.mocks.KnownOperation
	}
	b, problems := crawlmodel.Load(base+".agnt.json", c, env)
	if len(problems) > 0 {
		var all []string
		for _, p := range problems {
			all = append(all, p.Path+": "+p.Message)
		}
		return errors.New(strings.Join(all, "\n"))
	}
	d.bindings = b
	if r.browser != nil {
		r.browser.client = b.Client
	}
	d.aliases = map[instanceKey]string{}
	for _, m := range c.Machines {
		for _, s := range m.States {
			if s.ObserveAs != "" {
				d.aliases[instanceKey{m.Name, s.Name}] = s.ObserveAs
			}
		}
	}
	return nil
}
