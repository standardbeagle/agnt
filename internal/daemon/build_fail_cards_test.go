package daemon

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// Real `vite build --watch` output (Vite 6.4.6): a syntax error, then the
// clean rebuild after the fix.
var viteWatchBroken = []string{
	"build started...",
	"✓ 0 modules transformed.",
	"[commonjs] Transform failed with 1 error:",
	`/home/beagle/work/scratch/vite-probe/src/price.ts:2:34: ERROR: Expected ")" but found ";"`,
	"file: /home/beagle/work/scratch/vite-probe/src/price.ts:2:34",
	`Expected ")" but found ";"`,
}
var viteWatchFixed = []string{
	"build started...",
	"✓ 1 modules transformed.",
	"dist/index.html                0.14 kB │ gzip: 0.13 kB",
	"dist/assets/index-C7_SABxy.js  0.81 kB │ gzip: 0.46 kB",
	"built in 9ms.",
}

func buildFailsInInbox(t *testing.T, d *Daemon, session string) []incident.InboxEntry {
	t.Helper()
	entries, _ := d.incidentBus.QuerySession(session, incident.QueryFilter{})
	var out []incident.InboxEntry
	for _, e := range entries {
		if e.Sample != nil && e.Sample.Source == incident.SourceBuildFail {
			out = append(out, e)
		}
	}
	return out
}

// End to end through the daemon's own output scanner: Vite's failure is ONE
// build_fail incident (not an `unparsed` process alert) with its file and
// line, and Vite's "built in 9ms." retires it and the page state for it.
func TestBuildFail_ViteWatch_FiledAndRetiredByCleanRebuild(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-vite")
	d.registerIncidentProcessOwner("web", "sess-vite")
	owner, _ := d.incidentProcessOwner.Load("web")
	scanner := d.alertScannerFor(t.TempDir())
	feed := func(lines []string) {
		for _, l := range lines {
			scanner.ProcessLineWithLifetime(l, "web", ownerAsIncidentResource(owner))
		}
	}

	feed(viteWatchBroken)
	var got []incident.InboxEntry
	require.Eventually(t, func() bool {
		got = buildFailsInInbox(t, d, "sess-vite")
		return len(got) > 0
	}, 5*time.Second, 20*time.Millisecond, "the Vite failure never reached the inbox as build_fail")
	require.Len(t, got, 1, "one failure, one incident")
	all, _ := d.incidentBus.QuerySession("sess-vite", incident.QueryFilter{})
	assert.Len(t, all, 1, "no stray unparsed process alert beside it")
	ev := got[0].Sample
	assert.Equal(t, "vite", ev.Category)
	assert.Contains(t, ev.Summary, `Expected ")" but found ";"`)
	assert.Contains(t, ev.Ctx.Location, "src/price.ts:2:34")
	h := incident.HeadlineFor(got[0])
	assert.Equal(t, `Build failed: Expected ")" but found ";"`, h.Title)
	assert.Regexp(t, `^vite build at .*src/price\.ts:2:34$`, h.Detail)
	_, tracked := d.buildFails.Load("web")
	require.True(t, tracked, "the daemon tracks the open failure for the page")

	feed(viteWatchFixed)
	require.Eventually(t, func() bool { return len(buildFailsInInbox(t, d, "sess-vite")) == 0 },
		5*time.Second, 20*time.Millisecond, `"built in 9ms." must retire the build failure`)
	require.Eventually(t, func() bool { _, ok := d.buildFails.Load("web"); return !ok },
		2*time.Second, 20*time.Millisecond, "the page state is resolved with the retirement")
}

