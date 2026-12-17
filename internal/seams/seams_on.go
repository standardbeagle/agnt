//go:build statewalk

package seams

import (
	"fmt"
	"sync"
	"time"
)

// Enabled is true only in a `-tags statewalk` build (the race drivers).
const Enabled = true

// Parked is one arrival at an armed point, held until Release.
type Parked struct {
	Point string
	Seq   int
	go_   chan struct{}
}

// Release lets the parked goroutine continue past its point.
func (p *Parked) Release() { close(p.go_) }

var (
	mu      sync.Mutex
	armed   = map[string]int{} // point -> arrivals still to park (-1: every arrival)
	arrived = make(chan *Parked, 64)
	seq     int
)

// At parks the caller when point is armed, until the driver releases it.
func At(point string) {
	mu.Lock()
	n, ok := armed[point]
	if !ok || n == 0 {
		mu.Unlock()
		return
	}
	if n > 0 {
		armed[point] = n - 1
	}
	seq++
	p := &Parked{Point: point, Seq: seq, go_: make(chan struct{})}
	mu.Unlock()
	arrived <- p
	<-p.go_
}

// Arm parks the next n arrivals at point (n < 0: every arrival until Disarm).
func Arm(point string, n int) {
	mu.Lock()
	armed[point] = n
	mu.Unlock()
}

// Disarm stops parking at point; arrivals already parked stay parked until released.
func Disarm(point string) {
	mu.Lock()
	delete(armed, point)
	mu.Unlock()
}

// Reset disarms every point.
func Reset() {
	mu.Lock()
	armed = map[string]int{}
	mu.Unlock()
}

// Outcome is how a step settled: it parked at an armed point, it ended, or neither within the
// window (blocked on something the model holds, such as a lock another actor holds while parked).
type Outcome struct {
	Parked  *Parked
	Ended   bool
	Blocked bool
}

func (o Outcome) String() string {
	switch {
	case o.Parked != nil:
		return "parked at " + o.Parked.Point
	case o.Ended:
		return "ended"
	default:
		return "blocked"
	}
}

// Settle waits until the step whose completion closes done either parks at an armed point, ends,
// or neither happens within window. Only one actor may be unparked at a time for the arrival to
// be attributed to it; the drivers keep it so.
func Settle(done <-chan struct{}, window time.Duration) Outcome {
	t := time.NewTimer(window)
	defer t.Stop()
	select {
	case p := <-arrived:
		return Outcome{Parked: p}
	case <-done:
		// A step can end after arriving at a point it was released from earlier; prefer a
		// pending arrival so it is never lost.
		select {
		case p := <-arrived:
			return Outcome{Parked: p}
		default:
		}
		return Outcome{Ended: true}
	case <-t.C:
		return Outcome{Blocked: true}
	}
}

// Expect settles and fails unless the step parked at point.
func Expect(done <-chan struct{}, point string, window time.Duration) (*Parked, error) {
	o := Settle(done, window)
	if o.Parked == nil || o.Parked.Point != point {
		return nil, fmt.Errorf("expected a park at %s, the step %s", point, o)
	}
	return o.Parked, nil
}
