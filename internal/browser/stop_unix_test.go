//go:build !windows

package browser

import (
	"context"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// saveOnSIGTERM makes the fake browser write path on SIGTERM and exit, as Chrome
// writes its profile. path+".ready" says the handler is in place.
func saveOnSIGTERM(path string) {
	if path == "" {
		return
	}
	asked := make(chan os.Signal, 1)
	signal.Notify(asked, syscall.SIGTERM)
	_ = os.WriteFile(path+".ready", nil, 0o600)
	<-asked
	_ = os.WriteFile(path, nil, 0o600)
	os.Exit(0)
}

func TestStop_LetsTheBrowserWriteItsProfile(t *testing.T) {
	saved := filepath.Join(t.TempDir(), "saved")
	t.Setenv(fakeBrowserSaves, saved)
	b := fakeBrowser(t, Config{})
	if err := b.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	wait.Until(t, "the browser to be ready", func() bool { _, err := os.Stat(saved + ".ready"); return err == nil })
	if err := stop(t, b); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(saved); err != nil {
		t.Fatalf("the browser was killed at once: %v", err)
	}
	if b.State() != StateStopped {
		t.Errorf("state = %s, want stopped", b.State())
	}
}
