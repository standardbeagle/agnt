package daemon

import (
	"errors"
	"io/fs"
	"os"

	"github.com/fsnotify/fsnotify"

	"github.com/standardbeagle/agnt/internal/debug"
)

// watchProjectGone stops a project's loopback listeners (mocks and outbox)
// when its directory is deleted. Those listeners otherwise end only with the
// project's last session, and a session can outlive its directory: a removed
// worktree under an MCP server that keeps running holds them open with no
// project behind them.
//
// One watch per project, on the directory itself (not its tree), started when
// a listener starts. It is event-driven: fsnotify reports the directory's own
// removal or rename, or an error, and only then is the directory looked at.
func (d *Daemon) watchProjectGone(projectPath string) {
	if projectPath == "" || d.isShuttingDown() {
		return
	}
	if _, ok := d.projectWatches.Load(projectPath); ok {
		return
	}
	w, err := fsnotify.NewWatcher()
	if err != nil {
		debug.Log("daemon", "project %s: no directory watch (%v); its mocks and outbox stop with its last session", projectPath, err)
		return
	}
	if err := w.Add(projectPath); err != nil {
		w.Close()
		debug.Log("daemon", "project %s: no directory watch (%v); its mocks and outbox stop with its last session", projectPath, err)
		return
	}
	if _, loaded := d.projectWatches.LoadOrStore(projectPath, w); loaded {
		w.Close()
		return
	}
	go func() {
		for {
			select {
			case ev, ok := <-w.Events:
				if !ok {
					return
				}
				if ev.Name != projectPath || !ev.Has(fsnotify.Remove|fsnotify.Rename) {
					continue
				}
			case _, ok := <-w.Errors:
				if !ok {
					return
				}
			}
			if _, err := os.Stat(projectPath); errors.Is(err, fs.ErrNotExist) {
				d.projectGone(projectPath, w)
				return
			}
		}
	}()
}

// projectGone retires what watchProjectGone guards, once, and says so.
func (d *Daemon) projectGone(projectPath string, w *fsnotify.Watcher) {
	if !d.projectWatches.CompareAndDelete(projectPath, w) {
		return
	}
	go w.Close()
	hadMocks, hadOutbox := d.mocksFor(projectPath) != nil, d.outboxFor(projectPath) != nil
	d.retireMocks(projectPath)
	d.retireOutbox(projectPath)
	if hadMocks || hadOutbox {
		d.startupLog(projectPath).Warn("", "mocks_stopped", "the project directory was deleted: its mocks and outbox were stopped and their ports closed")
	}
}

// unwatchProject ends the directory watch (the project's last session left).
func (d *Daemon) unwatchProject(projectPath string) {
	if v, ok := d.projectWatches.LoadAndDelete(normalizePath(projectPath)); ok {
		go v.(*fsnotify.Watcher).Close()
	}
}
