//go:build statewalk

package proxy

// The statewalk driver for the race models of this package: models/races/flow-stop-race.kdl and
// models/races/design-walk-race.kdl (models/README.md "The race driver"). It skips unless AGNT_RACE_DRIVER=1.
//
//	go test -c -tags statewalk -o models/out/bin/race-driver-proxy ./internal/proxy
//	statewalk run models/races/flow-stop-race.kdl <features> \
//	    --driver "env AGNT_RACE_DRIVER=1 models/out/bin/race-driver-proxy -test.run=^TestStatewalkRaceDriver$"

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/statewalk/racedriver"
)

func TestStatewalkRaceDriver(t *testing.T) {
	racedriver.Main(t, "agnt-race-driver-proxy", func(model string) racedriver.Reset {
		switch model {
		case "flow-stop-race":
			return func(fixture string) (racedriver.World, proto.Reply) { return newFlowStopWorld(t, fixture) }
		case "design-walk-race":
			return func(fixture string) (racedriver.World, proto.Reply) { return newDesignWalkWorld(t, fixture) }
		}
		return nil
	})
}

// happened waits for ch to close, for as long as a step may take.
func happened(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	case <-time.After(racedriver.SettleWindow):
		return false
	}
}

func isClosed(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

// flowStopWorld is a flow recording with one call that has reached the app. The app and the writer to the
// client hold the call's steps; the pause point in stopFlow holds the stop's.
type flowStopWorld struct {
	ps       *ProxyServer
	recorder *FlowRecorder
	app      *httptest.Server
	appSends chan struct{} // closed: the app answers
	client   *heldWriter
	ended    chan struct{} // closed: the handler returned
	stop     *racedriver.Actor
}

const (
	flowStopAsked = "proxy.flow.stop.asked"
	// flowDriverGrace is really waited out by every graceOver.
	flowDriverGrace = 50 * time.Millisecond
)

func newFlowStopWorld(t *testing.T, fixture string) (racedriver.World, proto.Reply) {
	if fixture != "flow-recording-one-call-running" {
		return nil, proto.Unsupported("fixture " + fixture)
	}
	reached, appSends := make(chan struct{}), make(chan struct{})
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(reached)
		<-appSends
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ok":true}`)
	}))
	w := &flowStopWorld{ps: newFlowProxyTo(t, app), app: app, appSends: appSends}
	if err := w.ps.StartFlow("checkout"); err != nil {
		return nil, racedriver.Fault("start the recording: %v", err)
	}
	w.recorder = w.ps.flow.Load()
	w.client, w.ended = startFlowCall(t, w.ps, "/api/last", nil)
	racedriver.Arm(flowStopAsked)
	w.stop = racedriver.NewActor("stop", func() any {
		rec, err := w.ps.stopFlow(flowDriverGrace)
		if err != nil {
			return err
		}
		return rec
	})
	if !happened(reached) {
		return w, racedriver.Fault("the call did not reach the app")
	}
	return w, proto.OK()
}

func (w *flowStopWorld) Perform(r proto.Request) proto.Reply {
	switch r.Action {
	case "answer":
		close(w.appSends)
		if !happened(w.client.answered) {
			return racedriver.Fault("the client got no answer")
		}
	case "record", "tooLate":
		close(w.client.release)
		if !happened(w.ended) {
			return racedriver.Fault("the handler did not return")
		}
	case "ask":
		if err := w.stop.Advance(racedriver.SettleWindow, flowStopAsked); err != nil {
			return racedriver.Fault("%v", err)
		}
	case "allEnded", "graceOver":
		begun := time.Now()
		if err := w.stop.Advance(racedriver.SettleWindow, "end"); err != nil {
			return racedriver.Fault("%v", err)
		}
		if waited := time.Since(begun); r.Action == "graceOver" && waited < flowDriverGrace {
			return racedriver.Fault("the stop gave up on a running call after %v", waited)
		}
	default:
		return proto.Unsupported("action " + r.Action)
	}
	return proto.Done(nil)
}

func (w *flowStopWorld) Observe(machine, _ string) proto.Reply {
	returned, _ := w.stop.Result.(*FlowRecording)
	switch machine {
	case "Call":
		switch {
		case isClosed(w.ended):
			return racedriver.State("Ended")
		case isClosed(w.client.answered):
			return racedriver.State("Answered")
		}
		return racedriver.State("Running")
	case "Stop":
		switch {
		case w.ps.FlowStatus() != nil:
			return racedriver.State("Recording")
		case w.stop.At != "end":
			return racedriver.State("Waiting")
		case returned == nil:
			return racedriver.Fault("the stop returned %v", w.stop.Result)
		}
		return racedriver.State("Returned")
	case "Recording":
		w.recorder.mu.Lock()
		calls, inFlight := len(w.recorder.rec.Calls), 0
		w.recorder.mu.Unlock()
		if returned != nil {
			if calls != len(returned.Calls) {
				return racedriver.Fault("a call was added after the recording was returned")
			}
			inFlight = returned.InFlight
		}
		switch {
		case calls == 1 && inFlight == 0:
			return racedriver.State("WithCall")
		case calls == 0 && inFlight == 1:
			return racedriver.State("Counted")
		case calls == 0 && inFlight == 0:
			return racedriver.State("Without")
		}
		return racedriver.Fault("the recording has %d calls and counts %d in flight", calls, inFlight)
	}
	return proto.Unsupported("machine " + machine)
}

