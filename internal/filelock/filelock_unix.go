//go:build !windows

package filelock

import (
	"errors"
	"os"
	"syscall"
)

// TryLock takes the lock on f without waiting, or returns ErrHeld. The lock
// belongs to the open file description.
func TryLock(f *os.File) error {
	err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return ErrHeld
	}
	return err
}

// Unlock releases the lock on f.
func Unlock(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}
