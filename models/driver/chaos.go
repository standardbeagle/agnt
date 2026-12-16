//go:build linux

package main

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// chaosBinding binds models/chaos.kdl (contract: models/README.md, "chaos").
type chaosBinding struct {
	w    *world
	addr string             // the proxy's listen address
	sent map[string]outcome // request instance -> what the client saw
}

const chaosProxy = "px"

func (b *chaosBinding) reset(ctx context.Context, w *world, fixture string) reply {
	if fixture != "proxy-up" {
		return unsupported("fixture " + fixture)
	}
	b.w, b.sent = w, map[string]outcome{}
	if _, err := w.project(ctx, "A", ""); err != nil {
		return fault("project: %v", err)
	}
	a, err := w.app("A")
	if err != nil {
		return fault("app: %v", err)
	}
	tr, err := b.chaos(ctx, map[string]any{"action": "start", "id": chaosProxy, "target_url": a.url})
	if err != nil || tr.isErr {
		return fault("proxy start: %v %s", err, tr.text)
	}
	b.addr, _ = tr.data["listen_addr"].(string)
	if b.addr == "" {
		return fault("proxy start named no listen_addr: %s", tr.text)
	}
	return ok("")
}

func (b *chaosBinding) chaos(ctx context.Context, args map[string]any) (toolResult, error) {
	if _, ok := args["action"]; !ok {
		args["action"] = "chaos"
		args["id"] = chaosProxy
	}
	return b.w.callRetry(ctx, "A", "proxy", args)
}

func (b *chaosBinding) observeAs(machine, state string) string {
	switch {
	case machine == "Rule" && (state == "Armed" || state == "Spent"):
		return "Listed"
	case machine == "Rule" && state == "Cleared":
		return "Absent"
	}
	return state
}

// rule r1: one lost_response rule that may hit once, on the requests the scenarios send (/q1, /q2).
var chaosRule = map[string]any{"id": "r1", "type": "lost_response", "enabled": true, "max_hits": 1, "url_pattern": "/q[0-9]"}

func (b *chaosBinding) perform(ctx context.Context, r request) reply {
	if r.Machine == "Request" {
		if r.Role != "browser" {
			return unsupported("only a browser sends requests")
		}
		// C-5, C-6: one GET through the proxy on a fresh connection.
		b.sent[r.Instance] = get(ctx, "http://"+b.addr+"/"+r.Instance)
		return done()
	}
	if r.Role != "client" {
		return unsupported("the " + r.Role + " has no chaos control")
	}
	var args map[string]any
	switch r.Action {
	case "enable", "disable", "clear": // C-1, C-3
		args = map[string]any{"chaos_operation": r.Action}
	case "set", "setAgain": // C-2
		args = map[string]any{"chaos_operation": "set", "chaos_config": map[string]any{"enabled": true, "rules": []any{chaosRule}}}
	default:
		return unsupported("action " + r.Action)
	}
	tr, err := b.chaos(ctx, args)
	if err != nil {
		return fault("chaos %s: %v", r.Action, err)
	}
	if tr.isErr {
		return refused("error", strings.TrimSpace(tr.text))
	}
	return done()
}

func (b *chaosBinding) observe(ctx context.Context, machine, instance string) reply {
	switch machine {
	case "Engine":
		tr, err := b.chaos(ctx, map[string]any{"chaos_operation": "status"})
		if err != nil || tr.isErr {
			return fault("chaos status: %v %s", err, tr.text)
		}
		if on, _ := tr.data["chaos_enabled"].(bool); on {
			return ok("On")
		}
		return ok("Off")
	case "Rule":
		tr, err := b.chaos(ctx, map[string]any{"chaos_operation": "list_rules"})
		if err != nil || tr.isErr {
			return fault("chaos list_rules: %v %s", err, tr.text)
		}
		rules, _ := tr.data["chaos_rules"].([]any)
		for _, x := range rules {
			rule, _ := x.(map[string]any)
			if rule["id"] == instance {
				hits, _ := rule["times_applied"].(float64)
				rep := ok("Listed")
				rep.Fields = map[string]any{"hits": int(hits)}
				return rep
			}
		}
		return ok("Absent")
	case "Request":
		o, sent := b.sent[instance]
		served := b.w.apps["A"].served("/" + instance)
		rep := ok("Unsent")
		if sent {
			rep.Fields = map[string]any{"served": min(served, 1)}
			switch {
			case o.status == 200 && strings.HasPrefix(o.body, "app-A /"+instance):
				rep.State = "Answered"
			case o.status == 0:
				rep.State = "Lost"
			default:
				rep.State = fmt.Sprintf("HTTP%d(%s)", o.status, firstLine(o.body))
			}
		}
		return rep
	}
	return fault("unknown machine %q", machine)
}

// settleWindow: chaos operations apply before they reply.
func (b *chaosBinding) settleWindow() time.Duration { return 3 * time.Second }
