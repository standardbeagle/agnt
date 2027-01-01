package daemon

import (
	"context"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/secaudit"
	goprocess "github.com/standardbeagle/go-cli-server/process"
	"github.com/stretchr/testify/require"
)

// A dev-server error printed while a probe request is open is the probe's
// doing: it lands on the report, not in the incident inbox. With real traffic
// through the proxy in the same window it cannot be told apart, so it stays an
// incident, labelled, and the report counts it.
func TestProbeCausedServerError_IsEvidenceNotAnIncident(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	dir := normalizePath(shortTempDir(t))
	backend := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer backend.Close()
	ps, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-probe", TargetURL: backend.URL, ListenPort: 0, Path: dir})
	require.NoError(t, err)
	d.buildFails.Store("dev", &buildFailState{projectPath: dir})
	d.addIncidentSession("sess")
	d.registerIncidentProcessOwner("dev", "sess")
	owner, _ := d.incidentProcessOwner.Load("dev")

	envc := make(chan secaudit.RunEnv, 1)
	done, err := secaudit.StartRun(ps.ID, secaudit.RunMeta{ProjectPath: dir}, func(ctx context.Context, env secaudit.RunEnv) *secaudit.APIReport {
		envc <- env
		<-ctx.Done()
		return &secaudit.APIReport{}
	}, nil)
	require.NoError(t, err)
	env := <-envc
	end := env.Track("GET", "/api/items?q=%27")

	alert := func(line string) bool {
		return d.ingestProcessAlert(&overlay.AlertMatch{
			Pattern:       &overlay.AlertPattern{ID: "node-error", Severity: overlay.AlertSeverityError, Category: "node", Description: "error"},
			Line:          line,
			ScriptID:      "dev",
			LifetimeToken: ownerAsIncidentResource(owner),
		}, time.Now())
	}
	inbox := func() []string {
		entries, _ := d.incidentBus.QuerySession("sess", incident.QueryFilter{})
		var out []string
		for _, e := range entries {
			if e.Sample != nil {
				out = append(out, e.Sample.Summary)
			}
		}
		return out
	}

	storeBefore := d.alertStore.Len()
	require.True(t, alert("Error: SQLITE_ERROR: near \"'\": syntax error"), "a probe-caused line was toasted")
	time.Sleep(150 * time.Millisecond)
	require.Empty(t, inbox(), "a probe-caused server error became an incident")
	require.Equal(t, storeBefore, d.alertStore.Len(), "a probe-caused server error became an alert")

	// Real traffic through the proxy in the same window.
	resp, err := http.Get(ps.URL() + "/app/page")
	require.NoError(t, err)
	resp.Body.Close()
	require.False(t, ps.LastAppRequestAt().IsZero())
	alert("TypeError: cannot read properties of undefined")
	require.Eventually(t, func() bool {
		for _, s := range inbox() {
			if strings.Contains(s, "security probe GET /api/items") && strings.Contains(s, "TypeError") {
				return true
			}
		}
		return false
	}, 3*time.Second, 20*time.Millisecond, "an ambiguous error was not let through labelled: %v", inbox())

	end(500, false)
	secaudit.CancelRun(ps.ID, time.Second)
	<-done
	rep := secaudit.RunStatusOf(ps.ID).Report
	require.Len(t, rep.ServerOutput, 1)
	require.Contains(t, rep.ServerOutput[0].Line, "SQLITE_ERROR")
	require.Equal(t, "GET /api/items?q=%27", rep.ServerOutput[0].Request)
	require.Contains(t, strings.Join(rep.Limits, "\n"), "could not be tied to a probe request")
}

// Without a probe running, the same line is an ordinary incident.
func TestServerError_WithoutAProbe_IsAnIncident(t *testing.T) {
	d := NewForTest(t, DaemonConfig{})
	dir := normalizePath(shortTempDir(t))
	d.buildFails.Store("dev2", &buildFailState{projectPath: dir})
	d.addIncidentSession("sess2")
	d.registerIncidentProcessOwner("dev2", "sess2")
	owner, _ := d.incidentProcessOwner.Load("dev2")
	d.ingestProcessAlert(&overlay.AlertMatch{
		Pattern:       &overlay.AlertPattern{ID: "node-error", Severity: overlay.AlertSeverityError, Category: "node", Description: "error"},
		Line:          "Error: real failure",
		ScriptID:      "dev2",
		LifetimeToken: ownerAsIncidentResource(owner),
	}, time.Now())
	require.Eventually(t, func() bool {
		entries, _ := d.incidentBus.QuerySession("sess2", incident.QueryFilter{})
		return len(entries) == 1 && !strings.Contains(entries[0].Sample.Summary, "security probe")
	}, 3*time.Second, 20*time.Millisecond)
}

