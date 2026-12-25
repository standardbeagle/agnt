// Package daemon provides the background daemon for persistent state management.
package daemon

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/debug"
)

// SchedulerStateFile is the name of the per-project task state file.
const SchedulerStateFile = "scheduled-tasks.json"

// SchedulerStateDir is the directory within each project for agnt state.
const SchedulerStateDir = ".agnt"

// PersistedTaskState represents the structure of the task state file.
type PersistedTaskState struct {
	Version   int              `json:"version"`
	Tasks     []*ScheduledTask `json:"tasks"`
	UpdatedAt string           `json:"updated_at"`
}

// schedulerPersister is the seam between the write-behind channel mechanism
// and the actual durable write. Production wires this to writeFileAtomic
// (tmp + rename). Tests wire it to stub implementations that count calls,
// sleep, error, or panic without touching the real filesystem.
type schedulerPersister func(path string, data []byte) error

// SchedulerStateManager handles persisting scheduled tasks per-project.
// State is cached in memory per-project. Reads are served from cache.
// Mutations update cache under lock, then enqueue async disk writes
// via a write-behind channel.
type SchedulerStateManager struct {
	mu sync.RWMutex

	// ioMu serializes the disk side of the state files: doWriteAll holds it
	// from its snapshot through the last persister call, and every path that
	// deletes a state file (RemoveTask, ClearProject) holds it around the
	// delete. Without it a write snapshotted before a RemoveTask could land
	// after the delete and resurrect a task that was already delivered or
	// cancelled, re-delivering it after a daemon restart.
	// Lock order: ioMu before mu.
	ioMu sync.Mutex

	// onWriteError, when set, is told about every failed state-file write
	// so the failure reaches a visible log (the daemon wires it to the
	// project's startup log). Guarded by mu.
	onWriteError func(projectPath string, err error)

	// In-memory cache of per-project state. Keyed by project path.
	cache map[string]*PersistedTaskState

	// Cache of known project directories with tasks
	knownProjects sync.Map // map[string]bool

	// Write-behind: pending projects needing a disk write
	pendingWrites map[string]struct{}
	writeCh       chan struct{}
	flushCh       chan chan error
	stopCh        chan struct{}
	stopped       chan struct{}
	closeOnce     sync.Once
	saveInterval  time.Duration

	// persister is the durable-write callback invoked by doWriteAll for each
	// project whose cache is dirty. Swappable for test isolation.
	persister schedulerPersister
}

// NewSchedulerStateManager creates a new scheduler state manager.
func NewSchedulerStateManager() *SchedulerStateManager {
	return NewSchedulerStateManagerWithInterval(1 * time.Second)
}

// NewSchedulerStateManagerWithInterval creates a scheduler state manager
// with a custom debounce interval.
func NewSchedulerStateManagerWithInterval(interval time.Duration) *SchedulerStateManager {
	return newSchedulerStateManager(interval, writeFileAtomic)
}

// newSchedulerStateManager constructs a manager with an explicit persister.
// Internal seam for tests that isolate the channel/flusher mechanism from
// real disk I/O. Production uses the exported constructors which wire
// writeFileAtomic.
func newSchedulerStateManager(interval time.Duration, persister schedulerPersister) *SchedulerStateManager {
	if persister == nil {
		persister = writeFileAtomic
	}
	m := &SchedulerStateManager{
		cache:         make(map[string]*PersistedTaskState),
		pendingWrites: make(map[string]struct{}),
		writeCh:       make(chan struct{}, 1),
		flushCh:       make(chan chan error),
		stopCh:        make(chan struct{}),
		stopped:       make(chan struct{}),
		saveInterval:  interval,
		persister:     persister,
	}
	go m.writeLoop()
	return m
}

// writeFileAtomic is the production persister: mkdir + tmp write + rename.
func writeFileAtomic(path string, data []byte) error {
	stateDir := filepath.Dir(path)
	if err := os.MkdirAll(stateDir, 0755); err != nil {
		return fmt.Errorf("failed to create state directory: %w", err)
	}
	tmpPath := path + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0644); err != nil {
		return fmt.Errorf("failed to write state file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		os.Remove(tmpPath)
		return fmt.Errorf("failed to rename state file: %w", err)
	}
	return nil
}

