package tools

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/flowhistory"
	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/go-sdk/mcp"
)

// flowClient is the daemon surface the flow tool needs. *daemonclient.Client
// satisfies it; tests inject a fake.
type flowClient interface {
	ProxyFlowStart(id, name string) (map[string]interface{}, error)
	ProxyFlowStop(id string) (*proxy.FlowRecording, error)
	ProxyFlowStatus(id string) (map[string]interface{}, error)
	ProxyLogQueryFull(proxyID string, filter protocol.LogQueryFilter) ([]proxy.LogEntry, int64, int64, error)
}

// FlowInput drives the flow tool.
type FlowInput struct {
	Action    string `json:"action" jsonschema:"Operation: start, stop, status, report, compare, or list."`
	ProxyID   string `json:"proxy_id,omitempty" jsonschema:"Proxy to record on (start, stop, status)."`
	Name      string `json:"name,omitempty" jsonschema:"Recording name (start, report). Letters, digits, dot, dash, underscore."`
	Before    string `json:"before,omitempty" jsonschema:"compare: the earlier recording's name."`
	After     string `json:"after,omitempty" jsonschema:"compare: the later recording's name."`
	Directory string `json:"directory,omitempty" jsonschema:"Project directory whose .agnt/flows store to use. Defaults to the session project."`
	Raw       bool   `json:"raw,omitempty" jsonschema:"Return the full JSON report instead of the compact text."`
}

// FlowOutput is the structured result.
type FlowOutput struct {
	Summary    string                  `json:"summary"`
	Path       string                  `json:"path,omitempty"`
	Report     *flowhistory.Report     `json:"report,omitempty"`
	Comparison *flowhistory.Comparison `json:"comparison,omitempty"`
	Names      []string                `json:"names,omitempty"`
	// LicenseWarning is the license's notice: it has expired and Pro still
	// works, or it ends soon.
	LicenseWarning string `json:"license_warning,omitempty"`
}

// flowGatedActions need the whole_site capability.
var flowGatedActions = map[string]bool{"start": true, "status": true}

// flowFreeActions need no license. stop is among them so that a recording
// running when the license ends is still saved, and report and compare so that
// what was recorded stays readable: only start begins Pro work.
var flowFreeActions = map[string]bool{"stop": true, "list": true, "report": true, "compare": true}

type flowHandler struct {
	lic      *license.Manager
	clientFn func() (flowClient, error)

	// stopping is held by one stop at a time, from finding a kept recording to
	// saving it: saving redacts the recording in place.
	stopping sync.Mutex

	mu sync.Mutex
	// unsaved holds stopped recordings that could not be saved. The proxy has let
	// go of them, so these are the only copies: the next stop saves them.
	unsaved []unsavedFlow
}

type unsavedFlow struct {
	// project and proxyID are what the recording belongs to. The id is the
	// proxy's full one, whichever part of it the user typed.
	project, proxyID string
	saved            *flowhistory.Saved
	stormErr         error
}

func (u unsavedFlow) name() string { return u.saved.Recording.Name }

const flowToolDescription = `Record a whole multi-page flow through the proxy and find its API waste (Pro: whole_site).

Start a recording, walk the flow in the browser (or drive it), stop. The proxy
records every navigation and fetch/XHR with its response body and the page that
made it, across page loads and SPA route changes. stop analyses it and saves it
to .agnt/flows/<name>.json:

  duplicate:    the same GET answered with an identical body more than once
                (warning within one page, info across pages: cache it)
  n_plus_one:   a list response, then ≥3 per-item calls whose ids came from it
  computable:   a response that an earlier response on the same page already
                held (an object inside it, or an array's length or field sum)
  render_storm: a React component that re-renders without end, or far more often
                than the screen draws, with nobody touching the page (from the
                free React render tracker, __devtool.react.renders())

Each finding has evidence (calls, ms, bytes) and a fix. After fixing, record the
flow again under a new name and compare: the counts must drop.

Actions:
  start   {proxy_id, name}   begin recording
  stop    {proxy_id}         end, analyse, save, report (works without a license)
  status  {proxy_id}         is a recording running, how many calls so far
  report  {name}             re-analyse a saved recording (free)
  compare {before, after}    before/after delta of two saved recordings (free)
  list                       saved recording names (free)`

