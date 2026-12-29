package winapp

import (
	"errors"
	"testing"

	"github.com/standardbeagle/agnt/internal/project"
	"github.com/stretchr/testify/assert"
)

var app = []project.Server{{Name: "dev", Run: "dotnet.exe run", Desktop: project.DesktopWPF}}

func TestGuidance(t *testing.T) {
	ok := Status{Supported: true, Path: "winapp", Version: TestedVersion}
	text := Guidance(app, ok)
	for _, want := range []string{"WPF app", "`winapp ui inspect", "ui click", "ui send-keys", "ui screenshot", "-a <pid>", "-p WindowsPackageType=None"} {
		assert.Contains(t, text, want)
	}
	assert.NotContains(t, text, "installed", "the tested version needs no remark")
	assert.NotContains(t, text, "WINAPP ")

	older, newer := ok, ok
	older.Version, newer.Version = "0.8.12", "0.10.0"
	assert.Contains(t, Guidance(app, older), "older than the 0.9.0")
	assert.Contains(t, Guidance(app, newer), "Version 0.10.0 is installed; these commands were tested with 0.9.0")

	unread := Status{Supported: true, Path: "winapp", Err: errors.New("no answer within 5s")}
	assert.Contains(t, Guidance(app, unread), "no answer within 5s")

	wsl := ok
	wsl.WSL = true
	assert.Contains(t, Guidance(app, wsl), "`winapp.exe ui inspect")
	assert.Contains(t, Guidance(app, wsl), "wslpath -w")

	missing := Guidance(app, Status{Supported: true})
	assert.Contains(t, missing, "winget install Microsoft.winappcli")
	assert.NotContains(t, missing, "ui inspect")

	assert.Contains(t, Guidance(app, Status{}), "runs only on Windows")
}

func TestGuidanceFor_OnlyDesktopProjects(t *testing.T) {
	assert.Empty(t, GuidanceFor(t.Context(), &project.Project{Servers: []project.Server{{Name: "dev", Proxy: true}}}))
	assert.NotEmpty(t, GuidanceFor(t.Context(), &project.Project{Servers: app}))
}
