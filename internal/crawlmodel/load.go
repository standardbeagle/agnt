package crawlmodel

import (
	"fmt"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/statewalk"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

type validator struct {
	env      LoadEnv
	unbound  map[string]bool
	problems []Problem
}

func (v *validator) add(path, format string, args ...any) {
	v.problems = append(v.problems, Problem{path, fmt.Sprintf(format, args...)})
}

// Load returns all diagnostics in path order. Never hand a partial binding to a driver.
func Load(path string, c *statewalk.ContractInfo, env LoadEnv) (*Bindings, []Problem) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, []Problem{{"$", err.Error()}}
	}
	if c == nil {
		return nil, []Problem{{"$", "missing statewalk contract"}}
	}
	if env.TestValues == nil {
		env.TestValues = mocks.TestValues
	}
	v := validator{env: env, unbound: map[string]bool{}}
	var b Bindings
	if v.decode(data, &b) {
		v.validate(&b, c)
	}
	if len(v.problems) > 0 {
		slices.SortFunc(v.problems, func(a, b Problem) int {
			if a.Path == b.Path {
				return strings.Compare(a.Message, b.Message)
			}
			return strings.Compare(a.Path, b.Path)
		})
		return nil, slices.Compact(v.problems)
	}
	return &b, nil
}

func (v *validator) validate(b *Bindings, c *statewalk.ContractInfo) {
	if b.Client != "" && !slices.Contains(v.env.Clients, b.Client) {
		v.add("$.client", "unknown dev-oidc client %q", b.Client)
	}
	if b.Version != 1 {
		v.add("$.version", "expected version 1")
	}
	if b.Model == "" || b.Model != c.Model {
		v.add("$.model", "expected model %q", c.Model)
	}
	for i, u := range b.Unbound {
		p := fmt.Sprintf("$.unbound[%d]", i)
		if strings.TrimSpace(u.Element) == "" {
			v.add(p+".element", "missing element")
		}
		if strings.TrimSpace(u.Reason) == "" {
			v.add(p+".reason", "missing reason")
		}
		v.unbound[u.Element] = true
	}
	for i, x := range b.Exclusions {
		p := fmt.Sprintf("$.exclusions[%d]", i)
		if strings.TrimSpace(x.Item) == "" {
			v.add(p+".item", "missing item")
		}
		if strings.TrimSpace(x.Reason) == "" {
			v.add(p+".reason", "missing reason")
		}
		if _, err := time.Parse(time.DateOnly, x.Until); err != nil {
			v.add(p+".until", "expected ISO date (YYYY-MM-DD)")
		}
	}
	if c.Fixture != "" {
		require(v, b.Fixtures, "$.fixtures.", c.Fixture, c.Fixture)
	}
	for name, f := range b.Fixtures {
		p := "$.fixtures." + name
		if name != c.Fixture || name == "" {
			v.add(p, "unknown contract fixture")
		}
		if !slices.Contains(v.env.Crawl.Seeds, f.Seed) || !slices.Contains(v.env.Scripts, f.Seed) {
			v.add(p+".seed", "%q must be a declared script in crawl.seeds", f.Seed)
		}
		if !localPath(f.Start) {
			v.add(p+".start", "expected a path starting with /")
		}
	}
	instants := map[string]bool{}
	roles := map[string]bool{}
	for _, actor := range c.Actors {
		roles[actor.Role] = true
	}
	for _, m := range c.Machines {
		for _, r := range m.NoRoute {
			roles[r.Role] = true
		}
		for _, a := range m.Actions {
			for _, role := range a.Roles {
				roles[role] = true
			}
			for _, role := range a.NoRoute {
				roles[role] = true
			}
			for _, r := range a.Refusals {
				if r.Role != "" {
					roles[r.Role] = true
				}
			}
			if a.Clock != nil && a.Clock.To != "" {
				instants[a.Clock.To] = true
				require(v, b.Instants, "$.instants.", a.Clock.To, a.Clock.To)
			}
		}
		if require(v, b.Machines, "$.machines.", m.Name, m.Name) {
			v.machine(b.Machines[m.Name], m)
		}
	}
	for name, i := range b.Instants {
		if !instants[name] {
			v.add("$.instants."+name, "unknown contract instant")
		}
		v.duration("$.instants."+name+".after_reset", i.AfterReset)
	}
	for role := range roles {
		if _, ok := b.Roles[role]; !ok {
			v.add("$.roles."+role, "missing role binding")
		}
	}
	for role, r := range b.Roles {
		if !roles[role] {
			v.add("$.roles."+role, "unknown contract role")
		}
		if r.Persona != "anon" && !slices.Contains(v.env.Personas, r.Persona) {
			v.add("$.roles."+role+".persona", "unknown persona %q", r.Persona)
		}
	}
	for name := range b.Machines {
		if !slices.ContainsFunc(c.Machines, func(m statewalk.Machine) bool { return m.Name == name }) {
			v.add("$.machines."+name, "unknown contract machine")
		}
	}
}

