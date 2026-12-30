// Package daemon provides the background daemon for persistent state management.
package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/standardbeagle/agnt/internal/protocol"

	"github.com/standardbeagle/agnt/internal/debug"
	"github.com/standardbeagle/agnt/internal/seams"
	"golang.org/x/sync/semaphore"
)

// taskStatus represents the numeric state of a scheduled task for atomic operations.
type taskStatus uint32

const (
	taskStatusPending    taskStatus = 0
	taskStatusDelivering taskStatus = 1
	taskStatusDelivered  taskStatus = 2
	taskStatusFailed     taskStatus = 3
	taskStatusCancelled  taskStatus = 4

	taskStatusUnconfirmed taskStatus = 5
)

// TaskStatus represents the string form of a task status for JSON serialization.
type TaskStatus string

const (
	// TaskStatusPending indicates the task is waiting to be delivered.
	TaskStatusPending TaskStatus = "pending"
	// TaskStatusDelivering indicates the task is currently being delivered.
	TaskStatusDelivering TaskStatus = "delivering"
	// TaskStatusDelivered indicates the task was successfully delivered.
	TaskStatusDelivered TaskStatus = "delivered"
	// TaskStatusFailed indicates the task failed after max retries.
	TaskStatusFailed TaskStatus = "failed"
	// TaskStatusCancelled indicates the task was cancelled.
	TaskStatusCancelled TaskStatus = "cancelled"
	// TaskStatusUnconfirmed indicates a delivery that was cut off after it
	// began: the message may have been typed. It is kept for its sender to
	// see, and never sent again.
	TaskStatusUnconfirmed TaskStatus = "unconfirmed"
)

// taskStatusToString maps numeric status to string form.
func taskStatusToString(s taskStatus) TaskStatus {
	switch s {
	case taskStatusPending:
		return TaskStatusPending
	case taskStatusDelivering:
		return TaskStatusDelivering
	case taskStatusDelivered:
		return TaskStatusDelivered
	case taskStatusFailed:
		return TaskStatusFailed
	case taskStatusCancelled:
		return TaskStatusCancelled
	case taskStatusUnconfirmed:
		return TaskStatusUnconfirmed
	default:
		return TaskStatusPending
	}
}

// taskStatusFromString maps string status to numeric form.
func taskStatusFromString(s TaskStatus) taskStatus {
	switch s {
	case TaskStatusPending:
		return taskStatusPending
	case TaskStatusDelivering:
		return taskStatusDelivering
	case TaskStatusDelivered:
		return taskStatusDelivered
	case TaskStatusFailed:
		return taskStatusFailed
	case TaskStatusCancelled:
		return taskStatusCancelled
	case TaskStatusUnconfirmed:
		return taskStatusUnconfirmed
	default:
		return taskStatusPending
	}
}

// ScheduledTask represents a message scheduled for future delivery.
// All mutable fields use atomic operations for lock-free concurrent access.
type ScheduledTask struct {
	ID          string    `json:"id"`           // Unique task ID (e.g., "task-abc123")
	SessionCode string    `json:"session_code"` // Target session
	Message     string    `json:"message"`      // Message to deliver
	CreatedAt   time.Time `json:"created_at"`   // When task was created
	ProjectPath string    `json:"project_path"` // For project-scoped filtering

	// Atomic mutable state (not directly serialized, use accessors)
	//
	// deliverAt is rescheduled by the retry path on every failed attempt, while
	// SESSION TASKS (ToJSON) and the persister (MarshalJSON) read it from other
	// goroutines. It was a bare time.Time — a multi-word value with one writer
	// and three readers, i.e. a torn read the race detector flags. Only the
	// scheduler's own read was serialized (by the Pending→Delivering CAS); the
	// hub and persister readers bypass that CAS entirely.
	deliverAt atomic.Pointer[time.Time]
	status    atomic.Uint32
	attempts  atomic.Int32
	lastError atomic.Pointer[string]
	// withdrawn is set when the session is retired while a delivery is under
	// way: a failed attempt then ends the task instead of retrying it.
	withdrawn atomic.Bool
	// sending is set from just before the message goes out. Until then a
	// claimed task is saved as pending: nothing of it can have been typed.
	sending atomic.Bool
	// unsaved counts the deliveries put off because the state file could not
	// be written.
	unsaved atomic.Int32
}

