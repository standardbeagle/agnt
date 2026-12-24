package daemon

import (
	"fmt"
	"log"
)

// onSocketRestored reports that something deleted this daemon's socket while it
// was running. The hub puts it back (go-cli-server socket.Manager.Restore);
// without that, clients say "not running" and start a second daemon beside this
// one. A temp cleaner did it on 2026-12-22.
func (d *Daemon) onSocketRestored(err error) {
	path := d.hub.SocketPath()
	level, event := "warning", "socket_restored"
	msg := fmt.Sprintf("something deleted the daemon's socket %s while it was running, probably a temp cleaner; it has been put back", path)
	if err != nil {
		level, event = "error", "socket_restore_failed"
		msg = fmt.Sprintf("something deleted the daemon's socket %s while it was running and it cannot be put back, so agnt commands cannot reach this daemon; still trying: %v", path, err)
	}
	log.Print(msg)
	d.daemonStartupLog(level, event, msg)
}
