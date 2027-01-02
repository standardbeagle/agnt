package incident

import (
	"time"

	"github.com/standardbeagle/agnt/internal/finding"
)

// IncidentView is the pull-side projection of an InboxEntry, enriched with
// remediation guidance. Used by get_incidents output and AggregateRemediation.
type IncidentView struct {
	ID          string      `json:"id"`
	Fingerprint string      `json:"fingerprint"`
	FirstSeen   time.Time   `json:"first_seen"`
	LastSeen    time.Time   `json:"last_seen"`
	Count       int         `json:"count"`
	Severity    Severity    `json:"severity"`
	Source      Source      `json:"source"`
	Category    string      `json:"category,omitempty"`
	Summary     string      `json:"summary,omitempty"`
	Payload     *string     `json:"payload,omitempty"` // hydrated when detail="full"
	Ctx         Context     `json:"context,omitempty"`
	Remediation Remediation `json:"remediation,omitempty"`
	Read        bool        `json:"read"`
}

// ToolSuggestion is a pre-filled tool call with a one-line rationale. It is a
// type alias of finding.NextAction so get_incidents output is unchanged.
type ToolSuggestion = finding.NextAction

type toolCall struct {
	tool string
	args map[string]any
}

type route struct {
	primary  toolCall
	fallback toolCall // zero = none
	skill    string
	// context names keys from Context to inject into tool args
	context []string
}

