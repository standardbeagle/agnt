// Package absence proves a built agnt binary carries no pause point (package seams). It is used by
// the seams tests and by `go run ./scripts/check.go seams <binary>` (the release workflow); no
// production package imports it.
package absence

import (
	"bytes"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// SeamsPackage is the import path whose symbols a normal build must not contain.
const SeamsPackage = "github.com/standardbeagle/agnt/internal/seams"

var atCall = regexp.MustCompile(`seams\.At\("([^"]+)"\)`)

// Points lists every pause point named in the module's non-test Go sources under root.
func Points(root string) ([]string, error) {
	seen := map[string]bool{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			switch d.Name() {
			case "vendor", "node_modules", ".git", "out", "testdata", "site", "docs-site":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for _, m := range atCall.FindAllSubmatch(src, -1) {
			seen[string(m[1])] = true
		}
		return nil
	})
	out := make([]string, 0, len(seen))
	for p := range seen {
		out = append(out, p)
	}
	sort.Strings(out)
	return out, err
}

// Found is what a binary carries of the seams: point names found in its bytes and seams symbols
// in its symbol table (none can be listed for a stripped binary, which has no symbol table).
type Found struct {
	Points  []string
	Symbols []string
}

// Empty reports whether the binary carries nothing of the seams.
func (f Found) Empty() bool { return len(f.Points) == 0 && len(f.Symbols) == 0 }

func (f Found) String() string {
	return fmt.Sprintf("points %v, symbols %v", f.Points, f.Symbols)
}

// Inspect reads the binary at path for the given point names and for symbols of SeamsPackage.
func Inspect(path string, points []string) (Found, error) {
	var f Found
	bin, err := os.ReadFile(path)
	if err != nil {
		return f, err
	}
	for _, p := range points {
		if bytes.Contains(bin, []byte(p)) {
			f.Points = append(f.Points, p)
		}
	}
	// The package path appears in the bytes too (pclntab, type names) whenever any of its code
	// or data was linked in, stripped or not.
	if bytes.Contains(bin, []byte(SeamsPackage+".")) {
		f.Symbols = append(f.Symbols, "bytes: "+SeamsPackage+".")
	}
	// go tool nm fails on a stripped binary (-s); the byte checks above still hold there.
	out, err := exec.Command("go", "tool", "nm", path).CombinedOutput()
	if err == nil {
		for _, line := range strings.Split(string(out), "\n") {
			if strings.Contains(line, SeamsPackage+".") {
				f.Symbols = append(f.Symbols, strings.TrimSpace(line))
			}
		}
	}
	return f, nil
}