// GetDeliverAt returns the scheduled delivery time.
func (t *ScheduledTask) GetDeliverAt() time.Time {
	if p := t.deliverAt.Load(); p != nil {
		return *p
	}
	return time.Time{}
}

// SetDeliverAt reschedules the task.
func (t *ScheduledTask) SetDeliverAt(v time.Time) {
	t.deliverAt.Store(&v)
}

// Status returns the current task status as a string.
func (t *ScheduledTask) Status() TaskStatus {
	return taskStatusToString(taskStatus(t.status.Load()))
}

// SetStatus sets the task status.
func (t *ScheduledTask) SetStatus(s TaskStatus) {
	t.status.Store(uint32(taskStatusFromString(s)))
}

// CompareAndSwapStatus atomically transitions from old to new status.
// Returns true if the swap succeeded.
func (t *ScheduledTask) CompareAndSwapStatus(old, new taskStatus) bool {
	return t.status.CompareAndSwap(uint32(old), uint32(new))
}

// Attempts returns the current attempt count.
func (t *ScheduledTask) Attempts() int {
	return int(t.attempts.Load())
}

// IncrementAttempts atomically increments and returns the new attempt count.
func (t *ScheduledTask) IncrementAttempts() int {
	return int(t.attempts.Add(1))
}

// LastError returns the last error message.
func (t *ScheduledTask) LastError() string {
	if p := t.lastError.Load(); p != nil {
		return *p
	}
	return ""
}

// SetLastError sets the last error message.
func (t *ScheduledTask) SetLastError(err string) {
	t.lastError.Store(&err)
}

// scheduledTaskJSON is the JSON wire format for ScheduledTask.
type scheduledTaskJSON struct {
	ID          string     `json:"id"`
	SessionCode string     `json:"session_code"`
	Message     string     `json:"message"`
	DeliverAt   time.Time  `json:"deliver_at"`
	CreatedAt   time.Time  `json:"created_at"`
	ProjectPath string     `json:"project_path"`
	Status      TaskStatus `json:"status"`
	Attempts    int        `json:"attempts"`
	LastError   string     `json:"last_error,omitempty"`
}

// MarshalJSON writes the task for the state file. An unconfirmed task is
// written as "delivering": it reads back the same way, and an older agnt, which
// would take a status it does not know for pending, leaves the task alone.
func (t *ScheduledTask) MarshalJSON() ([]byte, error) {
	status := t.Status()
	lastError := t.LastError()
	switch {
	case status == TaskStatusUnconfirmed:
		status = TaskStatusDelivering
	case status == TaskStatusDelivering && t.sending.Load():
		lastError = "" // an earlier attempt's: it does not say why this one has no outcome
	case status == TaskStatusDelivering:
		status = TaskStatusPending
	}
	return json.Marshal(scheduledTaskJSON{
		ID:          t.ID,
		SessionCode: t.SessionCode,
		Message:     t.Message,
		DeliverAt:   t.GetDeliverAt(),
		CreatedAt:   t.CreatedAt,
		ProjectPath: t.ProjectPath,
		Status:      status,
		Attempts:    t.Attempts(),
		LastError:   lastError,
	})
}

// UnmarshalJSON reads the task from the state file. The daemon that wrote
// "delivering" ended before it knew the outcome, so nobody does.
func (t *ScheduledTask) UnmarshalJSON(data []byte) error {
	var raw scheduledTaskJSON
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	t.ID = raw.ID
	t.SessionCode = raw.SessionCode
	t.Message = raw.Message
	t.SetDeliverAt(raw.DeliverAt)
	t.CreatedAt = raw.CreatedAt
	t.ProjectPath = raw.ProjectPath
	t.attempts.Store(int32(raw.Attempts))
	if raw.LastError != "" {
		t.SetLastError(raw.LastError)
	}
	t.SetStatus(raw.Status)
	if raw.Status == TaskStatusDelivering {
		t.SetStatus(TaskStatusUnconfirmed)
		if raw.LastError == "" {
			t.SetLastError("the daemon ended while the message was being delivered")
		}
	}
	return nil
}

