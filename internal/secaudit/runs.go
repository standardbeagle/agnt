package secaudit

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"
)

// Progress is a snapshot of a running probe, sent as progress events and
// returned by RunStatusOf.
type Progress struct {
	Phase          string        `json:"phase"` // documents | endpoints | rate-limit | done
	EndpointsTotal int           `json:"endpoints_total"`
	EndpointsDone  int           `json:"endpoints_done"`
	Current        string        `json:"current,omitempty"` // "METHOD /path" under test
	Requests       int           `json:"requests"`
	Findings       int           `json:"findings"`
	Elapsed        time.Duration `json:"elapsed"`
	Cancelling     bool          `json:"cancelling,omitempty"`
}

// progressTracker is written by the run and read by the progress ticker, so
// every field is behind the mutex or atomic.
type progressTracker struct {
	mu       sync.Mutex
	p        Progress
	start    time.Time
	findings atomic.Int32
	cl       *client
	emit     func(Progress)
}

func (t *progressTracker) set(f func(*Progress)) {
	t.mu.Lock()
	f(&t.p)
	t.mu.Unlock()
	t.publish()
}

func (t *progressTracker) snapshot() Progress {
	t.mu.Lock()
	p := t.p
	t.mu.Unlock()
	p.Findings = int(t.findings.Load())
	if t.cl != nil {
		p.Requests = t.cl.requestsSent()
	}
	p.Elapsed = time.Since(t.start).Round(time.Millisecond)
	return p
}

func (t *progressTracker) publish() {
	if t == nil || t.emit == nil {
		return
	}
	t.emit(t.snapshot())
}

// ErrRunInProgress is returned when a probe is already running for the key.
var ErrRunInProgress = errors.New("a security probe is already running for this proxy; cancel it or wait for it to finish")

// RunState names where a keyed run is.
const (
	RunNone    = "none"
	RunRunning = "running"
	RunDone    = "done"
)

// RunStatus is what RunStatusOf reports. Report is set once the run is done.
type RunStatus struct {
	State    string     `json:"state"`
	Progress Progress   `json:"progress"`
	Report   *APIReport `json:"report,omitempty"`
	// Plan is what the run was started to probe and skip, with its opt-ins.
	Plan *Plan `json:"plan,omitempty"`
}

type activeRun struct {
	nonce      string // the run's probe label value
	doneAt     time.Time
	meta       RunMeta
	ledger     ledger
	cancel     context.CancelFunc
	done       chan struct{}
	mu         sync.Mutex
	progress   Progress
	report     *APIReport
	cancelling atomic.Bool
}

// runs holds one run per key (a proxy id). The daemon's SEC-PROBE, the MCP
// tool and the panel's security_request all go through it, so a run started
// on one surface can be followed and cancelled from another, and a proxy
// never has two probes in flight. An entry stays after its run ends, holding
// the report, until the next run for that key replaces it.
var runs sync.Map // key -> *activeRun

// RunEnv is what StartRun gives the run: pass both into Config.
type RunEnv struct {
	Nonce    string // the probe label value; pass as Config.Nonce
	Progress func(Progress)
	Track    func(method, path string) func(status int, failed bool)
}

// RunFunc is the run StartRun drives: it must honour ctx and pass env's
// Progress and Track into its Config.
type RunFunc func(ctx context.Context, env RunEnv) *APIReport

// StartRun starts fn in the background under key. onProgress (may be nil) is
// called with every progress event; the returned channel closes when the run
// has ended and its report is available from RunStatusOf.
func StartRun(key string, meta RunMeta, fn RunFunc, onProgress func(Progress)) (<-chan struct{}, error) {
	ctx, cancel := context.WithCancel(context.Background())
	r := &activeRun{meta: meta, cancel: cancel, done: make(chan struct{}), nonce: newProbeNonce()}
	for {
		prev, loaded := runs.LoadOrStore(key, r)
		if !loaded {
			break
		}
		old := prev.(*activeRun)
		select {
		case <-old.done:
			if runs.CompareAndSwap(key, old, r) {
				goto started
			}
		default:
			cancel()
			return nil, ErrRunInProgress
		}
	}
started:
	go func() {
		defer close(r.done)
		defer cancel()
		rep := fn(ctx, RunEnv{Nonce: r.nonce, Track: r.track, Progress: func(p Progress) {
			p.Cancelling = r.cancelling.Load()
			r.mu.Lock()
			r.progress = p
			r.mu.Unlock()
			if onProgress != nil {
				onProgress(p)
			}
		}})
		r.mu.Lock()
		r.report = rep
		r.doneAt = time.Now()
		r.progress.Phase = "done"
		r.mu.Unlock()
	}()
	return r.done, nil
}

// CancelRun cancels the run under key and waits up to wait for it to end. It
// reports whether a running run was found, and whether it has ended.
func CancelRun(key string, wait time.Duration) (found, ended bool) {
	v, ok := runs.Load(key)
	if !ok {
		return false, false
	}
	r := v.(*activeRun)
	select {
	case <-r.done:
		return false, true
	default:
	}
	r.cancelling.Store(true)
	r.cancel()
	select {
	case <-r.done:
		return true, true
	case <-time.After(wait):
		return true, false
	}
}

// RunStatusOf reports the run under key.
func RunStatusOf(key string) RunStatus {
	v, ok := runs.Load(key)
	if !ok {
		return RunStatus{State: RunNone}
	}
	r := v.(*activeRun)
	r.mu.Lock()
	defer r.mu.Unlock()
	st := RunStatus{Progress: r.progress, Plan: r.meta.Plan}
	st.Progress.Cancelling = r.cancelling.Load()
	select {
	case <-r.done:
		st.State, st.Report = RunDone, r.withLedger(r.report)
	default:
		st.State = RunRunning
	}
	return st
}

// IsProbeLabel reports whether value is the probe label of the run under key:
// running, or ended within the grace (a page fetch can land just after). The
// proxy uses it to keep labelled requests out of incidents, error forwarding,
// flow history and recordings. A caller cannot hide its own traffic by sending
// the header: the value must be the live run's random nonce.
func IsProbeLabel(key, value string) bool {
	if value == "" {
		return false
	}
	v, ok := runs.Load(key)
	if !ok {
		return false
	}
	r := v.(*activeRun)
	if r.nonce != value {
		return false
	}
	select {
	case <-r.done:
		r.mu.Lock()
		defer r.mu.Unlock()
		return time.Since(r.doneAt) <= attributionGrace
	default:
		return true
	}
}
