package platform

import "testing"

func TestBaseName(t *testing.T) {
	for in, want := range map[string]string{
		`C:\Program Files\PowerShell\7\pwsh.exe`: "pwsh.exe",
		"/usr/bin/bash":                          "bash",
		"cmd.exe":                                "cmd.exe",
		`C:/tools\mixed/claude.exe`:              "claude.exe",
		"":                                       "",
	} {
		if got := BaseName(in); got != want {
			t.Errorf("BaseName(%q) = %q, want %q", in, got, want)
		}
	}
}
