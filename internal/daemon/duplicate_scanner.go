package daemon

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/platform"
)

// devServerCommands lists executable basenames that are common dev servers.
// Several instances of one of them under the same project are reported.
var devServerCommands = map[string]string{
	// Node.js
	"node": "node", "npm": "npm", "npx": "npx", "vite": "vite",
	"next": "next", "webpack": "webpack", "ts-node": "ts-node",
	"nodemon": "nodemon", "turbo": "turbo",
	// Go
	"go": "go", "air": "air",
	// .NET
	"dotnet": "dotnet",
	// Python
	"flask": "flask", "uvicorn": "uvicorn", "gunicorn": "gunicorn",
	"python": "python", "python3": "python3", "django": "django",
	// Rust
	"cargo": "cargo",
	// Ruby
	"rails": "rails", "foreman": "foreman", "bundle": "bundle",
	// Java
	"java": "java", "mvn": "mvn", "gradle": "gradle",
}

// DuplicateGroup holds processes grouped by (command, projectPath).
type DuplicateGroup struct {
	Command string
	Path    string
	Procs   []platform.ProcInfo
}

// DuplicateScanner reports several copies of the same dev command running in a
// project that agnt did not start. It never signals a process: everything it
// finds is by construction something agnt cannot prove it owns, and a command
// name plus a working directory is no proof. It used to kill all but the
// lowest PID, which took down unrelated daemons whenever a session's project
// path was a home directory. agnt's own leftovers are reaped elsewhere, with
// proof: the PID tracker (PID plus start identity) and session containment.
type DuplicateScanner struct {
	daemon *Daemon
}

// NewDuplicateScanner creates a new scanner bound to a daemon instance.
func NewDuplicateScanner(d *Daemon) *DuplicateScanner {
	return &DuplicateScanner{daemon: d}
}

// ReportForProject logs the duplicates found under projectPath and returns
// them. They are left running.
func (s *DuplicateScanner) ReportForProject(projectPath string) []DuplicateGroup {
	groups := s.scanDuplicates(projectPath)
	if msg := duplicateMessage(groups); msg != "" && s.daemon != nil && s.daemon.startupErrorStore != nil {
		s.daemon.daemonStartupLog("info", "duplicate_processes", msg)
	}
	return groups
}

// tooBroadToScan reports whether path covers more than one project: a
// filesystem root, the user's home directory, or a parent of it.
func tooBroadToScan(path string) bool {
	resolve := func(p string) string {
		if real, err := filepath.EvalSymlinks(p); err == nil {
			p = real
		}
		return normalizePath(p)
	}
	path = resolve(path)
	if filepath.Dir(path) == path {
		return true
	}
	home, err := os.UserHomeDir()
	return err == nil && home != "" && pathMatches(path, resolve(home))
}

// scanDuplicates returns the duplicate groups under projectPath, or nil when
// the path is empty or too broad to mean one project.
func (s *DuplicateScanner) scanDuplicates(projectPath string) []DuplicateGroup {
	if projectPath == "" {
		return nil
	}
	if tooBroadToScan(projectPath) {
		debug.Log("dup-scanner", "not scanning %s: not a single project", projectPath)
		return nil
	}

	// Gather all running processes
	allProcs, err := platform.Scan()
	if err != nil {
		debug.Log("dup-scanner", "platform scan failed: %v", err)
		return nil
	}

	managedPIDs := s.daemon.collectManagedPIDs()
	for pid := range s.sessionTreePIDs(allProcs) {
		managedPIDs[pid] = true
	}
	return s.findDuplicates(allProcs, normalizePath(projectPath), managedPIDs)
}

