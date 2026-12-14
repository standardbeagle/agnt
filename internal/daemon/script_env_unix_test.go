//go:build unix

package daemon

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/config"
	"github.com/stretchr/testify/require"
)

// A script's env block, and a project's stored secrets, add to the
// environment: they must not cost the script its PATH and HOME.
func TestScriptEnvAddsToTheDaemonEnvironment(t *testing.T) {
	// No t.Parallel: starts real processes.
	t.Setenv("AGNT_ENV_INHERITED", "from-daemon")
	t.Setenv("AGNT_ENV_OVERRIDDEN", "from-daemon")
	d := NewForTest(t, DaemonConfig{})
	dir := normalizePath(t.TempDir())
	out := filepath.Join(dir, "env.txt")
	cfg := &config.ScriptConfig{
		Run: `printf '%s|%s|%s|%s' "$AGNT_ENV_INHERITED" "$AGNT_ENV_OVERRIDDEN" "$AGNT_ENV_EXTRA" "$PATH" > env.tmp && mv env.tmp env.txt; sleep 30`,
		Env: map[string]string{"AGNT_ENV_EXTRA": "from-config", "AGNT_ENV_OVERRIDDEN": "from-config"},
	}
	require.NoError(t, d.StartScriptExplicit(t.Context(), "svc", cfg, dir, nil))
	var got []byte
	require.Eventually(t, func() bool {
		var err error
		got, err = os.ReadFile(out)
		return err == nil
	}, 10*time.Second, 10*time.Millisecond)
	require.Equal(t, "from-daemon|from-config|from-config|"+os.Getenv("PATH"), string(got))
}
