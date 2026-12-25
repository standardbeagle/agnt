//go:build unix

package daemon

import (
	"context"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// deliveryUnderWay returns a started scheduler whose only task is being
// delivered and saved as such, as any other save meanwhile would do: the overlay holds the request until
// answer is closed and then fails it. A cancelled request returns at once.
func deliveryUnderWay(t *testing.T, project string) (s *Scheduler, task *ScheduledTask, answer chan struct{}) {
	t.Helper()
	sock := filepath.Join(shortTempDir(t), "o.sock")
	l, err := net.Listen("unix", sock)
	require.NoError(t, err)
	reached := make(chan struct{}, 8)
	answer = make(chan struct{})
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The server notices that the client went away only once the body is read.
		_, _ = io.Copy(io.Discard, r.Body)
		reached <- struct{}{}
		select {
		case <-answer:
		case <-r.Context().Done():
		}
		w.WriteHeader(http.StatusInternalServerError)
	})}
	go func() { _ = srv.Serve(l) }()
	t.Cleanup(func() { _ = srv.Close() })

	registry := NewSessionRegistry(time.Minute)
	require.NoError(t, registry.Register(&Session{
		Code: "s1", OverlayPath: sock, ProjectPath: project, Command: "claude",
		StartedAt: time.Now(), LastSeen: time.Now(), Status: SessionStatusActive,
	}))
	stateMgr := NewSchedulerStateManager()
	t.Cleanup(func() { _ = stateMgr.Close() })
	s = NewScheduler(SchedulerConfig{
		TickInterval: 5 * time.Millisecond, MaxRetries: 3, RetryDelay: time.Hour, DeliveryTimeout: time.Minute,
	}, registry, stateMgr)
	past := time.Now().Add(-time.Minute)
	task = NewScheduledTask("task-1", "s1", "hello", project, past, past, TaskStatusPending)
	s.tasks.Store(task.ID, task)
	require.NoError(t, s.Start(context.Background()))
	t.Cleanup(func() { s.Stop(context.Background()) })
	wait.For(t, "the delivery to reach the overlay", reached)
	s.persistTask(task)
	require.NoError(t, stateMgr.Flush())
	return s, task, answer
}

// savedTasks returns what the next daemon would read. s is finished with.
func savedTasks(t *testing.T, s *Scheduler, project string) []*ScheduledTask {
	t.Helper()
	require.NoError(t, s.stateMgr.Close())
	next := NewSchedulerStateManager()
	defer next.Close()
	tasks, err := next.LoadTasks(project)
	require.NoError(t, err)
	return tasks
}

// A message whose session was retired during a delivery that then failed went
// back to pending, and was typed into the next session under the same code.
func TestScheduler_SessionRetiredDuringDeliveryEndsTheTask(t *testing.T) {
	project := normalizePath(t.TempDir())
	s, task, answer := deliveryUnderWay(t, project)
	session, _ := s.registry.Get("s1")
	require.True(t, s.registry.UnregisterExact("s1", session))
	s.CancelSession("s1")
	close(answer)
	wait.Until(t, "the failed delivery to be handled", func() bool { return task.Status() != TaskStatusDelivering })
	// Stop waits for the delivery goroutine, so its outcome is final.
	s.Stop(context.Background())
	assert.Equal(t, TaskStatusCancelled, task.Status())
	_, kept := s.tasks.Load(task.ID)
	assert.False(t, kept, "the task must not wait for the next session under the code")
	assert.Empty(t, savedTasks(t, s, project), "the cancelled task was saved")
}

// A retry that was delivered while its save as pending was still under way was
// saved after its removal, and stayed in the project's state file for good.
func TestScheduler_RequeueDoesNotSaveADeliveredTask(t *testing.T) {
	project := normalizePath(t.TempDir())
	s, task, answer := deliveryUnderWay(t, project)
	close(answer)
	s.Stop(context.Background()) // no delivery of its own from here on

	task.status.Store(uint32(taskStatusDelivering))
	s.stateMgr.mu.Lock() // holds the save
	saved := make(chan struct{})
	go func() { defer close(saved); s.requeue(task) }()
	wait.Until(t, "the task to be pending again", func() bool { return task.Status() == TaskStatusPending })
	task.status.Store(uint32(taskStatusDelivered))
	s.stateMgr.mu.Unlock()
	wait.For(t, "the save", saved)
	assert.Empty(t, savedTasks(t, s, project), "the delivered task was saved")
}

// Stopping the daemon cut a delivery off and counted it as a failed attempt.
// On the last attempt the message was dropped as undeliverable. The overlay may
// have typed it, so the next daemon keeps it and does not send it again.
func TestScheduler_StopDuringDeliveryKeepsTheTask(t *testing.T) {
	project := normalizePath(t.TempDir())
	s, task, _ := deliveryUnderWay(t, project)
	task.attempts.Store(2) // the next failure would be the last
	s.Stop(context.Background())
	assert.Equal(t, TaskStatusUnconfirmed, task.Status())
	assert.EqualValues(t, 2, task.attempts.Load(), "a delivery cut off by the stop is not an attempt")
	saved := savedTasks(t, s, project)
	require.Len(t, saved, 1, "the next daemon must still find the task")
	assert.Equal(t, TaskStatusUnconfirmed, saved[0].Status())
}

// A delivery that was claimed, then waited for a slot while its session was
// retired, was typed into the session that had taken over the code.
func TestScheduler_WithdrawnTaskIsNotDeliveredToTheNextSession(t *testing.T) {
	project := normalizePath(t.TempDir())
	s, _, answer := deliveryUnderWay(t, project) // s1 is registered and its overlay answers
	now := time.Now()
	task := NewScheduledTask("task-2", "s1", "for the previous s1", project, now.Add(time.Hour), now, TaskStatusDelivering)
	s.tasks.Store(task.ID, task)
	s.CancelSession("s1") // of the previous s1
	close(answer)         // a delivery that wrongly happens fails at once
	s.deliverTask(task)
	assert.Equal(t, TaskStatusCancelled, task.Status())
	_, kept := s.tasks.Load(task.ID)
	assert.False(t, kept)
}
