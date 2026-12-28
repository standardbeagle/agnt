package incident

import "fmt"

// BrowserExitKind names the manager that owned a browser which ended on its
// own.
type BrowserExitKind string

const (
	// BrowserExitBrowser is a browser started by BROWSER START.
	BrowserExitBrowser BrowserExitKind = "browser"
	// BrowserExitAutomation is a chromedp session started by AUTOMATION START.
	BrowserExitAutomation BrowserExitKind = "automation"
)

// FromBrowserExit converts a browser that ended without a requested stop into
// an IncidentEvent. A requested stop is never reported. Plain primitive
// params keep this package free of browser and chromedp imports.
//
// describe is the one-line exit description ("crashed: exit status 3",
// "exited unexpectedly: exit status 0"); stderrTail is the end of the
// browser's output (may be empty). A crash is critical, like a process crash
// (FromProcessExit): the browser the agent was working against is gone. A
// clean exit nobody asked for is an error.
//
// Ctx.ProcessID is "<kind>:<id>", so the fingerprint keeps each browser
// distinct and never collides with a managed process of the same name. The
// caller stamps SessionID (the owning session) and ProjectPath.
func FromBrowserExit(kind BrowserExitKind, id string, crashed bool, describe, stderrTail string) IncidentEvent {
	src, label := SourceBrowserCrash, "browser"
	if kind == BrowserExitAutomation {
		src, label = SourceAutomationCrash, "automation session"
	}
	msg := fmt.Sprintf("%s %s %s", label, id, describe)
	if stderrTail != "" {
		msg += "\n" + stderrTail
	}
	sev := SeverityError
	if crashed {
		sev = SeverityCritical
	}
	return NewIncidentEvent(src, sev, "browser_exit", msg, Context{ProcessID: string(kind) + ":" + id}, nil)
}
