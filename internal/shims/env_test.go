package shims

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestDropFromEnv(t *testing.T) {
	t.Parallel()
	sep := string(os.PathListSeparator)
	shim, tools := BinDir(t.TempDir()), t.TempDir()

	assert.Equal(t, []string{"A=1", "PATH=" + tools, "PATH=" + tools},
		DropFromEnv([]string{"A=1", "PATH=" + tools, "PATH=" + shim + sep + tools}))
	// PATH= would mean the current directory, and hide the first one.
	assert.Equal(t, []string{"PATH=" + tools}, DropFromEnv([]string{"PATH=" + tools, "PATH=" + shim}))

	if runtime.GOOS == "windows" {
		quoted := `"` + filepath.Join(tools, "a;b") + `"`
		assert.Equal(t, []string{"Path=" + quoted}, DropFromEnv([]string{"Path=" + strings.Join([]string{shim, quoted}, sep)}))
	}
}

func TestDropFromProcessPATH_OnlyShims(t *testing.T) {
	// No t.Parallel(): changes PATH.
	t.Setenv("PATH", BinDir(t.TempDir()))
	assert.NoError(t, DropFromProcessPATH())
	_, set := os.LookupEnv("PATH")
	assert.False(t, set)
}
