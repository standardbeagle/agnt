package daemon

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/shims"
	"github.com/stretchr/testify/require"
)

// A private daemon must not drop the shims of the one the user works with:
// they share one manifest.
func TestPrivateDaemonLeavesShims(t *testing.T) {
	for _, leave := range []bool{true, false} {
		t.Setenv("XDG_STATE_HOME", t.TempDir())
		require.NoError(t, shims.RecordInstall(t.TempDir(), t.TempDir(), "claude-1"))
		d := &Daemon{config: DaemonConfig{Private: leave}}
		d.sweepShimManifest()
		d.cleanupAllShims()
		kept := len(shims.LoadManifest().Projects) == 1
		require.Equal(t, leave, kept, "Private %v", leave)
	}
}
