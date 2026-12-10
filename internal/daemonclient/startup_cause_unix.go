//go:build !windows

package daemonclient

import (
	"errors"
	"fmt"
	"os"
	"syscall"
)

// socketDirProblem reports, in words, why the daemon would refuse dir as its
// socket directory (go-cli-server's secureSocketDir: it must be a directory
// this user owns, not a symlink); "" when it would accept it or the check
// cannot tell. A directory that does not exist yet is fine when it can be
// created.
func socketDirProblem(dir string) string {
	const fix = "set AGNT_SOCKET to a path in a directory you own, or unset it"
	info, err := os.Lstat(dir)
	if os.IsNotExist(err) || errors.Is(err, syscall.ENOTDIR) {
		parent := dir
		for {
			next := parentDir(parent)
			if next == parent {
				return ""
			}
			parent = next
			if st, err := os.Stat(parent); err == nil {
				if !st.IsDir() {
					return fmt.Sprintf("socket directory %s cannot be created: %s is not a directory; %s", dir, parent, fix)
				}
				if syscall.Access(parent, 0x2|0x1) != nil {
					return fmt.Sprintf("socket directory %s cannot be created: no write access to %s; %s", dir, parent, fix)
				}
				return ""
			}
		}
	}
	if err != nil {
		return ""
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Sprintf("socket directory %s is a symlink, which the daemon refuses; %s", dir, fix)
	}
	if !info.IsDir() {
		return fmt.Sprintf("socket directory %s is not a directory; %s", dir, fix)
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok && int(st.Uid) != os.Getuid() {
		return fmt.Sprintf("socket directory %s is owned by uid %d, not you (uid %d), and the daemon only listens in a directory its user owns; %s", dir, st.Uid, os.Getuid(), fix)
	}
	return ""
}

func parentDir(p string) string {
	for i := len(p) - 1; i > 0; i-- {
		if p[i] == '/' {
			return p[:i]
		}
	}
	return "/"
}
