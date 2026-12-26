//go:build !windows

package daemon

import (
	"os/exec"
	"time"

	"github.com/standardbeagle/agnt/internal/platform"
)

// configureHookProcessGroup starts the hook in its own process group and stops
// the whole group on context cancellation (timeout): SIGTERM, grace, SIGKILL.
// The default CommandContext cancel kills only the direct child (the shell), at
// once, orphaning hook grandchildren — which violates the repo's process-group
// containment invariant.
func configureHookProcessGroup(c *exec.Cmd, grace time.Duration) {
	platform.StopGroupOnCancel(c, grace)
}
