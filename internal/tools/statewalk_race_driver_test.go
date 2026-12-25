//go:build statewalk && linux

package tools

// The statewalk driver for the race model of this package, models/races/scenario-save-race.kdl. It speaks
// statewalk's JSON-lines driver protocol (v1) on stdin and stdout and runs the replaytest handler's real
// code, in process, through the pause points of package seams (this `statewalk` build only). The daemon's
// race models have their own driver, internal/daemon/statewalk_race_driver_test.go; models/README.md
// describes both.
//
// Run as a test binary, never by `go test ./...` (it skips unless AGNT_RACE_DRIVER=1):
//
//	go test -c -tags statewalk -o models/out/bin/race-driver-tools ./internal/tools
//	statewalk run models/races/scenario-save-race.kdl <features> \
//	    --driver "env AGNT_RACE_DRIVER=1 models/out/bin/race-driver-tools -test.run=^TestStatewalkRaceDriver$"

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/replaytest"
	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/go-sdk/mcp"
)

// saveActor is one tool call parked at pause points; only one is ever unparked.
type saveActor struct {
	name    string
	call    func() (*mcp.CallToolResult, ReplaytestOutput, error)
	done    chan struct{}
	started bool
	parked  *seams.Parked
	at      string // the point it is parked at; "end" once it answered
	refused bool   // it answered with a tool error
}

// errBlocked is an actor that neither parked nor answered: it waits for the lock.
var errBlocked = errors.New("blocked")

// advance lets the actor run to its next pause point or its answer.
func (a *saveActor) advance(window time.Duration) error {
	switch {
	case a.at == "end":
		return fmt.Errorf("%s has already answered", a.name)
	case a.parked != nil:
		a.parked.Release()
		a.parked = nil
	case !a.started:
		a.started = true
		go func() {
			defer close(a.done)
			res, _, err := a.call()
			a.refused = err != nil || res.IsError
		}()
	}
	o := seams.Settle(a.done, window)
	switch {
	case o.Parked != nil:
		a.parked, a.at = o.Parked, o.Parked.Point
	case o.Ended:
		a.at = "end"
	default:
		return fmt.Errorf("%s: %w", a.name, errBlocked)
	}
	return nil
}

// saveWorld is one scenario, a replay of it whose browser run is over, and a
// stop holding a new recording of the same name.
type saveWorld struct {
	store    *replaytest.Store
	replay   *saveActor
	stop     *saveActor
	recorded string
}

const saveSettle = 8 * time.Second

func newSaveWorld(dir string, h *replaytestHandler) (*saveWorld, error) {
	seams.Reset()
	w := &saveWorld{store: replaytest.NewStore(dir), recorded: "http://new.test"}
	if err := w.store.SaveScenario(cartVersion("http://old.test")); err != nil {
		return nil, err
	}
	fake := &fakeLogClient{target: w.recorded}
	h.clientFn = func() (replaytestLogClient, error) { return fake, nil }
	if res, _, err := h.handle(context.Background(), ReplaytestInput{Action: "record", Name: "cart", ProxyID: "px", Directory: dir}); err != nil || res.IsError {
		return nil, fmt.Errorf("record: %v %s", err, resultText(res))
	}
	for _, p := range []string{"replaytest.save.begin", "replaytest.save.locked", "replaytest.save.unchanged", "replaytest.stop.begin", "replaytest.stop.locked"} {
		seams.Arm(p, -1)
	}
	w.replay = &saveActor{name: "replay", done: make(chan struct{}), call: func() (*mcp.CallToolResult, ReplaytestOutput, error) {
		return longActions["replay"](h, dir, func() {})
	}}
	w.stop = &saveActor{name: "stop", done: make(chan struct{}), call: func() (*mcp.CallToolResult, ReplaytestOutput, error) {
		return h.handle(context.Background(), ReplaytestInput{Action: "stop", Name: "cart", Directory: dir})
	}}
	for a, point := range map[*saveActor]string{w.replay: "replaytest.save.begin", w.stop: "replaytest.stop.begin"} {
		if err := a.advance(saveSettle); err != nil {
			return nil, err
		}
		if a.at != point {
			return nil, fmt.Errorf("%s is at %s, not %s", a.name, a.at, point)
		}
	}
	return w, nil
}

// close lets both calls run to their answers.
func (w *saveWorld) close() {
	seams.Reset()
	for _, a := range []*saveActor{w.replay, w.stop} {
		if a != nil && a.parked != nil {
			a.parked.Release()
			a.parked = nil
		}
	}
	// An actor that parked while the points were still armed is let go too.
	for _, a := range []*saveActor{w.replay, w.stop} {
		for a != nil && a.started {
			o := seams.Settle(a.done, saveSettle)
			if o.Parked == nil {
				break
			}
			o.Parked.Release()
		}
	}
}

// scenario names the model state cart.json is in.
func (w *saveWorld) scenario() (string, error) {
	sc, err := w.store.LoadScenario("cart")
	switch {
	case err != nil:
		return "", err
	case sc.BaseURL == w.recorded:
		return "Recorded", nil
	case len(sc.Steps) == 1 && sc.Steps[0].DOMSignature != "":
		return "Baselined", nil
	}
	return "Loaded", nil
}

func (w *saveWorld) perform(r proto.Request) proto.Reply {
	a := w.replay
	if r.Machine == "Stop" {
		a = w.stop
	}
	if err := a.advance(saveSettle); err != nil {
		return proto.Fault(err.Error())
	}
	return proto.Done(nil)
}

