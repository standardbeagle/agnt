package proxy

import (
	"context"
	"errors"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
)

// handleSecurityRequest serves the panel's security_request frames. It runs the
// active API baseline directly on this proxy's own upstream — the same engine
// the security_audit MCP tool drives, reached here without a daemon round trip,
// exactly as chaos_request acts on this proxy's chaos engine.
//
// It is privileged (refused to an untrusted connection, see
// handleSecurityRequestMsg): it SENDS requests to the dev server, and with the
// state-change opt-in those requests create or change data. The target is never
// caller-controlled — ResolveTarget is given this proxy's configured upstream
// and admits it only when it resolves to a loopback or private address.
func (ps *ProxyServer) handleSecurityRequest(conn wsJSONWriter, data map[string]interface{}) {
	reqID := getStringField(data, "request_id")
	action := getStringField(data, "action")

	target, err := secaudit.ResolveTarget(ps.TargetURL.String(), nil)
	if err != nil {
		var refused *secaudit.ErrTargetRefused
		if errors.As(err, &refused) {
			writeControlResponse(conn, "security_response", reqID, nil,
				"active security probe refused: "+refused.Reason+" (the probe only ever touches a local dev server)")
			return
		}
		writeControlResponse(conn, "security_response", reqID, nil, "could not resolve the upstream: "+err.Error())
		return
	}

	endpoints := ps.observedAPIEndpoints()

	consent := secaudit.Consent{
		StateChanging: getBoolField(data, "allow_state_change"),
		Delete:        getBoolField(data, "allow_delete"),
	}

	switch action {
	case "", "dry-run":
		// Report the target and what would run, so the panel can show the
		// operator the plan with the data-changing opt-ins unticked.
		writeControlResponse(conn, "security_response", reqID, map[string]interface{}{
			"mode":               "plan",
			"target":             target.Origin(),
			"endpoints_observed": len(endpoints),
			"will_change_data":   consent.StateChanging,
			"will_delete":        consent.Delete,
			// The same policy the run applies: what it would probe, what it
			// skips and why, and the opt-ins it was asked with (off unless
			// the request set them).
			"plan": secaudit.PlanRun(endpoints, consent),
			"note": secaudit.BaselineDisclaimer,
		}, "")
	case "run":
		if len(endpoints) == 0 {
			writeControlResponse(conn, "security_response", reqID, map[string]interface{}{
				"mode":   "empty",
				"target": target.Origin(),
				"note":   "No API calls have been seen yet. Use the app so agnt can observe its endpoints, then run again.",
			}, "")
			return
		}
		// Through the shared run registry, keyed by proxy id: one probe per
		// proxy whatever started it, and cancellable from the panel or the
		// MCP tool. Progress is pushed as security_progress frames.
		done, err := secaudit.StartRun(ps.ID, secaudit.RunMeta{ProjectPath: ps.Path, Plan: planPtr(secaudit.PlanRun(endpoints, consent))}, func(ctx context.Context, env secaudit.RunEnv) *secaudit.APIReport {
			return secaudit.Run(ctx, target, endpoints, secaudit.Config{Consent: consent, Page: ps.SecAuditPage(), Progress: env.Progress, Track: env.Track, Nonce: env.Nonce})
		}, func(p secaudit.Progress) {
			writeControlResponse(conn, "security_progress", reqID, p, "")
		})
		if err != nil {
			writeControlResponse(conn, "security_response", reqID, nil, err.Error())
			return
		}
		<-done
		writeControlResponse(conn, "security_response", reqID, map[string]interface{}{
			"mode":   "report",
			"report": secaudit.RunStatusOf(ps.ID).Report,
		}, "")
	case "cancel":
		found, ended := secaudit.CancelRun(ps.ID, 2*time.Second)
		writeControlResponse(conn, "security_response", reqID, map[string]interface{}{
			"mode":        "cancelled",
			"was_running": found,
			"stopped":     ended,
		}, "")
	case "status":
		writeControlResponse(conn, "security_response", reqID, map[string]interface{}{
			"mode":   "status",
			"status": secaudit.RunStatusOf(ps.ID),
		}, "")
	default:
		writeControlResponse(conn, "security_response", reqID, nil, "unknown security action "+action+" (use \"\"/\"dry-run\", \"run\", \"status\" or \"cancel\")")
	}
}

// observedAPIEndpoints gathers the endpoints this proxy has seen the app call,
// from its own traffic log. Untrusted-visitor rows and agnt's own control
// traffic are left out, and credentials are never read here (the log redacts
// Authorization/Cookie). It mirrors the MCP tool's observedEndpoints so the
// panel and the tool probe the same set.
func (ps *ProxyServer) observedAPIEndpoints() []secaudit.Endpoint {
	entries := ps.logger.Query(LogFilter{Types: []LogEntryType{LogTypeHTTP}, Limit: 1000})
	seen := map[string]bool{}
	var out []secaudit.Endpoint
	for _, e := range entries {
		if e.HTTP == nil || e.Untrusted || e.HTTP.Chaos {
			continue
		}
		p := endpointPath(e.HTTP.URL)
		if p == "" || strings.HasPrefix(p, "/__devtool") {
			continue
		}
		method := strings.ToUpper(e.HTTP.Method)
		key := method + " " + p
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, secaudit.Endpoint{
			Method:      method,
			Path:        p,
			SampleBody:  e.HTTP.RequestBody,
			ContentType: e.HTTP.RequestHeaders["content-type"],
		})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out
}

func endpointPath(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	p := u.Path
	if u.RawQuery != "" {
		p += "?" + u.RawQuery
	}
	return p
}

func planPtr(p secaudit.Plan) *secaudit.Plan { return &p }