// ToJSON returns the task as a JSON-serializable map.
func (t *ScheduledTask) ToJSON() map[string]interface{} {
	return map[string]interface{}{
		"id":           t.ID,
		"session_code": t.SessionCode,
		"message":      t.Message,
		"deliver_at":   t.GetDeliverAt().Format(time.RFC3339),
		"created_at":   t.CreatedAt.Format(time.RFC3339),
		"project_path": t.ProjectPath,
		"status":       string(t.Status()),
		"attempts":     t.Attempts(),
		"last_error":   t.LastError(),
	}
}

// NewScheduledTask creates a ScheduledTask with the given initial status.
func NewScheduledTask(id, sessionCode, message, projectPath string, deliverAt, createdAt time.Time, status TaskStatus) *ScheduledTask {
	t := &ScheduledTask{
		ID:          id,
		SessionCode: sessionCode,
		Message:     message,
		CreatedAt:   createdAt,
		ProjectPath: projectPath,
	}
	t.SetDeliverAt(deliverAt)
	t.SetStatus(status)
	return t
}

// SchedulerConfig configures the scheduler.
type SchedulerConfig struct {
	// TickInterval is how often the scheduler checks for due tasks.
	TickInterval time.Duration
	// MaxRetries is the maximum number of delivery attempts.
	MaxRetries int
	// RetryDelay is the base delay between retries (exponential backoff).
	RetryDelay time.Duration
	// DeliveryTimeout is the timeout for each delivery attempt.
	DeliveryTimeout time.Duration
	// MaxConcurrentDeliveries limits simultaneous delivery goroutines.
	// Default: 10
	MaxConcurrentDeliveries int64
}

// DefaultSchedulerConfig returns sensible defaults.
func DefaultSchedulerConfig() SchedulerConfig {
	return SchedulerConfig{
		TickInterval:            1 * time.Second,
		MaxRetries:              3,
		RetryDelay:              5 * time.Second,
		DeliveryTimeout:         5 * time.Second,
		MaxConcurrentDeliveries: 10,
	}
}

// Scheduler manages scheduled message delivery.
type Scheduler struct {
	config   SchedulerConfig
	registry *SessionRegistry
	stateMgr *SchedulerStateManager

	// Task storage (sync.Map for lock-free access)
	tasks sync.Map // map[string]*ScheduledTask

	// Concurrency control for delivery goroutines
	deliverySem *semaphore.Weighted

	// Lifecycle management
	ctx     context.Context
	cancel  context.CancelFunc
	wg      sync.WaitGroup
	mu      sync.Mutex
	started bool

	// Statistics (atomics)
	totalScheduled atomic.Int64
	totalDelivered atomic.Int64
	totalFailed    atomic.Int64
	totalCancelled atomic.Int64

	// Task ID counter
	nextTaskID atomic.Int64

	// onTaskFailed reports a task that was not delivered, or may not have been.
	onTaskFailed atomic.Pointer[func(task *ScheduledTask, errMsg string)]
}

// NewScheduler creates a new scheduler.
func NewScheduler(config SchedulerConfig, registry *SessionRegistry, stateMgr *SchedulerStateManager) *Scheduler {
	// Default per-field, not whole-config: replacing the entire config when
	// only the tick is unset silently discards the caller's MaxRetries,
	// RetryDelay, DeliveryTimeout, and MaxConcurrentDeliveries.
	defaults := DefaultSchedulerConfig()
	if config.TickInterval == 0 {
		config.TickInterval = defaults.TickInterval
	}
	if config.MaxRetries == 0 {
		config.MaxRetries = defaults.MaxRetries
	}
	if config.RetryDelay == 0 {
		config.RetryDelay = defaults.RetryDelay
	}
	if config.DeliveryTimeout == 0 {
		config.DeliveryTimeout = defaults.DeliveryTimeout
	}
	if config.MaxConcurrentDeliveries <= 0 {
		config.MaxConcurrentDeliveries = 10
	}
	return &Scheduler{
		config:      config,
		registry:    registry,
		stateMgr:    stateMgr,
		deliverySem: semaphore.NewWeighted(config.MaxConcurrentDeliveries),
	}
}

