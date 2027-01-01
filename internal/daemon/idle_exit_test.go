package daemon

import (
	"net"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

func TestIdleExitFor_IsOnForIsolatedSocketsOnlyUnlessTheEnvSaysOtherwise(t *testing.T) {
	none := func(string) string { return "" }
	env := func(v string) func(string) string {
		return func(k string) string {
			if k == IdleExitEnv {
				return v
			}
			return ""
		}
	}
	cases := []struct {
		name   string
		socket string
		getenv func(string) string
		want   time.Duration
	}{
		{"isolated default", "/tmp/agnt-ws-demo-1000/d.sock", none, DefaultIsolatedIdleExit},
		{"shared default", protocol.PlatformSocketPath(), none, 0},
		{"env on shared", protocol.PlatformSocketPath(), env("2h"), 2 * time.Hour},
		{"env off isolated", "/tmp/x/d.sock", env("off"), 0},
		{"env zero isolated", "/tmp/x/d.sock", env("0"), 0},
	}
	for _, c := range cases {
		got, err := IdleExitFor(c.socket, c.getenv)
		if err != nil || got != c.want {
			t.Errorf("%s: IdleExitFor = %v, %v; want %v", c.name, got, err, c.want)
		}
	}
	if _, err := IdleExitFor("/tmp/x/d.sock", env("soon")); err == nil {
		t.Error("a bad duration should be refused")
	}
}

func TestIdleClock_ExitsOnlyAfterAWholeIdleSpanAndAnyUseRestartsIt(t *testing.T) {
	c := idleClock{after: 30 * time.Minute}
	t0 := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	if c.observe(t0, false) {
		t.Fatal("first idle observation exited")
	}
	if c.observe(t0.Add(29*time.Minute), false) {
		t.Fatal("exited before the idle span")
	}
	if c.observe(t0.Add(29*time.Minute+30*time.Second), true) {
		t.Fatal("exited while busy")
	}
	if c.observe(t0.Add(45*time.Minute), false) {
		t.Fatal("use did not restart the span")
	}
	if !c.observe(t0.Add(75*time.Minute+time.Second), false) {
		t.Fatal("did not exit after a whole idle span")
	}
}

func TestIdleCheckInterval_IsBounded(t *testing.T) {
	for after, want := range map[time.Duration]time.Duration{
		time.Second: time.Second, 30 * time.Second: 3 * time.Second, 30 * time.Minute: time.Minute,
	} {
		if got := idleCheckInterval(after); got != want {
			t.Errorf("idleCheckInterval(%v) = %v, want %v", after, got, want)
		}
	}
}

func TestDaemon_AnIsolatedDaemonWithNoClientCallsOnIdleAndAConnectedClientHoldsIt(t *testing.T) {
	t.Parallel()
	sock := shortSockPath(t)
	d := New(DaemonConfig{SocketPath: sock, MaxClients: 10, WriteTimeout: 5 * time.Second, IdleExit: 300 * time.Millisecond, periods: periods{idleCheck: 20 * time.Millisecond}})
	idle := make(chan struct{})
	d.SetOnIdle(func() { close(idle) })
	if err := d.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = d.Stop(t.Context()) })

	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	// Wait until the hub counts the client, then hold it past the idle time.
	wait.Until(t, "hub to count client", func() bool { return d.hub.ClientCount() != 0 }, wait.Within(5*time.Second))
	select {
	case <-idle:
		t.Fatal("went idle with a client connected")
	case <-time.After(900 * time.Millisecond):
	}
	_ = conn.Close()
	select {
	case <-idle:
	case <-time.After(10 * time.Second):
		t.Fatal("never went idle after the client left")
	}
}
