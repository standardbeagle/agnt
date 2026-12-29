//go:build !windows && !js

package license

import (
	"os"

	"golang.org/x/sys/unix"
)

// exclusive waits for the file's lock. Closing the file releases it, also when
// the process dies.
func exclusive(f *os.File) error { return unix.Flock(int(f.Fd()), unix.LOCK_EX) }
