//go:build windows

package shims

import (
	"fmt"
	"path/filepath"
)

// scriptFiles renders the cmd.exe wrapper for one command. Windows shells
// resolve `npm` to npm.cmd on PATH, so the shim must be a .cmd too — a bare
// extensionless file would never run. PATHEXT order means npm.cmd in the
// shim dir beats npm.cmd later on PATH.
//
// The session can end, and delete this file, while the command still runs.
// cmd.exe reads a batch file line by line and would then fail with "The batch
// file cannot be found" and lose the exit code. So "(goto)", which is an error
// that ends the batch file, comes first: the rest of the line is already read
// and runs in the caller's context, and cmd.exe never returns to the file. An
// "exit /b" after the command does not help, because it reopens the file too.
func scriptFiles(dir, name, agntPath string) []shimFile {
	content := fmt.Sprintf("@echo off\r\nREM %s — managed by agnt, do not edit\r\n(goto) 2>nul & \"%s\" shim exec %s %%*\r\n",
		shimMarker, filepath.FromSlash(agntPath), name)
	return []shimFile{{
		path:    filepath.Join(dir, name+".cmd"),
		content: content,
		mode:    0o755,
	}}
}