// routes maps every Source to remediation guidance. Each Source must have an entry.
var routes = map[Source]route{
	SourceBrowserJS: {
		// Session-scoped page triage — argument-complete, no raw JS. The
		// caller runs this verbatim; proxy_id is injected from the context.
		primary: toolCall{"currentpage", map[string]any{
			"action": "triage",
		}},
		fallback: toolCall{"proxylog", map[string]any{
			"types": []string{"error", "custom"},
		}},
		skill:   "agnt:browser-debug",
		context: []string{"proxy_id"},
	},
	SourceBrowserJSUntrusted: {
		// Reported by a connection the proxy does not trust, so the text is
		// the sender's. Read the logged report first (proxylog labels it
		// untrusted), then check whether the error reproduces on the local,
		// trusted page before acting on it.
		primary: toolCall{"proxylog", map[string]any{
			"types": []string{"error"},
		}},
		fallback: toolCall{"currentpage", map[string]any{
			"action": "triage",
		}},
		skill:   "agnt:browser-debug",
		context: []string{"proxy_id"},
	},
	SourceChaosSwallow: {
		// A chaos-injected failure drew no error from the app. The proxy log
		// shows the faulted request and that no JS error or error-level log
		// followed; the page triage shows what the user was left looking at.
		primary: toolCall{"proxylog", map[string]any{
			"types": []string{"http", "error", "custom"},
		}},
		fallback: toolCall{"currentpage", map[string]any{
			"action": "triage",
		}},
		skill:   "agnt:browser-debug",
		context: []string{"proxy_id"},
	},
	SourceChaosReported: {
		// The page reported a chaos-injected failure: expected under chaos.
		// The proxy log pairs the injected request with the error the page
		// raised; the page triage shows whether the user was told.
		primary: toolCall{"proxylog", map[string]any{
			"types": []string{"http", "error"},
		}},
		fallback: toolCall{"currentpage", map[string]any{
			"action": "triage",
		}},
		skill:   "agnt:browser-debug",
		context: []string{"proxy_id"},
	},
	SourceHTTP5xx: {
		primary: toolCall{"proxylog", map[string]any{
			"types":        []string{"http"},
			"status_codes": []int{500, 502, 503, 504},
		}},
		fallback: toolCall{"proc", map[string]any{
			"action": "output",
			"tail":   200,
		}},
		skill:   "daemon-debug",
		context: []string{"proxy_id", "process_id"},
	},
	SourceHTTP5xxUntrusted: {
		primary: toolCall{"proxylog", map[string]any{
			"types":        []string{"http"},
			"status_codes": []int{500, 502, 503, 504},
		}},
		fallback: toolCall{"proc", map[string]any{
			"action": "output",
			"tail":   200,
		}},
		skill:   "daemon-debug",
		context: []string{"proxy_id", "process_id"},
	},
	SourceHTTP4xx: {
		primary: toolCall{"proxylog", map[string]any{
			"types":        []string{"http"},
			"status_codes": []int{400, 401, 403, 404},
		}},
		skill:   "daemon-debug",
		context: []string{"proxy_id"},
	},
	SourceTransportErr: {
		primary:  toolCall{"proxy", map[string]any{"action": "status"}},
		fallback: toolCall{"proc", map[string]any{"action": "status"}},
		skill:    "daemon-debug",
		context:  []string{"proxy_id", "process_id"},
	},
	SourceProxyDiag: {
		primary: toolCall{"daemon", map[string]any{"action": "doctor"}},
		skill:   "daemon-health-check",
	},
	SourceProcessAlert: {
		primary:  toolCall{"proc", map[string]any{"action": "output", "tail": 500}},
		fallback: toolCall{"proc", map[string]any{"action": "script_output"}},
		skill:    "agnt-process-proxy",
		context:  []string{"process_id"},
	},
	SourceProcessOutput: {
		primary: toolCall{"proc", map[string]any{"action": "output", "tail": 200}},
		skill:   "agnt-process-proxy",
		context: []string{"process_id"},
	},
	SourceProcessCrash: {
		primary:  toolCall{"proc", map[string]any{"action": "output", "tail": 200}},
		fallback: toolCall{"daemon", map[string]any{"action": "doctor"}},
		skill:    "agnt-process-proxy",
		context:  []string{"process_id"},
	},
	SourceBrowserCrash: {
		// The browser is gone; its record (exit status, output tail) stays on
		// the list for a while. Start a new one once the cause is known.
		primary: toolCall{"browser", map[string]any{"action": "list"}},
		skill:   "agnt:browser-debug",
	},
	SourceAutomationCrash: {
		primary: toolCall{"automation", map[string]any{"action": "list"}},
		skill:   "agnt:browser-debug",
	},
	SourceBuildFail: {
		primary:  toolCall{"proc", map[string]any{"action": "output", "tail": 500}},
		fallback: toolCall{"proc", map[string]any{"action": "script_output"}},
		skill:    "kill-dev-processes",
		context:  []string{"process_id"},
	},
	SourceRenderStorm: {
		// The full text names the trigger and the components re-rendered with
		// it. It comes first because a loop that fetches soon pushes its own
		// record out of the traffic log.
		primary: toolCall{"get_incidents", map[string]any{"detail": "full"}},
		fallback: toolCall{"proxylog", map[string]any{
			"types": []string{"custom"},
		}},
		skill:   "agnt:browser-debug",
		context: []string{"proxy_id"},
	},
	SourceExternal: {
		// Reported from outside agnt (error_queue): there is no agnt-side
		// resource to inspect, so the next step is the full reported text.
		// The usual follow-up is reproducing the failure locally, which is the
		// process skill's ground.
		primary: toolCall{"get_incidents", map[string]any{"detail": "full"}},
		skill:   "agnt-process-proxy",
	},
}

// ValidSkillHints is the closed set of skill names Resolve (and genericFallback)
// may emit. Every route.skill must be a member — TestSkillHints_AreShipped pins
// this so a typo like "systematic-debugging" or "agnt-process-manager" (both of
// which pointed at skills that do not exist) fails CI. In-repo skills (daemon-*)
// are verified on disk by that test; the rest ship via the standalone agnt
// marketplace repo (agnt:*, agnt-*, kill-dev-processes).
var ValidSkillHints = map[string]bool{
	"agnt:browser-debug":  true,
	"agnt-process-proxy":  true,
	"kill-dev-processes":  true,
	"daemon-debug":        true, // .claude/skills/daemon-debug
	"daemon-health-check": true, // .claude/skills/daemon-health-check
}

