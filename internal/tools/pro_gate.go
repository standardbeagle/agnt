package tools

import (
	"errors"
	"fmt"
	"strings"

	"github.com/standardbeagle/agnt/internal/license"
	"github.com/standardbeagle/go-sdk/mcp"
)

// proGate is what a tool says when a Pro action is refused.
type proGate struct {
	// Action is the tool and action asked for, such as "flow start".
	Action string
	// Is starts the refusal: "Recording a flow is" part of agnt Pro.
	Is string
	// Capability is the one the action needs.
	Capability license.Capability
	// Free says what works without it; optional.
	Free string
}

// check asks the license for the capability. refusal is empty when the action
// may run; warning is then the license's notice for the user, if any. A nil
// manager grants nothing.
func (g proGate) check(lic *license.Manager) (warning, refusal string) {
	if lic == nil {
		return "", g.refusal(&license.GateError{Capability: g.Capability, State: license.StateMissing})
	}
	warning, err := lic.Check(g.Capability)
	if err != nil {
		return "", g.refusal(err)
	}
	return warning, ""
}

// refusal explains err, an error of license.Manager.Check: the state of the
// license and what fixes it, in the license's own words, then what stays free.
// A license that cannot be read is reported as that, because installing one
// again would not fix a disk problem.
func (g proGate) refusal(err error) string {
	var gate *license.GateError
	if !errors.As(err, &gate) {
		return fmt.Sprintf("%s: could not read the installed license: %v — `agnt license status` shows what is installed.", g.Action, err)
	}
	parts := []string{fmt.Sprintf("%s part of agnt Pro (%s).", g.Is, g.Capability), gate.Error()}
	if g.Free != "" {
		parts = append(parts, g.Free)
	}
	return strings.Join(append(parts, "`agnt license status` shows what is installed."), " ")
}

// withLines adds lines to the text of a result. A result without text of its
// own (nil) gets none: the client then shows the structured output, which has
// them. The license gives some notices once a day for all tools together, so
// every path that has one passes it on, failures too.
func withLines(res *mcp.CallToolResult, lines ...string) *mcp.CallToolResult {
	for _, line := range lines {
		if res != nil && line != "" {
			res.Content = append(res.Content, &mcp.TextContent{Text: line})
		}
	}
	return res
}

// licenseLine is how a tool's text carries the license's notice.
func licenseLine(warning string) string {
	if warning == "" {
		return ""
	}
	return "License: " + warning
}
