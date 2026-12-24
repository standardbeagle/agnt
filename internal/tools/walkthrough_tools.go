package tools

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/standardbeagle/go-sdk/mcp"
)

// WalkthroughInput defines input for the walkthrough tool.
//
// The walkthrough tool lets a coding agent run a live demo of work just
// completed: it drives a floating, scrolling step list in the browser overlay
// that narrates state, highlights app elements, and advances by timer, by the
// user clicking the highlighted element, or by an app-state condition.
type WalkthroughInput struct {
	Action  string `json:"action" jsonschema:"Action: load, start, stop, next, prev, play, pause, status, list"`
	ProxyID string `json:"proxy_id,omitempty" jsonschema:"Target proxy ID (preferred)"`
	ID      string `json:"id,omitempty" jsonschema:"Alias for proxy_id"`
	// Script is the walkthrough definition (for load/start). JSON object:
	// {id, title, steps:[{title, body, target?, gesture?, advance:{type,...}}]}.
	// advance.type is one of: auto ({ms}), click-target (needs target), or
	// wait ({when: url-contains|element-present|element-visible, value}).
	// gesture is one of: hover, click, scroll, drag (needs target) — renders an
	// animated affordance over the highlight until the step advances.
	// gesture_label (needs gesture, <=64 chars) labels that affordance with the
	// concrete action instead of a generic verb phrase.
	Script   any    `json:"script,omitempty" jsonschema:"Walkthrough script object (load/start): {id,title,steps:[{title,body,target?,gesture?,gesture_label?,advance:{type,ms?,when?,value?}}]}"`
	ScriptID string `json:"script_id,omitempty" jsonschema:"For start: id of an already-loaded script to run"`
	Mode     string `json:"mode,omitempty" jsonschema:"For start: auto (auto-play, default) or manual (user steps with next/prev)"`
}

// walkthroughScript is what the browser-side player reads from script. It is
// the published shape only: the script reaches the player as it was sent, and
// the player's own check says what is wrong with one.
type walkthroughScript struct {
	ID    string                  `json:"id" jsonschema:"Script id, required"`
	Title string                  `json:"title" jsonschema:"Title of the panel"`
	Steps []walkthroughScriptStep `json:"steps" jsonschema:"The steps in order, at least one"`
}

type walkthroughScriptStep struct {
	Title        string                   `json:"title" jsonschema:"Step heading"`
	Body         string                   `json:"body" jsonschema:"Narration text"`
	Target       string                   `json:"target" jsonschema:"CSS selector of the element to highlight"`
	Gesture      string                   `json:"gesture" jsonschema:"Animated affordance over the target: hover, click, scroll or drag. Needs target"`
	GestureLabel string                   `json:"gesture_label" jsonschema:"Text under the affordance, at most 64 bytes. Needs gesture"`
	Advance      walkthroughScriptAdvance `json:"advance" jsonschema:"What moves on to the next step (default: auto)"`
}

type walkthroughScriptAdvance struct {
	Type  string  `json:"type" jsonschema:"auto, click-target (needs the step's target) or wait"`
	MS    float64 `json:"ms" jsonschema:"auto: milliseconds to show the step (default 5000)"`
	When  string  `json:"when" jsonschema:"wait: url-contains, element-present or element-visible"`
	Value string  `json:"value" jsonschema:"wait: the text the URL contains, or the element's CSS selector"`
}

// walkthroughScriptShape publishes walkthroughScript as the player takes it: a
// string is the script as JSON text, or for start the id of a loaded one, and
// the texts it converts itself may be numbers.
func walkthroughScriptShape() paramShape {
	shape := objectShape[walkthroughScript]("script")
	alsoTakes(shape.schema, "string")
	step := shape.schema.Properties["steps"].Items
	advance := step.Properties["advance"]
	for _, text := range []*jsonschema.Schema{
		shape.schema.Properties["id"], shape.schema.Properties["title"],
		step.Properties["title"], step.Properties["body"], step.Properties["gesture_label"],
		advance.Properties["value"],
	} {
		alsoTakes(text, "number")
	}
	alsoTakes(advance.Properties["ms"], "string") // not a number: the player uses its default
	return shape
}

