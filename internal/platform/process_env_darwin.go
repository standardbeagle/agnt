package platform

import (
	"bytes"
	"encoding/binary"
	"os/exec"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// ProcessEnv checks ps for the assignment. ps flattens argv and the
// environment into one line. Verify the entry boundaries with procargs2
// so a command argument or part of another value cannot confer ownership.
func ProcessEnv(pid int, name string) (string, bool) {
	if pid <= 0 || name == "" || strings.ContainsAny(name, "=\x00") {
		return "", false
	}
	out, err := exec.Command("/bin/ps", "eww", "-o", "command=", "-p", strconv.Itoa(pid)).Output()
	prefix := []byte(name + "=")
	if err != nil || !bytes.Contains(out, prefix) {
		return "", false
	}

	raw, err := unix.SysctlRaw("kern.procargs2", pid)
	if err != nil || len(raw) < 4 {
		return "", false
	}
	argc := binary.NativeEndian.Uint32(raw[:4])
	_, rest, ok := bytes.Cut(raw[4:], []byte{0}) // executable path
	if !ok || argc == 0 {
		return "", false
	}
	rest = bytes.TrimLeft(rest, "\x00") // alignment before argv
	for range argc {
		_, rest, ok = bytes.Cut(rest, []byte{0})
		if !ok {
			return "", false
		}
	}
	for entry := range bytes.SplitSeq(rest, []byte{0}) {
		if len(entry) == 0 {
			break
		}
		if value, found := bytes.CutPrefix(entry, prefix); found && bytes.Contains(out, entry) {
			return string(value), true
		}
	}
	return "", false
}
