//go:build !windows

package browser

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// TestCheckVersionAt_WrapperChildHoldingStdoutDoesNotHang is the regression for
// the version probe outliving its timeout. The fake "chrome" is a wrapper
// script that prints its version and exits, leaving a background child that
// inherited stdout. Without cmd.WaitDelay the probe returns only when that
// child ends, ten minutes later.
func TestCheckVersionAt_WrapperChildHoldingStdoutDoesNotHang(t *testing.T) {
	dir := t.TempDir()
	chrome := filepath.Join(dir, "chrome")
	pidFile := filepath.Join(dir, "child")
	script := "#!/bin/sh\nsleep 600 &\necho $! >'" + pidFile + "'\necho 'Chromium 121.0.6167.85'\nexit 0\n"
	if err := os.WriteFile(chrome, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	probed := make(chan *VersionInfo, 1)
	t.Cleanup(func() {
		raw, err := os.ReadFile(pidFile)
		if err != nil {
			t.Fatal(err)
		}
		child, err := strconv.Atoi(strings.TrimSpace(string(raw)))
		if err != nil {
			t.Fatal(err)
		}
		_ = syscall.Kill(child, syscall.SIGKILL)
	})
	go func() { probed <- CheckVersionAt(chrome) }()

	info := wait.For(t, "the version probe to return while the wrapper's child holds stdout", probed, wait.Within(lifecycleCeiling))
	if info.FullVersion != "121.0.6167.85" || info.MajorVersion != 121 {
		t.Errorf("version = %q (major %d), want what the wrapper printed before exiting", info.FullVersion, info.MajorVersion)
	}
}
