//go:build unix

package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// typingOverlay is an overlay that counts the messages it was asked to type.
type typingOverlay struct {
	sock  string
	typed atomic.Int32
}

// received runs once a message has been read, and gives the answer.
func newTypingOverlay(t *testing.T, received http.HandlerFunc) *typingOverlay {
	t.Helper()
	o := &typingOverlay{sock: filepath.Join(shortTempDir(t), "o.sock")}
	l, err := net.Listen("unix", o.sock)
	require.NoError(t, err)
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		o.typed.Add(1)
		received(w, r)
	})}
	go func() { _ = srv.Serve(l) }()
	t.Cleanup(func() { _ = srv.Close() })
	return o
}

// schedulerOn returns a scheduler as a daemon has it once project's session s1
// has registered. It does not tick: the test calls checkDueTasks.
func schedulerOn(t *testing.T, project string, o *typingOverlay, persister schedulerPersister) *Scheduler {
	t.Helper()
	registry := NewSessionRegistry(time.Minute)
	require.NoError(t, registry.Register(&Session{
		Code: "s1", OverlayPath: o.sock, ProjectPath: project, Command: "claude",
		StartedAt: time.Now(), LastSeen: time.Now(), Status: SessionStatusActive,
	}))
	stateMgr := newSchedulerStateManager(time.Hour, persister)
	t.Cleanup(func() { _ = stateMgr.Close() })
	s := NewScheduler(SchedulerConfig{
		TickInterval: time.Hour, MaxRetries: 3, RetryDelay: time.Hour, DeliveryTimeout: time.Minute, MaxConcurrentDeliveries: 1,
	}, registry, stateMgr)
	require.NoError(t, s.Start(context.Background()))
	t.Cleanup(func() { s.Stop(context.Background()) })
	s.RestoreProject(project)
	return s
}

// dueTask schedules a message, saves it, and makes it due.
func dueTask(t *testing.T, s *Scheduler, project string) *ScheduledTask {
	t.Helper()
	task, err := s.Schedule("s1", time.Hour, "hello", project)
	require.NoError(t, err)
	makeDue(task)
	require.NoError(t, s.stateMgr.Flush())
	return task
}

func makeDue(task *ScheduledTask) { task.SetDeliverAt(time.Now().Add(-time.Second)) }

func stateFile(project string) string {
	return filepath.Join(project, SchedulerStateDir, SchedulerStateFile)
}

func onlyTask(t *testing.T, s *Scheduler, project string) *ScheduledTask {
	t.Helper()
	tasks := s.ListTasks(project, false)
	require.Len(t, tasks, 1, "the message must be kept")
	return tasks[0]
}

// A daemon that was killed while the overlay typed a message left it pending in
// its state file, and the next daemon typed it again.
func TestScheduler_KilledDuringADeliveryDoesNotTypeTwice(t *testing.T) {
	project := normalizePath(t.TempDir())
	var atKill []byte
	reached, killed := make(chan struct{}), make(chan struct{})
	overlay := newTypingOverlay(t, func(w http.ResponseWriter, r *http.Request) {
		atKill, _ = os.ReadFile(stateFile(project))
		close(reached)
		<-killed
	})
	first := schedulerOn(t, project, overlay, nil)
	dueTask(t, first, project).SetLastError("overlay returned status 500") // by an earlier attempt
	first.checkDueTasks()
	wait.For(t, "the message to reach the overlay", reached)

	// The kill: whatever the first daemon still does, the next one reads the
	// file as it was at that moment.
	close(killed)
	first.Stop(context.Background())
	require.NoError(t, first.stateMgr.Close())
	require.NoError(t, writeFileAtomic(stateFile(project), atKill))

	next := schedulerOn(t, project, newTypingOverlay(t, func(http.ResponseWriter, *http.Request) {
		overlay.typed.Add(1)
	}), nil)
	next.checkDueTasks()
	next.Stop(context.Background())
	assert.EqualValues(t, 1, overlay.typed.Load(), "the message was typed again")
	task := onlyTask(t, next, project)
	assert.Equal(t, TaskStatusUnconfirmed, task.Status())
	assert.Contains(t, task.LastError(), "the daemon ended")

	// And the daemon after that one.
	require.NoError(t, next.stateMgr.Close())
	last := schedulerOn(t, project, overlay, nil)
	assert.Equal(t, TaskStatusUnconfirmed, onlyTask(t, last, project).Status())
}

