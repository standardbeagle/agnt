//go:build unix

package daemon

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// A tool call cannot turn record-passwords on: PROXY START has no such field,
// under any spelling.
func TestProxyStart_CannotTurnOnRecordPasswords(t *testing.T) {
	d, sockPath := newSessionHostTestDaemon(t)
	dir := normalizePath(shortTempDir(t))
	a := bindConn(t, sockPath, "sess-a", dir)
	_, err := a.Request("PROXY", "START", "dev", ephemeralTargetURL(t), "0").
		WithJSON(map[string]any{
			"path": dir, "record_passwords": true, "record-passwords": true, "RecordPasswords": true, "recordPasswords": true,
		}).JSON()
	require.NoError(t, err)

	p, ok := d.exactProxy("dev")
	require.True(t, ok)
	require.False(t, p.RecordPasswords())
}
