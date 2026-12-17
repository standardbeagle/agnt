package mocks

import (
	"strings"
	"sync"
	"testing"
	"time"
)

// Scheduled work runs only when advance_time passes it, oldest first, with the
// clock pinned to each job's own time.
func TestAdvanceTimeRunsDueJobsInOrder(t *testing.T) {
	set := openWith(t, ServiceConfig{Name: "stripe"})
	srv := set.Server("stripe")
	start := set.Now()
	var saw []string
	at := func(d time.Duration) int64 { return start.Add(d).Unix() }
	srv.mu.Lock()
	for _, x := range []struct {
		d    time.Duration
		name string
	}{{48 * time.Hour, "second"}, {24 * time.Hour, "first"}, {96 * time.Hour, "later"}} {
		name, when := x.name, at(x.d)
		if err := srv.plan("", when, name, func() {
			if got := set.Now().Unix(); got != when {
				t.Errorf("%s ran with the clock at %d, want its own time %d", name, got, when)
			}
			saw = append(saw, name)
		}); err != nil {
			t.Fatal(err)
		}
	}
	srv.mu.Unlock()

	out, err := set.Trigger("stripe", "advance_time", map[string]any{"by": "3d"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(saw, ",") != "first,second" {
		t.Fatalf("ran %v, want first then second (later is not due)", saw)
	}
	if ran := out.(map[string]any)["ran"].(map[string][]string)["stripe"]; len(ran) != 2 {
		t.Errorf("the reply lists %v", ran)
	}
	if d := set.Now().Sub(start); d < 72*time.Hour || d > 72*time.Hour+time.Minute {
		t.Errorf("the clock moved %s, want 72h", d)
	}
	if _, err := set.Trigger("stripe", "advance_time", map[string]any{"by": 86400.0}); err != nil {
		t.Fatal(err)
	}
	if strings.Join(saw, ",") != "first,second,later" {
		t.Fatalf("ran %v after the second advance", saw)
	}
	srv.mu.Lock()
	err = srv.plan("", at(120*time.Hour), "pending", func() { t.Error("ran after reset") })
	srv.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	set.Reset(0)
	if len(srv.jobs) != 0 {
		t.Error("reset keeps scheduled jobs")
	}
}

func TestAdvanceTimeRefusals(t *testing.T) {
	adv := false
	set, err := Open(Options{NoListen: true, Seed: 1, Services: []ServiceConfig{{Name: "stripe"}}, Advanced: func() bool { return adv }})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(set.Close)
	if _, err := set.Trigger("stripe", "advance_time", map[string]any{"by": "1d"}); err == nil || !strings.Contains(err.Error(), "Pro") {
		t.Errorf("free tier: %v", err)
	}
	adv = true
	for _, by := range []any{nil, "soon", "-1h", 0.0, 1.5, "0d", "2000d"} {
		if _, err := set.Trigger("stripe", "advance_time", map[string]any{"by": by}); err == nil {
			t.Errorf("by %v was accepted", by)
		}
	}
	for by, want := range map[string]time.Duration{"36h": 36 * time.Hour, "3d": 72 * time.Hour, "1d12h": 36 * time.Hour} {
		if d, err := parseBy(by); err != nil || d != want {
			t.Errorf("parseBy(%q) = %s, %v", by, d, err)
		}
	}
}

// A full schedule refuses new work rather than dropping it.
func TestScheduleFullIsLoud(t *testing.T) {
	set := openWith(t, ServiceConfig{Name: "stripe"})
	srv := set.Server("stripe")
	srv.mu.Lock()
	defer srv.mu.Unlock()
	for i := 0; i < maxJobs; i++ {
		if err := srv.plan("", 1, "x", func() {}); err != nil {
			t.Fatal(err)
		}
	}
	if err := srv.plan("", 1, "x", func() {}); err != errScheduleFull {
		t.Fatalf("plan past the limit: %v", err)
	}
}

func TestAdvanceTimeConcurrentMoves(t *testing.T) {
	set := openWith(t, ServiceConfig{Name: "stripe"})
	srv := set.Server("stripe")
	start := set.Now()
	var moves sync.WaitGroup
	entered, release := make(chan struct{}), make(chan struct{})
	srv.mu.Lock()
	err := srv.plan("", start.Add(time.Hour).Unix(), "hold pin", func() { close(entered); <-release })
	srv.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	moves.Add(1)
	go func() { defer moves.Done(); set.moveClock(24 * time.Hour) }()
	<-entered
	from := make(chan time.Time, 1)
	go func() { f, _, _ := set.moveClock(time.Hour); from <- f }()
	// Give the second move time to read a stale pin if moves can overlap.
	time.Sleep(50 * time.Millisecond)
	close(release)
	moves.Wait()
	if got := <-from; got.Before(start.Add(24 * time.Hour)) {
		t.Fatalf("second move started at %v during first move", got)
	}
}
