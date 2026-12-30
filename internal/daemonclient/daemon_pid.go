package daemonclient

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
)

// DaemonShutdownBudget bounds a daemon's own stop. Crawl runs reset their apps
// first: they have config.CrawlResetShutdownWindow, plus one grace for a reset
// hook that is stopped when the window ends. The next grace goes to the managed
// programs, which all get SIGTERM together. Every later step (scheduler,
// tunnels, browsers, proxies, state flush, goroutine wait) shares the last 15 s.
func DaemonShutdownBudget(grace time.Duration) time.Duration {
	if grace <= 0 {
		grace = config.DefaultGracefulTimeout
	}
	return config.CrawlResetShutdownWindow + grace + grace + 15*time.Second
}

// DaemonStopBound is how long a client waits for a stopping daemon to exit: its
// DaemonShutdownBudget under the configured graceful-timeout, plus slack. A
// client that waited less would start the next daemon while programs of the old
// one are still saving, and that start kills the old daemon.
func DaemonStopBound() time.Duration {
	grace := config.DefaultGracefulTimeout
	if cfg, err := config.LoadGlobalConfig(); err == nil {
		grace = cfg.Settings.GracefulTimeout
	}
	return DaemonShutdownBudget(grace) + 10*time.Second
}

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

// WaitForStoppingDaemon is for a caller that found nothing answering on
// socketPath and is about to start a daemon there. A daemon someone else asked
// to stop closes its listener first and then stops its processes, with its pid
// file still in place; the new daemon's start would kill it mid-stop. So while
// that process is alive and the socket is silent, this waits (the start itself
// waits too, but only 30s, less than a daemon's stop may take), until ctx ends or
// bound passes. A process still alive then is hung, or a stale pid file names an
// unrelated one: the caller goes on and the start deals with it as before.
//
// The daemon deletes its pid file once its processes have stopped, before it
// closes its tunnels, browsers and proxies. From then on nothing here can tell
// it from no daemon. The start still finds it by its command line, and kills it
// only if it takes another 30s.
func WaitForStoppingDaemon(ctx context.Context, socketPath string, bound time.Duration) {
	pid := DaemonPID(socketPath)
	if pid == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, bound)
	defer cancel()
	ticker := time.NewTicker(stopWaitPoll)
	defer ticker.Stop()
	for ProcessAlive(pid) && !IsRunning(socketPath) {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// CleanupZombieDaemonsAfterStop is CleanupZombieDaemons for a caller that is
// about to start or reach a daemon (the overlay's reconnect). It first gives a
// daemon that is still stopping up to bound to finish: killing it then orphans
// its work (models/races/daemon-replace-race.kdl).
//
// go-cli-server's own start-up checks wait as well, for at most 30s. A daemon
// may take longer than that (DaemonStopBound), so this wait comes first.
func CleanupZombieDaemonsAfterStop(socketPath string, bound time.Duration) int {
	if !IsRunning(socketPath) {
		WaitForStoppingDaemon(context.Background(), socketPath, bound)
		if IsRunning(socketPath) {
			// A daemon answers again (a restart finished): nothing to clean.
			return 0
		}
	}
	return CleanupZombieDaemons(socketPath)
}
