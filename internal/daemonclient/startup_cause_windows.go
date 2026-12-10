//go:build windows

package daemonclient

// socketDirProblem: the daemon listens on a named pipe on Windows, with no
// socket directory to check.
func socketDirProblem(string) string { return "" }
