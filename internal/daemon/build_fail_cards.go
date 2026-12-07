package daemon

import (
	"fmt"
	"path"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/scope"
)

// Build failures on the page.
//
// A build failure (SourceBuildFail) comes from a managed process's output, not
// from a proxy, so the proxy-scoped page routing (agentLoopItemsByProxy) never
// showed it. These helpers route it to the pages of every proxy in the
// process's project, as an incident card, and tell those pages when the daemon
// retires it:
//
//   - "rebuilt": the build tool printed its clean-build line (retention
//     trigger 1, e.g. `vite build --watch`'s "built in 9ms.");
//   - "loaded": a dev server that prints no success line (the Vite dev
//     server) answered every failing source the failure named without an
//     error, through the project's proxy, after the failure;
//   - "stopped": the process was stopped or restarted (cleared, not fixed).
//
// Daemon state is a cache: buildFails holds only what the daemon itself filed,
// per process, until it is retired.

// buildFailState is one process's open build failures.
type buildFailState struct {
	mu          sync.Mutex
	projectPath string
	fps         map[string]struct{}
	// paths are the URL paths a dev server serves the failing sources at
	// ("/src/price.ts"), each with the time of the latest failure naming it:
	// only a response that started after that time proves the source
	// compiles. unlocated is set when a failure named no source: a clean load
	// can then never prove it fixed.
	paths     map[string]time.Time
	unlocated bool
	// retired is set, under mu, once the state has been judged for
	// retirement. A retired state takes no new failure: noteBuildFail
	// replaces it, so a failure noted while the old ones are being retired
	// is never retired or forgotten with them.
	retired bool
}

// newBuildFailState is an empty open-failure record for projectPath.
func newBuildFailState(projectPath string) *buildFailState {
	return &buildFailState{projectPath: projectPath, fps: map[string]struct{}{}, paths: map[string]time.Time{}}
}

var (
	// The structured form's trailing "(file:line[:col])", else any file:line.
	buildFailLocTailRe = regexp.MustCompile(`\(([^\s()]+?\.[A-Za-z]\w*)(?::(\d+))?(?::(\d+))?\)\s*$`)
	buildFailLocAnyRe  = regexp.MustCompile(`([^\s()"']+\.[A-Za-z]\w*):(\d+)(?::(\d+))?`)
)

// buildFailLocation returns the source file and position a build failure line
// names, or file "" when it names none.
func buildFailLocation(line string) (file, ln, col string) {
	if m := buildFailLocTailRe.FindStringSubmatch(line); m != nil {
		return m[1], m[2], m[3]
	}
	if m := buildFailLocAnyRe.FindStringSubmatch(line); m != nil {
		return m[1], m[2], m[3]
	}
	return "", "", ""
}

// sourceRelAndURL maps a source path from build output to its project-relative
// form and the URL path a dev server serves it at. Vite prints absolute paths
// (under the project) or root-relative ones ("/src/App.jsx").
func sourceRelAndURL(file, projectPath string) (rel, urlPath string) {
	// Build output carries either separator whatever the OS (Vite prints
	// "/app/src/x.ts" under WSL, "C:/app/src/x.ts" or "C:\app\src\x.ts" on
	// Windows), so the mapping works on slash-separated paths and treats both a
	// leading "/" and a drive letter as absolute, on every OS.
	f := slashPath(file)
	if isAbsSlash(f) && projectPath != "" {
		proj := strings.TrimSuffix(slashPath(projectPath), "/")
		if hasPathPrefix(f, proj+"/") {
			r := f[len(proj)+1:]
			return r, "/" + r
		}
		if strings.HasPrefix(f, "/") {
			return strings.TrimPrefix(f, "/"), f
		}
		return f, "/" + f // a drive path outside the project: keep it whole
	}
	r := strings.TrimPrefix(f, "./")
	return r, "/" + r
}

// slashPath cleans p with "/" as its only separator.
func slashPath(p string) string {
	return path.Clean(strings.ReplaceAll(p, "\\", "/"))
}

var drivePathRe = regexp.MustCompile(`^[A-Za-z]:/`)

func isAbsSlash(p string) bool { return strings.HasPrefix(p, "/") || drivePathRe.MatchString(p) }

// hasPathPrefix compares a drive path case-insensitively (Windows paths are),
// and anything else exactly.
func hasPathPrefix(p, prefix string) bool {
	if drivePathRe.MatchString(prefix) {
		return len(p) >= len(prefix) && strings.EqualFold(p[:len(prefix)], prefix)
	}
	return strings.HasPrefix(p, prefix)
}

