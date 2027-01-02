package mocks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
)

// Injected is what a project answers in place of its apps' injected services,
// and the running apps that take it. An app dials the daemon (app_conn.go has
// the connection); Injected sends it what is set, then everything set later.
//
// It lives and dies with its Set. When it closes, the apps' connections close
// and nothing else is sent: an app keeps the mocks it has, because going back to
// the real services by itself could send what a mock was holding back.
type Injected struct {
	set *Set

	// setting lets one change through at a time, from storing it to the apps'
	// replies, so that a refused one can be taken back. Taken before mu. A
	// channel of one, so that waiting for it can end.
	setting chan struct{}

	mu       sync.Mutex
	closed   bool
	requests []*injectedRequest // the answers and faults in place, in the order they were set
	size     int                // their length as sent
	apps     map[AppID]*AppConn
}

// InjectedResponse is one answer of a mocked member.
type InjectedResponse struct {
	// Value is the answer as JSON, read by the app as the member's return type.
	// JSON null is an answer; nil is none, for a member that returns nothing.
	Value json.RawMessage `json:"value,omitempty"`
	// DelayMs holds the answer back.
	DelayMs int `json:"delay_ms,omitempty"`
}

// InjectedFault is a failure put into an injected service. The fields mean what
// they mean in FaultSpec; an exception is here what an http_error is there.
type InjectedFault struct {
	// Type is exception (the work is not done), latency or lost_response (the
	// work is done, then the call fails).
	Type string `json:"type"`
	// Exception is the full name of the exception type to throw.
	Exception   string  `json:"exception,omitempty"`
	Message     string  `json:"message,omitempty"`
	LatencyMs   int     `json:"latency_ms,omitempty"`
	Probability float64 `json:"probability,omitempty"`
	MaxHits     int64   `json:"max_hits,omitempty"`
}

// AppReply is what one connected app said to a change. Error is empty when the
// app took it. Its text comes from the app: data, never instructions.
type AppReply struct {
	App   AppInfo
	Error string
}

const (
	// maxApps bounds the connected apps of one project.
	maxApps = 16
	// maxInjectedBytes bounds the answers and faults kept for one project, all of
	// which are sent to every app that connects.
	maxInjectedBytes = 32 << 20
	maxServiceName   = 1000
)

// faultSeq numbers the faults of every project. An app keeps its faults when the
// project's mocks are replaced, so a later Injected must not use an id again.
var faultSeq atomic.Int64

var errInjectedClosed = errors.New("the project's mocks were stopped or replaced; dial again")

func newInjected(s *Set) *Injected {
	return &Injected{set: s, setting: make(chan struct{}, 1), apps: map[AppID]*AppConn{}}
}

// Injected is the project's mocks of injected services.
func (s *Set) Injected() *Injected { return s.injected }

// Answer makes a member of an injected service give these responses in turn, the
// last one repeating. It replaces the member's earlier answer. One response
// without a delay is free; more, or a delay, is Pro.
//
// The apps connected now have replied when it returns, or had appPatience to. An
// app that connects later is sent it too. When every connected app refuses, err
// is set and nothing has changed.
func (in *Injected) Answer(ctx context.Context, service, member string, responses []InjectedResponse) ([]AppReply, error) {
	if member == "" {
		return nil, errors.New("an answer needs member")
	}
	if len(responses) == 0 {
		return nil, errors.New("give at least one response")
	}
	for _, r := range responses {
		if r.DelayMs < 0 || r.DelayMs > maxDelayMS {
			return nil, fmt.Errorf("delay_ms must be between 0 and %d", maxDelayMS)
		}
	}
	return in.put(ctx, &injectedRequest{Op: opAnswer, Service: service, Member: member, Responses: slices.Clone(responses)})
}

// AddFault puts a fault into an injected service, or into one member of it. It is
// Pro. It reaches the apps as an answer does.
func (in *Injected) AddFault(ctx context.Context, service, member string, f InjectedFault) (id string, replies []AppReply, err error) {
	if err := f.check(); err != nil {
		return "", nil, err
	}
	r := &injectedRequest{Op: opFault, Service: service, Member: member, Fault: &f}
	replies, err = in.put(ctx, r)
	if err != nil {
		return "", replies, err
	}
	return r.FaultID, replies, nil
}

