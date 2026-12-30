package main

import (
	"context"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

type captureWriter struct {
	mu    sync.Mutex
	buf   []byte
	wrote chan struct{}
}

func newCaptureWriter() *captureWriter {
	return &captureWriter{wrote: make(chan struct{}, 1)}
}

func (c *captureWriter) Write(p []byte) (int, error) {
	c.mu.Lock()
	c.buf = append(c.buf, p...)
	c.mu.Unlock()
	select {
	case c.wrote <- struct{}{}:
	default:
	}
	return len(p), nil
}

func (c *captureWriter) string() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return string(c.buf)
}

// The timing tests run in a synctest bubble: the injector's timers and the
// test's sleeps follow one fake clock, so a stalled runner cannot open a quiet
// window. A write that never comes fails the test as a bubble deadlock.

// TestInjectAfterFirstOutputThenQuiet: the message is written once the agent
// has produced output and then gone quiet for the settle window.
func TestInjectAfterFirstOutputThenQuiet(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const settle = 30 * time.Millisecond
		pulse := make(chan struct{}, 1)
		cw := newCaptureWriter()
		go injectInitialStdin(context.Background(), cw, []byte("ctx-msg"), pulse, settle)

		start := time.Now()
		pulse <- struct{}{} // first sign of life
		<-cw.wrote
		if got := time.Since(start); got != settle {
			t.Fatalf("injected %v after the output, want %v", got, settle)
		}
		if cw.string() != "ctx-msg" {
			t.Fatalf("got %q", cw.string())
		}
	})
}

// TestInjectDefersWhileOutputContinues: continuing output keeps resetting the
// quiet window, so nothing is injected mid-render.
func TestInjectDefersWhileOutputContinues(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const settle = 60 * time.Millisecond
		pulse := make(chan struct{}, 1)
		cw := newCaptureWriter()
		go injectInitialStdin(context.Background(), cw, []byte("x"), pulse, settle)

		// Keep the agent "rendering" for 150ms (longer than settle).
		var lastPulse time.Time
		for i := 0; i <= 10; i++ {
			if i > 0 {
				time.Sleep(15 * time.Millisecond)
			}
			pulse <- struct{}{}
			lastPulse = time.Now()
			synctest.Wait()
			if cw.string() != "" {
				t.Fatal("injected while output was still flowing")
			}
		}
		// Now quiet — it should inject one full window after the last output.
		<-cw.wrote
		if got := time.Since(lastPulse); got != settle {
			t.Fatalf("injected %v after the last output, want %v", got, settle)
		}
	})
}

// TestInjectSilentAgentFallback: with no output at all, the ceiling delivers
// the message best-effort.
func TestInjectSilentAgentFallback(t *testing.T) {
	old := maxStdinReadyWait
	maxStdinReadyWait = 40 * time.Millisecond
	defer func() { maxStdinReadyWait = old }()

	synctest.Test(t, func(t *testing.T) {
		pulse := make(chan struct{}, 1) // never pulsed
		cw := newCaptureWriter()
		start := time.Now()
		go injectInitialStdin(context.Background(), cw, []byte("silent"), pulse, time.Second)

		<-cw.wrote
		if got := time.Since(start); got != maxStdinReadyWait {
			t.Fatalf("injected after %v, want the %v ceiling", got, maxStdinReadyWait)
		}
		if cw.string() != "silent" {
			t.Fatalf("got %q", cw.string())
		}
	})
}

// TestInjectCancelledContextNoWrite: a cancelled context suppresses injection.
func TestInjectCancelledContextNoWrite(t *testing.T) {
	pulse := make(chan struct{}, 1)
	cw := newCaptureWriter()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	injectInitialStdin(ctx, cw, []byte("nope"), pulse, 10*time.Millisecond)
	if cw.string() != "" {
		t.Fatalf("wrote despite cancelled context: %q", cw.string())
	}
}

// TestActivityPulseNonBlocking: the pulse writer never blocks even when the
// channel is full, and reports the full byte count.
func TestActivityPulseNonBlocking(t *testing.T) {
	ch := make(chan struct{}, 1)
	p := newActivityPulse(ch)
	for i := 0; i < 100; i++ {
		n, err := p.Write([]byte("data"))
		if err != nil || n != 4 {
			t.Fatalf("Write = %d, %v", n, err)
		}
	}
	// Empty writes do not pulse.
	if n, _ := p.Write(nil); n != 0 {
		t.Fatalf("empty Write should report 0, got %d", n)
	}
}