// RegisterFlowTool registers the flow tool.
func RegisterFlowTool(server *mcp.Server, lic *license.Manager, clientFn func() (flowClient, error)) {
	h := &flowHandler{lic: lic, clientFn: clientFn}
	addLenientTool(server, &mcp.Tool{Name: "flow", Description: flowToolDescription},
		func(ctx context.Context, _ *mcp.CallToolRequest, in FlowInput) (*mcp.CallToolResult, FlowOutput, error) {
			return h.handle(ctx, in)
		})
}

// FlowClient returns the daemon client for the flow tool.
func (dt *DaemonTools) FlowClient() (flowClient, error) {
	if err := dt.ensureConnected(); err != nil {
		return nil, err
	}
	return dt.currentClient().Client(), nil
}

// flowGate is the refusal of a flow action.
func flowGate(action string) proGate {
	return proGate{Action: "flow " + action, Is: "Recording a flow is", Capability: license.CapWholeSite,
		Free: "`stop`, `list`, `report` and `compare` stay free."}
}

func (h *flowHandler) handle(ctx context.Context, in FlowInput) (*mcp.CallToolResult, FlowOutput, error) {
	warning := ""
	if flowGatedActions[in.Action] || in.Action == "stop" {
		var refusal string
		// stop is never refused, and still passes the notice on.
		if warning, refusal = flowGate(in.Action).check(h.lic); refusal != "" && flowGatedActions[in.Action] {
			return fail[FlowOutput](refusal)
		}
	}
	res, out, err := h.run(ctx, in)
	if warning != "" {
		// Also when the action failed: the license may give a notice only once a
		// day for all tools, and it must not get lost here.
		out.LicenseWarning = warning
		if res != nil && res.IsError {
			res = withLines(res, licenseLine(warning))
		} else {
			out.Summary = strings.TrimRight(out.Summary, "\n") + "\nLicense: " + warning
		}
	}
	return res, out, err
}

func (h *flowHandler) run(_ context.Context, in FlowInput) (*mcp.CallToolResult, FlowOutput, error) {
	if !flowGatedActions[in.Action] && !flowFreeActions[in.Action] {
		return fail[FlowOutput]("unknown action: " + in.Action + " (start, stop, status, report, compare, list)")
	}
	dir := in.Directory
	if dir == "" {
		dir = getProjectPath()
	}

	switch in.Action {
	case "list":
		names, err := flowhistory.List(dir)
		if err != nil {
			return fail[FlowOutput]("list recordings: " + err.Error())
		}
		s := "no saved flow recordings"
		if len(names) > 0 {
			s = "saved flow recordings: " + strings.Join(names, ", ")
		}
		return nil, FlowOutput{Summary: s, Names: names}, nil
	case "report":
		if in.Name == "" {
			return fail[FlowOutput]("report needs a recording name")
		}
		saved, err := flowhistory.Load(dir, in.Name)
		if err != nil {
			return fail[FlowOutput]("load recording: " + err.Error())
		}
		rep := flowhistory.Analyze(saved.Recording, saved.Storms)
		return h.reportOut(rep, "", in.Raw)
	case "compare":
		if in.Before == "" || in.After == "" {
			return fail[FlowOutput]("compare needs before and after recording names")
		}
		b, err := flowhistory.Load(dir, in.Before)
		if err != nil {
			return fail[FlowOutput]("load " + in.Before + ": " + err.Error())
		}
		a, err := flowhistory.Load(dir, in.After)
		if err != nil {
			return fail[FlowOutput]("load " + in.After + ": " + err.Error())
		}
		cmp := flowhistory.Compare(flowhistory.Analyze(b.Recording, b.Storms), flowhistory.Analyze(a.Recording, a.Storms))
		out := FlowOutput{Summary: formatComparison(cmp)}
		if in.Raw {
			out.Comparison = cmp
		}
		return nil, out, nil
	}

	// start / stop / status talk to the proxy.
	if in.ProxyID == "" {
		return fail[FlowOutput](in.Action + " needs proxy_id")
	}
	if h.clientFn == nil {
		return fail[FlowOutput]("flow recording needs daemon mode")
	}
	if in.Action == "stop" {
		h.stopping.Lock()
		defer h.stopping.Unlock()
	}
	unsaved, kept := h.unsavedFor(in.ProxyID)
	client, err := h.clientFn()
	if err != nil {
		if in.Action == "stop" && kept {
			return h.saveUnsaved(unsaved, dir, "", in.Raw) // needs no daemon
		}
		return fail[FlowOutput]("reach daemon: " + err.Error())
	}
	switch in.Action {
	case "start":
		if !flowhistory.ValidNewName(in.Name) {
			return fail[FlowOutput]("start needs a name: letters, digits, dot, dash or underscore (max 59), not ending in .prev, which names the version a recording replaced")
		}
		if kept {
			return fail[FlowOutput](unsaved.note())
		}
		if _, err := client.ProxyFlowStart(in.ProxyID, in.Name); err != nil {
			return fail[FlowOutput]("start recording: " + err.Error())
		}
		return nil, FlowOutput{Summary: fmt.Sprintf("recording flow %q on proxy %s — walk the flow, then flow stop", in.Name, in.ProxyID)}, nil
	case "status":
		st, err := client.ProxyFlowStatus(in.ProxyID)
		if err != nil {
			return fail[FlowOutput]("status: " + err.Error())
		}
		summary := "no flow recording running on " + in.ProxyID
		if rec, _ := st["recording"].(bool); rec {
			m, _ := st["status"].(map[string]interface{})
			summary = fmt.Sprintf("recording %v: %v call(s) so far", m["name"], m["calls"])
		}
		if kept {
			summary += "\n" + unsaved.note()
		}
		return nil, FlowOutput{Summary: summary}, nil
	}

	// stop
	if kept {
		// Another agent may be recording by now: this stop is not about that one.
		running := ""
		if st, err := client.ProxyFlowStatus(in.ProxyID); err == nil {
			if m, _ := st["status"].(map[string]interface{}); m != nil && st["recording"] == true {
				running = fmt.Sprint(m["name"])
			}
		}
		return h.saveUnsaved(unsaved, dir, running, in.Raw)
	}
	rec, err := client.ProxyFlowStop(in.ProxyID)
	if err != nil {
		return fail[FlowOutput]("stop recording: " + err.Error())
	}
	u := unsavedFlow{project: getProjectPath(), proxyID: rec.ProxyID, saved: &flowhistory.Saved{Recording: rec}}
	if u.proxyID == "" {
		u.proxyID = in.ProxyID
	}
	u.saved.Storms, u.stormErr = flowStorms(client, in.ProxyID, rec.Start)
	return h.save(u, dir, in.Raw)
}

