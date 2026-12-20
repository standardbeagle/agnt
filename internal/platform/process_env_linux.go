package platform

import (
	"bytes"
	"os"
	"strconv"
)

// ProcessEnv reads one entry from the process's initial environment.
func ProcessEnv(pid int, name string) (string, bool) {
	data, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/environ")
	if err != nil || name == "" {
		return "", false
	}
	for entry := range bytes.SplitSeq(data, []byte{0}) {
		key, value, ok := bytes.Cut(entry, []byte{'='})
		if ok && string(key) == name {
			return string(value), true
		}
	}
	return "", false
}
