//go:build !linux && !darwin

package platform

// ProcessEnv cannot establish ownership on this platform.
func ProcessEnv(pid int, name string) (string, bool) { return "", false }
