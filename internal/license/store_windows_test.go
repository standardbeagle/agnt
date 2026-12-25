package license

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Windows refuses to replace or remove a file another process has open. The
// handle here is opened as a running agnt opens the license to read it.
func TestStore_WaitsForALicenseOpenElsewhere(t *testing.T) {
	for name, change := range map[string]func() error{
		"save":   func() error { return Save("new") },
		"remove": Remove,
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("XDG_STATE_HOME", t.TempDir())
			if err := Save("old"); err != nil {
				t.Fatal(err)
			}

			// Held throughout: an error, the license stays, and nothing is left over.
			reader, err := os.Open(statePath())
			if err != nil {
				t.Fatal(err)
			}
			err = change()
			if err == nil || !inUseElsewhere(err) {
				reader.Close()
				t.Fatalf("with the file open: got %v, want the error for a file in use", err)
			}
			if got, err := Load(); err != nil || got != "old" {
				t.Errorf("after a refused change: %q, %v", got, err)
			}
			if left, _ := filepath.Glob(filepath.Join(filepath.Dir(statePath()), "*.tmp")); len(left) > 0 {
				t.Errorf("left over: %v", left)
			}

			// Let go after a moment: the change waits for it.
			timer := time.AfterFunc(4*busyWait, func() { reader.Close() })
			defer timer.Stop()
			if err := change(); err != nil {
				t.Fatalf("after the reader let go: %v", err)
			}
			got, err := Load()
			if name == "save" && (err != nil || got != "new") || name == "remove" && err != ErrNoLicense {
				t.Errorf("after the change: %q, %v", got, err)
			}
		})
	}
}
