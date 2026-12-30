package socket

import (
	"context"
	"time"
)

// stopWait is how long a daemon that runs but does not answer may take to end by
// itself. It closes its socket first and then stops its processes, so until then
// it cannot be told from a hung one, and killing it leaves those processes
// running with nothing tracking them. A variable so tests can shorten it.
var stopWait = 30 * time.Second

// waitForStoppingDaemon waits until the daemon that ran as pid has ended, or
// something answers on its socket. It reports false when stopWait or ctx is over
// first.
func waitForStoppingDaemon(ctx context.Context, pid int, path string) bool {
	limit := time.NewTimer(stopWait)
	defer limit.Stop()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for isProcessRunning(pid) && !IsRunning(path) {
		select {
		case <-ctx.Done():
			return false
		case <-limit.C:
			return false
		case <-ticker.C:
		}
	}
	return true
}

// CleanupZombieDaemons kills the daemons of this socket that hang, and returns
// how many it killed. One that is still stopping gets time to end by itself, so
// this can take half a minute.
func CleanupZombieDaemons(socketPath string, processMatcher func(pid int) bool) int {
	return CleanupZombieDaemonsContext(context.Background(), socketPath, processMatcher)
}