// A build failure that is still failing after a rebuild attempt stays.
func TestBuildFail_ViteWatch_StillBrokenIsNotRetired(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	d.addIncidentSession("sess-vite2")
	d.registerIncidentProcessOwner("web", "sess-vite2")
	owner, _ := d.incidentProcessOwner.Load("web")
	scanner := d.alertScannerFor(t.TempDir())
	for _, l := range append(append([]string{}, viteWatchBroken...), viteWatchBroken...) {
		scanner.ProcessLineWithLifetime(l, "web", ownerAsIncidentResource(owner))
	}
	require.Eventually(t, func() bool { return len(buildFailsInInbox(t, d, "sess-vite2")) == 1 },
		5*time.Second, 20*time.Millisecond)
	time.Sleep(600 * time.Millisecond)
	assert.Len(t, buildFailsInInbox(t, d, "sess-vite2"), 1, "a second failing build must not retire the first")
	_, tracked := d.buildFails.Load("web")
	assert.True(t, tracked)
}

func publishBuildFail(t *testing.T, d *Daemon, session, processID, project, line string) incident.IncidentEvent {
	t.Helper()
	ev := incident.NewIncidentEvent(incident.SourceBuildFail, incident.SeverityError, "vite", line,
		incident.Context{ProcessID: processID, SessionID: session}, nil)
	d.noteBuildFail(&ev, project)
	d.incidentBus.Publish(ev)
	require.Eventually(t, func() bool { return len(buildFailsInInbox(t, d, session)) > 0 },
		3*time.Second, 20*time.Millisecond)
	return ev
}

// The Vite dev server prints no success line. A clean GET of the failing
// source through the project's proxy is the evidence; a 500, another path or
// another project's proxy is not.
func TestBuildFail_ViteDev_RetiredByCleanModuleLoad(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, defaultTestDaemonConfig(t))
	dir := normalizePath(shortTempDir(t))
	other := normalizePath(shortTempDir(t))
	_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-own", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir})
	require.NoError(t, err)
	_, err = d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-other", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: other})
	require.NoError(t, err)
	d.addIncidentSession("sess-dev")

	ev := publishBuildFail(t, d, "sess-dev", "dev", dir, `[vite] Expected ")" but found ";" (`+dir+`/src/price.ts:2:34)`)
	assert.Equal(t, "src/price.ts:2:34", ev.Ctx.Location, "project-relative position")

	d.noteDevServerResponse("px-own", &proxy.HTTPLogEntry{Timestamp: time.Now(), Method: "GET", URL: "http://127.0.0.1:1/src/price.ts", StatusCode: 500})
	d.noteDevServerResponse("px-own", &proxy.HTTPLogEntry{Timestamp: time.Now(), Method: "GET", URL: "/src/main.ts", StatusCode: 200})
	d.noteDevServerResponse("px-other", &proxy.HTTPLogEntry{Timestamp: time.Now(), Method: "GET", URL: "/src/price.ts", StatusCode: 200})
	time.Sleep(300 * time.Millisecond)
	require.Len(t, buildFailsInInbox(t, d, "sess-dev"), 1, "a 500, another source or another project proves nothing")

	d.noteDevServerResponse("px-own", &proxy.HTTPLogEntry{Timestamp: time.Now(), Method: "GET", URL: "http://127.0.0.1:1/src/price.ts?t=1733470000", StatusCode: 200})
	require.Eventually(t, func() bool { return len(buildFailsInInbox(t, d, "sess-dev")) == 0 },
		3*time.Second, 20*time.Millisecond, "the clean load of the failing source retires it")
	_, tracked := d.buildFails.Load("dev")
	assert.False(t, tracked)
}

// A failure naming no source can never be proved fixed by a page load.
func TestBuildFail_UnlocatedIsNotRetiredByLoad(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, defaultTestDaemonConfig(t))
	dir := normalizePath(shortTempDir(t))
	_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-u", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir})
	require.NoError(t, err)
	d.addIncidentSession("sess-u")
	publishBuildFail(t, d, "sess-u", "dev", dir, `[vite] Expected ")" but found ";" (`+dir+`/src/price.ts:2:34)`)
	oom := publishBuildFail(t, d, "sess-u", "dev", dir, `[vite] Out of memory in the transform worker`)
	d.noteDevServerResponse("px-u", &proxy.HTTPLogEntry{Timestamp: nowAfter(oom.ReceivedAt), Method: "GET", URL: "/src/price.ts", StatusCode: 200})
	time.Sleep(300 * time.Millisecond)
	assert.Len(t, buildFailsInInbox(t, d, "sess-u"), 2)
}