// SetWriteErrorHandler registers fn to be called for each state-file write that
// fails. It runs while the writer holds ioMu, so it must not save tasks. A failed write leaves the task alive in memory
// but not on disk, so it would silently not survive a restart.
func (m *SchedulerStateManager) SetWriteErrorHandler(fn func(projectPath string, err error)) {
	m.mu.Lock()
	m.onWriteError = fn
	m.mu.Unlock()
}

// getStatePath returns the path to the state file for a project.
func (m *SchedulerStateManager) getStatePath(projectPath string) string {
	return filepath.Join(projectPath, SchedulerStateDir, SchedulerStateFile)
}

// ensureCached loads a project's state from disk into cache if not present.
// Caller must hold at least a read lock. Returns the cached state (may be nil).
func (m *SchedulerStateManager) ensureCachedLocked(projectPath string) (*PersistedTaskState, error) {
	if state, ok := m.cache[projectPath]; ok {
		return state, nil
	}

	// Not in cache — need to read from disk (only happens once per project)
	statePath := m.getStatePath(projectPath)
	data, err := os.ReadFile(statePath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, err
		}
		return nil, fmt.Errorf("failed to read state: %w", err)
	}

	var state PersistedTaskState
	if err := json.Unmarshal(data, &state); err != nil {
		return nil, fmt.Errorf("failed to parse state: %w", err)
	}

	m.cache[projectPath] = &state
	return &state, nil
}

// enqueueProjectWrite marks a project as needing a disk write and signals the writer.
// Caller must hold the write lock.
func (m *SchedulerStateManager) enqueueProjectWrite(projectPath string) {
	m.pendingWrites[projectPath] = struct{}{}
	select {
	case m.writeCh <- struct{}{}:
	default:
	}
}

// SaveTask saves or updates a task in the project's state file.
func (m *SchedulerStateManager) SaveTask(task *ScheduledTask) error {
	if task.ProjectPath == "" {
		return fmt.Errorf("task has no project path")
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	state, err := m.ensureCachedLocked(task.ProjectPath)
	if err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("failed to load state: %w", err)
	}
	if state == nil {
		state = &PersistedTaskState{Version: 1}
		m.cache[task.ProjectPath] = state
	}

	// Update or add task
	found := false
	for i, t := range state.Tasks {
		if t.ID == task.ID {
			state.Tasks[i] = task
			found = true
			break
		}
	}
	if !found {
		state.Tasks = append(state.Tasks, task)
	}

	// Track this project
	m.knownProjects.Store(task.ProjectPath, true)

	// Enqueue async write
	m.enqueueProjectWrite(task.ProjectPath)

	return nil
}

// SaveTaskNow saves task and returns once the state file holds it. An error
// means that the file may still hold an older version of the task: a project
// whose file cannot be read or created holds none.
func (m *SchedulerStateManager) SaveTaskNow(task *ScheduledTask) error {
	if err := m.SaveTask(task); err != nil {
		debug.Warn("scheduler", "task %q is not saved: %v", task.ID, err)
		return nil
	}
	err := m.writePending(task.ProjectPath)
	if err != nil {
		if _, statErr := os.Stat(m.getStatePath(task.ProjectPath)); os.IsNotExist(statErr) {
			return nil
		}
	}
	return err
}

// RemoveTask removes a task from the project's state file.
func (m *SchedulerStateManager) RemoveTask(taskID string, projectPath string) error {
	if projectPath == "" {
		return fmt.Errorf("project path is required")
	}

	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()

	state, err := m.ensureCachedLocked(projectPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil // No state file, nothing to remove
		}
		return fmt.Errorf("failed to load state: %w", err)
	}
	if state == nil {
		return nil
	}

	// Remove task
	for i, t := range state.Tasks {
		if t.ID == taskID {
			state.Tasks = append(state.Tasks[:i], state.Tasks[i+1:]...)
			break
		}
	}

	// If empty, remove from cache and delete file
	if len(state.Tasks) == 0 {
		delete(m.cache, projectPath)
		delete(m.pendingWrites, projectPath)
		statePath := m.getStatePath(projectPath)
		if err := os.Remove(statePath); err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("failed to remove state file: %w", err)
		}
		return nil
	}

	m.enqueueProjectWrite(projectPath)
	return nil
}

