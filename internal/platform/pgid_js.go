package platform

import "syscall"

// The live demos on the docs site run the proxy in a browser tab, which has no
// processes.
func getpgid(int) (int, error) { return 0, syscall.ENOSYS }

func ownProcessGroup() *syscall.SysProcAttr { return nil }