// Build failures reach the cards of the proxies in their process's project,
// and only those; proxy incidents keep their own routing.
func TestBuildFail_RoutedToProjectProxies(t *testing.T) {
	d := NewForTest(t, defaultTestDaemonConfig(t))
	dir := normalizePath(shortTempDir(t))
	other := normalizePath(shortTempDir(t))
	_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-a", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir})
	require.NoError(t, err)
	_, err = d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-b", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: other})
	require.NoError(t, err)
	d.addIncidentSession("sess-r")
	ev := publishBuildFail(t, d, "sess-r", "web", dir, `[vite] Expected ")" but found ";" (`+dir+`/src/price.ts:2:34)`)

	payload := incident.PingPayload{Top: []incident.TopEntry{
		{Fingerprint: ev.Fingerprint, Source: incident.SourceBuildFail, ProcessID: "web", Severity: incident.SeverityError, Count: 1,
			Headline: incident.Headline{Title: `Build failed: Expected ")" but found ";"`, Detail: "vite build at src/price.ts:2:34"}},
		{Fingerprint: "crash", Source: incident.SourceProcessCrash, ProcessID: "web", Headline: incident.Headline{Title: "web crashed"}},
	}}
	got := d.buildFailItemsByProxy(payload)
	require.Len(t, got, 1)
	require.Len(t, got["px-a"], 1, "the project's page gets the build failure")
	assert.Equal(t, "build_fail", got["px-a"][0].Source)
	assert.Equal(t, "vite build at src/price.ts:2:34", got["px-a"][0].Detail)
	assert.Empty(t, agentLoopItemsByProxy(payload), "the proxy-scoped router is unchanged")

	entries := buildFailsInInbox(t, d, "sess-r")
	fps, items := d.buildFailPulledByProxy(entries)
	assert.Equal(t, []string{ev.Fingerprint}, fps["px-a"], "a read lights Received on the project's page")
	require.Len(t, items["px-a"], 1)
	assert.Empty(t, fps["px-b"])

	raw := payload.Top[0]
	assert.Equal(t, "web", raw.ProcessID)
}

// Stopping the process clears its build failures; the page is told it was
// cleared, and the daemon forgets them.
func TestBuildFail_ProcStopClears(t *testing.T) {
	d := NewForTest(t, defaultTestDaemonConfig(t))
	dir := normalizePath(shortTempDir(t))
	d.addIncidentSession("sess-s")
	publishBuildFail(t, d, "sess-s", "web", dir, `[vite] Expected ")" but found ";" (`+dir+`/src/price.ts:2:34)`)
	d.maybeRetireOnProcStop("web")
	require.Eventually(t, func() bool { return len(buildFailsInInbox(t, d, "sess-s")) == 0 }, 3*time.Second, 20*time.Millisecond)
	_, tracked := d.buildFails.Load("web")
	assert.False(t, tracked)
}

func TestSourceRelAndURL(t *testing.T) {
	cases := []struct{ file, project, rel, url string }{
		{"/app/src/price.ts", "/app", "src/price.ts", "/src/price.ts"},
		{"/src/App.jsx", "/app", "src/App.jsx", "/src/App.jsx"},
		{"src/main.ts", "/app", "src/main.ts", "/src/main.ts"},
		{"./src/main.ts", "/app", "src/main.ts", "/src/main.ts"},
		{"/other/x.ts", "/app", "other/x.ts", "/other/x.ts"},
		// Windows build output, judged the same on every OS.
		{`C:\app\src\price.ts`, `C:\app`, "src/price.ts", "/src/price.ts"},
		{"C:/app/src/price.ts", `C:\app`, "src/price.ts", "/src/price.ts"},
		{`c:\APP\src\price.ts`, `C:\app`, "src/price.ts", "/src/price.ts"},
		{`src\main.ts`, `C:\app`, "src/main.ts", "/src/main.ts"},
		{"/app2/x.ts", "/app", "app2/x.ts", "/app2/x.ts"}, // a sibling, not under /app
	}
	for _, c := range cases {
		rel, url := sourceRelAndURL(c.file, c.project)
		assert.Equal(t, c.rel, rel, c.file)
		assert.Equal(t, c.url, url, c.file)
	}
	assert.Equal(t, "/src/price.ts", urlPathOnly("http://127.0.0.1:8977/src/price.ts?t=1#x"))
	assert.Equal(t, "/", urlPathOnly("http://127.0.0.1:8977"))
}

