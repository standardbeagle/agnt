//go:build windows

package browser

// saveOnSIGTERM: Windows has no SIGTERM.
func saveOnSIGTERM(string) {}