func require[T any](v *validator, bindings map[string]T, path, key, element string) bool {
	_, ok := bindings[key]
	if !ok && !v.unbound[element] {
		v.add(path+key, "missing binding for %s", element)
	}
	if ok && v.unbound[element] {
		v.add(path+key, "%s also listed in unbound", element)
	}
	return ok
}

func localPath(p string) bool {
	return strings.HasPrefix(p, "/") && !strings.HasPrefix(p, "//") && !strings.ContainsAny(p, "\\\r\n")
}

func (v *validator) duration(path, s string) {
	if _, err := proto.ParseISODuration(s); err != nil {
		v.add(path, "%v", err)
	}
}

func (v *validator) machine(b Machine, m statewalk.Machine) {
	p := "$.machines." + m.Name + "."
	for name, i := range b.Instances {
		q := p + "instances." + name
		if !slices.Contains(m.Instances, name) {
			v.add(q, "unknown contract instance")
		}
		if i.Scope != "" {
			v.selector(q+".scope", i.Scope)
		}
		v.adapters(q, i.Redux, i.XState, false)
		v.placeholders(q+".at", i.At, nil)
	}

	canonical := map[string]string{}
	for _, s := range m.States {
		name := s.ObserveAs
		if name == "" {
			name = s.Name
		}
		canonical[s.Name] = name
		require(v, b.States, p+"states.", name, m.Name+"."+name)
	}
	for name, s := range b.States {
		q := p + "states." + name
		if target, ok := canonical[name]; !ok {
			v.add(q, "unknown contract state")
		} else if target != name {
			v.add(q, "bind canonical state %s instead", target)
		}
		if s.Absent {
			if len(m.Instances) == 0 {
				v.add(q+".absent", "requires an instance locator")
			}
			for _, id := range m.Instances {
				i := b.Instances[id]
				if strings.TrimSpace(i.Scope) == "" && i.Redux == nil && i.XState == nil {
					v.add(p+"instances."+id+".scope", "absent state %s requires a scope or adapter path", name)
				}
			}
		} else if s.Beacon == "" && s.Redux == nil && s.XState == nil && s.DOM == nil {
			v.add(q, "state requires a layer")
		}
		v.adapters(q, s.Redux, s.XState, true)
		if s.DOM != nil {
			v.predicate(q+".dom", s.DOM)
		}
	}
	for name, f := range b.Fields {
		q := p + "fields." + name
		if !slices.ContainsFunc(m.Fields, func(field statewalk.Field) bool { return field.Name == name }) {
			v.add(q, "unknown contract field")
		}
		v.field(q, f)
	}
	for name, f := range b.Reports {
		v.field(p+"reports."+name, f)
	}

	codes := map[string]bool{}
	for _, a := range m.Actions {
		if require(v, b.Actions, p+"actions.", a.Name, m.Name+"."+a.Name) {
			v.action(p+"actions."+a.Name, b.Actions[a.Name], a)
		}
		for _, r := range a.Refusals {
			if r.Code != "" { // An uncoded refusal has no DOM code to bind.
				codes[r.Code] = true
			}
		}
		for _, param := range a.Params {
			if param.Refusal != "" {
				codes[param.Refusal] = true
			}
		}
	}
	for name := range b.Actions {
		if !slices.ContainsFunc(m.Actions, func(a statewalk.Action) bool { return a.Name == name }) {
			v.add(p+"actions."+name, "unknown contract action")
		}
	}
	for code := range codes {
		require(v, b.Refusals, p+"refusals.", code, m.Name+"!"+code)
	}
	for code, r := range b.Refusals {
		q := p + "refusals." + code
		if !codes[code] {
			v.add(q, "unknown refusal code")
		}
		v.predicate(q+".dom", r.DOM)
	}
}
