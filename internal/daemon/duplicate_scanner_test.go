package daemon

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/standardbeagle/agnt/internal/platform"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPathMatches(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name        string
		projectPath string
		procCwd     string
		want        bool
	}{
		{"exact match", "/home/user/project", "/home/user/project", true},
		{"subdirectory", "/home/user/project", "/home/user/project/src", true},
		{"different project", "/home/user/project", "/home/user/other", false},
		{"empty cwd", "/home/user/project", "", false},
		{"empty project", "", "/home/user/project", false},
		{"sibling prefix", "/home/user/proj", "/home/user/project", false},
		{"both empty", "", "", false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := pathMatches(tt.projectPath, tt.procCwd)
			assert.Equal(t, tt.want, got)
		})
	}
}

func TestDevServerCommandsList(t *testing.T) {
	t.Parallel()
	// Verify all required dev server commands are in the map
	required := []string{
		"node", "npm", "npx", "vite", "next", "webpack", "ts-node", "nodemon", "turbo",
		"go", "air",
		"dotnet",
		"flask", "uvicorn", "gunicorn", "python", "python3", "django",
		"cargo",
		"rails", "foreman", "bundle",
		"java", "mvn", "gradle",
	}

	for _, cmd := range required {
		_, ok := devServerCommands[cmd]
		assert.True(t, ok, "missing dev server command: %s", cmd)
	}
}

func TestDuplicateMessage(t *testing.T) {
	t.Parallel()
	assert.Empty(t, duplicateMessage(nil))

	msg := duplicateMessage([]DuplicateGroup{
		{Command: "dotnet", Procs: []platform.ProcInfo{{PID: 12350}, {PID: 12351}}},
		{Command: "node", Procs: []platform.ProcInfo{{PID: 12345}, {PID: 12346}}},
	})
	assert.Contains(t, msg, "dotnet (PID 12350, PID 12351); node (PID 12345, PID 12346)")
	assert.Contains(t, msg, "left running")
}

func TestTooBroadToScan(t *testing.T) {
	home := filepath.Join(t.TempDir(), "users", "me")
	require.NoError(t, os.MkdirAll(filepath.Join(home, "work", "app"), 0o755))
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)

	assert.True(t, tooBroadToScan(home), "home")
	assert.True(t, tooBroadToScan(filepath.Dir(home)), "parent of home")
	assert.True(t, tooBroadToScan(filepath.VolumeName(home)+string(filepath.Separator)), "root")
	assert.False(t, tooBroadToScan(filepath.Join(home, "work", "app")), "a project under home")
	assert.False(t, tooBroadToScan(t.TempDir()), "a project outside home")
}

func TestFindDuplicates_GroupsByCommand(t *testing.T) {
	t.Parallel()
	scanner := &DuplicateScanner{}
	procs := []platform.ProcInfo{
		{PID: 100, Command: "node", Cwd: "/home/user/project"},
		{PID: 200, Command: "node", Cwd: "/home/user/project"},
		{PID: 300, Command: "vite", Cwd: "/home/user/project"},
	}
	managed := map[int]bool{}

	groups := scanner.findDuplicates(procs, "/home/user/project", managed)

	// Only "node" has duplicates (2 instances), "vite" is a single instance
	require.Len(t, groups, 1)
	assert.Equal(t, "node", groups[0].Command)
	assert.Len(t, groups[0].Procs, 2)
}

func TestFindDuplicates_SkipsManagedOnlyGroups(t *testing.T) {
	t.Parallel()
	scanner := &DuplicateScanner{}
	procs := []platform.ProcInfo{
		{PID: 100, Command: "node", Cwd: "/home/user/project"},
		{PID: 200, Command: "node", Cwd: "/home/user/project"},
	}
	// Both are managed — no duplicates to kill
	managed := map[int]bool{100: true, 200: true}

	groups := scanner.findDuplicates(procs, "/home/user/project", managed)
	assert.Empty(t, groups)
}