// A build failure that becomes a card on the project's page is not toasted
// too ("Process Error … consider restarting the dev server" is wrong advice
// for a build error). The toast is dropped only when a card was actually
// broadcast to a page: the project having a proxy is not enough, because the
// card appears only if a ping carries the failure (Top is capped, a repeat of
// an already-pinged unread fingerprint pings nothing, the session may be gone)
// and that ping reaches a trusted page connection.
func TestBuildFail_CardedFailureIsNotToasted(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name      string
		withProxy bool
		session   bool // registered, so the ping reaches pushIncidentsToPages
		reached   int  // trusted page connections a card broadcast reaches
		toast     bool
	}{
		{"carded on a page: no toast", true, true, 1, false},
		{"proxy but no trusted page: toast", true, true, 0, true},
		{"proxy but the ping never reaches the pages: toast", true, false, 1, true},
		{"no proxy: toast", false, true, 1, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			d := NewForTest(t, defaultTestDaemonConfig(t))
			// A toast comes after the first ping (500ms), which would have carded it.
			d.buildFailToastWait = 800 * time.Millisecond
			if !tc.toast {
				d.buildFailToastWait = time.Minute // the card drops it long before
			}
			dir := normalizePath(shortTempDir(t))
			if tc.withProxy {
				_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-t", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir})
				require.NoError(t, err)
			}
			var cards atomic.Int32
			d.agentLoopBroadcast = func(_ *proxy.ProxyServer, ev proxy.AgentLoopEvent) int {
				if ev.Kind == "incident" {
					cards.Add(1)
				}
				return tc.reached
			}
			pb := &stubProxyBroadcaster{}
			d.eventHub.SetProxyBroadcaster(pb)
			if tc.session {
				require.NoError(t, d.sessionRegistry.Register(&Session{
					Code: "sess-t", ProjectPath: dir, OverlayPath: "-",
					StartedAt: time.Now(), Status: SessionStatusActive, LastSeen: time.Now(),
				}))
			}
			d.addIncidentSession("sess-t")
			d.registerIncidentProcessOwner("web", "sess-t")
			// "web" runs in dir (what the process manager would say).
			d.buildFails.Store("web", newBuildFailState(dir))
			owner, _ := d.incidentProcessOwner.Load("web")
			scanner := d.alertScannerFor(dir)
			for _, l := range viteWatchBroken {
				scanner.ProcessLineWithLifetime(l, "web", ownerAsIncidentResource(owner))
			}
			require.Eventually(t, func() bool { return len(buildFailsInInbox(t, d, "sess-t")) == 1 }, 5*time.Second, 20*time.Millisecond)
			if tc.toast {
				require.Eventually(t, func() bool { return pb.calls.Load() > 0 }, 5*time.Second, 20*time.Millisecond,
					"no card reached a page: the toast is the browser surface")
				return
			}
			require.Eventually(t, func() bool { return cards.Load() > 0 }, 5*time.Second, 20*time.Millisecond, "the ping carded it")
			wait.Until(t, "the card to drop the held toast", func() bool {
				held := 0
				d.buildFailToasts.Range(func(_, _ any) bool { held++; return true })
				return held == 0
			})
			assert.Zero(t, pb.calls.Load(), "the card shows it; no toast")
		})
	}
}

