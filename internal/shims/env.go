package shims

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// pathEnvIndex returns the index of the PATH entry in env, or -1. Environment
// variable names are case-insensitive on Windows, where the variable is
// usually spelled "Path": matching only "PATH=" there misses it, and adding a
// second entry would replace the real search path instead of extending it.
func pathEnvIndex(env []string) int {
	for i, kv := range env {
		name, _, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		if name == "PATH" || (runtime.GOOS == "windows" && strings.EqualFold(name, "PATH")) {
			return i
		}
	}
	return -1
}

// PrependPATH returns env with dir prepended to PATH. If PATH is absent a
// new entry is appended. An empty dir returns env unchanged.
func PrependPATH(env []string, dir string) []string {
	if dir == "" {
		return env
	}
	if i := pathEnvIndex(env); i >= 0 {
		name, value, _ := strings.Cut(env[i], "=")
		env[i] = name + "=" + dir + string(os.PathListSeparator) + value
		return env
	}
	return append(env, "PATH="+dir)
}

// ResolveRealBinary finds the real executable for cmd by scanning PATH and
// skipping any entry inside a shim bin dir (otherwise we'd exec ourselves).
// Returns "" when nothing is found — the caller then reports command-not-
// found exactly like the shell would.
func ResolveRealBinary(cmd string, env []string) string {
	pathEnv := ""
	if i := pathEnvIndex(env); i >= 0 {
		_, pathEnv, _ = strings.Cut(env[i], "=")
	}
	if pathEnv == "" {
		pathEnv = os.Getenv("PATH")
	}
	for _, dir := range filepath.SplitList(pathEnv) {
		if dir == "" || isShimDir(dir) {
			continue
		}
		if p := lookInDir(dir, cmd); p != "" {
			return p
		}
	}
	return ""
}

// DropFromProcessPATH removes every shim bin dir from this process's PATH. The
// daemon needs it: started from a managed shell it inherits that shell's PATH,
// and each command it then launched would find its own shim, which asks the
// daemon to launch the command again.
func DropFromProcessPATH() error {
	path, changed := withoutShimDirs(os.Getenv("PATH"))
	if !changed {
		return nil
	}
	if path == "" { // an empty PATH means the current directory to many programs
		return os.Unsetenv("PATH")
	}
	return os.Setenv("PATH", path)
}

// DropFromEnv is DropFromProcessPATH for the environment of a command the
// daemon launches. A client sends its own environment along, and in a managed
// shell that PATH has the shims first: the command would be found on the
// daemon's PATH, but what it starts itself would hit them. A PATH that held
// nothing else is left out, so that an earlier one in env applies.
func DropFromEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range env {
		if pathEnvIndex([]string{kv}) == 0 {
			name, value, _ := strings.Cut(kv, "=")
			if path, changed := withoutShimDirs(value); changed {
				if path == "" {
					continue
				}
				kv = name + "=" + path
			}
		}
		out = append(out, kv)
	}
	return out
}

// withoutShimDirs returns path without its shim bin dirs, and whether it had any.
func withoutShimDirs(path string) (string, bool) {
	dirs := filepath.SplitList(path)
	kept := slices.DeleteFunc(slices.Clone(dirs), isShimDir)
	if len(kept) == len(dirs) {
		return path, false
	}
	sep := string(os.PathListSeparator)
	for i, dir := range kept {
		if strings.Contains(dir, sep) { // SplitList took its quotes (Windows)
			kept[i] = `"` + dir + `"`
		}
	}
	return strings.Join(kept, sep), true
}

// isShimDir reports whether dir is an agnt shim bin dir (…/.agnt/bin).
func isShimDir(dir string) bool {
	clean := filepath.Clean(dir)
	return filepath.Base(clean) == "bin" && filepath.Base(filepath.Dir(clean)) == ".agnt"
}

// lookInDir mirrors exec.LookPath's dir-scoped probe, including the Windows
// PATHEXT extensions a shell would resolve for `npm` (npm.cmd etc).
func lookInDir(dir, cmd string) string {
	candidates := []string{cmd}
	if runtime.GOOS == "windows" {
		candidates = []string{cmd + ".exe", cmd + ".cmd", cmd + ".bat", cmd}
	}
	for _, c := range candidates {
		p := filepath.Join(dir, c)
		info, err := os.Stat(p)
		if err != nil || info.IsDir() {
			continue
		}
		// Windows has no executable bit; presence + PATHEXT extension is
		// the executable test there.
		if runtime.GOOS == "windows" || info.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}
