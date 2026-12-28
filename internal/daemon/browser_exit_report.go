package daemon

import (
	"time"

	"github.com/standardbeagle/agnt/internal/browser"
	"github.com/standardbeagle/agnt/internal/browserexit"
	"github.com/standardbeagle/agnt/internal/chromedp"
	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/protocol"
	hubpkg "github.com/standardbeagle/go-cli-server/hub"
)

// wireBrowserExitReports makes every browser and automation session that ends
// without a requested stop visible to the agent (Silent Failure Prohibition):
// an incident into the owning session's inbox, and an entry in the project's
// startup log. The managers keep the dead entry on record, so BROWSER and
// AUTOMATION STATUS/LIST report "crashed: …" rather than "not found". A
// requested stop never reaches these callbacks.
func (d *Daemon) wireBrowserExitReports() {
	d.browserm.OnUnexpectedExit(func(b *browser.Browser) {
		d.reportBrowserExit(incident.BrowserExitBrowser, b.ID(), b.Path(), b.Owner(), b.Exit())
	})
	d.sessionm.OnUnexpectedExit(func(s *chromedp.AutomationSession) {
		d.reportBrowserExit(incident.BrowserExitAutomation, s.ID(), s.Path(), s.Owner(), s.Exit())
	})
}

// reportBrowserExit publishes one browser's unexpected end. The incident goes
// to the session that started the browser and nowhere else: a browser started
// with no owning session has no inbox to land in, and the project's startup
// log and STATUS are then its only visible record.
func (d *Daemon) reportBrowserExit(kind incident.BrowserExitKind, id, projectPath, owner string, rec *browserexit.Record) {
	if rec == nil {
		return
	}
	describe := rec.Describe()
	name := string(kind) + ":" + id
	level := "warning"
	if rec.Crashed {
		level = "error"
	}
	msg := string(kind) + " " + id + " " + describe
	if rec.StderrTail != "" {
		msg += "\n" + rec.StderrTail
	}
	d.startupLog(projectPath).record(level, name, "browser_exit", msg, 0)
	debug.Log("daemon", "%s", msg)

	if d.incidentBus == nil || owner == "" {
		return
	}
	ev := incident.FromBrowserExit(kind, id, rec.Crashed, describe, rec.StderrTail)
	ev.Ctx.SessionID = owner
	ev.Ctx.ProjectPath = normalizePath(projectPath)
	d.incidentBus.Publish(ev)
}

// startOwnerSession is the agnt session a resource started by conn belongs
// to: the connection's own session, else the one the request names, else the
// project's session. Empty when there is none.
func (d *Daemon) startOwnerSession(conn *hubpkg.Connection, s protocol.StartScope, projectPath string) string {
	if code := conn.SessionCode(); code != "" {
		return code
	}
	if s.SessionCode != "" {
		return s.SessionCode
	}
	if projectPath != "" {
		if sess, ok := d.sessionRegistry.FindByDirectory(projectPath); ok {
			return sess.Code
		}
	}
	return ""
}

// addExitRecord adds an ended browser's exit record to a STATUS or LIST reply.
func addExitRecord(dst map[string]interface{}, rec *browserexit.Record) {
	if rec == nil {
		return
	}
	dst["exit_code"] = rec.ExitCode
	dst["exit_status"] = rec.Status
	dst["exited_at"] = rec.At.Format(time.RFC3339)
	if rec.StderrTail != "" {
		dst["stderr_tail"] = rec.StderrTail
	}
}
