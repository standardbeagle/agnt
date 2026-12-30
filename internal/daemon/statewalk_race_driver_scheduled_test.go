//go:build statewalk && linux

package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/statewalk/racedriver"
)

// scheduledMessageBinding binds scheduled-message-race. The daemon is a process of its own (this test binary
// running TestStatewalkScheduledDaemon), so that `killed` is the operating system's kill and the next daemon
// knows only what the state file says. The overlay is here: it holds each request until a step answers it.
type scheduledMessageBinding struct {
	project string
	sock    string
	daemon  *racedriver.Process // nil once killed
	arrived chan *overlayRequest
	request *overlayRequest // the last one a send brought
	waiting bool            // the daemon waits for the answer to request
	unread  bool            // the overlay has request's message and has not typed it
	typed   int
}

// overlayRequest is a message the overlay has received. answer takes its status, or 0 for none.
type overlayRequest struct{ answer chan int }

func (sb *scheduledMessageBinding) reset(w *raceWorld, fixture string) proto.Reply {
	if fixture != "scheduled-message" {
		return proto.Unsupported("fixture " + fixture)
	}
	*sb = scheduledMessageBinding{
		project: normalizePath(w.root),
		sock:    filepath.Join(w.socketDir(), "o.sock"),
		arrived: make(chan *overlayRequest, 4),
	}
	l, err := net.Listen("unix", sb.sock)
	if err != nil {
		return racedriver.Fault("overlay: %v", err)
	}
	arrived := sb.arrived
	overlay := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		req := &overlayRequest{answer: make(chan int, 1)}
		arrived <- req
		select {
		case status := <-req.answer:
			if status == 0 {
				panic(http.ErrAbortHandler) // closes the connection without an answer
			}
			w.WriteHeader(status)
		case <-r.Context().Done():
		}
	})}
	go func() { _ = overlay.Serve(l) }()
	w.closers = append(w.closers, func() { _ = overlay.Close() }, func() { sb.kill() })
	return sb.start(scheduledNewEnv + "=1")
}

// start runs a daemon on the project, as its session finds it: with what the state file holds.
func (sb *scheduledMessageBinding) start(env ...string) proto.Reply {
	d, err := racedriver.StartProcess("TestStatewalkScheduledDaemon", sb.project,
		append(env, scheduledProjectEnv+"="+sb.project, scheduledOverlayEnv+"="+sb.sock)...)
	if err != nil {
		return racedriver.Fault("start the daemon: %v", err)
	}
	sb.daemon = d
	if _, err := d.Ask("status"); err != nil { // it has restored the project
		return racedriver.Fault("start the daemon: %v", err)
	}
	return proto.OK()
}

func (sb *scheduledMessageBinding) kill() {
	if sb.daemon != nil {
		sb.daemon.Kill()
		sb.daemon = nil
	}
}

func (sb *scheduledMessageBinding) perform(_ *raceWorld, r proto.Request) proto.Reply {
	var err error
	switch r.Action {
	case "claim", "record":
		_, err = sb.daemon.Ask(r.Action)
	case "send":
		if _, err = sb.daemon.Ask("send"); err != nil {
			break
		}
		select {
		case sb.request = <-sb.arrived:
			sb.waiting, sb.unread = true, true
		case <-time.After(settleWindow):
			err = errors.New("the overlay received nothing")
		}
	case "refused":
		sb.unread = false
		err = sb.answer(http.StatusBadRequest)
	case "answered":
		err = sb.answer(http.StatusOK)
	case "cutOff":
		err = sb.answer(0)
	case "type":
		sb.typed++
		sb.unread = false
	case "killed":
		sb.kill()
		sb.waiting = false
	case "restorePending", "restoreUnconfirmed":
		if rep := sb.start(); rep.Result != "ok" {
			return rep
		}
	default:
		return racedriver.Fault("no binding for %s", r.Action)
	}
	if err != nil {
		return racedriver.Fault("%s: %v", r.Action, err)
	}
	return proto.Done(nil)
}

// answer ends the request the daemon waits for, and returns once its delivery is over.
func (sb *scheduledMessageBinding) answer(status int) error {
	sb.waiting = false
	sb.request.answer <- status
	_, err := sb.daemon.Ask("finish")
	return err
}

