//go:build !windows

package sessionhost

import (
	"os"

	"golang.org/x/sys/unix"
)

// pollableMaster returns a non-blocking, poller-registered copy of the PTY
// master and closes the original.
//
// creack/pty's Open and Setsize reach the master through os.File.Fd, which
// switches the fd to blocking mode for good. A blocking os.File cannot
// interrupt an in-flight Read: Close only drops a reference, and close(2)
// runs when the parked read(2) returns. With readLoop parked on an idle
// child, Close therefore never closed the master, the slave was never hung
// up, the child never saw EOF or SIGHUP, and Done() stayed open forever. A
// pollable file's Close wakes the reader with ErrClosed and closes the fd.
func pollableMaster(f *os.File) (*os.File, error) {
	raw, err := f.SyscallConn()
	if err != nil {
		return nil, err
	}
	nfd := -1
	var dupErr error
	if err := raw.Control(func(fd uintptr) {
		nfd, dupErr = unix.FcntlInt(fd, unix.F_DUPFD_CLOEXEC, 0)
	}); err != nil {
		return nil, err
	}
	if dupErr != nil {
		return nil, dupErr
	}
	if err := unix.SetNonblock(nfd, true); err != nil {
		_ = unix.Close(nfd)
		return nil, err
	}
	// NewFile sees O_NONBLOCK and registers the fd with the runtime poller.
	nf := os.NewFile(uintptr(nfd), f.Name())
	_ = f.Close()
	return nf, nil
}