// WalkthroughOutput defines output for the walkthrough tool.
type WalkthroughOutput struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
	// Result carries the browser-side return value (status/list payloads).
	Result string `json:"result,omitempty"`
}

// RegisterWalkthroughTool registers the walkthrough MCP tool. Requires daemon
// mode (dt non-nil); all actions are driven through the proxy exec path against
// the chrome-frame walkthrough host.
func RegisterWalkthroughTool(server *mcp.Server, dt *DaemonTools) {
	addLenientTool(server, &mcp.Tool{
		Name: "walkthrough",
		Description: `Run a live demo of work just completed in the browser overlay. Pops a floating, scrolling step list that narrates each step, highlights the matching app element, and advances by auto-timer, by the user clicking the highlighted element, or by waiting for an app-state condition. Next/Prev let the user step manually. Loaded scripts get a replay launcher in the overlay.

Actions:
- load:   register a script (shows a replay launcher; does not start)
- start:  begin playback (by inline script or script_id); mode auto|manual
- stop:   end the active walkthrough and hide the panel
- next/prev: step manually
- play/pause: control auto-advance
- status: current step / mode / running
- list:   registered scripts

Script shape:
  {id, title, steps:[{title, body, target?, gesture?, gesture_label?, advance:{type, ...}}]}
  advance.type:
    auto         {ms}        show ms then advance (default 5000)
    click-target            advance when the user clicks the highlighted target
    wait         {when,value} when: url-contains | element-present | element-visible
  gesture (optional, needs target): hover | click | scroll | drag
    Renders the matching animated affordance over the highlight; auto-dismisses
    when the step advances. The active step's narration reads through as it lands.
  gesture_label (optional, needs gesture, <=64 chars)
    Text under the affordance. Name the concrete action ("Click to open your
    cart", "Drag the handle to reorder") — omitted, it falls back to a generic
    verb phrase ("Click here").

Examples:
  walkthrough {action:"start", proxy_id:"dev", script:{id:"demo", title:"New checkout", steps:[
    {title:"Open cart", body:"Click the cart to begin.", target:"#cart-btn", gesture:"click", gesture_label:"Click to open your cart", advance:{type:"click-target"}},
    {title:"Totals", body:"Order total updates live.", target:".order-total", advance:{type:"auto", ms:4000}},
    {title:"Confirm", body:"You land on the confirm page.", advance:{type:"wait", when:"url-contains", value:"/confirm"}}
  ]}}
  walkthrough {action:"status", proxy_id:"dev"}
  walkthrough {action:"next", proxy_id:"dev"}`,
	}, dt.makeWalkthroughHandler(), walkthroughScriptShape())
}

func (dt *DaemonTools) makeWalkthroughHandler() func(context.Context, *mcp.CallToolRequest, WalkthroughInput) (*mcp.CallToolResult, WalkthroughOutput, error) {
	return func(ctx context.Context, req *mcp.CallToolRequest, input WalkthroughInput) (*mcp.CallToolResult, WalkthroughOutput, error) {
		input.ProxyID = pickProxyID(input.ID, input.ProxyID)

		code, err := buildWalkthroughExec(input)
		if err != nil {
			return fail[WalkthroughOutput](err.Error())
		}

		if input.ProxyID == "" {
			return fail[WalkthroughOutput]("proxy_id required (or `id` alias)")
		}
		if err := dt.ensureConnected(); err != nil {
			return fail[WalkthroughOutput](err.Error())
		}

		result, err := dt.currentClient().ProxyExec(input.ProxyID, code)
		if err != nil {
			return fail[WalkthroughOutput](fmt.Sprintf("proxy exec failed: %v", err))
		}
		if errMsg, ok := result["error"].(string); ok && errMsg != "" {
			return fail[WalkthroughOutput](fmt.Sprintf("walkthrough failed: %s", errMsg))
		}

		resultStr := getString(result, "result")
		if errMsg := walkthroughBrowserError(resultStr); errMsg != "" {
			return fail[WalkthroughOutput](fmt.Sprintf("walkthrough %s failed: %s", input.Action, errMsg))
		}
		return nil, WalkthroughOutput{
			Success: true,
			Message: fmt.Sprintf("walkthrough %s on proxy %q", input.Action, input.ProxyID),
			Result:  resultStr,
		}, nil
	}
}

