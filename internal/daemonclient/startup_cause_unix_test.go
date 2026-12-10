//go:build !windows

package daemonclient

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var errHubWait = errors.New("max retries exceeded waiting for hub")

// AGNT_SOCKET=/tmp/x.sock: the daemon refuses root's /tmp and exits; the
// error says so instead of only "max retries exceeded".
func TestStartErrorNamesASocketDirectoryOwnedByAnotherUser(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("running as root: every directory is the user's own")
	}
	st, err := os.Stat("/")
	require.NoError(t, err)
	require.True(t, st.IsDir())
	err = explainStartError("/x.sock", errHubWait)
	assert.True(t, IsStartError(err))
	assert.ErrorIs(t, err, errHubWait)
	assert.Contains(t, err.Error(), "socket directory / is owned by uid 0")
	assert.Contains(t, err.Error(), "AGNT_SOCKET")
}

func TestStartErrorNamesASymlinkedSocketDirectory(t *testing.T) {
	base := t.TempDir()
	real := filepath.Join(base, "real")
	require.NoError(t, os.Mkdir(real, 0o700))
	link := filepath.Join(base, "link")
	require.NoError(t, os.Symlink(real, link))
	err := explainStartError(filepath.Join(link, "agnt.sock"), errHubWait)
	assert.Contains(t, err.Error(), "is a symlink")
}

func TestStartErrorWithAnOwnedDirectoryKeepsTheErrorAndSaysHowToSeeMore(t *testing.T) {
	dir := t.TempDir()
	err := explainStartError(filepath.Join(dir, "agnt.sock"), errHubWait)
	assert.ErrorIs(t, err, errHubWait)
	assert.NotContains(t, err.Error(), "socket directory")
	assert.Contains(t, err.Error(), "agnt daemon start")
	// Not created yet, under a directory we own: fine.
	assert.Empty(t, socketDirProblem(filepath.Join(dir, "a", "b")))
	// Under a file: cannot be created.
	f := filepath.Join(dir, "file")
	require.NoError(t, os.WriteFile(f, nil, 0o600))
	assert.Contains(t, socketDirProblem(filepath.Join(f, "sub")), "is not a directory")
	assert.NoError(t, explainStartError("/x.sock", nil))
}
