package daemonclient

import (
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
// or 0 when there is none or it does not parse.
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
	if pid == os.Getpid() {
		return 0
	}
	return pid
}

// daemonGone reports whether the daemon on socketPath has stopped: nothing
// accepts on the socket and its process (pid, 0 when unknown) has exited.
func daemonGone(socketPath string, pid int) bool {
	if IsRunning(socketPath) {
		return false
	}
	return pid <= 0 || !ProcessAlive(pid)
}