// walkthroughBrowserError returns the error the browser-side walkthrough API
// reported, or "" when it reported none. The exec snippet JSON-stringifies the
// API's return value, so a refusal (an invalid script, the host frame being
// unavailable, the API missing) arrives as the text {"error":"..."} inside the
// exec result rather than as an exec error.
func walkthroughBrowserError(resultStr string) string {
	var payload struct {
		Error any `json:"error"`
	}
	if err := json.Unmarshal([]byte(resultStr), &payload); err != nil || payload.Error == nil {
		return ""
	}
	if s, ok := payload.Error.(string); ok {
		return s
	}
	return fmt.Sprint(payload.Error)
}

// buildWalkthroughExec builds the JS snippet for a walkthrough action. The
// snippet calls window.__devtool.walkthrough.<action>(...), which (running in
// the active content frame) forwards to the chrome-frame walkthrough host.
//
// MIRROR: site/screenshots/engine/lib/daemon.mjs buildWalkthroughCall
// emits the same snippet over the same PROXY EXEC wire path (there is no
// walkthrough daemon verb). Any change to the guard, entry point, actions,
// or payload shape here must be applied there in lockstep.
func buildWalkthroughExec(input WalkthroughInput) (string, error) {
	wt := "window.__devtool && window.__devtool.walkthrough"
	guard := func(call string) string {
		return fmt.Sprintf("(function(){var w=%s; if(!w){return JSON.stringify({error:'walkthrough not available'});} return JSON.stringify(%s);})()", wt, call)
	}

	// Script arrives as a decoded object (any); re-marshal to a JSON literal for
	// the exec snippet. Empty when omitted.
	var scriptJSON []byte
	if input.Script != nil {
		b, err := json.Marshal(input.Script)
		if err != nil {
			return "", fmt.Errorf("invalid script: %w", err)
		}
		scriptJSON = b
	}

	switch input.Action {
	case "load":
		if len(scriptJSON) == 0 {
			return "", fmt.Errorf("script required for load")
		}
		return guard(fmt.Sprintf("w.load(%s)", string(scriptJSON))), nil
	case "start":
		mode := "auto"
		if input.Mode == "manual" {
			mode = "manual"
		} else if input.Mode != "" && input.Mode != "auto" {
			return "", fmt.Errorf("invalid mode %q: must be auto or manual", input.Mode)
		}
		opts := fmt.Sprintf("{mode:%q}", mode)
		if len(scriptJSON) > 0 {
			return guard(fmt.Sprintf("w.start(%s, %s)", string(scriptJSON), opts)), nil
		}
		if input.ScriptID != "" {
			b, _ := json.Marshal(input.ScriptID)
			return guard(fmt.Sprintf("w.start(%s, %s)", string(b), opts)), nil
		}
		return "", fmt.Errorf("start requires script or script_id")
	case "stop":
		return guard("w.stop()"), nil
	case "next":
		return guard("w.next()"), nil
	case "prev":
		return guard("w.prev()"), nil
	case "play":
		return guard("w.play()"), nil
	case "pause":
		return guard("w.pause()"), nil
	case "status":
		return guard("w.status()"), nil
	case "list":
		return guard("w.list()"), nil
	default:
		return "", fmt.Errorf("unknown action %q: valid actions are load, start, stop, next, prev, play, pause, status, list", input.Action)
	}
}