func (w *flowStopWorld) Close() {
	seams.Reset()
	for _, held := range []chan struct{}{w.appSends, w.client.release} {
		if !isClosed(held) {
			close(held)
		}
	}
	happened(w.ended)
	w.stop.Finish(racedriver.SettleWindow)
	w.app.Close()
}

// designWalkWorld is a design library recording that holds one reading.
type designWalkWorld struct {
	t         *testing.T
	ps        *ProxyServer
	stops     []*racedriver.Actor // every stop asked for; the last accepted one is saving
	saving    *racedriver.Actor
	discarded bool
}

const (
	walkSavingPoint = "proxy.design.walk.saving"
	walkSavedPoint  = "proxy.design.walk.saved"
	walkName        = "first"
)

func newDesignWalkWorld(t *testing.T, fixture string) (racedriver.World, proto.Reply) {
	if fixture != "design-walk-recording-one-reading" {
		return nil, proto.Unsupported("fixture " + fixture)
	}
	ps, _ := walkProxy(t)
	if err := ps.StartDesignWalk(walkName); err != nil {
		return nil, racedriver.Fault("start the recording: %v", err)
	}
	page, _ := newGateConn(t, ps, true)
	dispatch(page, readingFrame(walkName, "/a", ""))
	if n := ps.DesignWalkStatus().Readings; n != 1 {
		return nil, racedriver.Fault("the recording holds %d readings", n)
	}
	racedriver.Arm(walkSavingPoint, walkSavedPoint)
	return &designWalkWorld{t: t, ps: ps}, proto.OK()
}

func (w *designWalkWorld) Perform(r proto.Request) proto.Reply {
	switch r.Action {
	case "discard":
		err := w.ps.DiscardDesignWalk()
		w.discarded = w.discarded || err == nil
		return walkAnswer(err)
	case "stop":
		stop := racedriver.NewActor("stop", func() any {
			_, err := w.ps.StopDesignWalk()
			return err
		})
		w.stops = append(w.stops, stop)
		if err := stop.Advance(racedriver.SettleWindow, walkSavingPoint, "end"); err != nil {
			return racedriver.Fault("%v", err)
		}
		if stop.At == "end" {
			err, _ := stop.Result.(error)
			if err == nil {
				return racedriver.Fault("the stop saved without passing %s", walkSavingPoint)
			}
			return walkAnswer(err)
		}
		w.saving = stop
		return proto.Done(nil)
	case "failed":
		unblock := blockSaves(w.t, w.ps)
		defer unblock()
		if err := w.saving.Advance(racedriver.SettleWindow, "end"); err != nil {
			return racedriver.Fault("%v", err)
		}
		if w.saving.Result == nil {
			return racedriver.Fault("the stop reports a save the disk refused")
		}
		return proto.Done(nil)
	case "saved":
		if err := w.saving.Advance(racedriver.SettleWindow, walkSavedPoint); err != nil {
			return racedriver.Fault("%v", err)
		}
		return proto.Done(nil)
	case "retire":
		if err := w.saving.Advance(racedriver.SettleWindow, "end"); err != nil {
			return racedriver.Fault("%v", err)
		}
		if w.saving.Result != nil {
			return racedriver.Fault("the stop failed: %v", w.saving.Result)
		}
		return proto.Done(nil)
	}
	return proto.Unsupported("action " + r.Action)
}

// walkAnswer is what a stop or discard answered at once.
func walkAnswer(err error) proto.Reply {
	switch {
	case err == nil:
		return proto.Done(nil)
	case errors.Is(err, ErrDesignWalkSaving):
		return proto.Refused("saving", err.Error())
	case errors.Is(err, ErrNoDesignWalk):
		return proto.Refused("not_recording", err.Error())
	}
	return proto.Fault(err.Error())
}

func (w *designWalkWorld) Observe(machine, _ string) proto.Reply {
	walk := w.ps.designWalk.Load()
	_, err := designlib.OpenSaved(w.ps.Path, walkName)
	onDisk := err == nil
	switch machine {
	case "Walk":
		if walk == nil {
			return racedriver.State("Ended")
		}
		return racedriver.State("Recording")
	case "Save":
		if onDisk {
			return racedriver.State("Done")
		}
		if walk != nil {
			walk.mu.Lock()
			defer walk.mu.Unlock()
			if walk.phase == walkSaving {
				return racedriver.State("Writing")
			}
		}
		return racedriver.State("Idle")
	case "Library":
		if onDisk {
			return racedriver.State("OnDisk")
		}
		return racedriver.State("Absent")
	case "Answer":
		if w.discarded {
			return racedriver.State("Discarded")
		}
		return racedriver.State("None")
	}
	return proto.Unsupported("machine " + machine)
}

func (w *designWalkWorld) Close() {
	seams.Reset()
	for _, stop := range w.stops {
		stop.Finish(racedriver.SettleWindow)
	}
}