// newCleanLoadFixture is a project with one proxy, a session, and one located
// build failure of process "dev" naming /src/price.ts.
func newCleanLoadFixture(t *testing.T, session string) (*Daemon, string, incident.IncidentEvent) {
	t.Helper()
	d := NewForTest(t, defaultTestDaemonConfig(t))
	dir := normalizePath(shortTempDir(t))
	_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-cl", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir})
	require.NoError(t, err)
	d.addIncidentSession(session)
	ev := publishBuildFail(t, d, session, "dev", dir, `[vite] Expected ")" but found ";" (`+dir+`/src/price.ts:2:34)`)
	return d, dir, ev
}

// nowAfter returns a clock reading strictly after t. Windows' clock can return
// the same instant for readings taken microseconds apart, and a clean load
// stamped the same instant as the failure does not retire it (by design: it
// cannot prove it saw the broken source), so a test that means "a response
// that started after the failure" must wait for the clock to move.
func nowAfter(t time.Time) time.Time {
	for {
		if now := time.Now(); now.After(t) {
			return now
		}
		time.Sleep(time.Millisecond)
	}
}

func cleanGET(path string, started time.Time) *proxy.HTTPLogEntry {
	return &proxy.HTTPLogEntry{Timestamp: started, Method: "GET", URL: "http://127.0.0.1:1" + path, StatusCode: 200}
}

// A response is logged when it finishes. A GET served from before the broken
// edit, logged after the failure was noted, proves nothing about the broken
// source: only a response that started after the failure retires it.
func TestBuildFail_CleanLoad_ResponseMustStartAfterTheFailure(t *testing.T) {
	t.Parallel()
	d, _, ev := newCleanLoadFixture(t, "sess-cl-stale")
	d.noteDevServerResponse("px-cl", cleanGET("/src/price.ts", ev.ReceivedAt.Add(-time.Second)))
	time.Sleep(300 * time.Millisecond)
	require.Len(t, buildFailsInInbox(t, d, "sess-cl-stale"), 1, "a response that started before the failure retired it")
	_, tracked := d.buildFails.Load("dev")
	require.True(t, tracked)

	d.noteDevServerResponse("px-cl", cleanGET("/src/price.ts", time.Now()))
	require.Eventually(t, func() bool { return len(buildFailsInInbox(t, d, "sess-cl-stale")) == 0 },
		3*time.Second, 20*time.Millisecond, "a response that started after the failure retires it")
}

// With on-build-success off, a clean load retires nothing and must not
// consume the evidence either: the failing path stays recorded.
func TestBuildFail_CleanLoad_RetentionOffMutatesNothing(t *testing.T) {
	t.Parallel()
	d, _, _ := newCleanLoadFixture(t, "sess-cl-off")
	off := false
	d.retentionCfg.Store(&config.RetentionConfig{OnBuildSuccess: &off})
	d.noteDevServerResponse("px-cl", cleanGET("/src/price.ts", time.Now()))
	time.Sleep(300 * time.Millisecond)
	require.Len(t, buildFailsInInbox(t, d, "sess-cl-off"), 1)
	v, ok := d.buildFails.Load("dev")
	require.True(t, ok)
	st := v.(*buildFailState)
	st.mu.Lock()
	_, kept := st.paths["/src/price.ts"]
	st.mu.Unlock()
	require.True(t, kept, "the failing path was deleted though nothing was retired")
}

