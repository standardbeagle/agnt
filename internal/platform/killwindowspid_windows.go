//go:build windows

package platform

import "fmt"

// KillWindowsPID on native Windows terminates the process holding pid now and
// its descendants, as taskkill /T does in the WSL variant. Use it only for a
// PID that was just obtained; one found earlier must be killed with
// KillProcessTree and the identity taken then.
func KillWindowsPID(pid int) error {
	id, ok := IdentifyProcess(pid)
	if !ok {
		return fmt.Errorf("kill windows pid %d: no such process, or its identity cannot be read", pid)
	}
	if err := KillProcessTree(id); err != nil {
		return fmt.Errorf("kill windows pid %d: %w", pid, err)
	}
	return nil
}
