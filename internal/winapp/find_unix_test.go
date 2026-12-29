//go:build unix

package winapp

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// No t.Parallel: these start real processes.

func installWinapp(t *testing.T, name, script string) string {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+script), 0o755))
	t.Setenv("PATH", dir)
	return dir
}

func TestFind(t *testing.T) {
	// The first run prints a banner before the version.
	dir := installWinapp(t, "winapp.exe", "echo ' CLI - Version 0.9.0'; echo 0.9.0; echo \"$WINAPP_CLI_TELEMETRY_OPTOUT|$WSLENV\" > \"${0%/*}/env\"")
	t.Setenv("WSLENV", "MINE/p")
	s := find(t.Context(), false, true)
	require.NoError(t, s.Err)
	assert.Equal(t, Status{Supported: true, WSL: true, Path: filepath.Join(dir, "winapp.exe"), Version: "0.9.0"}, s)
	env, err := os.ReadFile(filepath.Join(dir, "env"))
	require.NoError(t, err)
	assert.Equal(t, "1|MINE/p:WINAPP_CLI_TELEMETRY_OPTOUT/w\n", string(env))

	s = find(t.Context(), true, false)
	assert.Empty(t, s.Path, "on Windows it is called winapp")
	assert.Error(t, s.Err)
	assert.Equal(t, Status{}, find(t.Context(), false, false), "not looked for on Linux")
}

func TestFind_VersionNotRead(t *testing.T) {
	for script, says := range map[string]string{"exit 3": "exit status 3", "echo hello": "names no version"} {
		dir := installWinapp(t, "winapp", script)
		s := find(t.Context(), true, false)
		assert.Equal(t, filepath.Join(dir, "winapp"), s.Path)
		assert.Empty(t, s.Version)
		assert.ErrorContains(t, s.Err, says)
	}
}
