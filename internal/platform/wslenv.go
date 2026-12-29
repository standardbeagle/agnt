package platform

import "strings"

// CrossToWindows returns env with the named variables added to WSLENV, the
// list of variables WSL hands on to a Windows program. Without it a Windows
// program started from WSL sees none of them. Entries the user has are kept as
// they are; a name that already crosses is not added again.
//
// Call it only under WSL. It is harmless for Linux programs, so a script that
// starts a Windows program somewhere down its own commands is served too.
func CrossToWindows(env []string, names ...string) []string {
	if len(names) == 0 {
		return env
	}
	list := ""
	for _, kv := range env { // the last one wins, as in exec.Cmd
		if v, ok := strings.CutPrefix(kv, "WSLENV="); ok {
			list = v
		}
	}
	crosses := map[string]bool{}
	for _, entry := range strings.Split(list, ":") {
		name, flags, _ := strings.Cut(entry, "/")
		// /u alone is for the other direction: Windows to WSL.
		if !strings.Contains(flags, "u") || strings.Contains(flags, "w") {
			crosses[name] = true
		}
	}
	for _, name := range names {
		if crosses[name] {
			continue
		}
		crosses[name] = true
		if list != "" {
			list += ":"
		}
		list += name + "/w" // /w: only from WSL to Windows
	}
	return append(env[:len(env):len(env)], "WSLENV="+list)
}