// LoadTasks loads all tasks for a specific project from the in-memory cache.
func (m *SchedulerStateManager) LoadTasks(projectPath string) ([]*ScheduledTask, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	state, err := m.ensureCachedLocked(projectPath)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	if state == nil {
		return nil, nil
	}

	// Track this project
	m.knownProjects.Store(projectPath, true)

	// Return a copy of the tasks slice
	result := make([]*ScheduledTask, len(state.Tasks))
	copy(result, state.Tasks)
	return result, nil
}

// LoadAllTasks loads all tasks from all known project directories.
func (m *SchedulerStateManager) LoadAllTasks() []*ScheduledTask {
	var result []*ScheduledTask

	m.knownProjects.Range(func(key, value interface{}) bool {
		projectPath := key.(string)
		tasks, err := m.LoadTasks(projectPath)
		if err == nil {
			result = append(result, tasks...)
		}
		return true
	})

	return result
}

// ScanForProjects scans directories for existing task state files.
// This is called at daemon startup to discover persisted tasks.
func (m *SchedulerStateManager) ScanForProjects(basePaths []string) {
	for _, basePath := range basePaths {
		statePath := m.getStatePath(basePath)
		if _, err := os.Stat(statePath); err == nil {
			m.knownProjects.Store(basePath, true)
		}
	}
}

// RegisterProject registers a project directory for task tracking.
func (m *SchedulerStateManager) RegisterProject(projectPath string) {
	m.knownProjects.Store(projectPath, true)
}

// ListProjectsWithTasks returns all known project directories with tasks.
func (m *SchedulerStateManager) ListProjectsWithTasks() []string {
	var result []string
	m.knownProjects.Range(func(key, value interface{}) bool {
		result = append(result, key.(string))
		return true
	})
	return result
}

// ClearProject removes all tasks for a project.
func (m *SchedulerStateManager) ClearProject(projectPath string) error {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	delete(m.cache, projectPath)
	delete(m.pendingWrites, projectPath)
	m.mu.Unlock()

	statePath := m.getStatePath(projectPath)
	if err := os.Remove(statePath); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("failed to remove state file: %w", err)
	}

	m.knownProjects.Delete(projectPath)
	return nil
}

// Flush ensures all pending writes are persisted to disk immediately.
//
// Race note: there is a transient window between close(stopCh) and
// close(stopped) during which writeLoop is running its final drain+write but
// no longer receiving on flushCh. A naive `select { case flushCh <- done:
// case <-stopped: }` can block forever if the scheduler picks the flushCh
// send branch at exactly the wrong moment. We cover this by also watching
// stopCh — once stopCh is closed we do a direct synchronous write instead
// of queueing, which is correct because writeLoop's final doWriteAll is
// protected by the same mutex.
func (m *SchedulerStateManager) Flush() error {
	done := make(chan error, 1)
	select {
	case m.flushCh <- done:
		return <-done
	case <-m.stopped:
		// Writer already stopped — do direct write
		return m.doWriteAll()
	case <-m.stopCh:
		// Stop requested but writer hasn't fully exited yet. Wait for stopped
		// and then do a direct write (the final flush inside writeLoop is
		// already running or about to run; this second call will just see an
		// empty pendingWrites map and return nil).
		<-m.stopped
		return m.doWriteAll()
	}
}

// Close stops the background writer after flushing pending state.
func (m *SchedulerStateManager) Close() error {
	var err error
	m.closeOnce.Do(func() {
		close(m.stopCh)
		<-m.stopped
	})
	return err
}

