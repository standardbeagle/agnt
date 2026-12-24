package daemonclient

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// DaemonStopBound is how long a stopping daemon may take to exit: its graceful
// stop is bounded at 20s (runDaemonStart's shutdown context), plus slack.
const DaemonStopBound = 30 * time.Second

// DaemonPID returns the pid the daemon on socketPath recorded in its pid file
// (<socket>.pid, written by go-cli-server's socket manager on every platform),
// or 0 when there is none, it does not parse, or no such process is visible here
// (a stale file, or a daemon in another pid namespace): that pid would say "gone"
// of a daemon still answering.
//
// Read it before asking the daemon to stop: the daemon closes its listener
// first and keeps running while it stops its processes, browsers and proxies,
// so only its process exiting says it is gone (WaitForDaemonExit).
func DaemonPID(socketPath string) int {
	data, err := os.ReadFile(socketPath + ".pid")
	if err != nil {
		return 0
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || pid <= 0 {
		return 0
	}
	// A daemon running inside this very process (an in-process test daemon)
	// cannot be waited for by its pid: this process outlives its stop.
	if pid == os.Getpid() || !ProcessAlive(pid) {
		return 0
	}
	return pid
}

// OldDaemonGone is the one rule for "the daemon that was asked to stop is
// gone": its process, whose pid was read before the request, has exited.
//
// The socket says nothing about that process. It closes seconds before the
// process exits, and any client may open it again right after with a new
// daemon, so a caller that waited for it to stay silent reported a stopped
// daemon as still running (models/races/daemon-replace-race.kdl). Only when the
// pid is unknown (0) is a silent socket the best answer there is.
func OldDaemonGone(pid int, alive func(pid int) bool, answers func() bool) bool {
	if pid > 0 {
		return !alive(pid)
	}
	return !answers()
}

// WaitForDaemonExit waits for the daemon that ran as pid on socketPath (from
// DaemonPID, read before it was asked to stop) to be gone, by OldDaemonGone. It
// gives up when ctx ends or after bound. Nothing may start a daemon on the
// socket before it returns nil: the start kills the old one mid-stop.
func WaitForDaemonExit(ctx context.Context, socketPath string, pid int, bound time.Duration) error {
	deadline := time.NewTimer(bound)
	defer deadline.Stop()
	ticker := time.NewTicker(stopWaitPoll)
	defer ticker.Stop()
	for !OldDaemonGone(pid, ProcessAlive, func() bool { return IsRunning(socketPath) }) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-deadline.C:
			return fmt.Errorf("the old daemon is still running on %s %s after it was asked to stop", socketPath, bound)
		case <-ticker.C:
		}
	}
	return nil
}

// stopWaitPoll is how often a stopping daemon is checked again. A variable so
// tests can shorten it.
var stopWaitPoll = 100 * time.Millisecond

// CleanupZombieDaemonsAfterStop is CleanupZombieDaemons for a caller that is
// about to start or reach a daemon (the overlay's reconnect). A daemon that has
// closed its socket while its process still runs is usually stopping, not a
// zombie: it closes its listener first and then stops its processes, browsers
// and proxies. Killing it then orphans that work (models/races/daemon-replace-race.kdl).
// So while the recorded daemon process is alive and its socket does not answer,
// this waits up to bound for the process to exit, and only then runs the zombie
// cleanup. A daemon still alive after bound is hung and is cleaned up as before.
//
// go-cli-server's own start-up check (checkExisting) still kills such a daemon
// when a new daemon starts during the window; that path is upstream
// (standardbeagle/go-cli-server#4).
func CleanupZombieDaemonsAfterStop(socketPath string, bound time.Duration) int {
	if pid := DaemonPID(socketPath); pid > 0 && ProcessAlive(pid) && !IsRunning(socketPath) {
		deadline := time.Now().Add(bound)
		for time.Now().Before(deadline) && ProcessAlive(pid) && !IsRunning(socketPath) {
			time.Sleep(stopWaitPoll)
		}
		if IsRunning(socketPath) {
			// A daemon answers again (a restart finished): nothing to clean.
			return 0
		}
	}
	return CleanupZombieDaemons(socketPath)
}