// inRepoSkillHints are the ValidSkillHints that ship inside this repo under
// .claude/skills/<name>; the contract test asserts each exists on disk.
var inRepoSkillHints = []string{"daemon-debug", "daemon-health-check"}

// genericFallback is used when no route is registered for a Source.
var genericFallback = route{
	primary: toolCall{"get_incidents", map[string]any{
		"severity": []string{"error", "critical"},
	}},
	skill: "daemon-debug",
}

// Resolve returns remediation guidance for ev. Never returns a zero Remediation.
func Resolve(ev *IncidentEvent) Remediation {
	r, ok := routes[ev.Source]
	if !ok {
		r = genericFallback
	}
	return Remediation{
		PrimaryTool:  r.primary.tool,
		PrimaryArgs:  mergeContext(r.primary.args, ev.Ctx, r.context),
		FallbackTool: r.fallback.tool,
		FallbackArgs: mergeContext(r.fallback.args, ev.Ctx, r.context),
		SkillHint:    r.skill,
	}
}

// AggregateRemediation picks the dominant skill+tools across a slice of incidents,
// weighted by occurrence count.
func AggregateRemediation(incidents []IncidentView) (skill string, tools []ToolSuggestion) {
	skillWeight := map[string]int{}
	var skillOrder []string // first-appearance order: the deterministic tie-break
	seen := map[string]bool{}

	for _, iv := range incidents {
		w := iv.Count
		if w <= 0 {
			w = 1
		}
		if hint := iv.Remediation.SkillHint; hint != "" {
			if _, ok := skillWeight[hint]; !ok {
				skillOrder = append(skillOrder, hint)
			}
			skillWeight[hint] += w
		}
		if iv.Remediation.PrimaryTool != "" && !seen[iv.Remediation.PrimaryTool] {
			seen[iv.Remediation.PrimaryTool] = true
			tools = append(tools, ToolSuggestion{
				Tool:      iv.Remediation.PrimaryTool,
				Args:      iv.Remediation.PrimaryArgs,
				Rationale: "primary remediation for " + string(iv.Source),
			})
		}
	}

	// Dominant skill by weighted count. Iterate in first-appearance order, not
	// over the map: a tie must name the same skill on every pull, and the
	// incidents arrive in priority order, so the earliest one wins it.
	best := 0
	for _, s := range skillOrder {
		if w := skillWeight[s]; w > best {
			best = w
			skill = s
		}
	}
	return skill, tools
}

// contextValue extracts a named field from a Context struct.
func contextValue(ctx Context, key string) (any, bool) {
	switch key {
	case "process_id":
		if ctx.ProcessID != "" {
			return ctx.ProcessID, true
		}
	case "proxy_id":
		if ctx.ProxyID != "" {
			return ctx.ProxyID, true
		}
	case "session_id":
		if ctx.SessionID != "" {
			return ctx.SessionID, true
		}
	case "project_path":
		if ctx.ProjectPath != "" {
			return ctx.ProjectPath, true
		}
	case "url", "page":
		if ctx.URL != "" {
			return ctx.URL, true
		}
	case "port":
		if ctx.Port != 0 {
			return ctx.Port, true
		}
	}
	return nil, false
}

// mergeContext copies contextKeys from ctx into a clone of base args.
func mergeContext(base map[string]any, ctx Context, contextKeys []string) map[string]any {
	if len(base) == 0 && len(contextKeys) == 0 {
		return nil
	}
	out := make(map[string]any, len(base)+len(contextKeys))
	for k, v := range base {
		out[k] = v
	}
	for _, k := range contextKeys {
		if v, ok := contextValue(ctx, k); ok {
			out[k] = v
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
