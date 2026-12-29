package license

import (
	"os"

	"golang.org/x/sys/windows"
)

// exclusive waits for the file's lock. Closing the file releases it, also when
// the process dies.
func exclusive(f *os.File) error {
	return windows.LockFileEx(windows.Handle(f.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, &windows.Overlapped{})
}
