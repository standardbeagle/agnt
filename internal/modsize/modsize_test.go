// Package modsize guards the size of the repository, which decides whether
// `go install github.com/standardbeagle/agnt/cmd/agnt@<version>` works.
package modsize

import (
	"bytes"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// maxZipFile is Go's limit (cmd/go/internal/modfetch/codehost.MaxZipFile). Go
// applies it to a git archive of the whole repository, before it leaves out
// vendor/ and folders with a go.mod of their own, so a nested go.mod does not
// help: a file counts as long as it is in the tree.
const maxZipFile = 500 << 20

type treeFile struct {
	path string
	size int64
}

func TestRepositoryFitsGoModuleLimit(t *testing.T) {
	// Sizes are uncompressed. Nearly all of a big tree is media that does not
	// compress, so this is close to the archive's size and errs on the safe side.
	files := committedFiles(t)
	var total int64
	for _, f := range files {
		total += f.size
	}
	if total <= maxZipFile {
		return
	}
	sort.Slice(files, func(i, j int) bool { return files[i].size > files[j].size })
	var biggest strings.Builder
	for _, f := range files[:min(10, len(files))] {
		biggest.WriteString("\n  " + strconv.FormatInt(f.size>>20, 10) + " MiB  " + f.path)
	}
	t.Fatalf("the committed files are %d MiB; above %d MiB `go install` of agnt fails with \"downloaded zip file too large\".\n"+
		"Demo videos belong on the site-media branch (site/scripts/media.mjs). Biggest files:%s",
		total>>20, int64(maxZipFile)>>20, biggest.String())
}

// committedFiles lists every file of HEAD with its size.
func committedFiles(t *testing.T) []treeFile {
	t.Helper()
	cmd := exec.Command("git", "ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("git ls-tree: %v: %s", err, stderr.String())
	}
	var files []treeFile
	for _, entry := range strings.Split(strings.TrimSuffix(string(out), "\x00"), "\x00") {
		// "<mode> <type> <object> <size>\t<path>"
		meta, path, ok := strings.Cut(entry, "\t")
		fields := strings.Fields(meta)
		if !ok || len(fields) != 4 {
			t.Fatalf("unexpected git ls-tree entry %q", entry)
		}
		if fields[1] != "blob" {
			continue // a submodule: the archive holds an empty folder for it
		}
		size, err := strconv.ParseInt(fields[3], 10, 64)
		if err != nil {
			t.Fatalf("size in git ls-tree entry %q: %v", entry, err)
		}
		files = append(files, treeFile{path, size})
	}
	return files
}