// writeLoop is the background goroutine that coalesces and writes state.
//
// Shutdown invariant: m.stopped MUST be closed exactly once, regardless of
// how writeLoop exits (normal stop, panic, nil-channel misuse). Close() and
// Flush() both block on <-m.stopped as a liveness signal; if writeLoop dies
// without closing stopped, Close() hangs forever and the goroutine is
// reported as a leak.
//
// doWriteAll has its own recover() so persister panics do not kill the loop.
// The outer recover here is defence-in-depth for any other panic path
// (e.g., future channel-close bugs introduced by edits to this function).
func (m *SchedulerStateManager) writeLoop() {
	defer close(m.stopped)
	defer func() {
		if r := recover(); r != nil {
			// We cannot propagate the panic without skipping close(m.stopped)
			// (which Close()/Flush() block on as a liveness signal), so recover
			// it here. Surface to the debug log so a swallowed write-loop panic
			// is diagnosable instead of vanishing.
			debug.Log("scheduler-state", "writeLoop recovered from panic: %v", r)
		}
	}()

	for {
		select {
		case <-m.writeCh:
			timer := time.NewTimer(m.saveInterval)
			select {
			case <-timer.C:
			case done := <-m.flushCh:
				timer.Stop()
				done <- m.doWriteAll()
				continue
			case <-m.stopCh:
				timer.Stop()
				m.doWriteAll()
				return
			}
			m.drainWriteCh()
			m.doWriteAll()

		case done := <-m.flushCh:
			done <- m.doWriteAll()

		case <-m.stopCh:
			m.drainWriteCh()
			m.doWriteAll()
			return
		}
	}
}

func (m *SchedulerStateManager) drainWriteCh() {
	select {
	case <-m.writeCh:
	default:
	}
}

// doWriteAll writes all pending project states via the configured persister.
//
// Panic recovery contract: if the persister panics (or json.MarshalIndent
// panics on a pathological cache entry), doWriteAll must NOT propagate the
// panic out of writeLoop. A propagated panic tears down the writer goroutine
// without closing m.stopped, which in turn makes Close() block forever and
// leaks the goroutine. We recover, convert the panic into an error return,
// and let the writer drain the next tick.
func (m *SchedulerStateManager) doWriteAll() error { return m.writePending("") }

// writePending is doWriteAll for one project, or for all of them ("").
func (m *SchedulerStateManager) writePending(only string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("scheduler persister panic: %v", r)
		}
	}()

	// Hold ioMu from the snapshot through the last write so RemoveTask or
	// ClearProject cannot delete a state file between our snapshot and our
	// write, which would resurrect the removed task on disk.
	m.ioMu.Lock()
	defer m.ioMu.Unlock()

	// Snapshot pending writes and their state under lock
	m.mu.Lock()
	pending := m.pendingWrites
	if only == "" {
		m.pendingWrites = make(map[string]struct{})
	} else {
		// Not marked: a write that finished before this one took ioMu had it.
		_, marked := pending[only]
		delete(m.pendingWrites, only)
		pending = map[string]struct{}{}
		if marked {
			pending[only] = struct{}{}
		}
	}

	type writeJob struct {
		project string
		path    string
		data    []byte
	}
	var jobs []writeJob

	for projectPath := range pending {
		state, ok := m.cache[projectPath]
		if !ok {
			continue
		}
		// Clone state for serialization
		clone := *state
		clone.UpdatedAt = time.Now().Format(time.RFC3339)
		tasks := make([]*ScheduledTask, len(state.Tasks))
		copy(tasks, state.Tasks)
		clone.Tasks = tasks

		data, merr := json.MarshalIndent(&clone, "", "  ")
		if merr != nil {
			m.mu.Unlock()
			return fmt.Errorf("failed to marshal state for %s: %w", projectPath, merr)
		}
		jobs = append(jobs, writeJob{project: projectPath, path: m.getStatePath(projectPath), data: data})
	}
	onWriteError := m.onWriteError
	m.mu.Unlock()

	// Write all files without holding mu, via the pluggable persister.
	// Each job is isolated: if one persister call returns an error we return
	// that error but do NOT abort remaining jobs. A failed project is marked
	// pending again without waking the writer (a persistent error must not
	// spin), so the next mutation, Flush, or Close retries it.
	var firstErr error
	for _, job := range jobs {
		perr := m.persister(job.path, job.data)
		if perr == nil {
			continue
		}
		if firstErr == nil {
			firstErr = perr
		}
		debug.Warn("scheduler-state", "failed to persist scheduled tasks for %s: %v", job.project, perr)
		m.mu.Lock()
		if _, ok := m.cache[job.project]; ok {
			m.pendingWrites[job.project] = struct{}{}
		}
		m.mu.Unlock()
		if onWriteError != nil {
			onWriteError(job.project, perr)
		}
	}
	return firstErr
}