// A 5xx answering the probe's own labelled request is on its report already;
// it is no incident. The same 5xx unlabelled is.
func TestProbeLabelled5xx_IsNoIncident(t *testing.T) {
	t.Parallel()
	d := &Daemon{incidentBus: incident.NewMPSCBus(nil), sessionRegistry: NewSessionRegistry(time.Minute)}
	t.Cleanup(d.incidentBus.Close)
	require.NoError(t, d.sessionRegistry.Register(&Session{Code: "owner", ProjectPath: "/project/a", StartedAt: time.Now(), Status: SessionStatusActive}))
	d.addIncidentSession("owner")
	d.registerIncidentProxyOwner("px-5xx", "owner")

	probe := chaosHTTPEntry(500, false, false)
	probe.HTTP.SecurityProbe = true
	d.fireToIncidentBus(probe, "px-5xx")
	time.Sleep(150 * time.Millisecond)
	entries, _ := d.incidentBus.QuerySession("owner", incident.QueryFilter{})
	require.Empty(t, entries, "the probe's own 5xx became an incident")

	d.fireToIncidentBus(chaosHTTPEntry(500, false, false), "px-5xx")
	require.Eventually(t, func() bool {
		entries, _ := d.incidentBus.QuerySession("owner", incident.QueryFilter{})
		return len(entries) == 1
	}, 3*time.Second, 20*time.Millisecond)
}

// A dev server that dies while a probe request is open is evidence on the
// report (the probe killed it), not a crash incident or lifecycle alert.
func TestProbeCausedExit_IsEvidenceNotAnIncident(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("integration test uses /bin/sh")
	}
	d := NewForTest(t, DaemonConfig{})
	dir := normalizePath(shortTempDir(t))
	d.addIncidentSession("exit-owner")
	d.registerIncidentProcessOwner("probe-exit", "exit-owner")
	backend := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer backend.Close()
	// The run key is the proxy's id; without that proxy the daemon cannot
	// rule out real traffic and keeps the incident.
	_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-exit", TargetURL: backend.URL, ListenPort: 0, Path: dir})
	require.NoError(t, err)

	envc := make(chan secaudit.RunEnv, 1)
	done, err := secaudit.StartRun("px-exit", secaudit.RunMeta{ProjectPath: dir}, func(ctx context.Context, env secaudit.RunEnv) *secaudit.APIReport {
		envc <- env
		<-ctx.Done()
		return &secaudit.APIReport{}
	}, nil)
	require.NoError(t, err)
	env := <-envc
	env.Track("POST", "/api/upload")

	alerts := d.alertStore.Len()
	proc, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: "probe-exit", ProjectPath: dir, Command: "/bin/sh",
		Args: []string{"-c", "echo 'FATAL heap out of memory' >&2; exit 1"},
	})
	require.NoError(t, err)
	d.watchProcessExit(proc)

	// The exit is handled once its info is recorded; the incident would be
	// published right after.
	require.Eventually(t, func() bool {
		_, ok := d.processExitInfo.Get("probe-exit", dir)
		return ok
	}, 5*time.Second, 10*time.Millisecond)
	time.Sleep(200 * time.Millisecond)
	entries, _ := d.incidentBus.QuerySession("exit-owner", incident.QueryFilter{})
	require.Empty(t, entries, "a probe-caused exit became an incident")
	require.Equal(t, alerts, d.alertStore.Len(), "a probe-caused exit became a lifecycle alert")

	secaudit.CancelRun("px-exit", time.Second)
	<-done
	rep := secaudit.RunStatusOf("px-exit").Report
	require.Len(t, rep.ServerOutput, 1)
	require.Equal(t, "exit", rep.ServerOutput[0].Kind)
	require.Equal(t, "POST /api/upload", rep.ServerOutput[0].Request)
}

// If the probe's proxy cannot be found, real traffic cannot be ruled out: the
// output stays an incident (labelled), never silently becomes evidence.
func TestAttributeToProbe_UnknownProxyKeepsTheIncident(t *testing.T) {
	d := NewForTest(t, DaemonConfig{})
	dir := normalizePath(shortTempDir(t))
	d.buildFails.Store("dev3", &buildFailState{projectPath: dir})
	envc := make(chan secaudit.RunEnv, 1)
	done, err := secaudit.StartRun("px-missing", secaudit.RunMeta{ProjectPath: dir}, func(ctx context.Context, env secaudit.RunEnv) *secaudit.APIReport {
		envc <- env
		<-ctx.Done()
		return &secaudit.APIReport{}
	}, nil)
	require.NoError(t, err)
	defer func() { secaudit.CancelRun("px-missing", time.Second); <-done }()
	(<-envc).Track("GET", "/x")
	outcome, req := d.attributeToProbe("dev3", "output", "Error: x", time.Now())
	require.Equal(t, probeAmbiguous, outcome)
	require.Equal(t, "GET /x", req)
}
