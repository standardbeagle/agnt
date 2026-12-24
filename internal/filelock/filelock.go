// Package filelock takes exclusive advisory locks on open files. The kernel
// drops a lock when its holder's file closes, process exit included, so a
// crashed or killed holder never leaves a stale lock to detect or clean up. The
// lock file itself stays on disk: removing it would let two processes hold
// locks on two files of one name.
package filelock

import "errors"

// ErrHeld is what TryLock returns while another open file holds the lock.
var ErrHeld = errors.New("the lock is held by another process")
