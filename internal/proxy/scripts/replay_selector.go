package scripts

import (
	"strings"
	"sync"
)

// ReplaySelectorResolverJS returns the source of utils.js's
// resolveReplaySelector(sel, root), the function that resolves a replay
// selector ("nav >> role=button[name=\"Build\"]", "text=\"Noir\"") to the
// elements it names. The replay driver evaluates it in the page, so a
// recorded selector is resolved at replay by the code that checked it was
// unique when it was recorded. It is read from between the
// "replay-selector:begin" and "replay-selector:end" markers; it panics if
// they are missing, which TestReplaySelectorResolverJS catches.
func ReplaySelectorResolverJS() string {
	replaySelectorOnce.Do(func() {
		const begin, end = "// replay-selector:begin", "// replay-selector:end"
		i := strings.Index(utilsJS, begin)
		j := strings.Index(utilsJS, end)
		if i < 0 || j < i {
			panic("utils.js has no replay-selector markers")
		}
		replaySelectorJS = strings.TrimSpace(utilsJS[i+len(begin) : j])
	})
	return replaySelectorJS
}

var (
	replaySelectorOnce sync.Once
	replaySelectorJS   string
)
