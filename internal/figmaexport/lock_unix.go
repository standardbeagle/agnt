//go:build !windows && !js

package figmaexport

import (
	"os"

	"golang.org/x/sys/unix"
)

// Closing the descriptor releases the lock even if the MCP server exits
// between publishing limits.json and map.json.
func exclusive(f *os.File) error {
	return unix.Flock(int(f.Fd()), unix.LOCK_EX)
}