// noteBuildFail records a build failure the daemon is about to publish and
// stamps its project-relative source position. ev must not be published yet.
func (d *Daemon) noteBuildFail(ev *incident.IncidentEvent, projectPath string) {
	if ev == nil || ev.Source != incident.SourceBuildFail || ev.Ctx.ProcessID == "" {
		return
	}
	if ev.Ctx.ProjectPath == "" {
		ev.Ctx.ProjectPath = projectPath
	}
	file, ln, col := buildFailLocation(ev.Summary)
	var urlPath string
	if file != "" {
		var rel string
		rel, urlPath = sourceRelAndURL(file, projectPath)
		if ev.Ctx.Location == "" {
			loc := rel
			if ln != "" {
				loc += ":" + ln
				if col != "" {
					loc += ":" + col
				}
			}
			ev.Ctx.Location = loc
		}
	}
	// The failure's time is the event's own stamp, which is also its inbox
	// LastSeenAt, so a clean load bounded by its start retires exactly the
	// failures it proves fixed.
	failedAt := ev.ReceivedAt
	if failedAt.IsZero() {
		failedAt = time.Now()
	}
	for {
		v, _ := d.buildFails.LoadOrStore(ev.Ctx.ProcessID, newBuildFailState(projectPath))
		st := v.(*buildFailState)
		st.mu.Lock()
		if st.retired {
			// Being retired: this failure starts a fresh record.
			st.mu.Unlock()
			d.buildFails.CompareAndDelete(ev.Ctx.ProcessID, st)
			continue
		}
		st.fps[ev.Fingerprint] = struct{}{}
		if urlPath != "" {
			if failedAt.After(st.paths[urlPath]) {
				st.paths[urlPath] = failedAt
			}
		} else {
			st.unlocated = true
		}
		st.mu.Unlock()
		return
	}
}

// projectOfProcess returns the project a managed process runs in: the process
// manager's record, else the project its open build failures were filed under.
func (d *Daemon) projectOfProcess(processID string) string {
	if d.hub != nil {
		if proc, err := d.hub.ProcessManager().Get(processID); err == nil && proc.ProjectPath != "" {
			return proc.ProjectPath
		}
	}
	if v, ok := d.buildFails.Load(processID); ok {
		return v.(*buildFailState).projectPath
	}
	return ""
}

// projectProxies returns the proxies of one project.
func (d *Daemon) projectProxies(projectPath string) []*proxy.ProxyServer {
	if d.proxym == nil || projectPath == "" {
		return nil
	}
	return d.proxym.ListScoped(scope.Project(projectPath))
}

// buildFailItemsByProxy groups a ping's build failures by the proxies of the
// project whose process raised them.
func (d *Daemon) buildFailItemsByProxy(payload incident.PingPayload) map[string][]proxy.AgentLoopItem {
	out := make(map[string][]proxy.AgentLoopItem)
	for _, t := range payload.Top {
		if t.Source != incident.SourceBuildFail || t.ProxyID != "" || t.ProcessID == "" || t.Title == "" {
			continue
		}
		for _, p := range d.projectProxies(d.projectOfProcess(t.ProcessID)) {
			out[p.ID] = append(out[p.ID], toAgentLoopItem(t))
		}
	}
	return out
}

// buildFailPulledByProxy is pulledByProxy for build failures: a read of the
// inbox that returned them lights Received on the cards of their project.
func (d *Daemon) buildFailPulledByProxy(entries []incident.InboxEntry) (map[string][]string, map[string][]proxy.AgentLoopItem) {
	fps := make(map[string][]string)
	items := make(map[string][]proxy.AgentLoopItem)
	for _, e := range entries {
		if e.Sample == nil || e.Sample.Source != incident.SourceBuildFail || e.Sample.Ctx.ProxyID != "" || e.Sample.Ctx.ProcessID == "" {
			continue
		}
		h := incident.HeadlineFor(e)
		for _, p := range d.projectProxies(d.projectOfProcess(e.Sample.Ctx.ProcessID)) {
			fps[p.ID] = append(fps[p.ID], e.Fingerprint)
			if h.Title == "" {
				continue
			}
			items[p.ID] = append(items[p.ID], proxy.AgentLoopItem{
				Fingerprint: e.Fingerprint,
				Source:      string(e.Sample.Source),
				Severity:    string(e.Severity),
				Count:       e.Count,
				Title:       h.Title,
				Detail:      h.Detail,
				FirstSeen:   unixMilliOrZero(e.FirstSeenAt),
			})
		}
	}
	return fps, items
}