// Start begins the scheduler's tick loop.
func (s *Scheduler) Start(ctx context.Context) error {
	// Load persisted tasks before acquiring the lock to avoid holding
	// s.mu during potentially slow disk reads.
	var loaded []*ScheduledTask
	if s.stateMgr != nil {
		loaded = s.stateMgr.LoadAllTasks()
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.started {
		return fmt.Errorf("scheduler already started")
	}

	s.ctx, s.cancel = context.WithCancel(ctx)
	s.started = true

	var maxTaskNum int64
	for _, task := range loaded {
		if task.unfinished() {
			s.tasks.Store(task.ID, task)
		}
		// Seed the ID counter past the highest restored suffix so a fresh
		// task-1 after restart cannot collide with (and overwrite) a
		// recovered task-N. Applies to every loaded task, not just pending
		// ones, so a delivered/failed task's ID is never reused either.
		if n, ok := parseTaskIDNum(task.ID); ok && n > maxTaskNum {
			maxTaskNum = n
		}
	}
	if maxTaskNum > s.nextTaskID.Load() {
		s.nextTaskID.Store(maxTaskNum)
	}

	s.wg.Add(1)
	go s.run()

	return nil
}

// Stop stops the scheduler. The provided context bounds how long Stop will wait
// for in-flight delivery goroutines to finish. If ctx expires, Stop returns
// immediately (goroutines are still cancelled via s.cancel but may not have
// exited yet).
func (s *Scheduler) Stop(ctx context.Context) {
	s.mu.Lock()
	if !s.started {
		s.mu.Unlock()
		return
	}
	s.cancel()
	s.mu.Unlock()

	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-ctx.Done():
	}

	s.mu.Lock()
	s.started = false
	s.mu.Unlock()
}

// run is the main scheduler loop.
func (s *Scheduler) run() {
	defer s.wg.Done()

	ticker := time.NewTicker(s.config.TickInterval)
	defer ticker.Stop()

	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			s.checkDueTasks()
		}
	}
}

// checkDueTasks checks for and delivers due tasks.
// Uses atomic CAS to claim tasks before spawning delivery goroutines,
// preventing duplicate delivery.
func (s *Scheduler) checkDueTasks() {
	now := time.Now()
	s.tasks.Range(func(key, value interface{}) bool {
		task := value.(*ScheduledTask)

		// Check the due time BEFORE claiming: claiming a non-due task and
		// reverting opens a window where a concurrent Cancel sees
		// "delivering" and spuriously fails even though nothing is being
		// delivered.
		if !task.GetDeliverAt().Before(now) {
			return true
		}

		// Atomically claim: only Pending -> Delivering succeeds.
		// If another tick or Cancel already transitioned the status, CAS fails
		// and we skip this task. This eliminates the TOCTOU race.
		if !task.CompareAndSwapStatus(taskStatusPending, taskStatusDelivering) {
			return true
		}

		// Acquire semaphore slot, respecting context cancellation.
		// If the context is cancelled or we can't acquire, revert and stop.
		if err := s.deliverySem.Acquire(s.ctx, 1); err != nil {
			s.requeue(task)
			return false // context cancelled, stop iteration
		}

		// Track the delivery goroutine so Stop actually waits for in-flight
		// deliveries as documented — untracked goroutines kept mutating storage
		// after shutdown. The Add is safe against wg.Wait: the counter is held
		// non-zero by run() for the whole lifetime of checkDueTasks.
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			defer s.deliverySem.Release(1)
			s.deliverTask(task)
		}()
		return true
	})
}

