//go:build linux

// Command driver is agnt's statewalk driver: it speaks statewalk's JSON-lines driver protocol (v1)
// on stdin and stdout and binds the models in models/*.kdl to agnt through its public surface only:
// the agnt CLI (`agnt daemon`, `agnt run`, `agnt allow`, `agnt session list`), the MCP tools served by
// `agnt mcp`, and plain HTTP to the listeners agnt reports. It never imports agnt's internal packages.
//
// Every reset starts a fresh agnt world: its own daemon on its own socket, with HOME and the XDG
// directories inside a temporary root, so it never touches the machine's shared daemon. The binary
// under test is AGNT_BIN (default: agnt on PATH). It builds on Linux only: it opens sessions on a
// pseudo-terminal and reads /proc to find a world's daemon.
//
// The environment actions (a daemon crash, a project directory removed) are the one place the driver
// reaches past the public surface, as the models' contracts name (models/README.md).
//
//	statewalk run models/proxy.kdl <features> --driver "models/out/bin/statewalk-driver"
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"
)

type request struct {
	ID       int               `json:"id"`
	Op       string            `json:"op"`
	Protocol int               `json:"protocol,omitempty"`
	Model    string            `json:"model,omitempty"`
	Adapter  string            `json:"adapter,omitempty"`
	Fixture  string            `json:"fixture,omitempty"`
	Machine  string            `json:"machine,omitempty"`
	Action   string            `json:"action,omitempty"`
	Instance string            `json:"instance,omitempty"`
	Actor    string            `json:"actor,omitempty"`
	Role     string            `json:"role,omitempty"`
	Args     map[string]string `json:"args,omitempty"`
	Expect   []predicted       `json:"expect,omitempty"`
}

type predicted struct {
	Machine  string `json:"machine"`
	Instance string `json:"instance"`
	From     string `json:"from"`
	To       string `json:"to"`
}

type reply struct {
	ID       int            `json:"id"`
	Result   string         `json:"result"`
	Code     string         `json:"code,omitempty"`
	Uncoded  bool           `json:"uncoded,omitempty"`
	Message  string         `json:"message,omitempty"`
	State    string         `json:"state,omitempty"`
	Fields   map[string]any `json:"fields,omitempty"`
	Driver   string         `json:"driver,omitempty"`
	Adapters []string       `json:"adapters,omitempty"`
}

func done() reply                    { return reply{Result: "done"} }
func ok(state string) reply          { return reply{Result: "ok", State: state} }
func refused(code, msg string) reply { return reply{Result: "refused", Code: code, Message: msg} }
func unsupported(msg string) reply   { return reply{Result: "unsupported", Message: msg} }
func fault(format string, a ...any) reply {
	return reply{Result: "fault", Message: fmt.Sprintf(format, a...)}
}

// binding is one model's bindings to agnt.
type binding interface {
	// reset builds the model's fixture in a fresh world.
	reset(ctx context.Context, w *world, fixture string) reply
	perform(ctx context.Context, r request) reply
	observe(ctx context.Context, machine, instance string) reply
	// observeAs maps a model state to the state its observation reports (the model's observe-as).
	observeAs(machine, state string) string
	// settleWindow is how long agnt may take to show a step's effect (see settle).
	settleWindow() time.Duration
}