func (sb *scheduledMessageBinding) observe(_ *raceWorld, machine, _ string) proto.Reply {
	if len(sb.arrived) > 0 {
		return racedriver.Fault("the overlay received a message that no step sent")
	}
	switch machine {
	case "Message":
		if sb.daemon == nil {
			return racedriver.State("Gone")
		}
		status, err := sb.daemon.Ask("status")
		if err != nil {
			return racedriver.Fault("%v", err)
		}
		switch TaskStatus(status) {
		case TaskStatusPending:
			return racedriver.State("Pending")
		case TaskStatusDelivering:
			if sb.waiting {
				return racedriver.State("Sent")
			}
			return racedriver.State("Claimed")
		case TaskStatusUnconfirmed:
			return racedriver.State("Unconfirmed")
		case TaskStatusDelivered:
			return racedriver.State("Delivered")
		}
		return racedriver.Fault("the message is %q", status)
	case "File":
		data, err := os.ReadFile(stateFile(sb.project))
		if errors.Is(err, fs.ErrNotExist) {
			return racedriver.State("Cleared")
		}
		var saved struct {
			Tasks []struct {
				Status TaskStatus `json:"status"`
			} `json:"tasks"`
		}
		if err == nil {
			err = json.Unmarshal(data, &saved)
		}
		switch {
		case err != nil || len(saved.Tasks) != 1:
			return racedriver.Fault("the state file has %d messages (%v)", len(saved.Tasks), err)
		case saved.Tasks[0].Status == TaskStatusPending:
			return racedriver.State("SaysPending")
		case saved.Tasks[0].Status == TaskStatusDelivering:
			return racedriver.State("SaysSending")
		}
		return racedriver.Fault("the state file says %q", saved.Tasks[0].Status)
	case "Request":
		if sb.unread {
			return racedriver.State("InFlight")
		}
		return racedriver.State("None")
	case "Terminal":
		return racedriver.State([]string{"Untyped", "TypedOnce", "TypedTwice"}[min(sb.typed, 2)])
	}
	return proto.Unsupported("machine " + machine)
}

const (
	scheduledProjectEnv = "AGNT_RACE_SCHEDULED_PROJECT"
	scheduledOverlayEnv = "AGNT_RACE_SCHEDULED_OVERLAY"
	scheduledNewEnv     = "AGNT_RACE_SCHEDULED_NEW" // schedule the message; without it, it has to be restored
)

// TestStatewalkScheduledDaemon is the process start runs. It restores the project's message, or schedules it
// for the first daemon, and ends when it is killed or its driver is gone.
func TestStatewalkScheduledDaemon(t *testing.T) {
	project := os.Getenv(scheduledProjectEnv)
	if project == "" {
		t.Skip("run by the statewalk race driver only")
	}
	s := schedulerOn(t, project, &typingOverlay{sock: os.Getenv(scheduledOverlayEnv)}, nil)
	var task *ScheduledTask
	if os.Getenv(scheduledNewEnv) != "" {
		task = dueTask(t, s, project)
	} else if tasks := s.ListTasks(project, false); len(tasks) == 1 {
		task = tasks[0]
	} else {
		t.Fatalf("restored %d messages, want 1", len(tasks))
	}
	const claimed, recorded = "scheduler.deliver.claimed", "scheduler.deliver.recorded"
	racedriver.Arm(claimed, recorded)
	var delivery *racedriver.Actor
	var over chan error // what is left of a delivery that has been sent
	racedriver.Serve(func(command string) (string, error) {
		var err error
		switch command {
		case "status":
		case "claim":
			makeDue(task)
			delivery = racedriver.NewActor("delivery", func() any {
				s.checkDueTasks()
				if err := s.deliverySem.Acquire(context.Background(), 1); err != nil { // the delivery is over
					return err
				}
				s.deliverySem.Release(1)
				return nil
			})
			err = delivery.Advance(settleWindow, claimed)
		case "record":
			err = delivery.Advance(settleWindow, recorded)
		case "send":
			over = make(chan error, 1)
			go func() { over <- delivery.Advance(time.Hour, "end") }()
		case "finish":
			select {
			case err = <-over:
			case <-time.After(settleWindow):
				err = errors.New("the delivery did not end")
			}
		default:
			err = fmt.Errorf("unknown command %q", command)
		}
		return string(task.Status()), err
	})
	os.Exit(0)
}
