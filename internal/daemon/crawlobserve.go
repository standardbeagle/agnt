package daemon

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage"
	"github.com/standardbeagle/agnt/internal/crawlmodel"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

func (d *crawlDriver) view(ctx context.Context, k instanceKey) (crawlmodel.PageView, error) {
	m := d.bindings.Machines[k.machine]
	selectors := map[string]bool{}
	add := func(p *crawlmodel.Predicate) {
		if p == nil {
			return
		}
		for _, s := range p.Present {
			selectors[s] = true
		}
		for _, s := range p.Absent {
			selectors[s] = true
		}
		for s := range p.Text {
			selectors[s] = true
		}
	}
	for _, s := range m.States {
		add(s.DOM)
	}
	for _, r := range m.Refusals {
		add(r.DOM)
	}
	for _, fields := range []map[string]crawlmodel.Field{m.Fields, m.Reports} {
		for _, f := range fields {
			if f.DOM != nil {
				selectors[f.DOM.Text] = true
			}
		}
	}
	return d.env.View(ctx, m.Instances[k.instance].Scope, slices.Sorted(maps.Keys(selectors)))
}

func (d *crawlDriver) observe(ctx context.Context, k instanceKey, record bool) (crawlmodel.Observation, crawlmodel.PageView, error) {
	v, err := d.view(ctx, k)
	if err != nil {
		return crawlmodel.Observation{}, nil, err
	}
	o := crawlmodel.Identify(d.bindings, k.machine, k.instance, v)
	if record {
		d.active.Observations = append(d.active.Observations, crawlEvidence{k.machine, k.instance, o})
		if snap, ok := v.(crawlPage); ok {
			d.active.urls[k] = snap.Address
		} else {
			d.active.urls[k] = d.env.URL(ctx)
		}
	}
	return o, v, nil
}

type refusalEvidence struct {
	documentID string
	codes      map[string]bool
}

func refusals(m crawlmodel.Machine, scope string, v crawlmodel.PageView) refusalEvidence {
	codes := map[string]bool{}
	for code, r := range m.Refusals {
		if r.DOM != nil && r.DOM.Matches(scope, v) {
			codes[code] = true
		}
	}
	snap, _ := v.(crawlPage)
	return refusalEvidence{snap.DocumentID, codes}
}

func (d *crawlDriver) settle(ctx context.Context, q proto.Request, prior refusalEvidence) proto.Reply {
	k := instanceKey{q.Machine, q.Instance}
	m := d.bindings.Machines[q.Machine]
	targets := map[instanceKey]string{}
	quiet := true
	for _, change := range q.Expect {
		name := change.To
		if alias := d.aliases[instanceKey{change.Machine, name}]; alias != "" {
			name = alias
		}
		targets[instanceKey{change.Machine, change.Instance}] = name
		if change.From != change.To {
			quiet = false
		}
	}
	const limit = 30 * time.Second
	if quiet {
		if err := d.env.WaitQuiet(ctx, limit); err != nil && !errors.Is(err, context.DeadlineExceeded) {
			return proto.Fault(err.Error())
		}
	}
	deadline := time.Now().Add(limit)
	for {
		if ctx.Err() != nil {
			return proto.Fault(ctx.Err().Error())
		}
		if len(m.Refusals) > 0 && q.Op != "advance" {
			v, err := d.view(ctx, k)
			if err != nil {
				return proto.Fault(err.Error())
			}
			now := refusals(m, m.Instances[k.instance].Scope, v)
			for _, code := range slices.Sorted(maps.Keys(now.codes)) {
				if now.documentID != prior.documentID || !prior.codes[code] {
					return proto.Refused(code, "new refusal evidence")
				}
			}
		}
		if quiet || time.Now().After(deadline) {
			break
		}
		match := true
		for key, want := range targets {
			o, _, err := d.observe(ctx, key, false)
			if err != nil {
				return proto.Fault(err.Error())
			}
			if o.State != want {
				match = false
				break
			}
		}
		if match {
			break
		}
		select {
		case <-ctx.Done():
			return proto.Fault(ctx.Err().Error())
		case <-time.After(100 * time.Millisecond):
		}
	}
	for key, want := range targets {
		d.active.predicted[key] = want
		if q.Op != "perform" {
			continue
		}
		o, v, err := d.observe(ctx, key, true)
		if err == nil {
			err = d.stageCapture(ctx, key, o, v, want)
		}
		if err != nil {
			return proto.Fault(err.Error())
		}
	}
	if len(m.Reports) == 0 {
		return proto.Done(nil)
	}
	v, err := d.view(ctx, k)
	if err != nil {
		return proto.Fault(err.Error())
	}
	m.Fields = m.Reports
	reports := crawlmodel.Identify(&crawlmodel.Bindings{Machines: map[string]crawlmodel.Machine{k.machine: m}}, k.machine, k.instance, v)
	return proto.Done(reports.Fields)
}

type crawlCapture struct {
	Key     string `json:"key"`
	Machine string `json:"machine"`
	State   string `json:"state"`
	Persona string `json:"persona"`
	Fixture string `json:"fixture"`
	Route   string `json:"route"`
	File    string `json:"file"`
	png     []byte
}

func (d *crawlDriver) stageCapture(ctx context.Context, k instanceKey, o crawlmodel.Observation, v crawlmodel.PageView, want string) error {
	if want == "" || o.State != want || o.Layer == "" {
		return nil
	}
	s := d.active
	persona := s.persona
	if persona == "" {
		persona = "anon"
	}
	route := coverage.Template(v.Path())
	key := coverage.TargetKey(route, persona, s.Fixture, k.machine+"."+o.State)
	hash := sha256.Sum256([]byte(key))
	png, err := d.env.Screenshot(ctx)
	if err != nil {
		return err
	}
	s.staged[key] = crawlCapture{key, k.machine, o.State, persona, s.Fixture, route, fmt.Sprintf("%x.png", hash[:8]), png}
	return nil
}

func (d *crawlDriver) captures() []crawlCapture {
	out := []crawlCapture{}
	for _, key := range slices.Sorted(maps.Keys(d.published)) {
		out = append(out, d.published[key])
	}
	return out
}

func (d *crawlDriver) publish() error {
	if len(d.active.staged) == 0 {
		return nil
	}
	dir := filepath.Join(d.run.dir, "captures")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	for key, c := range d.active.staged {
		if err := context.Cause(d.run.ctx); err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dir, c.File), c.png, 0600); err != nil {
			return err
		}
		c.png = nil
		d.published[key] = c
	}
	d.active.staged = nil
	return writeCrawlJSON(filepath.Join(dir, "captures.json"), d.captures())
}