func main() {
	logf("driver: start, agnt binary %s", agntBin())
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<24)
	out := json.NewEncoder(os.Stdout)
	var (
		model string
		b     binding
		w     *world
		sc    scenario
	)
	// The world is closed on every way out: bye, end of input, or statewalk stopping the driver.
	var mu sync.Mutex // guards w and sc: the signal handler closes the world too
	closeWorld := func() error {
		mu.Lock()
		defer mu.Unlock()
		if w == nil {
			return nil
		}
		err := w.close()
		w = nil
		if err != nil {
			err = fmt.Errorf("closing the world of %s: %w", sc, err)
			report(err.Error())
		}
		return err
	}
	defer func() { _ = closeWorld() }()
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		s := <-sig
		logf("driver: %v: closing the world", s)
		_ = closeWorld()
		os.Exit(3)
	}()
	for in.Scan() {
		var r request
		if err := json.Unmarshal(in.Bytes(), &r); err != nil {
			_ = out.Encode(fault("not a request: %v", err))
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 110*time.Second)
		var rep reply
		switch r.Op {
		case "hello":
			model = r.Model
			switch model {
			case "proxy":
				b = &proxyBinding{}
			case "chaos":
				b = &chaosBinding{}
			case "mocks":
				b = &mocksBinding{}
			case "service-mocks":
				b = &serviceMocksBinding{}
			}
			if r.Protocol != 1 {
				rep = fault("this driver speaks protocol 1, not %d", r.Protocol)
			} else if b == nil {
				rep = fault("no bindings for model %q", model)
			} else {
				rep = reply{Result: "ok", Driver: "agnt-statewalk-driver", Adapters: []string{"api"}}
			}
		case "reset":
			if err := closeWorld(); err != nil {
				rep = fault("the previous scenario left something behind: %v", err)
				break
			}
			nw, err := newWorld(ctx)
			mu.Lock()
			w = nw
			sc = scenario{model: model, fixture: r.Fixture, reset: sc.reset + 1}
			mu.Unlock()
			if err != nil {
				rep = fault("reset: %v", err)
			} else {
				rep = b.reset(ctx, w, r.Fixture)
			}
		case "perform", "advance":
			mu.Lock()
			sc.steps = append(sc.steps, fmt.Sprintf("%s.%s %s by %s", r.Machine, r.Action, r.Instance, r.Actor))
			mu.Unlock()
			rep = b.perform(ctx, r)
			if rep.Result == "done" {
				settle(ctx, b, r.Expect)
			}
		case "observe":
			rep = b.observe(ctx, r.Machine, r.Instance)
		case "bye":
			rep = reply{Result: "ok"}
			slow := warnBeforeByeDeadline(w, sc)
			if err := closeWorld(); err != nil {
				rep = fault("the last scenario left something behind: %v", err)
			}
			slow.Stop()
		default:
			rep = fault("unknown op %q", r.Op)
		}
		cancel()
		rep.ID = r.ID
		logf("driver: %s %s.%s %s by %s -> %s %s %s %s", r.Op, r.Machine, r.Action, r.Instance, r.Actor, rep.Result, rep.State, rep.Code, rep.Message)
		if err := out.Encode(rep); err != nil {
			logf("driver: write: %v", err)
			return
		}
		if r.Op == "bye" {
			return
		}
	}
}

// scenario says which scenario a world belongs to. statewalk's reset does not send the scenario's
// name, so it is told by its place in the run and the steps performed.
type scenario struct {
	model, fixture string
	reset          int // the driver's how-manieth reset, from 1
	steps          []string
}

func (s scenario) String() string {
	steps := "no steps"
	if len(s.steps) > 0 {
		steps = strings.Join(s.steps, ", ")
	}
	return fmt.Sprintf("model %s, fixture %s, reset %d [%s]", s.model, s.fixture, s.reset, steps)
}

// byeWarning comes before statewalk's own deadline: it kills a driver that has not answered bye
// within 10 s, and what the world still ran then outlives it without a word.
const byeWarning = 9 * time.Second

// warnBeforeByeDeadline reports what still runs in the world when closing it takes too long.
func warnBeforeByeDeadline(w *world, sc scenario) *time.Timer {
	return time.AfterFunc(byeWarning, func() {
		var running []string
		if w != nil {
			for _, p := range w.procs() {
				running = append(running, p.String())
			}
		}
		report(fmt.Sprintf("closing the world of %s takes over %s, and statewalk kills the driver at 10s; still running: %s",
			sc, byeWarning, strings.Join(running, "; ")))
	})
}

// report writes a fault of a world's end to the log and, when AGNT_DRIVER_REPORT names a file, to
// that file: statewalk drops the answer to bye, and testwalk drops the log of a tier that passed.
func report(fault string) {
	logf("driver: %s", fault)
	path := os.Getenv("AGNT_DRIVER_REPORT")
	if path == "" {
		return
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err == nil {
		_, err = fmt.Fprintln(f, fault)
		err = errors.Join(err, f.Close())
	}
	if err != nil {
		logf("driver: the report was not written: %v", err)
	}
}

// settle waits, up to a deadline, until every instance the step is predicted to change shows its
// predicted state. agnt applies some changes asynchronously (a session's autostart starts the mocks
// after it registers), so an observation straight after the reply could see the old state. The wait
// never decides anything: when the deadline passes, the observation that follows reports what agnt
// shows, and a disagreement is the run's to report.
func settle(ctx context.Context, b binding, expect []predicted) {
	window := b.settleWindow()
	if d, err := time.ParseDuration(os.Getenv("AGNT_DRIVER_SETTLE")); err == nil {
		window = d
	}
	deadline := time.Now().Add(window)
	for _, p := range expect {
		want := b.observeAs(p.Machine, p.To)
		for delay := 50 * time.Millisecond; ; delay = min(delay*2, time.Second) {
			if got := b.observe(ctx, p.Machine, p.Instance); got.State == want || time.Now().After(deadline) {
				break
			}
			time.Sleep(delay)
		}
	}
}

func logf(format string, a ...any) {
	fmt.Fprintf(os.Stderr, time.Now().Format("15:04:05.000 ")+format+"\n", a...)
}

func contains(s string, subs ...string) bool {
	s = strings.ToLower(s)
	for _, sub := range subs {
		if strings.Contains(s, strings.ToLower(sub)) {
			return true
		}
	}
	return false
}
