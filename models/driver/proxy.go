//go:build linux

package main

import (
	"context"
	"fmt"
	"strings"
	"syscall"
	"time"
)

// proxyBinding binds models/proxy.kdl (contract: models/README.md, "proxy").
type proxyBinding struct {
	w    *world
	addr map[string]string // proxy id -> the listen address its start reply gave
}

var proxyProject = map[string]string{"p1": "A", "p2": "B"}

func (b *proxyBinding) reset(ctx context.Context, w *world, fixture string) reply {
	if fixture != "daemon-up" {
		return unsupported("fixture " + fixture)
	}
	b.w, b.addr = w, map[string]string{}
	for _, p := range []string{"A", "B"} {
		if _, err := w.project(ctx, p, ""); err != nil {
			return fault("project %s: %v", p, err)
		}
		if _, err := w.app(p); err != nil {
			return fault("app %s: %v", p, err)
		}
	}
	return ok("")
}

func (b *proxyBinding) observeAs(machine, state string) string {
	if machine == "Proxy" && state == "Stopped" {
		return "Absent"
	}
	return state
}

func (b *proxyBinding) perform(ctx context.Context, r request) reply {
	switch r.Machine + "." + r.Action {
	case "Daemon.restart": // D-4: the operator's CLI
		if out, err := b.w.agnt(ctx, "", "daemon", "restart"); err != nil {
			return fault("agnt daemon restart: %v %s", err, out)
		}
		return done()
	case "Daemon.crash": // D-5, environment: SIGKILL the daemon, then the next command starts one
		pid := b.w.daemonPID()
		if pid == 0 {
			return fault("no daemon process found for this world")
		}
		if err := syscall.Kill(pid, syscall.SIGKILL); err != nil {
			return fault("kill %d: %v", pid, err)
		}
		for i := 0; i < 100 && syscall.Kill(pid, 0) == nil; i++ {
			time.Sleep(50 * time.Millisecond)
		}
		if _, err := b.w.agnt(ctx, "", "daemon", "ensure"); err != nil {
			return fault("agnt daemon ensure: %v", err)
		}
		return done()
	}
	project, ok := proxyProject[r.Instance]
	if !ok {
		return fault("unknown proxy instance %q", r.Instance)
	}
	if r.Role != "client" {
		return unsupported("the " + r.Role + " has no proxy command")
	}
	args := map[string]any{"id": r.Instance}
	switch r.Action {
	case "start", "startAgain": // D-1
		args["action"] = "start"
		args["target_url"] = b.w.apps[project].url
	case "stop": // D-2
		args["action"] = "stop"
	case "restart": // D-3
		args["action"] = "restart"
	default:
		return unsupported("action " + r.Action)
	}
	tr, err := b.w.callRetry(ctx, project, "proxy", args)
	if err != nil {
		return fault("proxy %s: %v", r.Action, err)
	}
	if tr.isErr {
		if contains(tr.text, "not found", "no proxy") {
			return refused("not_found", strings.TrimSpace(tr.text))
		}
		return refused("error", strings.TrimSpace(tr.text))
	}
	if a, _ := tr.data["listen_addr"].(string); a != "" {
		b.addr[r.Instance] = a
	}
	return done()
}

func (b *proxyBinding) observe(ctx context.Context, machine, instance string) reply {
	if machine == "Daemon" {
		if b.w.daemonUp(ctx) {
			return ok("Up")
		}
		return ok("Down")
	}
	project := proxyProject[instance]
	tr, err := b.w.callRetry(ctx, project, "proxy", map[string]any{"action": "status", "id": instance})
	if err != nil {
		return fault("proxy status: %v", err)
	}
	status := "running"
	if tr.isErr {
		if !contains(tr.text, "not found", "no proxy") {
			return fault("proxy status: %s", tr.text)
		}
		status = "not found"
	} else if st, _ := tr.data["state"].(string); st != "running" {
		// D-1: `state` is the documented readiness field ("running", "waiting_for_dependencies").
		status = fmt.Sprintf("state %q", st)
	} else if running, _ := tr.data["running"].(bool); !running {
		// `running` is the field the tool documents "for status"; it must agree with `state`.
		status = "state \"running\" but running is not true"
	}
	// The address the start reply named: a client holds on to it, so the proxy must answer there.
	reach := "never started"
	if a := b.addr[instance]; a != "" {
		o := get(ctx, "http://"+a+"/__statewalk_probe")
		switch {
		case o.status == 200 && strings.HasPrefix(o.body, "app-"+project):
			reach = "reaches the app"
		case o.status == 0 && !listening(a):
			reach = "nothing listens"
		default:
			reach = fmt.Sprintf("answers %d %q %s", o.status, firstLine(o.body), o.err)
		}
	}
	switch {
	case status == "running" && reach == "reaches the app":
		return ok("Running")
	case status == "not found" && reach != "reaches the app" && (reach == "never started" || reach == "nothing listens"):
		return ok("Absent")
	}
	return ok(fmt.Sprintf("Inconsistent(status %s; listen address %s %s)", status, b.addr[instance], reach))
}

func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	if len(s) > 80 {
		s = s[:80]
	}
	return s
}

// settleWindow: a proxy start or a daemon restart is done when its reply comes; a restore runs before the new daemon answers.
func (b *proxyBinding) settleWindow() time.Duration { return 5 * time.Second }
