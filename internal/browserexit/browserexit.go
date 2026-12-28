// Package browserexit records how a browser process ended when nobody asked
// it to, and keeps that record readable for a bounded time after the process
// is gone. It is shared by internal/browser (BROWSER) and internal/chromedp
// (AUTOMATION), whose managers otherwise drop a browser's entry the moment it
// is gone.
package browserexit

import (
	"os"
	"strings"
	"sync"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
)

// Record is how a browser process ended without a requested stop.
type Record struct {
	At time.Time
	// ExitCode is the process exit code, or -1 when it was ended by a signal
	// or its status could not be read.
	ExitCode int
	// Status is the OS's description: "exit status 3", "signal: segmentation
	// fault", or why no status is available.
	Status string
	// Crashed is false only for a clean (code 0) exit nobody asked for, such
	// as the user closing a headed browser's last window.
	Crashed bool
	// StderrTail is the end of what the browser wrote to stderr, possibly
	// empty.
	StderrTail string
}

// FromProcessState builds a Record from a reaped process. ps is nil when the
// wait itself failed; waitErr then supplies the status.
func FromProcessState(ps *os.ProcessState, waitErr error, at time.Time, stderrTail string) Record {
	r := Record{At: at, ExitCode: -1, Crashed: true, StderrTail: stderrTail}
	switch {
	case ps != nil:
		r.ExitCode = ps.ExitCode()
		r.Status = ps.String()
		if ps.Exited() {
			// Names a Windows status code, which is how a crash looks there.
			r.Status = "exit status " + platform.FormatExitCode(r.ExitCode)
		}
		r.Crashed = !ps.Success()
	case waitErr != nil:
		r.Status = "wait failed: " + waitErr.Error()
	default:
		r.Status = "exit status unknown"
	}
	return r
}

// Describe is the one-line form STATUS and LIST report:
// "crashed: exit status 3" or "exited unexpectedly: exit status 0".
func (r Record) Describe() string {
	if r.Crashed {
		return "crashed: " + r.Status
	}
	return "exited unexpectedly: " + r.Status
}

// StateName is what STATUS and LIST report as the state of an ended browser
// that has an exit record.
func (r Record) StateName() string {
	if r.Crashed {
		return "crashed"
	}
	return "exited"
}

// Tail is an io.Writer that keeps only the last bytes written to it, for
// capturing the end of a long-running process's stderr. Safe for concurrent
// use.
type Tail struct {
	mu        sync.Mutex
	buf       []byte
	max       int
	truncated bool
}

// DefaultTailBytes bounds a captured stderr tail.
const DefaultTailBytes = 4096

// maxTailLines bounds how many lines String returns.
const maxTailLines = 20

// NewTail returns a Tail keeping at most max bytes.
func NewTail(max int) *Tail {
	if max <= 0 {
		max = DefaultTailBytes
	}
	return &Tail{max: max}
}

// Write keeps the newest bytes and drops the oldest past the bound.
func (t *Tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	n := len(p)
	if len(p) >= t.max {
		p = p[len(p)-t.max:]
		t.buf = t.buf[:0]
		t.truncated = true
	} else if over := len(t.buf) + len(p) - t.max; over > 0 {
		t.buf = append(t.buf[:0], t.buf[over:]...)
		t.truncated = true
	}
	t.buf = append(t.buf, p...)
	return n, nil
}

// String returns the last whole lines held, at most maxTailLines of them. A
// line cut by the byte bound is dropped rather than reported half.
func (t *Tail) String() string {
	if t == nil {
		return ""
	}
	t.mu.Lock()
	s := string(t.buf)
	truncated := t.truncated
	t.mu.Unlock()
	if truncated {
		if i := strings.IndexByte(s, '\n'); i >= 0 {
			s = s[i+1:]
		}
	}
	s = strings.TrimRight(s, "\r\n")
	lines := strings.Split(s, "\n")
	if len(lines) > maxTailLines {
		lines = lines[len(lines)-maxTailLines:]
	}
	return strings.Join(lines, "\n")
}

// Tombstones keeps the entries of browsers that ended without being asked
// to, so STATUS and LIST can report how they ended ("crashed: …") instead of
// "not found". Retention is bounded by age and by count, oldest out first, so
// a crash loop cannot grow it. A mutex rather than a sync.Map: eviction needs
// an order, and the registry is touched only when a browser dies or a status
// is read.
type Tombstones[T comparable] struct {
	mu      sync.Mutex
	ttl     time.Duration
	max     int
	now     func() time.Time
	entries map[string]tombstone[T]
}

type tombstone[T comparable] struct {
	v  T
	at time.Time
}

// Default retention for a browser exit record.
const (
	DefaultTombstoneTTL = 15 * time.Minute
	DefaultTombstoneMax = 32
)

// NewTombstones returns a registry keeping each entry for ttl, and at most max
// entries.
func NewTombstones[T comparable](ttl time.Duration, max int) *Tombstones[T] {
	return &Tombstones[T]{ttl: ttl, max: max, now: time.Now, entries: map[string]tombstone[T]{}}
}

func (t *Tombstones[T]) pruneLocked() {
	now := t.now()
	for id, e := range t.entries {
		if now.Sub(e.at) >= t.ttl {
			delete(t.entries, id)
		}
	}
	for len(t.entries) > t.max {
		oldestID, oldest := "", time.Time{}
		for id, e := range t.entries {
			if oldestID == "" || e.at.Before(oldest) {
				oldestID, oldest = id, e.at
			}
		}
		delete(t.entries, oldestID)
	}
}

// Put records v under id, replacing any earlier entry for that id.
func (t *Tombstones[T]) Put(id string, v T) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.entries[id] = tombstone[T]{v: v, at: t.now()}
	t.pruneLocked()
}

// Get returns the live entry for id.
func (t *Tombstones[T]) Get(id string) (T, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.pruneLocked()
	e, ok := t.entries[id]
	return e.v, ok
}

// CompareAndDelete removes id only while it still holds v.
func (t *Tombstones[T]) CompareAndDelete(id string, v T) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if e, ok := t.entries[id]; ok && e.v == v {
		delete(t.entries, id)
		return true
	}
	return false
}

// Delete removes id.
func (t *Tombstones[T]) Delete(id string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.entries, id)
}

// DeleteFunc removes every entry for which drop returns true.
func (t *Tombstones[T]) DeleteFunc(drop func(id string, v T) bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for id, e := range t.entries {
		if drop(id, e.v) {
			delete(t.entries, id)
		}
	}
}

// Snapshot returns the live entries, keyed by id.
func (t *Tombstones[T]) Snapshot() map[string]T {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.pruneLocked()
	out := make(map[string]T, len(t.entries))
	for id, e := range t.entries {
		out[id] = e.v
	}
	return out
}
