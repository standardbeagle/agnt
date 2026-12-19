// Package wait bounds test failures while letting successful checks finish immediately.
package wait

import (
	"testing"
	"time"
)

type options struct {
	bound time.Duration
	show  func() string
}

// Option configures a single wait.
type Option func(*options)

// Within replaces the default ten-second timeout.
func Within(d time.Duration) Option { return func(o *options) { o.bound = d } }

// Show adds a diagnostic evaluated only on timeout.
func Show(state func() string) Option { return func(o *options) { o.show = state } }

func configure(opts []Option) options {
	o := options{bound: 10 * time.Second}
	for _, opt := range opts {
		opt(&o)
	}
	return o
}

func (o options) fail(t testing.TB, what string) {
	t.Helper()
	var detail string
	if o.show != nil {
		detail = "; last state: " + o.show()
	}
	t.Fatalf("timed out after %s waiting for %s%s", o.bound, what, detail)
}

// Until checks cond immediately and on the caller's goroutine throughout.
func Until(t testing.TB, what string, cond func() bool, opts ...Option) {
	t.Helper()
	Value(t, what, func() (struct{}, bool) { return struct{}{}, cond() }, opts...)
}

// Value returns the first successful observation without reading the state again.
// The deadline bounds polling. Each check must itself return promptly.
func Value[T any](t testing.TB, what string, check func() (T, bool), opts ...Option) T {
	t.Helper()
	o := configure(opts)
	deadline := time.Now().Add(o.bound)
	for delay := 50 * time.Microsecond; ; delay = min(2*delay, 10*time.Millisecond) {
		v, ok := check()
		if ok {
			return v
		}
		left := time.Until(deadline)
		if left <= 0 {
			o.fail(t, what)
			var zero T
			return zero
		}
		time.Sleep(min(delay, left))
	}
}

// For receives once. A closed, drained channel returns the zero value.
func For[T any](t testing.TB, what string, ch <-chan T, opts ...Option) T {
	t.Helper()
	o := configure(opts)
	select {
	case v := <-ch:
		return v
	default:
	}
	timer := time.NewTimer(o.bound)
	defer timer.Stop()
	select {
	case v := <-ch:
		return v
	case <-timer.C:
		o.fail(t, what)
		var zero T
		return zero
	}
}
