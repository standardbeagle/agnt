package crawlmodel

import (
	"fmt"
	"slices"
	"strings"

	"github.com/standardbeagle/agnt/internal/statewalk"
)

func count(flags ...bool) int {
	n := 0
	for _, ok := range flags {
		if ok {
			n++
		}
	}
	return n
}

func (v *validator) action(p string, b Action, a statewalk.Action) {
	if count(b.Steps != nil, b.Mock != nil, b.Clock != nil) != 1 {
		v.add(p, "expected exactly one of steps, mock or clock")
	}
	switch {
	case !a.Environment:
		if len(b.Steps) == 0 {
			v.add(p+".steps", "person's action requires nonempty steps")
		}
	case a.Clock != nil:
		if b.Clock == nil {
			v.add(p+".clock", "clocked environment action requires clock")
		}
	default:
		if b.Mock == nil {
			v.add(p+".mock", "environment action requires mock")
		}
	}
	for i, s := range b.Steps {
		v.step(fmt.Sprintf("%s.steps[%d]", p, i), s, a.Params)
	}
	if c := b.Clock; c != nil {
		v.service(p+".clock.service", c.Service)
		if c.Default != "" || a.Clock == nil || a.Clock.By == "" && a.Clock.To == "" {
			v.duration(p+".clock.default", c.Default)
		}
	}
	if m := b.Mock; m != nil {
		if count(m.Event != nil, m.Playbook != nil, m.Fault != nil) != 1 {
			v.add(p+".mock", "expected exactly one of fault, event or playbook")
		}
		if m.Fault != nil {
			v.service(p+".mock.fault.service", m.Fault.Service)
			if m.Fault.Spec.Type == "" {
				v.add(p+".mock.fault.spec.type", "missing fault type")
			}
		}
		for kind, op := range map[string]*Operation{"event": m.Event, "playbook": m.Playbook} {
			if op == nil {
				continue
			}
			q := p + ".mock." + kind
			v.service(q+".service", op.Service)
			if op.Name == "" || v.env.KnownMock == nil || !v.env.KnownMock(op.Service, kind, op.Name) {
				v.add(q+".name", "unknown %s %q on %s", kind, op.Name, op.Service)
			}
		}
	}
	for i, name := range b.Providers {
		q := fmt.Sprintf("%s.providers[%d]", p, i)
		v.service(q, name)
		if !slices.Contains(v.env.Crawl.Providers, name) {
			v.add(q, "%q is not listed in crawl.providers", name)
		}
	}
}

func (v *validator) service(path, name string) {
	if !slices.Contains(v.env.Services, name) {
		v.add(path, "unknown mock service %q", name)
	}
}

func (v *validator) step(p string, s Step, params []statewalk.Param) {
	kinds := map[string]*string{"control": s.Control, "fill": s.Fill, "select": s.Select, "check": s.Check, "uncheck": s.Uncheck, "press": s.Press, "navigate": s.Navigate}
	n := count(s.OpenLink != nil, s.WaitIdle != nil)
	for key, value := range kinds {
		if value == nil {
			continue
		}
		n++
		if strings.TrimSpace(*value) == "" {
			v.add(p+"."+key, "empty step target")
		}
		v.placeholders(p+"."+key, *value, params)
	}
	if n != 1 {
		v.add(p, "expected exactly one step kind")
	}
	if (s.Fill == nil) != (s.Value == nil) {
		v.add(p+".value", "value is required only with fill")
	}
	if (s.Select == nil) != (s.Option == nil) {
		v.add(p+".option", "option is required only with select")
	}
	if s.Role != nil && s.Control == nil {
		v.add(p+".role", "role requires control")
	}
	for key, value := range map[string]*string{"role": s.Role, "option": s.Option, "value": s.Value} {
		if value != nil {
			v.placeholders(p+"."+key, *value, params)
		}
	}
	if s.WaitIdle != nil && !*s.WaitIdle {
		v.add(p+".wait_idle", "expected true")
	}
	if l := s.OpenLink; l != nil {
		q := p + ".open_link"
		if !v.env.Outbox {
			v.add(q, "no outbox block")
		}
		if l.As != "anon" && l.As != "scanner" && !slices.Contains(v.env.Personas, l.As) {
			v.add(q+".as", "unknown device or persona %q", l.As)
		}
		for key, value := range map[string]string{"to": l.To, "subject": l.Subject, "link": l.Link, "as": l.As} {
			if strings.TrimSpace(value) == "" {
				v.add(q+"."+key, "missing link parameter")
			}
			v.placeholders(q+"."+key, value, params)
		}
	}
}

func (v *validator) placeholders(path, s string, params []statewalk.Param) {
	_, err := expand(s, func(p placeholder) (string, error) {
		switch p.kind {
		case "test":
			if _, ok := v.env.TestValues()[p.name][p.key]; !ok {
				v.add(path, "unknown test value %s.%s", p.name, p.key)
			}
		case "persona":
			if !slices.Contains(v.env.Personas, p.name) {
				v.add(path, "unknown persona %q", p.name)
			}
		case "args":
			if !slices.ContainsFunc(params, func(param statewalk.Param) bool { return param.Name == p.key }) {
				v.add(path, "unknown parameter %q", p.key)
			}
		case "mockcall":
			v.service(path, p.name)
		}
		return "", nil
	})
	if err != nil {
		v.add(path, "%v", err)
	}
}