// sessionTreePIDs returns every process in an agnt session's tree: each
// registered session's owning `agnt run` process (OwnerPID), its PTY child
// (SessionPGID) and all their descendants.
//
// Those processes are not in the ProcessManager, so collectManagedPIDs does
// not protect them, yet they are exactly what a "same basename, same project"
// heuristic matches: the agent itself (Claude Code runs as `node`), the MCP
// servers it spawns (`node`, `npx`, `python`), and whatever it backgrounded.
// They belong to a live session, so they are not reported as duplicates.
func (s *DuplicateScanner) sessionTreePIDs(allProcs []platform.ProcInfo) map[int]bool {
	roots := make(map[int]bool)
	if s.daemon != nil && s.daemon.sessionRegistry != nil {
		for _, session := range s.daemon.sessionRegistry.List("", true) {
			for _, pid := range []int{session.OwnerPID, session.SessionPGID} {
				if pid > 1 {
					roots[pid] = true
				}
			}
		}
	}
	return processTreesOf(allProcs, roots)
}

// processTreesOf returns roots plus every process in allProcs that descends
// from one of them, found by walking each process's parent chain.
func processTreesOf(allProcs []platform.ProcInfo, roots map[int]bool) map[int]bool {
	out := make(map[int]bool, len(roots))
	if len(roots) == 0 {
		return out
	}
	for pid := range roots {
		out[pid] = true
	}
	byPID := make(map[int]platform.ProcInfo, len(allProcs))
	for _, p := range allProcs {
		byPID[p.PID] = p
	}
	for _, p := range allProcs {
		if out[p.PID] {
			continue
		}
		visited := make(map[int]bool)
		for ppid := p.PPID; ppid > 1 && !visited[ppid]; {
			visited[ppid] = true
			if roots[ppid] {
				out[p.PID] = true
				break
			}
			parent, ok := byPID[ppid]
			if !ok {
				break
			}
			ppid = parent.PPID
		}
	}
	return out
}

// findDuplicates groups the processes agnt does not own by command basename
// under projectPath, and returns the groups with more than one process.
func (s *DuplicateScanner) findDuplicates(procs []platform.ProcInfo, projectPath string, managedPIDs map[int]bool) []DuplicateGroup {
	// Group by (command basename, project path)
	groups := make(map[string][]platform.ProcInfo) // key = command

	for _, p := range procs {
		cmdBase := strings.ToLower(p.Command)
		if _, isDev := devServerCommands[cmdBase]; !isDev {
			continue
		}

		// Filter by project path: CWD must match or be a child of the project path.
		if !pathMatches(projectPath, p.Cwd) {
			continue
		}

		if p.PID <= 1 || managedPIDs[p.PID] {
			continue
		}

		groups[cmdBase] = append(groups[cmdBase], p)
	}

	var duplicates []DuplicateGroup
	for cmd, procs := range groups {
		if len(procs) < 2 {
			continue
		}
		sort.Slice(procs, func(i, j int) bool {
			return procs[i].PID < procs[j].PID
		})

		duplicates = append(duplicates, DuplicateGroup{
			Command: cmd,
			Path:    projectPath,
			Procs:   procs,
		})
	}

	sort.Slice(duplicates, func(i, j int) bool {
		return duplicates[i].Command < duplicates[j].Command
	})
	return duplicates
}

// duplicateMessage words the report, or returns "" when there is nothing to say.
func duplicateMessage(groups []DuplicateGroup) string {
	if len(groups) == 0 {
		return ""
	}
	parts := make([]string, 0, len(groups))
	for _, g := range groups {
		pids := make([]string, len(g.Procs))
		for i, p := range g.Procs {
			pids[i] = fmt.Sprintf("PID %d", p.PID)
		}
		parts = append(parts, fmt.Sprintf("%s (%s)", g.Command, strings.Join(pids, ", ")))
	}
	return fmt.Sprintf("several copies of the same command are running in this project and agnt did not start them; left running: %s",
		strings.Join(parts, "; "))
}

// pathMatches returns true if procCwd is within or equal to projectPath.
// Both sides are normalized (absolute path, lowercased on Windows) before
// comparison so callers don't have to pre-normalize their inputs.
func pathMatches(projectPath, procCwd string) bool {
	if procCwd == "" || projectPath == "" {
		return false
	}
	projectPath = normalizePath(projectPath)
	procCwd = normalizePath(procCwd)
	// Exact match or procCwd is a subdirectory
	if procCwd == projectPath {
		return true
	}
	return strings.HasPrefix(procCwd, projectPath+string(filepath.Separator))
}
