//go:build !windows

package main

import (
	"fmt"
	"os"
	"syscall"

	"github.com/standardbeagle/agnt/internal/progresume"
)

// execRealBinary replaces the shim process with the real command. argv[0]
// is the invoked name so binaries that inspect it (busybox-style) behave.
func execRealBinary(path, command string, args []string) int {
	argv := append([]string{command}, args...)
	env := os.Environ()
	if terminalResumeToken != "" {
		// The shim becomes the program it stands for, which may report for
		// itself: it gets what it would have had without the shim.
		env = append(env, progresume.TokenEnv+"="+terminalResumeToken)
	}
	if err := syscall.Exec(path, argv, env); err != nil {
		fmt.Fprintf(os.Stderr, "agnt shim: exec %s: %v\n", path, err)
		return 126
	}
	return 0 // unreachable
}