// A new failure of the same process noted after the clean load was judged,
// before the old failure is retired, must survive: in the inbox and in the
// daemon's record of open failures.
func TestBuildFail_CleanLoad_NewFailureInTheWindowSurvives(t *testing.T) {
	d, dir, old := newCleanLoadFixture(t, "sess-cl-race")
	var fresh incident.IncidentEvent
	d.buildFailRetiring = func(string) {
		d.buildFailRetiring = nil
		fresh = publishBuildFail(t, d, "sess-cl-race", "dev", dir, `[vite] Unexpected token (`+dir+`/src/cart.ts:9:1)`)
	}
	d.noteDevServerResponse("px-cl", cleanGET("/src/price.ts", nowAfter(old.ReceivedAt)))
	require.Eventually(t, func() bool {
		for _, e := range buildFailsInInbox(t, d, "sess-cl-race") {
			if e.Fingerprint != fresh.Fingerprint {
				return false // the old failure is still there
			}
		}
		return true
	}, 3*time.Second, 20*time.Millisecond, "the cleanly loaded failure is retired")
	got := buildFailsInInbox(t, d, "sess-cl-race")
	require.Len(t, got, 1, "the failure noted in the window was retired with the old one")
	require.Equal(t, fresh.Fingerprint, got[0].Fingerprint)
	v, ok := d.buildFails.Load("dev")
	require.True(t, ok, "the daemon forgot the open failure noted in the window")
	st := v.(*buildFailState)
	st.mu.Lock()
	_, hasFresh := st.fps[fresh.Fingerprint]
	_, hasPath := st.paths["/src/cart.ts"]
	st.mu.Unlock()
	require.True(t, hasFresh && hasPath)
}

// The clean-build line and PROC STOP retire a process's build failures up to
// the trigger's own time. A failure noted after the trigger, before the
// retirement completes, must survive: in the inbox, in the daemon's record of
// open failures, and off the "resolved" frame the pages are sent.
func TestBuildFail_TriggerRetirement_NewFailureInTheWindowSurvives(t *testing.T) {
	triggers := map[string]func(d *Daemon){
		"rebuilt": func(d *Daemon) {
			d.maybeRetireOnBuildSuccess(buildSuccessPatternID, "web", "built in 9ms.", time.Now())
		},
		"stopped": func(d *Daemon) { d.maybeRetireOnProcStop("web") },
	}
	for name, fire := range triggers {
		t.Run(name, func(t *testing.T) {
			session := "sess-trig-" + name
			d := NewForTest(t, defaultTestDaemonConfig(t))
			dir := normalizePath(shortTempDir(t))
			_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-trig", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir})
			require.NoError(t, err)
			d.addIncidentSession(session)
			var resolved [][]string
			var mu sync.Mutex
			d.agentLoopBroadcast = func(_ *proxy.ProxyServer, ev proxy.AgentLoopEvent) int {
				if ev.Kind == "resolved" {
					mu.Lock()
					resolved = append(resolved, ev.Fingerprints)
					mu.Unlock()
				}
				return 1
			}
			old := publishBuildFail(t, d, session, "web", dir, `[vite] Expected ")" but found ";" (`+dir+`/src/price.ts:2:34)`)
			var fresh incident.IncidentEvent
			d.buildFailRetiring = func(string) {
				d.buildFailRetiring = nil
				// Strictly after the trigger, whatever the clock's resolution.
				time.Sleep(2 * time.Millisecond)
				fresh = publishBuildFail(t, d, session, "web", dir, `[vite] Unexpected token (`+dir+`/src/cart.ts:9:1)`)
			}
			fire(d)

			require.Eventually(t, func() bool {
				for _, e := range buildFailsInInbox(t, d, session) {
					if e.Fingerprint == old.Fingerprint {
						return false
					}
				}
				return true
			}, 3*time.Second, 20*time.Millisecond, "the failure before the trigger is retired")
			got := buildFailsInInbox(t, d, session)
			require.Len(t, got, 1, "the failure noted after the trigger was retired with the old one")
			require.Equal(t, fresh.Fingerprint, got[0].Fingerprint)

			v, ok := d.buildFails.Load("web")
			require.True(t, ok, "the daemon forgot the open failure noted after the trigger")
			st := v.(*buildFailState)
			st.mu.Lock()
			_, hasFresh := st.fps[fresh.Fingerprint]
			_, hasOld := st.fps[old.Fingerprint]
			_, hasPath := st.paths["/src/cart.ts"]
			st.mu.Unlock()
			require.True(t, hasFresh && hasPath, "the surviving record must hold the new failure")
			require.False(t, hasOld)

			mu.Lock()
			defer mu.Unlock()
			require.Len(t, resolved, 1)
			require.Equal(t, []string{old.Fingerprint}, resolved[0], "the pages are told only the retired failure resolved")
		})
	}
}
