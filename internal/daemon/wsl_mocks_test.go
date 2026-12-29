package daemon

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLaunchEnviron_CrossesFromWSL(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "app")
	d.applyMocks(dir, outboxConfig(t, mocksKDL))
	t.Setenv("WSLENV", "GOPATH/l")
	own := []string{"PATH=/usr/bin", "RESEND_BASE_URL=https://mine.example"}

	list := envMap(d.launchEnvironOn(true, dir, id, own))["WSLENV"]
	assert.Regexp(t, "^GOPATH/l:", list)
	assert.Contains(t, list, "AGNT_MOCK_STRIPE_URL/w")
	assert.Contains(t, list, "STRIPE_WEBHOOK_SECRET/w")
	assert.NotContains(t, list, "PATH/w", "a Linux PATH would break the Windows program")
	assert.NotContains(t, list, "RESEND_BASE_URL", "the script's own value is not agnt's")

	assert.Equal(t, "GOPATH/l", envMap(d.launchEnvironOn(false, dir, id, own))["WSLENV"], "outside WSL nothing changes")
}

func TestStartsWindowsProgram(t *testing.T) {
	for _, run := range []string{"dotnet.exe run", `C:\tools\Build.CMD x`, "'/mnt/c/a b/app.exe' --x"} {
		assert.True(t, startsWindowsProgram("sh", []string{"-c", run}), run)
	}
	assert.True(t, startsWindowsProgram("cmd.exe", []string{"/c", "npm start"}))
	for _, run := range []string{"dotnet run", "npm run dev", "./x.executor", "make batch"} {
		assert.False(t, startsWindowsProgram("sh", []string{"-c", run}), run)
	}
}

func TestReportMocksFromWindows(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(t.TempDir())
	id := makeProcessID(dir, "app")
	d.applyMocks(dir, outboxConfig(t, mocksKDL))
	m := d.mocksFor(dir)
	const event = "mocks_unreachable_from_windows"

	m.triedFromWindows.Store(true)
	d.reportMocksFromWindows(dir, id, m, func(context.Context, string) error { return nil })
	assert.Empty(t, startupEvents(d, id, event))
	assert.True(t, m.triedFromWindows.Load(), "asked once for these mocks")

	stripe := m.Server("stripe").URL()
	others := make(chan struct{}) // closed when another mock was asked
	fail := func(_ context.Context, origin string) error {
		if origin == stripe { // the first; it must not hold up the others
			<-others
			return errors.New("connection refused")
		}
		close(others)
		return nil
	}
	d.reportMocksFromWindows(dir, id, m, fail)
	got := startupEvents(d, id, event)
	require.Len(t, got, 1)
	assert.Contains(t, got[0].Message, stripe+" (connection refused)")
	assert.NotContains(t, got[0].Message, m.Server("resend").URL())
	assert.False(t, m.triedFromWindows.Load(), "the next launch asks again")

	others = make(chan struct{})
	d.retireMocks(dir)
	d.reportMocksFromWindows(dir, id, m, fail)
	assert.Len(t, startupEvents(d, id, event), 1, "mocks that are gone are not reported")
}
