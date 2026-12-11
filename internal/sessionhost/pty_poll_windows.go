//go:build windows

package sessionhost

import "os"

// pollableMaster is the identity on Windows, which has no session-host PTY
// backend (creack/pty cannot start one there).
func pollableMaster(f *os.File) (*os.File, error) { return f, nil }
