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
	// ("/src/price.ts"). unlocated is set when a failure named no source: a
	// clean load can then never prove it fixed.
	paths     map[string]struct{}
	unlocated bool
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
	v, _ := d.buildFails.LoadOrStore(ev.Ctx.ProcessID, &buildFailState{
		projectPath: projectPath,
		fps:         map[string]struct{}{},
		paths:       map[string]struct{}{},
	})
	st := v.(*buildFailState)
	st.mu.Lock()
	st.fps[ev.Fingerprint] = struct{}{}
	if urlPath != "" {
		st.paths[urlPath] = struct{}{}
	} else {
		st.unlocated = true
	}
	st.mu.Unlock()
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
func (d *Daemon) noteDevServerResponse(proxyID string, he *proxy.HTTPLogEntry) {
	if he == nil || he.StatusCode < 200 || he.StatusCode >= 400 || !strings.EqualFold(he.Method, "GET") || d.proxym == nil {
		return
	}
	p, err := d.proxym.Get(proxyID)
	if err != nil || p == nil {
		return
	}
	servedPath := urlPathOnly(he.URL)
	project := normalizePath(p.Path)
	var done []string
	d.buildFails.Range(func(k, v any) bool {
		st := v.(*buildFailState)
		st.mu.Lock()
		defer st.mu.Unlock()
		if normalizePath(st.projectPath) != project {
			return true
		}
		if _, hit := st.paths[servedPath]; !hit {
			return true
		}
		delete(st.paths, servedPath)
		if len(st.paths) == 0 && !st.unlocated {
			done = append(done, k.(string))
		}
		return true
	})
	for _, processID := range done {
		if !d.retentionForProcess(processID).ClearOnBuildSuccess() {
			continue
		}
		d.retireProcessErrors(processID, time.Now(), "clean-module-load")
		d.resolveBuildFailCards(processID, "loaded", fmt.Sprintf("GET %s → %d from the dev server", servedPath, he.StatusCode))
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
