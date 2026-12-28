package incident

import (
	"strings"
	"testing"
)

func TestFromBrowserExit(t *testing.T) {
	crash := FromBrowserExit(BrowserExitBrowser, "b1", true, "crashed: exit status 3", "SEGV_MAPERR")
	if crash.Source != SourceBrowserCrash || crash.Severity != SeverityCritical {
		t.Errorf("crash = %s/%s, want browser_crash/critical", crash.Source, crash.Severity)
	}
	if crash.Ctx.ProcessID != "browser:b1" {
		t.Errorf("ProcessID = %q, want browser:b1 (never a bare id a managed process could share)", crash.Ctx.ProcessID)
	}
	if !strings.HasPrefix(crash.Summary, "browser b1 crashed: exit status 3") || !strings.Contains(crash.Summary, "SEGV_MAPERR") {
		t.Errorf("Summary = %q", crash.Summary)
	}

	quit := FromBrowserExit(BrowserExitAutomation, "proj:a", false, "exited unexpectedly: exit status 0", "")
	if quit.Source != SourceAutomationCrash || quit.Severity != SeverityError || quit.Ctx.ProcessID != "automation:proj:a" {
		t.Errorf("clean automation exit = %s/%s/%s", quit.Source, quit.Severity, quit.Ctx.ProcessID)
	}

	if crash.Fingerprint == FromBrowserExit(BrowserExitBrowser, "b2", true, "crashed: exit status 3", "SEGV_MAPERR").Fingerprint {
		t.Error("two browsers' crashes share a fingerprint and would merge into one inbox entry")
	}
}