// A message whose answer was lost was sent again after the retry delay.
func TestScheduler_LostAnswerIsNotRetried(t *testing.T) {
	project := normalizePath(t.TempDir())
	overlay := newTypingOverlay(t, func(http.ResponseWriter, *http.Request) {
		panic(http.ErrAbortHandler) // closes the connection without an answer
	})
	s := schedulerOn(t, project, overlay, nil)
	reported := make(chan TaskStatus, 4)
	s.SetTaskFailedHandler(func(task *ScheduledTask, _ string) { reported <- task.Status() })
	task := dueTask(t, s, project)
	s.checkDueTasks()
	assert.Equal(t, TaskStatusUnconfirmed, wait.For(t, "the report to the sender", reported))

	makeDue(task)
	s.checkDueTasks()
	s.CancelSession("s1") // retiring the session does not drop it either
	s.Stop(context.Background())
	assert.EqualValues(t, 1, overlay.typed.Load(), "the message was typed again")
	assert.Same(t, task, onlyTask(t, s, project))

	require.NoError(t, s.Cancel(task.ID), "its sender can remove it")
	assert.Empty(t, s.ListTasks(project, false))
	assert.NoFileExists(t, stateFile(project))
}

// A daemon that was killed after it claimed a due message, before any of it
// went out, delivers it after the restart.
func TestScheduler_KilledBeforeTheMessageWentOutDeliversIt(t *testing.T) {
	project := normalizePath(t.TempDir())
	overlay := newTypingOverlay(t, func(http.ResponseWriter, *http.Request) {})
	first := schedulerOn(t, project, overlay, nil)
	require.NoError(t, first.deliverySem.Acquire(context.Background(), 1)) // no delivery can begin
	task := dueTask(t, first, project)
	claimed := make(chan struct{})
	go func() { defer close(claimed); first.checkDueTasks() }()
	wait.Until(t, "the claim", func() bool { return task.Status() == TaskStatusDelivering })
	first.persistTask(task) // as any other save of the project does
	require.NoError(t, first.stateMgr.Flush())
	atKill, err := os.ReadFile(stateFile(project))
	require.NoError(t, err)
	first.Stop(context.Background())
	wait.For(t, "the tick to give up", claimed)
	require.NoError(t, first.stateMgr.Close())
	require.NoError(t, writeFileAtomic(stateFile(project), atKill))

	next := schedulerOn(t, project, overlay, nil)
	next.checkDueTasks()
	wait.Until(t, "the delivery", func() bool { return len(next.ListTasks(project, false)) == 0 })
	assert.EqualValues(t, 1, overlay.typed.Load())
}

// The message goes out only once the state file says so. When it cannot, and
// an older copy there is still pending, the message waits.
func TestScheduler_SendsOnlyWhatItCouldRecord(t *testing.T) {
	for _, tc := range []struct {
		name  string
		saved bool
	}{{"an older copy is on disk", true}, {"nothing is on disk", false}} {
		t.Run(tc.name, func(t *testing.T) {
			project := normalizePath(t.TempDir())
			overlay := newTypingOverlay(t, func(http.ResponseWriter, *http.Request) {})
			var full atomic.Bool
			s := schedulerOn(t, project, overlay, func(path string, data []byte) error {
				if full.Load() {
					return errors.New("no space left on device")
				}
				return writeFileAtomic(path, data)
			})
			full.Store(!tc.saved)
			task, err := s.Schedule("s1", time.Hour, "hello", project)
			require.NoError(t, err)
			_ = s.stateMgr.Flush()
			full.Store(true)
			attempt := func() {
				makeDue(task)
				s.checkDueTasks()
				wait.Until(t, "the attempt to end", func() bool { return task.Status() != TaskStatusDelivering })
			}
			attempt()
			if tc.saved {
				for range s.config.MaxRetries {
					attempt()
				}
				assert.Zero(t, overlay.typed.Load())
				require.Equal(t, TaskStatusPending, task.Status(), "a full disk must not use up the message's attempts")
				assert.Contains(t, task.LastError(), "no space left on device")
				full.Store(false)
				attempt()
			}
			assert.Equal(t, TaskStatusDelivered, task.Status())
			assert.EqualValues(t, 1, overlay.typed.Load())
		})
	}
}

