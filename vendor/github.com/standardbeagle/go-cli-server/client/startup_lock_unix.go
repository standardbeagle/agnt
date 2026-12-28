//go:build unix

package client

import (
	"errors"
	"os"
	"syscall"
)

func openStartupFile(lockPath string) (*os.File, error) {
	return os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
}

func lockStartupFile(f *os.File) error {
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return errStartupLockHeld
		}
		return err
	}
	return nil
}

func unlockStartupFile(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}

// releaseStartupLock removes the lock file and releases the lock. The file goes
// while the lock is still held, and only if it is the one that was locked, so a
// lock another client has taken since is left alone.
func releaseStartupLock(f *os.File, lockPath string) {
	if f == nil {
		return
	}
	if own, err := f.Stat(); err == nil {
		if info, err := os.Stat(lockPath); err == nil && os.SameFile(info, own) {
			_ = os.Remove(lockPath)
		}
	}
	_ = unlockStartupFile(f)
	f.Close()
}
