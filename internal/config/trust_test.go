package config

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestProjectApproval(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	path := filepath.Join(dir, AgntConfigFileName)
	_, err := LoadAllowedConfig(dir)
	require.NoError(t, err)
	require.Error(t, SetProjectAllowed(dir, true))
	require.NoError(t, os.WriteFile(path, []byte("scripts {}"), 0600))
	require.NoError(t, SetProjectAllowed(dir, true))
	if runtime.GOOS != "windows" {
		record, err := trustPath(dir)
		require.NoError(t, err)
		for p, mode := range map[string]os.FileMode{record: 0600, filepath.Dir(record): 0700} {
			info, err := os.Stat(p)
			require.NoError(t, err)
			require.Equal(t, mode, info.Mode().Perm())
		}
		link := filepath.Join(t.TempDir(), "alias")
		require.NoError(t, os.Symlink(dir, link))
		_, err = LoadAllowedConfig(link)
		require.NoError(t, err)
	}
	require.NoError(t, os.WriteFile(path, []byte("scripts {}\n"), 0600))
	_, err = LoadAllowedConfig(dir)
	require.ErrorIs(t, err, ErrConfigChanged)
	require.NoError(t, SetProjectAllowed(dir, false))
	_, err = LoadAllowedConfig(dir)
	require.ErrorIs(t, err, ErrConfigNew)
}

func TestConfigEditPreservesOnlyCurrentApproval(t *testing.T) {
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := t.TempDir()
	path := filepath.Join(dir, AgntConfigFileName)
	require.NoError(t, SaveAgntConfigText(path, "scripts {}"))
	require.NoError(t, SaveAgntConfigText(path, "proxies {}"))
	_, err := LoadAllowedConfig(dir)
	require.ErrorIs(t, err, ErrConfigNew)
	require.NoError(t, SetProjectAllowed(dir, true))
	require.NoError(t, SaveAgntConfigText(path, "proxies {\n web {\n port 5173\n }\n}\n"))
	require.NoError(t, SetProxyStatusURL(path, "web", "https://example.org"))
	_, err = LoadAllowedConfig(dir)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(path, []byte("// external edit"), 0600))
	require.NoError(t, SaveAgntConfigText(path, "scripts {}"))
	_, err = LoadAllowedConfig(dir)
	require.ErrorIs(t, err, ErrConfigChanged)
}