func TestFindDuplicates_SortsByPIDAscending(t *testing.T) {
	t.Parallel()
	scanner := &DuplicateScanner{}
	procs := []platform.ProcInfo{
		{PID: 500, Command: "node", Cwd: "/home/user/project"},
		{PID: 100, Command: "node", Cwd: "/home/user/project"},
		{PID: 300, Command: "node", Cwd: "/home/user/project"},
	}
	managed := map[int]bool{}

	groups := scanner.findDuplicates(procs, "/home/user/project", managed)
	require.Len(t, groups, 1)

	// Should be sorted by PID ascending (oldest first)
	assert.Equal(t, 100, groups[0].Procs[0].PID)
	assert.Equal(t, 300, groups[0].Procs[1].PID)
	assert.Equal(t, 500, groups[0].Procs[2].PID)
}

// A live session's agent (Claude Code runs as `node`) and its MCP servers
// (`node`) are not in the ProcessManager, but they are not strays either.
func TestDuplicateScan_SparesSessionProcessTrees(t *testing.T) {
	t.Parallel()
	registry := NewSessionRegistry(0)
	require.NoError(t, registry.Register(&Session{
		Code: "claude-aaaa", ProjectPath: "/home/user/project",
		OwnerPID: 400, SessionPGID: 500, Status: SessionStatusActive,
	}))
	require.NoError(t, registry.Register(&Session{
		Code: "claude-bbbb", ProjectPath: "/home/user/project",
		OwnerPID: 700, SessionPGID: 800, Status: SessionStatusActive,
	}))
	scanner := &DuplicateScanner{daemon: &Daemon{sessionRegistry: registry}}

	procs := []platform.ProcInfo{
		{PID: 300, PPID: 1, Command: "node", Cwd: "/home/user/project"},   // a stray
		{PID: 400, PPID: 10, Command: "agnt", Cwd: "/home/user/project"},  // session A: agnt run
		{PID: 500, PPID: 400, Command: "node", Cwd: "/home/user/project"}, // session A: the agent
		{PID: 510, PPID: 500, Command: "node", Cwd: "/home/user/project"}, // session A: an MCP server
		{PID: 520, PPID: 510, Command: "npx", Cwd: "/home/user/project"},  // grandchild
		{PID: 800, PPID: 700, Command: "node", Cwd: "/home/user/project"}, // session B: the agent
		{PID: 900, PPID: 1, Command: "node", Cwd: "/home/user/project"},   // a second stray
	}

	protected := scanner.sessionTreePIDs(procs)
	for _, pid := range []int{400, 500, 510, 520, 700, 800} {
		assert.True(t, protected[pid], "PID %d is in a session tree", pid)
	}
	assert.False(t, protected[300])
	assert.False(t, protected[900])

	groups := scanner.findDuplicates(procs, "/home/user/project", protected)
	require.Len(t, groups, 1)
	require.Len(t, groups[0].Procs, 2)
	assert.Equal(t, 300, groups[0].Procs[0].PID)
	assert.Equal(t, 900, groups[0].Procs[1].PID)
}

func TestFindDuplicates_FiltersNonDevCommands(t *testing.T) {
	t.Parallel()
	scanner := &DuplicateScanner{}
	procs := []platform.ProcInfo{
		{PID: 100, Command: "bash", Cwd: "/home/user/project"},
		{PID: 200, Command: "bash", Cwd: "/home/user/project"},
	}
	managed := map[int]bool{}

	groups := scanner.findDuplicates(procs, "/home/user/project", managed)
	assert.Empty(t, groups, "non-dev-server commands should not produce duplicate groups")
}

func TestFindDuplicates_FiltersByProjectPath(t *testing.T) {
	t.Parallel()
	scanner := &DuplicateScanner{}
	procs := []platform.ProcInfo{
		{PID: 100, Command: "node", Cwd: "/home/user/project-a"},
		{PID: 200, Command: "node", Cwd: "/home/user/project-b"},
	}
	managed := map[int]bool{}

	groups := scanner.findDuplicates(procs, "/home/user/project-a", managed)
	assert.Empty(t, groups, "processes from different projects should not be grouped")
}