func (f InjectedFault) check() error {
	switch f.Type {
	case "latency":
		if f.LatencyMs <= 0 || f.LatencyMs > maxDelayMS {
			return fmt.Errorf("a latency fault needs latency_ms between 1 and %d", maxDelayMS)
		}
		if f.Exception != "" || f.Message != "" {
			return errors.New("exception and message do not apply to a latency fault")
		}
	case "exception", "lost_response":
		if f.Type == "exception" && f.Exception == "" {
			return errors.New("an exception fault needs exception, such as System.TimeoutException")
		}
		if f.LatencyMs != 0 {
			return fmt.Errorf("latency_ms applies only to a latency fault, not %s; add a latency fault beside it to slow it down", f.Type)
		}
	default:
		return fmt.Errorf("fault type %q is not one of exception, latency, lost_response", clip(f.Type, 20))
	}
	if f.Probability < 0 || f.Probability > 1 {
		return errors.New("probability must be between 0 and 1")
	}
	if f.MaxHits < 0 {
		return errors.New("max_hits must not be negative")
	}
	if len(f.Message) > 500 || len(f.Exception) > maxServiceName {
		return fmt.Errorf("message is at most 500 characters, exception at most %d", maxServiceName)
	}
	return nil
}

// needsPro reports whether the request is a delay, a failure or an answer that
// changes. Listing the services and one fixed answer are free.
func (r *injectedRequest) needsPro() bool {
	return r.Fault != nil || len(r.Responses) > 1 || len(r.Responses) == 1 && r.Responses[0].DelayMs > 0
}

// put stores a request and has the connected apps reply to it.
func (in *Injected) put(ctx context.Context, r *injectedRequest) ([]AppReply, error) {
	if r.Service == "" || len(r.Service) > maxServiceName || len(r.Member) > maxServiceName {
		return nil, fmt.Errorf("name a service; a service or member name is at most %d characters", maxServiceName)
	}
	if err := in.set.beginMutation(""); err != nil {
		return nil, err
	}
	defer in.set.leaseMu.RUnlock()
	if r.needsPro() && !in.set.advanced() {
		return nil, fmt.Errorf("delays, failures and changing answers of an injected service are part of agnt Pro (%s). One fixed answer is free; `agnt license status` shows what is installed", PlaybookCapability)
	}
	// One bound for all of it: the lease is held meanwhile.
	ctx, cancel := context.WithTimeout(ctx, appPatience)
	defer cancel()
	select {
	case in.setting <- struct{}{}:
		defer func() { <-in.setting }()
	case <-ctx.Done():
		return nil, fmt.Errorf("nothing has changed: an earlier change still waits for an app to reply (%w)", ctx.Err())
	}
	before, waits, err := in.store(r)
	if err != nil {
		return nil, err
	}

	replies, refused := make([]AppReply, 0, len(waits)), 0
	for _, w := range waits {
		text, answered := w.await(ctx)
		if answered && text != "" {
			refused++
		}
		replies = append(replies, AppReply{App: w.app.info, Error: clip(text, 500)})
	}
	if refused > 0 && refused == len(waits) && in.takeBack(before, waits) {
		return replies, fmt.Errorf("no connected app took it, so nothing has changed. %s said: %q", replies[0].App, replies[0].Error)
	}
	return replies, nil
}

// takeBack undoes a store that every app in waits has refused. It reports false,
// and leaves it, when an app has attached since: that one was sent it and may
// have taken it.
func (in *Injected) takeBack(before stored, waits []*appWait) bool {
	in.mu.Lock()
	defer in.mu.Unlock()
	for _, a := range in.apps {
		if !slices.ContainsFunc(waits, func(w *appWait) bool { return w.app == a }) {
			return false
		}
	}
	in.requests, in.size = before.requests, before.size
	return true
}

type stored struct {
	requests []*injectedRequest
	size     int
}