// save writes a stopped recording, or keeps it for the next stop.
func (h *flowHandler) save(u unsavedFlow, dir string, raw bool) (*mcp.CallToolResult, FlowOutput, error) {
	path, replaced, err := flowhistory.Save(dir, u.saved)
	h.mu.Lock()
	h.unsaved = slices.DeleteFunc(h.unsaved, func(x unsavedFlow) bool { return x.saved == u.saved })
	if err != nil {
		h.unsaved = append(h.unsaved, u)
	}
	h.mu.Unlock()
	if err != nil {
		return fail[FlowOutput]("save recording: " + err.Error() + ". The recording is kept until this agnt session ends: stop again to retry, with directory to save it elsewhere")
	}
	rep := flowhistory.Analyze(u.saved.Recording, u.saved.Storms)
	if u.stormErr != nil {
		rep.Limits = append(rep.Limits, "React render storms not read: "+u.stormErr.Error())
	}
	res, out, err := h.reportOut(rep, path, raw)
	if replaced {
		out.Summary = fmt.Sprintf("The recording %q saved before is kept as %q.\n", u.name(), u.name()+flowhistory.PrevSuffix) + out.Summary
	}
	return res, out, err
}

// saveUnsaved saves a recording an earlier stop could not, and says so. running
// names a newer recording that is still going.
func (h *flowHandler) saveUnsaved(u unsavedFlow, dir, running string, raw bool) (*mcp.CallToolResult, FlowOutput, error) {
	res, out, err := h.save(u, dir, raw)
	if res == nil || !res.IsError {
		note := fmt.Sprintf("Saved the earlier recording %q, which an earlier stop could not save.", u.name())
		if running != "" {
			note += fmt.Sprintf(" The recording %q is still running: stop again to end it.", running)
		}
		out.Summary = note + "\n" + out.Summary
	}
	return res, out, err
}

func (u unsavedFlow) note() string {
	return fmt.Sprintf("the last recording, %q, is not saved yet and is lost when this agnt session ends: stop saves it, with directory when it should go elsewhere", u.name())
}

// unsavedFor finds the kept recording of a proxy of this project. typed is the
// proxy's id or a part of it, matched as the daemon matches it.
func (h *flowHandler) unsavedFor(typed string) (unsavedFlow, bool) {
	project := getProjectPath()
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, u := range h.unsaved {
		if u.project == project && (u.proxyID == typed || slices.Contains(strings.Split(u.proxyID, ":"), typed)) {
			return u, true
		}
	}
	return unsavedFlow{}, false
}