func (w *saveWorld) observe(machine string) proto.Reply {
	switch machine {
	case "Scenario":
		s, err := w.scenario()
		if err != nil {
			return proto.Fault(err.Error())
		}
		return proto.Observed(s, nil)
	case "Lock":
		for _, a := range []*saveActor{w.replay, w.stop} {
			switch a.at {
			case "replaytest.save.locked", "replaytest.save.unchanged", "replaytest.stop.locked":
				return proto.Observed("Held", nil)
			}
		}
		return proto.Observed("Free", nil)
	case "LongAction":
		switch {
		case w.replay.at == "replaytest.save.begin":
			return proto.Observed("Worked", nil)
		case w.replay.at == "replaytest.save.locked":
			return proto.Observed("Locked", nil)
		case w.replay.at == "replaytest.save.unchanged":
			return proto.Observed("Unchanged", nil)
		case w.replay.refused:
			return proto.Observed("Refused", nil)
		}
		return proto.Observed("Saved", nil)
	case "Stop":
		switch {
		case w.stop.at == "replaytest.stop.begin":
			return proto.Observed("Assembled", nil)
		case w.stop.at == "replaytest.stop.locked":
			return proto.Observed("Locked", nil)
		case w.stop.refused:
			return proto.Fault("stop did not save")
		}
		return proto.Observed("Saved", nil)
	}
	return proto.Unsupported("machine " + machine)
}

func TestStatewalkRaceDriver(t *testing.T) {
	if os.Getenv("AGNT_RACE_DRIVER") != "1" {
		t.Skip("the statewalk race driver runs only under statewalk (AGNT_RACE_DRIVER=1)")
	}
	var w *saveWorld
	reply := func(r proto.Request) proto.Reply {
		switch r.Op {
		case "hello":
			if r.Protocol == nil || *r.Protocol != 1 {
				return proto.Fault("this driver speaks protocol 1")
			}
			if r.Model != "scenario-save-race" {
				return proto.Fault("no bindings for model " + r.Model)
			}
			rep := proto.OK()
			rep.Driver, rep.Adapters = "agnt-race-driver-tools", []string{"api"}
			return rep
		case "reset":
			if w != nil {
				w.close()
				w = nil
			}
			if r.Fixture != "cart-replayed-while-recorded" {
				return proto.Unsupported("fixture " + r.Fixture)
			}
			next, err := newSaveWorld(t.TempDir(), newReplaytestHandler(grantingManager(t), nil))
			if err != nil {
				return proto.Fault(err.Error())
			}
			w = next
			return proto.OK()
		case "bye":
			return proto.OK()
		}
		if w == nil {
			return proto.Fault(r.Op + " before reset")
		}
		switch r.Op {
		case "perform", "advance":
			return w.perform(r)
		case "observe":
			return w.observe(r.Machine)
		}
		return proto.Fault("unknown op " + r.Op)
	}
	in, out := json.NewDecoder(bufio.NewReader(os.Stdin)), json.NewEncoder(os.Stdout)
	for {
		var r proto.Request
		if err := in.Decode(&r); err != nil {
			if !errors.Is(err, io.EOF) {
				t.Fatal(err)
			}
			break
		}
		rep := reply(r)
		rep.ID = r.ID
		fmt.Fprintf(os.Stderr, "race-driver-tools: %s %s.%s -> %s %s %s\n", r.Op, r.Machine, r.Action, rep.Result, rep.State, rep.Message)
		if err := out.Encode(rep); err != nil {
			t.Fatal(err)
		}
		if r.Op == "bye" {
			break
		}
	}
	if w != nil {
		w.close()
	}
	// Exit here: the test framework's own PASS line must not follow the protocol on stdout.
	os.Exit(0)
}

// raceSaves builds the world for a test that forces one interleaving.
func raceSaves(t *testing.T) *saveWorld {
	t.Helper()
	w, err := newSaveWorld(t.TempDir(), newReplaytestHandler(grantingManager(t), nil))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(w.close)
	return w
}

func (w *saveWorld) mustEnd(t *testing.T, a *saveActor) {
	t.Helper()
	for a.at != "end" {
		if err := a.advance(saveSettle); err != nil {
			t.Fatal(err)
		}
	}
}

func (w *saveWorld) mustBe(t *testing.T, want string) {
	t.Helper()
	if got, err := w.scenario(); err != nil || got != want {
		t.Fatalf("cart.json is %s (%v), want %s", got, err, want)
	}
}

// The counterexample without the check: stop saves, then the replay does.
func TestRace_StopThenReplaySaves(t *testing.T) {
	w := raceSaves(t)
	w.mustEnd(t, w.stop)
	w.mustEnd(t, w.replay)
	w.mustBe(t, "Recorded")
	if !w.replay.refused {
		t.Fatal("the replay reported its result as saved")
	}
}

// The counterexample without the lock: the replay finds its version, stop
// saves, the replay writes. The lock makes stop wait for the write.
func TestRace_StopWaitsBetweenCheckAndSave(t *testing.T) {
	w := raceSaves(t)
	for w.replay.at != "replaytest.save.unchanged" {
		if err := w.replay.advance(saveSettle); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.stop.advance(300 * time.Millisecond); !errors.Is(err, errBlocked) {
		t.Fatalf("stop went on to %s (%v) while the replay was about to save", w.stop.at, err)
	}
	// Released together: the replay writes and answers, stop takes the lock and parks.
	w.replay.parked.Release()
	w.replay.parked = nil
	<-w.replay.done
	w.replay.at = "end"
	w.mustBe(t, "Baselined")
	if err := w.stop.advance(saveSettle); err != nil {
		t.Fatal(err)
	}
	w.mustEnd(t, w.stop)
	w.mustBe(t, "Recorded")
}
