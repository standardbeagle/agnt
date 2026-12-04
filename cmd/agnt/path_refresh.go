package main

import "strings"

// Stale-PATH recovery (Windows).
//
// A Windows process gets a copy of its parent's environment and never sees a
// later edit to the user or machine PATH. A long-lived host (a terminal's
// session server, an IDE) that started before an installer added
// %USERPROFILE%\.local\bin therefore launches `agnt run claude` with a PATH
// that cannot find claude, although a fresh shell can. resolveCommand
// (resolve_windows.go) re-reads the registry PATH when a lookup fails and
// merges it in with mergePathLists. This file is platform-neutral so the
// merge is tested everywhere.

// mergePathLists returns inherited with every entry of fresh it lacks
// appended, in fresh's order, plus the list of appended entries. Entries are
// compared the way Windows resolves them: case-insensitively, ignoring
// surrounding whitespace and trailing separators. Inherited order is kept, so
// a directory the parent deliberately put first still wins.
func mergePathLists(inherited string, fresh []string, sep string) (merged string, added []string) {
	seen := map[string]bool{}
	var out []string
	for _, e := range strings.Split(inherited, sep) {
		if k := pathKey(e); k != "" {
			seen[k] = true
		}
		if strings.TrimSpace(e) != "" {
			out = append(out, e)
		}
	}
	for _, list := range fresh {
		for _, e := range strings.Split(list, sep) {
			k := pathKey(e)
			if k == "" || seen[k] {
				continue
			}
			seen[k] = true
			e = strings.TrimSpace(e)
			out = append(out, e)
			added = append(added, e)
		}
	}
	return strings.Join(out, sep), added
}

func pathKey(e string) string {
	e = strings.TrimSpace(e)
	e = strings.TrimRight(e, `\/`)
	return strings.ToLower(e)
}