// Once the overlay has answered, a daemon killed in the next moment must not
// leave the message unconfirmed, also when the project has another message.
func TestScheduler_KilledAfterTheAnswerKeepsTheOutcome(t *testing.T) {
	for _, tc := range []struct {
		name   string
		answer int
		status TaskStatus // on disk; "" is none
	}{{"delivered", http.StatusOK, ""}, {"refused", http.StatusBadRequest, TaskStatusPending}} {
		t.Run(tc.name, func(t *testing.T) {
			project := normalizePath(t.TempDir())
			overlay := newTypingOverlay(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(tc.answer) })
			s := schedulerOn(t, project, overlay, nil) // its batch writer waits an hour
			_, err := s.Schedule("s1", time.Hour, "later", project)
			require.NoError(t, err)
			task := dueTask(t, s, project)
			s.checkDueTasks()
			require.NoError(t, s.deliverySem.Acquire(t.Context(), 1)) // the delivery is over
			defer s.deliverySem.Release(1)

			data, err := os.ReadFile(stateFile(project))
			require.NoError(t, err)
			var onDisk PersistedTaskState
			require.NoError(t, json.Unmarshal(data, &onDisk))
			var got TaskStatus
			for _, saved := range onDisk.Tasks {
				if saved.ID == task.ID {
					got = saved.Status()
				}
			}
			assert.Equal(t, tc.status, got)
		})
	}
}

// The sender reads about it in the project's startup log, in every session
// until the message is removed, and once per log.
func TestSessionRegister_ReportsUnconfirmedMessages(t *testing.T) {
	project := normalizePath(t.TempDir())
	past := time.Now().Add(-time.Minute)
	earlier := NewSchedulerStateManager()
	require.NoError(t, earlier.SaveTask(
		NewScheduledTask("task-7", "s1", "hello", project, past, past, TaskStatusUnconfirmed)))
	require.NoError(t, earlier.Close())

	d := NewForTest(t, DaemonConfig{SocketPath: shortSockPath(t), MaxClients: 4, WriteTimeout: 2 * time.Second})
	reports := func() (n int) {
		for _, e := range d.startupErrorStore.Query(StartupLogFilter{ProjectPath: project, Level: "error"}) {
			if e.EventType == "scheduled_task_unconfirmed" {
				assert.Contains(t, e.Message, "task-7")
				n++
			}
		}
		return n
	}
	client := daemonclient.NewClient(daemonclient.WithSocketPath(d.config.SocketPath))
	require.NoError(t, client.Connect())
	t.Cleanup(func() { _ = client.Close() })
	for range 2 {
		_, err := client.SessionRegister("s1", "/nonexistent/overlay.sock", project, "test", nil)
		require.NoError(t, err)
	}
	assert.Equal(t, 1, reports(), "a reconnect repeats nothing")

	d.startupErrorStore.ClearByPrefix(makeProcessID(project, "")) // as the project's last session leaving does
	_, err := client.SessionRegister("s1", "/nonexistent/overlay.sock", project, "test", nil)
	require.NoError(t, err)
	assert.Equal(t, 1, reports(), "a new session is told")
}
