//go:build !windows

package daemon

import (
	"net"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/testutil/sockdir"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A stale legacy socket file (nothing listening behind it) is removed, so the
// next startup does not keep re-inspecting it.
func TestMigrateLegacySocket_RemovesStaleFile(t *testing.T) {
	dir := sockdir.Short(t)
	legacy := filepath.Join(dir, "legacy.sock")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: legacy, Net: "unix"})
	require.NoError(t, err)
	l.SetUnlinkOnClose(false)
	require.NoError(t, l.Close())

	d := NewForTest(t, DaemonConfig{SocketPath: filepath.Join(dir, "new.sock")})
	d.migrateLegacySocketFrom(legacy)

	_, err = os.Stat(legacy)
	assert.True(t, os.IsNotExist(err), "stale legacy socket was not removed")
}

func TestLegacyMigrationPreservesNonSocket(t *testing.T) {
	path := filepath.Join(sockdir.Short(t), "legacy.sock")
	require.NoError(t, os.WriteFile(path, []byte("keep"), 0600))
	d := NewForTest(t, DaemonConfig{})
	d.migrateLegacySocketFrom(path)
	data, err := os.ReadFile(path)
	require.NoError(t, err)
	assert.Equal(t, "keep", string(data))
	events := startupEvents(d, "", "legacy_socket_migration")
	require.Len(t, events, 1)
	assert.Contains(t, events[0].Message, "unverified legacy socket")
}

// Nothing at the legacy path means nothing to do — and no error.
func TestMigrateLegacySocket_NoLegacySocketIsNoop(t *testing.T) {
	dir := sockdir.Short(t)
	legacy := filepath.Join(dir, "absent.sock")

	d := NewForTest(t, DaemonConfig{SocketPath: filepath.Join(dir, "new.sock")})
	d.migrateLegacySocketFrom(legacy) // must not panic or create anything

	_, err := os.Stat(legacy)
	assert.True(t, os.IsNotExist(err))
}

// The migration must not run at all when the daemon was pointed at an explicit
// socket path: that caller owns the socket layout, legacy path included.
func TestMigrateLegacySocket_SkippedForCustomSocketPath(t *testing.T) {
	dir := sockdir.Short(t)
	d := NewForTest(t, DaemonConfig{SocketPath: filepath.Join(dir, "custom.sock")})

	// Guard fires before any filesystem access, so a non-existent legacy path is
	// irrelevant: the assertion is that nothing panics and nothing is created.
	d.migrateLegacySocket()

	_, err := os.Stat(daemonclient.LegacySocketPath())
	if err == nil {
		t.Skipf("a real legacy socket exists at %s; cannot assert absence", daemonclient.LegacySocketPath())
	}
	assert.True(t, os.IsNotExist(err))
}

// A live daemon at the legacy path is shut down, not left orphaned holding its
// processes and ports where the new client can never find it.
func TestMigrateLegacySocket_StopsLiveLegacyDaemon(t *testing.T) {
	dir := shortTempDir(t)
	legacy := filepath.Join(dir, "legacy.sock")

	// NewForTest boots the hub, so this daemon is already listening on `legacy`.
	_ = NewForTest(t, DaemonConfig{SocketPath: legacy})
	require.True(t, daemonclient.IsRunning(legacy), "legacy daemon should be listening")

	newer := NewForTest(t, DaemonConfig{SocketPath: filepath.Join(dir, "new.sock")})
	newer.migrateLegacySocketFrom(legacy)

	assert.False(t, daemonclient.IsRunning(legacy), "legacy daemon still listening after migration")
	_, err := os.Stat(legacy)
	assert.True(t, os.IsNotExist(err), "legacy socket file left behind")
}

// daemonclient.LegacySocketPath must be the pre-0.13.32 form: the socket directly in /tmp,
// not inside the per-uid directory the hardened bind now requires.
func TestLegacySocketPath_IsTheOldFlatForm(t *testing.T) {
	legacy := daemonclient.LegacySocketPath()
	assert.Equal(t, "/tmp", filepath.Dir(legacy), "legacy socket lived directly in /tmp")
	assert.NotEqual(t, daemonclient.DefaultSocketPath(), legacy, "legacy and current paths must differ")
	assert.Equal(t, filepath.Join("/tmp", daemonclient.SocketName+"-"+strconv.Itoa(os.Getuid())+".sock"), legacy)
}