// deliverTask attempts to deliver a scheduled task.
// The task must already be in Delivering status (claimed by checkDueTasks).
func (s *Scheduler) deliverTask(task *ScheduledTask) {
	// Get the session
	session, ok := s.registry.Get(task.SessionCode)
	if !ok {
		s.handleDeliveryFailure(task, fmt.Sprintf("session %q not found", task.SessionCode))
		return
	}
	// Checked after the lookup: a session registered under the code after the
	// task's own was retired must not get its message.
	if task.withdrawn.Load() {
		s.requeue(task) // cancels it
		return
	}

	if session.GetStatus() != SessionStatusActive {
		s.handleDeliveryFailure(task, "session not active")
		return
	}

	// The code alone does not identify the session the task was scheduled for:
	// a task restored from disk, or one that outlived its session, can meet a
	// different session under the same code. The message is typed into an
	// agent's PTY, so it only goes to a session in the task's own project.
	if task.ProjectPath != "" && normalizePath(session.ProjectPath) != normalizePath(task.ProjectPath) {
		s.handleDeliveryFailure(task, fmt.Sprintf("session %q now belongs to a different project", task.SessionCode))
		return
	}

	// Prepare the message payload
	payload := map[string]interface{}{
		"text":    task.Message,
		"enter":   true,
		"instant": true,
	}

	data, err := json.Marshal(payload)
	if err != nil {
		s.handleDeliveryFailure(task, fmt.Sprintf("failed to marshal payload: %v", err))
		return
	}

	// Connected first, so that everything up to here is known not to have
	// reached the overlay, and is retried.
	conn, err := (&net.Dialer{Timeout: s.config.DeliveryTimeout}).DialContext(s.ctx, "unix", session.OverlayPath)
	if err != nil {
		s.handleDeliveryFailure(task, fmt.Sprintf("delivery failed: %v", err))
		return
	}
	defer conn.Close()

	if seams.Enabled {
		seams.At("scheduler.deliver.claimed")
	}
	// The state file says so before the message goes out: a daemon that finds
	// it still pending there would type it again.
	task.sending.Store(true)
	if s.stateMgr != nil {
		if err := s.stateMgr.SaveTaskNow(task); err != nil {
			s.putOff(task, fmt.Sprintf("not sent yet, because a restart could then send it twice: %v", err))
			return
		}
	}
	if seams.Enabled {
		seams.At("scheduler.deliver.recorded")
	}
	if s.ctx.Err() != nil {
		s.requeue(task)
		return
	}

	// Send to overlay /type endpoint
	ctx, cancel := context.WithTimeout(s.ctx, s.config.DeliveryTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", "http://localhost/type", bytes.NewReader(data))
	if err != nil {
		s.handleDeliveryFailure(task, fmt.Sprintf("failed to create request: %v", err))
		return
	}
	req.Header.Set("Content-Type", "application/json")

	client := overlayClientOn(conn)
	resp, err := client.Do(req)
	if err != nil {
		s.unconfirmed(task, fmt.Sprintf("delivery cut off: %v", err))
		return
	}
	defer resp.Body.Close()
	// The outcome is known: the state file says so at once, or a daemon killed
	// in the next moment would leave it unconfirmed. A failed write is reported
	// and tried again by the state manager.
	if s.stateMgr != nil {
		defer func() { _ = s.stateMgr.writePending(task.ProjectPath) }()
	}

	// The overlay refuses a message before it types any of it.
	if resp.StatusCode != http.StatusOK {
		s.handleDeliveryFailure(task, fmt.Sprintf("overlay returned status %d", resp.StatusCode))
		return
	}

	// Success: Delivering -> Delivered
	task.status.Store(uint32(taskStatusDelivered))
	s.totalDelivered.Add(1)
	s.removeTaskFromStorage(task)
}

// maxRetryBackoff caps the exponential retry delay. Without a cap the shift
// overflows time.Duration (int64) once the exponent nears 63, wrapping to a
// negative delay that puts DeliverAt in the past — checkDueTasks then re-claims
// the task instantly, turning backoff into a hot loop.
const maxRetryBackoff = 5 * time.Minute

// retryBackoff returns base * 2^(attempts-1), clamped to [base, maxRetryBackoff].
// attempts is the post-increment attempt count and is normally >= 1, but it is
// restored unvalidated from the persisted task file, where a corrupt or
// hand-edited value could be <= 0 and panic the shift with a negative count.
func retryBackoff(base time.Duration, attempts int) time.Duration {
	if attempts < 1 {
		attempts = 1
	}
	backoff := base
	for i := 1; i < attempts; i++ {
		backoff *= 2
		if backoff >= maxRetryBackoff {
			return maxRetryBackoff
		}
	}
	return backoff
}

// handleDeliveryFailure processes a failed delivery attempt.
// If max retries reached, marks as failed; otherwise reverts to pending for retry.
//
// Only for an attempt that typed nothing (see unconfirmed). Two failures are
// not the task's: the scheduler stopping cuts the attempt off, which does not
// count as one, and a session retired meanwhile takes its task with it.
func (s *Scheduler) handleDeliveryFailure(task *ScheduledTask, errMsg string) {
	if s.ctx != nil && s.ctx.Err() != nil {
		s.requeue(task)
		return
	}
	attempts := task.IncrementAttempts()
	task.SetLastError(errMsg)

	if attempts >= s.config.MaxRetries {
		// Delivering -> Failed (terminal)
		task.status.Store(uint32(taskStatusFailed))
		s.totalFailed.Add(1)
		s.removeTaskFromStorage(task)
		// The task is gone from storage; re-persisting it would resurrect it.
		if fn := s.onTaskFailed.Load(); fn != nil {
			(*fn)(task, errMsg)
		}
		return
	}
	// Delivering -> Pending (retry on next tick). Apply exponential
	// backoff by pushing DeliverAt into the future — checkDueTasks only
	// re-claims a task once DeliverAt is in the past, so RetryDelay is now
	// actually honored (previously the task became immediately due again
	// and RetryDelay was dead config). Delay grows RetryDelay*2^(attempts-1).
	if s.config.RetryDelay > 0 {
		task.SetDeliverAt(time.Now().Add(retryBackoff(s.config.RetryDelay, attempts)))
	}
	s.requeue(task)
}

// putOff delays a claimed task whose delivery could not be recorded. That is no
// fault of the message or its session, so it does not count as an attempt: the
// message goes out once the state file can be written.
func (s *Scheduler) putOff(task *ScheduledTask, errMsg string) {
	task.SetLastError(errMsg)
	task.SetDeliverAt(time.Now().Add(retryBackoff(s.config.RetryDelay, int(task.unsaved.Add(1)))))
	s.requeue(task)
}

// requeue makes a claimed task that was not delivered pending and saves it, or
// cancels it when its session was retired meanwhile. Withdrawing marks first
// and cancels second, and the check here runs after the status is back, so one
// of the two gets it.
func (s *Scheduler) requeue(task *ScheduledTask) {
	task.sending.Store(false)
	task.status.Store(uint32(taskStatusPending))
	if task.withdrawn.Load() && s.cancelPending(task) {
		return
	}
	s.keepTask(task)
}

// unconfirmed ends a delivery that was cut off after it began. The message may
// have been typed, so it is not sent again: it is kept, and reported to its
// sender, who can.
func (s *Scheduler) unconfirmed(task *ScheduledTask, errMsg string) {
	task.SetLastError(errMsg)
	task.status.Store(uint32(taskStatusUnconfirmed))
	s.keepTask(task)
	if fn := s.onTaskFailed.Load(); fn != nil {
		(*fn)(task, errMsg)
	}
}

// keepTask saves a task that is not finished.
func (s *Scheduler) keepTask(task *ScheduledTask) {
	s.persistTask(task)
	if !task.unfinished() && task.Status() != TaskStatusDelivering {
		// Cancelled or delivered meanwhile: the save above put it back.
		s.removeTaskFromStorage(task)
	}
}

// unfinished reports whether the task waits for its delivery or its sender.
func (t *ScheduledTask) unfinished() bool {
	status := t.Status()
	return status == TaskStatusPending || status == TaskStatusUnconfirmed
}

// cancelPending cancels task if it is pending, and reports whether it did.
func (s *Scheduler) cancelPending(task *ScheduledTask) bool {
	if !task.CompareAndSwapStatus(taskStatusPending, taskStatusCancelled) {
		return false
	}
	s.totalCancelled.Add(1)
	s.removeTaskFromStorage(task)
	return true
}

// SetTaskFailedHandler registers a callback invoked when a scheduled task is
// dropped after its final delivery attempt, or kept as unconfirmed, so that is
// visible rather than only counted. The task's status says which.
func (s *Scheduler) SetTaskFailedHandler(fn func(task *ScheduledTask, errMsg string)) {
	s.onTaskFailed.Store(&fn)
}

// overlayClientOn returns a client for the one request sent over conn, which the
// caller closes.
func overlayClientOn(conn net.Conn) *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			DisableKeepAlives: true,
			DialContext: func(context.Context, string, string) (net.Conn, error) {
				return conn, nil
			},
		},
	}
}

