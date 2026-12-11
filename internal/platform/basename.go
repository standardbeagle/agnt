package platform

import "strings"

// BaseName returns the last element of a path written with either
// separator. Under WSL a configured path can be a Windows one
// (C:\Tools\pwsh.exe), which filepath.Base does not split on Linux.
func BaseName(p string) string {
	if i := strings.LastIndexAny(p, `/\`); i >= 0 {
		return p[i+1:]
	}
	return p
}
