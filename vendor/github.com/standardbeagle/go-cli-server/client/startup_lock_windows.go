//go:build windows

package client

import (
	"errors"
	"os"
	"time"

	"golang.org/x/sys/windows"
)

// startupFileRemovalWait bounds how long openStartupFile waits for another
// client's removal of the lock file, which takes well under a millisecond.
const startupFileRemovalWait = time.Second

// openStartupFile opens the lock file, creating it if needed. While another
// client is removing it (releaseStartupLock), Windows refuses to open it with a
// sharing violation or "access denied", so those are tried again. One that lasts
// is a real fault, such as missing permissions, and is returned.
func openStartupFile(lockPath string) (*os.File, error) {
	deadline := time.Now().Add(startupFileRemovalWait)
	for {
		f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR, 0o600)
		if err == nil {
			return f, nil
		}
		beingRemoved := errors.Is(err, windows.ERROR_SHARING_VIOLATION) || errors.Is(err, windows.ERROR_ACCESS_DENIED)
		if !beingRemoved || time.Now().After(deadline) {
			return nil, err
		}
		time.Sleep(time.Millisecond)
	}
}

func lockStartupFile(f *os.File) error {
	var overlapped windows.Overlapped
	err := windows.LockFileEx(
		windows.Handle(f.Fd()),
		windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY,
		0,
		1,
		0,
		&overlapped,
	)
	if err == nil {
		return nil
	}
	if errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		return errStartupLockHeld
	}
	return err
}

func unlockStartupFile(f *os.File) error {
	var overlapped windows.Overlapped
	return windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, &overlapped)
}

// releaseStartupLock releases the lock and removes the lock file. Windows does
// not remove an open file, so this handle is closed first. For the same reason
// the removal fails, harmlessly, when another client has the file open: its lock
// is never taken away.
func releaseStartupLock(f *os.File, lockPath string) {
	if f == nil {
		return
	}
	_ = unlockStartupFile(f)
	f.Close()
	_ = os.Remove(lockPath)
}
