package license

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/standardbeagle/agnt/internal/pathutil"
)

// ErrNoLicense is returned by Load when no license blob is stored.
var ErrNoLicense = errors.New("license: no license installed")

// statePath returns the per-user license blob path under XDG state, honoring
// XDG_STATE_HOME and falling back to ~/.local/state (then the OS temp dir as a
// last resort) — matching firstRunStatePath / daemon.GetLogPath layout. The
// license is per-user, not per-project, so the path is fixed.
func statePath() string {
	stateHome := os.Getenv("XDG_STATE_HOME")
	if stateHome == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return filepath.Join(os.TempDir(), "agnt", "license.lk")
		}
		stateHome = filepath.Join(home, ".local", "state")
	}
	return filepath.Join(stateHome, "agnt", "license.lk")
}

// Save writes the license blob atomically (temp file + rename) at mode 600.
func Save(blob string) error {
	return writeAtomic(statePath(), []byte(strings.TrimSpace(blob)+"\n"))
}

// writeAtomic saves the license or device record in the private state directory.
func writeAtomic(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	pattern := strings.TrimSuffix(filepath.Base(path), ".lk") + "-*.tmp"
	return whenFree(func() error { return pathutil.ReplaceFile(path, pattern, b, 0o600, pathutil.SyncFile) })
}

// On Windows a file cannot be replaced or removed while another process has it
// open. A running agnt reads the license for a moment at a time, so half a
// second of retries is enough.
const (
	busyTries = 20
	busyWait  = 25 * time.Millisecond
)

// blocksOpenFiles is that rule; tests turn it on.
var blocksOpenFiles = runtime.GOOS == "windows"

// whenFree runs a replacement or removal, again for a while when the file is in
// use elsewhere.
func whenFree(change func() error) error {
	for try := 0; ; try++ {
		err := change()
		if err == nil || try == busyTries || !blocksOpenFiles || !inUseElsewhere(err) {
			return err
		}
		time.Sleep(busyWait)
	}
}

// inUseElsewhere reports the two errors Windows gives for that: access denied,
// and a sharing violation (32).
func inUseElsewhere(err error) bool {
	var code syscall.Errno
	return errors.Is(err, os.ErrPermission) || errors.As(err, &code) && code == 32
}

// Load reads the stored license blob. ErrNoLicense if none is installed.
func Load() (string, error) {
	b, err := os.ReadFile(statePath())
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", ErrNoLicense
		}
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}

// Remove deletes the stored license blob. Absent file is not an error.
func Remove() error {
	return removeFile(statePath())
}
