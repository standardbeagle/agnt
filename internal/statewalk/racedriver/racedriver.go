//go:build statewalk

// Package racedriver is what agnt's race drivers share: statewalk's driver protocol (v1, JSON lines on
// stdin and stdout), and an actor parked at the pause points of package seams. A driver is a package's
// test binary built with -tags statewalk; its test calls Main with the worlds of the models it drives
// (models/races/*.kdl, models/README.md "The race driver").
package racedriver

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/seams"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

// SettleWindow is how long a step may run before it counts as blocked. Steps that stop a process wait
// for it to exit (SIGTERM to sleep is immediate); a proxy restart that finds its port held waits 2s.
const SettleWindow = 8 * time.Second

// World is one reset's product and actors.
type World interface {
	Perform(r proto.Request) proto.Reply
	Observe(machine, instance string) proto.Reply
	Close()
}

// Reset makes a fresh world in the fixture's state. A world returned beside a fault is closed too.
type Reset func(fixture string) (World, proto.Reply)

// Main speaks the protocol until bye and then exits the process. It skips the test unless
// AGNT_RACE_DRIVER=1. bind returns the reset of a model, nil when the driver has no bindings for it.
func Main(t *testing.T, name string, bind func(model string) Reset) {
	if os.Getenv("AGNT_RACE_DRIVER") != "1" {
		t.Skip("the statewalk race driver runs only under statewalk (AGNT_RACE_DRIVER=1)")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(home, ".local", "state"))
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, ".local", "share"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(home, ".cache"))

	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<24)
	out := json.NewEncoder(os.Stdout)
	s := session{name: name, bind: bind}
	for in.Scan() {
		var r proto.Request
		if err := json.Unmarshal(in.Bytes(), &r); err != nil {
			_ = out.Encode(Fault("not a request: %v", err))
			continue
		}
		rep := s.reply(r)
		rep.ID = r.ID
		fmt.Fprintf(os.Stderr, "%s %s: %s %s.%s %s -> %s %s %s\n", time.Now().Format("15:04:05.000"), name,
			r.Op, r.Machine, r.Action, r.Instance, rep.Result, rep.State, rep.Message)
		if err := out.Encode(rep); err != nil || r.Op == "bye" {
			break
		}
	}
	s.close()
	// Exit here: the test framework's own PASS line must not follow the protocol on stdout.
	os.Exit(0)
}

// session is one statewalk connection: the model hello named and the world of the last reset.
type session struct {
	name  string
	bind  func(model string) Reset
	reset Reset
	world World
}

func (s *session) close() {
	if s.world != nil {
		s.world.Close()
		s.world = nil
	}
}

func (s *session) reply(r proto.Request) (rep proto.Reply) {
	switch r.Op {
	case "hello":
		if r.Protocol == nil || *r.Protocol != 1 {
			return Fault("this driver speaks protocol 1")
		}
		if s.reset = s.bind(r.Model); s.reset == nil {
			return Fault("no bindings for model %q", r.Model)
		}
		rep = proto.OK()
		rep.Driver, rep.Adapters = s.name, []string{"api"}
		return rep
	case "reset":
		s.close()
		if s.reset == nil {
			return Fault("reset before hello")
		}
		seams.Reset()
		s.world, rep = s.reset(r.Fixture)
		return rep
	case "bye":
		return proto.OK()
	}
	if s.world == nil {
		return Fault("%s before reset", r.Op)
	}
	switch r.Op {
	case "perform", "advance":
		return s.world.Perform(r)
	case "observe":
		return s.world.Observe(r.Machine, r.Instance)
	}
	return Fault("unknown op %q", r.Op)
}

// State is the reply to observe: the state the product shows.
func State(s string) proto.Reply { return proto.Observed(s, nil) }

// Fault is proto.Fault with a format.
func Fault(format string, a ...any) proto.Reply { return proto.Fault(fmt.Sprintf(format, a...)) }

// Arm parks every arrival at each point.
func Arm(points ...string) {
	for _, p := range points {
		seams.Arm(p, -1)
	}
}

// Actor is one model actor: a goroutine running product code, parked at pause points. Only one actor
// may be unparked at a time, so that each arrival is that actor's.
type Actor struct {
	Name   string
	At     string // the point it is parked at; "" before it starts; "end" once it returned
	Result any    // what the call returned, once At is "end"

	run      func() any
	returned any
	started  bool
	done     chan struct{}
	parked   *seams.Parked
}

func NewActor(name string, run func() any) *Actor {
	return &Actor{Name: name, run: run, done: make(chan struct{})}
}

// Advance lets the actor run until it parks at one of targets ("end" for its return), or has done
// neither within window: it is blocked then. Points on the way that are not targets are passed through.
func (a *Actor) Advance(window time.Duration, targets ...string) error {
	if a.At == "end" {
		return fmt.Errorf("%s has already returned", a.Name)
	}
	if a.parked != nil {
		a.parked.Release()
		a.parked = nil
	} else if !a.started {
		a.started = true
		go func() {
			defer close(a.done)
			a.returned = a.run()
		}()
	}
	for {
		o := seams.Settle(a.done, window)
		switch {
		case o.Parked != nil:
			if slices.Contains(targets, o.Parked.Point) {
				a.parked, a.At = o.Parked, o.Parked.Point
				return nil
			}
			o.Parked.Release()
		case o.Ended:
			a.At, a.Result = "end", a.returned
			if slices.Contains(targets, "end") {
				return nil
			}
			return fmt.Errorf("%s returned (%v) before reaching %v", a.Name, a.Result, targets)
		default:
			return fmt.Errorf("%s blocked before reaching %v", a.Name, targets)
		}
	}
}

// Finish lets a started actor run to its return, passing every point (the world's close).
func (a *Actor) Finish(window time.Duration) {
	if a.started && a.At != "end" {
		_ = a.Advance(window, "end")
	}
}
