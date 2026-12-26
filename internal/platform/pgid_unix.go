//go:build !windows && !js

package platform

import "syscall"

func getpgid(pid int) (int, error) { return syscall.Getpgid(pid) }

func ownProcessGroup() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setpgid: true} }