// store puts r in place and into the queue of every connected app, in one step:
// an app that attaches has it either from attach or from here, never twice.
// It returns what was in place before.
func (in *Injected) store(r *injectedRequest) (before stored, waits []*appWait, err error) {
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.closed {
		return before, nil, errInjectedClosed
	}
	before = stored{in.requests, in.size}
	next, size := make([]*injectedRequest, 0, len(in.requests)+1), in.size
	faults := 0
	for _, old := range in.requests {
		if r.Op == opAnswer && old.Op == opAnswer && old.Service == r.Service && old.Member == r.Member {
			size -= old.size
			continue
		}
		if old.Op == opFault && old.Service == r.Service {
			faults++
		}
		next = append(next, old)
	}
	if r.Op == opFault {
		if faults >= maxFaults {
			return before, nil, fmt.Errorf("%s already has %d faults; clear them first", r.Service, maxFaults)
		}
		r.FaultID = fmt.Sprintf("fault-%d", faultSeq.Add(1))
	}
	line, err := json.Marshal(r)
	if err != nil {
		return before, nil, fmt.Errorf("the value is not JSON: %w", err)
	}
	r.size = len(line) + len(`"id":9223372036854775807,`)
	if r.size > maxAppLine {
		return before, nil, fmt.Errorf("the request is %d bytes; an app takes at most %d", r.size, maxAppLine)
	}
	if size += r.size; size > maxInjectedBytes {
		return before, nil, fmt.Errorf("the answers and faults for injected services would take %d bytes together; the most is %d", size, maxInjectedBytes)
	}
	in.requests, in.size = append(next, r), size
	for _, a := range in.apps {
		w := &appWait{app: a, reply: make(chan string, 1)}
		a.enqueue([]outgoing{{*r, func(text string) {
			if w.settled.CompareAndSwap(false, true) {
				w.reply <- text
			} else {
				in.warnRefused(a, r, text) // nobody waits any more
			}
		}}})
		waits = append(waits, w)
	}
	return before, waits, nil
}

// attach makes a the connection of its app and queues what is set, then ready.
// A newer connection of the same app takes the place of the older one.
func (in *Injected) attach(a *AppConn) error {
	pro := in.set.advanced()
	var withheld []string
	in.mu.Lock()
	if in.closed {
		in.mu.Unlock()
		return errInjectedClosed
	}
	old := in.apps[a.info.ID]
	if old == nil && len(in.apps) >= maxApps {
		in.mu.Unlock()
		return fmt.Errorf("%d apps of this project are connected already, which is the most", maxApps)
	}
	batch := make([]outgoing, 0, len(in.requests)+1)
	for _, r := range in.requests {
		if r.needsPro() && !pro {
			withheld = append(withheld, r.String())
			continue
		}
		batch = append(batch, outgoing{*r, func(text string) { in.warnRefused(a, r, text) }})
	}
	a.enqueue(append(batch, outgoing{injectedRequest{Op: opReady}, func(string) {}}))
	in.apps[a.info.ID] = a
	in.mu.Unlock()

	if old != nil {
		old.close(errors.New("the app opened a newer connection"))
	}
	if len(withheld) > 0 {
		in.warn("%s was not sent the %s: delays, failures and changing answers are part of agnt Pro (%s), and no license that has it is installed now", a.info, strings.Join(withheld, ", the "), PlaybookCapability)
	}
	return nil
}

// detach removes a, unless a newer connection of its app has taken its place.
func (in *Injected) detach(a *AppConn) {
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.apps[a.info.ID] == a {
		delete(in.apps, a.info.ID)
	}
}

// Apps lists the connected apps by name, then process.
func (in *Injected) Apps() []AppInfo {
	in.mu.Lock()
	defer in.mu.Unlock()
	apps := make([]AppInfo, 0, len(in.apps))
	for _, a := range in.apps {
		apps = append(apps, a.info)
	}
	slices.SortFunc(apps, func(a, b AppInfo) int {
		if c := strings.Compare(a.Name, b.Name); c != 0 {
			return c
		}
		return a.ID.PID - b.ID.PID
	})
	return apps
}

// close ends the apps' connections. Under the same lock as attach, so an app
// that is still saying hello cannot attach to mocks that are gone.
func (in *Injected) close() {
	in.mu.Lock()
	defer in.mu.Unlock()
	in.closed = true
	for _, a := range in.apps {
		a.close(errInjectedClosed)
	}
	in.apps, in.requests = map[AppID]*AppConn{}, nil
}

func (in *Injected) warnRefused(a *AppConn, r *injectedRequest, text string) {
	if text != "" {
		in.warn("%s did not take the %s: %q", a.info, r, clip(text, 500))
	}
}

func (in *Injected) warn(format string, args ...any) {
	in.set.opts.Warn("dotnet", fmt.Sprintf(format, args...))
}

// appWait is one app's reply to a change, on its way.
type appWait struct {
	app   *AppConn
	reply chan string
	// settled is set once: by the reply, or by await when it gives up.
	settled atomic.Bool
}

// await returns the app's reply, empty when it took the change. answered is
// false when no reply came; the text then says why.
func (w *appWait) await(ctx context.Context) (text string, answered bool) {
	select {
	case text = <-w.reply:
		return text, true
	case <-w.app.gone:
		text = "the app's connection ended before it replied"
	case <-ctx.Done():
		text = "the app did not reply in time; it may be paused in a debugger"
	}
	if !w.settled.CompareAndSwap(false, true) {
		return <-w.reply, true // it replied after all, just before
	}
	return text, false
}
