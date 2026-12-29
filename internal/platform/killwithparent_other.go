//go:build !linux

package platform

import "os/exec"

// KillWithParent does nothing: only Linux can tie a process to its parent.
func KillWithParent(*exec.Cmd) {}
