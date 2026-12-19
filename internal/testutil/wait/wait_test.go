package wait

import (
	"fmt"
	"testing"
	"testing/synctest"
	"time"
)

type recorder struct {
	testing.TB
	failure string
}

func (r *recorder) Fatalf(format string, args ...any) { r.failure = fmt.Sprintf(format, args...) }

func TestWait(t *testing.T) {
	t.Run("immediate", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			start := time.Now()
			Until(t, "ready", func() bool { return true }, Show(func() string { t.Fatal("unexpected diagnostic"); return "" }))
			if !time.Now().Equal(start) {
				t.Fatal("ready condition slept")
			}
		})
	})
	t.Run("backoff", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			last := time.Now()
			delay := 50 * time.Microsecond
			n := 0
			got := Value(t, "counter", func() (int, bool) {
				now := time.Now()
				if n > 0 {
					if now.Sub(last) != delay {
						t.Fatalf("interval %v, want %v", now.Sub(last), delay)
					}
					delay = min(delay*2, 10*time.Millisecond)
				}
				last = now
				n++
				return n, n == 12
			})
			if got != 12 {
				t.Fatalf("got %d", got)
			}
		})
	})
	t.Run("receive", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			ch := make(chan int)
			go func() { ch <- 42; close(ch) }()
			if For(t, "send", ch) != 42 || For(t, "close", ch) != 0 {
				t.Fatal("wrong channel value")
			}
			ready := make(chan int, 1)
			ready <- 7
			if For(t, "buffer", ready, Within(0)) != 7 {
				t.Fatal("missed buffered value")
			}
		})
	})
	t.Run("timeout", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			r := &recorder{TB: t}
			n := 0
			start := time.Now()
			Until(r, "counter", func() bool { n++; return false }, Within(125*time.Microsecond), Show(func() string { return fmt.Sprint(n) }))
			if time.Since(start) != 125*time.Microsecond || r.failure != "timed out after 125µs waiting for counter; last state: 3" {
				t.Fatalf("after %v: %s", time.Since(start), r.failure)
			}
			start = time.Now()
			For(r, "send", (<-chan int)(nil))
			if time.Since(start) != 10*time.Second || r.failure != "timed out after 10s waiting for send" {
				t.Fatalf("after %v: %s", time.Since(start), r.failure)
			}
		})
	})
}