// flowStorms reads the render-storm reports the page logged since start.
func flowStorms(client flowClient, proxyID string, since time.Time) ([]flowhistory.RenderStorm, error) {
	entries, _, _, err := client.ProxyLogQueryFull(proxyID, protocol.LogQueryFilter{
		Types: []string{string(proxy.LogTypeCustom)},
		Since: since.Format(time.RFC3339Nano),
	})
	if err != nil {
		return nil, err
	}
	return StormsFromLog(entries), nil
}

// StormsFromLog extracts react_render_storm reports from custom log entries.
// Untrusted entries (a tunnel visitor's text) are skipped.
func StormsFromLog(entries []proxy.LogEntry) []flowhistory.RenderStorm {
	var out []flowhistory.RenderStorm
	for _, e := range entries {
		if e.Type != proxy.LogTypeCustom || e.Custom == nil || e.Untrusted {
			continue
		}
		d := e.Custom.Data
		if d == nil {
			continue
		}
		// custom_log nests the caller's data under "data".
		if inner, ok := d["data"].(map[string]interface{}); ok {
			d = inner
		}
		if k, _ := d["kind"].(string); k != "react_render_storm" {
			continue
		}
		trigger, _ := d["trigger"].(map[string]interface{})
		triggerKind, _ := trigger["kind"].(string)
		triggerDetail, _ := trigger["detail"].(string)
		sameValue, _ := trigger["same_value"].(bool)
		s := flowhistory.RenderStorm{
			Component:      fmt.Sprint(d["component"]),
			Renders:        toInt(d["renders"]),
			WindowMs:       int64(toInt(d["window_ms"])),
			UnchangedProps: toInt(d["unchanged_props"]),
			Page:           e.Custom.URL,
			TriggerKind:    triggerKind,
			TriggerDetail:  triggerDetail,
			SameValue:      sameValue,
		}
		if arr, ok := d["unstable_props"].([]interface{}); ok {
			for _, p := range arr {
				if str, ok := p.(string); ok {
					s.UnstableProps = append(s.UnstableProps, str)
				}
			}
		}
		if s.Component == "" || s.Renders <= 0 {
			continue
		}
		out = append(out, s)
	}
	return out
}

func toInt(v interface{}) int {
	switch t := v.(type) {
	case float64:
		return int(t)
	case int:
		return t
	case int64:
		return int(t)
	}
	return 0
}

func (h *flowHandler) reportOut(rep *flowhistory.Report, path string, raw bool) (*mcp.CallToolResult, FlowOutput, error) {
	out := FlowOutput{Summary: formatFlowReport(rep, path), Path: path}
	if raw {
		out.Report = rep
	}
	return nil, out, nil
}

func formatFlowReport(r *flowhistory.Report, path string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Flow %q: %d page view(s), %d API call(s), %d bytes, %d ms summed request time\n",
		r.Name, len(r.Pages), r.Totals.Calls, r.Totals.Bytes, r.Totals.RequestMs)
	if path != "" {
		fmt.Fprintf(&b, "saved: %s\n", path)
	}
	for _, l := range r.Limits {
		fmt.Fprintf(&b, "LIMIT: %s\n", l)
	}
	if len(r.Findings) == 0 {
		b.WriteString("no API waste found\n")
		return b.String()
	}
	fmt.Fprintf(&b, "%d finding(s):\n", len(r.Findings))
	for i, f := range r.Findings {
		fmt.Fprintf(&b, "\n%d. [%s] %s\n", i+1, f.Severity, f.Title)
		if f.Kind != flowhistory.KindRenderStorm {
			fmt.Fprintf(&b, "   avoidable: %d call(s), %d ms, %d bytes\n", f.Avoidable, f.WastedMs, f.WastedBytes)
		}
		for _, e := range f.Evidence {
			fmt.Fprintf(&b, "   - %s\n", e)
		}
		fmt.Fprintf(&b, "   fix: %s\n", f.Fix)
	}
	return b.String()
}

func formatComparison(c *flowhistory.Comparison) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Flow %q → %q\n", c.Before, c.After)
	for _, s := range c.Summary {
		fmt.Fprintf(&b, "  %s\n", s)
	}
	for _, d := range c.Findings {
		fmt.Fprintf(&b, "  [%s] %s: %d → %d\n", d.Status, d.Title, d.BeforeCount, d.AfterCount)
	}
	return b.String()
}
