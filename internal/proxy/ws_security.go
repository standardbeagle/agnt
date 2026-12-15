package proxy

import (
	"context"
	"errors"
	"net/url"
	"sort"
	"strings"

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
			"note":               secaudit.BaselineDisclaimer,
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
		runCtx, cancel := context.WithTimeout(context.Background(), secaudit.MaxDurationCeiling+15e9)
		defer cancel()
		report := secaudit.Run(runCtx, target, endpoints, secaudit.Config{Consent: consent, Page: ps.SecAuditPage()})
		writeControlResponse(conn, "security_response", reqID, map[string]interface{}{
			"mode":   "report",
			"report": report,
		}, "")
	default:
		writeControlResponse(conn, "security_response", reqID, nil, "unknown security action "+action+" (use \"\"/\"dry-run\" or \"run\")")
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
