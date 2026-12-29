package socket

import (
	"errors"
	"net"
	"os"
)

// Restore puts back the socket or PID file of a running hub after something
// else deleted it. A temp cleaner does that: neither file is written again
// after startup, so both look abandoned, and nothing stops the delete while the
// hub is running. The hub then keeps running, and holding its processes and
// ports, where no client can find or stop it.
//
// When the socket is gone it returns the replacement listener. The previous
// one is left open for the caller to close once it accepts on the new one, and
// will not unlink the path when it is closed. When only the PID file was gone
// it is rewritten. A nil listener and nil error mean there is nothing to accept
// on that was not already being accepted on.
//
// It never takes the path from another hub: a socket that exists is left
// alone, whoever owns it.
func (sm *Manager) Restore() (net.Listener, error) {
	sm.mu.Lock()
	defer sm.mu.Unlock()
	if !sm.owned {
		return nil, nil // never bound, or closed
	}

	if _, err := os.Lstat(sm.config.Path); err == nil {
		if _, err := os.Lstat(sm.pidFile); errors.Is(err, os.ErrNotExist) {
			return nil, sm.writePIDFile()
		}
		return nil, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}

	// Closing a listener made by net.Listen unlinks its path, which is about to
	// be the new socket's.
	if l, ok := sm.listener.(*net.UnixListener); ok {
		l.SetUnlinkOnClose(false)
	}
	return sm.bind()
}