// resolveBuildFailCards tells the pages of the process's project that its
// build failures were retired, and forgets them. Call it only after the
// retirement itself happened (retireProcessErrors).
func (d *Daemon) resolveBuildFailCards(processID, reason, evidence string) {
	v, ok := d.buildFails.LoadAndDelete(processID)
	if !ok {
		return
	}
	st := v.(*buildFailState)
	// A noteBuildFail still holding st must not add to a forgotten record.
	st.mu.Lock()
	st.retired = true
	st.mu.Unlock()
	d.announceBuildFailResolved(st, reason, evidence)
}

// announceBuildFailResolved tells the pages of st's project that st's build
// failures were retired. st must already be retired (no failure joins it).
func (d *Daemon) announceBuildFailResolved(st *buildFailState, reason, evidence string) {
	st.mu.Lock()
	fps := make([]string, 0, len(st.fps))
	for fp := range st.fps {
		fps = append(fps, fp)
	}
	st.mu.Unlock()
	sort.Strings(fps)
	// A held toast for a failure already retired would announce a fixed build.
	for _, fp := range fps {
		if v, ok := d.buildFailToasts.LoadAndDelete(fp); ok {
			v.(*heldBuildFailToast).timer.Stop()
		}
	}
	ev := proxy.AgentLoopEvent{Kind: "resolved", Reason: reason, Evidence: evidence, Fingerprints: fps}
	for _, p := range d.projectProxies(st.projectPath) {
		d.broadcastAgentLoop(p, ev)
	}
}

// noteDevServerResponse is the clean-load retirement for dev servers that
// print no success line (the Vite dev server). A successful GET, through a
// proxy of the same project, of a source a build failure named proves that
// source now compiles: the dev server compiles a module on request and answers
// 500 while it fails. When every failing source of a process has loaded
// cleanly since its failure, its build failures are retired. A failure that
// named no source is never retired this way.
//
// "Since its failure" is judged on the response's start: a response is
// logged when it finishes, so one served before the broken edit can be
// logged after the failure was noted. With on-build-success off nothing is
// judged or consumed. The record judged is retired by identity: it is marked
// retired under its lock, removed only if it is still the one stored, and
// only failures up to the response's start leave the inbox, so a failure
// noted meanwhile starts a fresh record and survives.
func (d *Daemon) noteDevServerResponse(proxyID string, he *proxy.HTTPLogEntry) {
	if he == nil || he.StatusCode < 200 || he.StatusCode >= 400 || !strings.EqualFold(he.Method, "GET") || d.proxym == nil {
		return
	}
	started := he.Timestamp
	if started.IsZero() {
		return // no start time: nothing proves the response followed the failure
	}
	p, err := d.proxym.Get(proxyID)
	if err != nil || p == nil {
		return
	}
	servedPath := urlPathOnly(he.URL)
	project := normalizePath(p.Path)
	type retiring struct {
		processID string
		st        *buildFailState
	}
	var done []retiring
	d.buildFails.Range(func(k, v any) bool {
		processID := k.(string)
		st := v.(*buildFailState)
		// projectPath is fixed at construction.
		if normalizePath(st.projectPath) != project {
			return true
		}
		if !d.retentionForProcess(processID).ClearOnBuildSuccess() {
			return true
		}
		st.mu.Lock()
		defer st.mu.Unlock()
		if st.retired {
			return true
		}
		failedAt, hit := st.paths[servedPath]
		if !hit || !started.After(failedAt) {
			return true
		}
		delete(st.paths, servedPath)
		if len(st.paths) == 0 && !st.unlocated {
			st.retired = true
			done = append(done, retiring{processID, st})
		}
		return true
	})
	evidence := fmt.Sprintf("GET %s → %d from the dev server", servedPath, he.StatusCode)
	for _, r := range done {
		if d.cleanLoadEvaluated != nil {
			d.cleanLoadEvaluated(r.processID)
		}
		// A failure noted since has already replaced the record; then there
		// is nothing to remove.
		d.buildFails.CompareAndDelete(r.processID, r.st)
		d.retireProcessErrorsUpTo(r.processID, started, "clean-module-load")
		d.announceBuildFailResolved(r.st, "loaded", evidence)
	}
}

// urlPathOnly returns the path of a logged request URL (absolute or not),
// without query or fragment.
func urlPathOnly(raw string) string {
	s := raw
	if i := strings.Index(s, "://"); i >= 0 {
		s = s[i+3:]
		if j := strings.IndexByte(s, '/'); j >= 0 {
			s = s[j:]
		} else {
			s = "/"
		}
	}
	if i := strings.IndexAny(s, "?#"); i >= 0 {
		s = s[:i]
	}
	return s
}