// persistTask saves the task state to persistent storage.
func (s *Scheduler) persistTask(task *ScheduledTask) {
	if s.stateMgr != nil {
		if err := s.stateMgr.SaveTask(task); err != nil {
			debug.Warn("scheduler", "failed to persist task %q (will not survive restart): %v", task.ID, err)
		}
	}
}

// removeTaskFromStorage removes a completed/failed/cancelled task from storage.
func (s *Scheduler) removeTaskFromStorage(task *ScheduledTask) {
	s.tasks.Delete(task.ID)
	if s.stateMgr != nil {
		if err := s.stateMgr.RemoveTask(task.ID, task.ProjectPath); err != nil {
			debug.Warn("scheduler", "failed to remove task %q from storage: %v", task.ID, err)
		}
	}
}

// parseTaskIDNum extracts the numeric suffix N from a "task-N" ID. Returns
// false for any ID not matching that shape.
func parseTaskIDNum(id string) (int64, bool) {
	const prefix = "task-"
	if !strings.HasPrefix(id, prefix) {
		return 0, false
	}
	n, err := strconv.ParseInt(id[len(prefix):], 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
}

const (
	maxScheduledMessageBytes  = 16 * 1024
	maxScheduleDelay          = 30 * 24 * time.Hour
	maxPendingTasksPerSession = 100
)

// Schedule adds a new task to the scheduler.
func (s *Scheduler) Schedule(sessionCode string, duration time.Duration, message string, projectPath string) (*ScheduledTask, error) {
	if sessionCode == "" {
		return nil, fmt.Errorf("session code is required")
	}
	if message == "" {
		return nil, fmt.Errorf("message is required")
	}
	if duration <= 0 {
		return nil, fmt.Errorf("duration must be positive")
	}

	if len(message) > maxScheduledMessageBytes {
		return nil, fmt.Errorf("message too large (%d bytes, max %d)", len(message), maxScheduledMessageBytes)
	}
	if duration > maxScheduleDelay {
		return nil, fmt.Errorf("duration %s exceeds the maximum of %s", duration, maxScheduleDelay)
	}

	// Verify session exists
	session, ok := s.registry.Get(sessionCode)
	if !ok {
		return nil, fmt.Errorf("session %q not found", sessionCode)
	}

	// Tasks are persisted and reloaded on every project register, so an
	// unbounded queue grows memory and disk without limit.
	pending := 0
	s.tasks.Range(func(_, v interface{}) bool {
		if t := v.(*ScheduledTask); t.SessionCode == sessionCode && t.unfinished() {
			pending++
		}
		return true
	})
	if pending >= maxPendingTasksPerSession {
		return nil, fmt.Errorf("session %q already has %d pending or unconfirmed scheduled tasks (max %d)", sessionCode, pending, maxPendingTasksPerSession)
	}

	taskID := fmt.Sprintf("task-%d", s.nextTaskID.Add(1))
	now := time.Now()

	task := NewScheduledTask(taskID, sessionCode, message, projectPath, now.Add(duration), now, TaskStatusDelivering)

	// Stored as claimed, so that no tick delivers it before the check below.
	s.tasks.Store(task.ID, task)
	s.totalScheduled.Add(1)

	// The session may have been retired since the check above, and its
	// CancelSession with it: the task would then go to whichever session
	// registers under the code next. Retirement unregisters first and cancels
	// second, so a session still registered here has its cancel yet to come.
	// A reconnect replaces the session object and keeps its StartedAt.
	if current, ok := s.registry.Get(sessionCode); !ok || !current.StartedAt.Equal(session.StartedAt) {
		task.withdrawn.Store(true)
		s.requeue(task)
		return nil, fmt.Errorf("session %q ended while the message was being scheduled", sessionCode)
	}
	s.requeue(task)
	return task, nil
}

// Cancel cancels a scheduled task, or removes an unconfirmed one.
// Uses atomic CAS to prevent races with concurrent delivery.
func (s *Scheduler) Cancel(taskID string) error {
	val, ok := s.tasks.Load(taskID)
	if !ok {
		return fmt.Errorf("task %q not found", taskID)
	}

	task := val.(*ScheduledTask)

	// If the task is already being delivered (Delivering), both fail.
	if !task.CompareAndSwapStatus(taskStatusPending, taskStatusCancelled) &&
		!task.CompareAndSwapStatus(taskStatusUnconfirmed, taskStatusCancelled) {
		currentStatus := task.Status()
		return fmt.Errorf("task %q is not pending (status: %s)", taskID, currentStatus)
	}

	s.totalCancelled.Add(1)
	s.removeTaskFromStorage(task)

	return nil
}

// CancelSession cancels every pending task addressed to sessionCode and
// returns how many it cancelled. Called when the session is retired, after it
// left the registry. A delivery under way is left to finish, but not retried,
// and an unconfirmed task stays: its sender has yet to see it.
func (s *Scheduler) CancelSession(sessionCode string) int {
	if sessionCode == "" {
		return 0
	}
	cancelled := 0
	s.tasks.Range(func(_, value interface{}) bool {
		task := value.(*ScheduledTask)
		if task.SessionCode != sessionCode {
			return true
		}
		task.withdrawn.Store(true)
		if s.cancelPending(task) {
			cancelled++
		}
		return true
	})
	return cancelled
}

// RestoreProject loads the pending and unconfirmed tasks persisted for projectPath into the
// scheduler and returns how many it added. Task state lives in the project
// directory, and the daemon only learns which projects exist as their
// sessions register, so this runs on SESSION REGISTER; Start has no project
// list to restore from on a fresh daemon. Safe to call repeatedly: a task
// already scheduled is not added twice.
func (s *Scheduler) RestoreProject(projectPath string) int {
	if s.stateMgr == nil || projectPath == "" {
		return 0
	}
	tasks, err := s.stateMgr.LoadTasks(projectPath)
	if err != nil {
		debug.Warn("scheduler", "failed to restore scheduled tasks for %s: %v", projectPath, err)
		return 0
	}
	restored := 0
	for _, task := range tasks {
		// Keep the ID counter ahead of every persisted ID.
		if n, ok := parseTaskIDNum(task.ID); ok {
			for {
				cur := s.nextTaskID.Load()
				if n <= cur || s.nextTaskID.CompareAndSwap(cur, n) {
					break
				}
			}
		}
		if !task.unfinished() {
			continue
		}
		existing, loaded := s.tasks.LoadOrStore(task.ID, task)
		if !loaded {
			restored++
			continue
		}
		if existing.(*ScheduledTask) == task {
			continue // already scheduled in this daemon lifetime
		}
		// The ID was issued again before this project's session came back.
		// Re-key the restored task rather than drop it.
		// Out of the persisted set first: once removed, nothing else holds
		// the task, so its ID can change.
		if err := s.stateMgr.RemoveTask(task.ID, projectPath); err != nil {
			debug.Warn("scheduler", "failed to re-key restored task %q: %v", task.ID, err)
		}
		task.ID = fmt.Sprintf("task-%d", s.nextTaskID.Add(1))
		s.tasks.Store(task.ID, task)
		s.persistTask(task)
		restored++
	}
	return restored
}

// GetTask retrieves a task by ID.
func (s *Scheduler) GetTask(taskID string) (*ScheduledTask, bool) {
	val, ok := s.tasks.Load(taskID)
	if !ok {
		return nil, false
	}
	return val.(*ScheduledTask), true
}

// ListTasks returns all tasks, optionally filtered by project path.
func (s *Scheduler) ListTasks(projectPath string, global bool) []*ScheduledTask {
	var result []*ScheduledTask
	s.tasks.Range(func(key, value interface{}) bool {
		task := value.(*ScheduledTask)
		if global || projectPath == "" || task.ProjectPath == projectPath {
			result = append(result, task)
		}
		return true
	})
	return result
}

// Info returns statistics about the scheduler.
func (s *Scheduler) Info() protocol.SchedulerInfo {
	// Count pending tasks
	var pendingCount int64
	s.tasks.Range(func(key, value interface{}) bool {
		task := value.(*ScheduledTask)
		if task.Status() == TaskStatusPending {
			pendingCount++
		}
		return true
	})

	return protocol.SchedulerInfo{
		TotalScheduled: s.totalScheduled.Load(),
		TotalDelivered: s.totalDelivered.Load(),
		TotalFailed:    s.totalFailed.Load(),
		TotalCancelled: s.totalCancelled.Load(),
		PendingCount:   pendingCount,
	}
}
