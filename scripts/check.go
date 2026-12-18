//go:build ignore

// check runs the repo's portable verification steps without make or a POSIX
// shell, so they behave the same on Windows, macOS and Linux.
//
// Usage (from anywhere in the repo):
//
//	go run ./scripts/check.go vendor   # vendor/ must equal what go.mod resolves to
//	go run ./scripts/check.go cross    # windows/amd64 and darwin/arm64 build
//	go run ./scripts/check.go seams <binary>   # the binary carries no pause point
//
// Both are also tman aliases: `tman vendor-check`, `tman cross-compile-check`.
package main

import (
	"bytes"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"

	"github.com/standardbeagle/agnt/internal/seams/absence"
)

func main() {
	if len(os.Args) < 2 || (os.Args[1] == "seams") != (len(os.Args) == 3) || len(os.Args) > 3 {
		fail("usage: go run ./scripts/check.go vendor|cross|seams <binary>")
	}
	if os.Args[1] == "seams" {
		// Resolve the binary before changing to the repository root.
		abs, err := filepath.Abs(os.Args[2])
		if err != nil {
			fail("%v", err)
		}
		os.Args[2] = abs
	}
	root, err := output("git", "rev-parse", "--show-toplevel")
	if err != nil {
		fail("not in a git repository: %v", err)
	}
	if err := os.Chdir(strings.TrimSpace(root)); err != nil {
		fail("%v", err)
	}
	switch os.Args[1] {
	case "vendor":
		vendorCheck()
	case "cross":
		crossCheck()
	case "seams":
		seamsCheck(os.Args[2])
	default:
		fail("unknown check %q", os.Args[1])
	}
}

// seamsCheck fails when the binary carries any pause point of internal/seams:
// one of the point names the sources use, or a symbol of the package. Only a
// `-tags statewalk` build has them; a release that did would park on a test
// driver that is not there. Run on every release binary and by `make
// seams-absent`.
func seamsCheck(binary string) {
	points, err := absence.Points(".")
	if err != nil {
		fail("reading the pause points: %v", err)
	}
	if len(points) == 0 {
		fail("no seams.At call found in the sources: the scan is broken")
	}
	found, err := absence.Inspect(binary, points)
	if err != nil {
		fail("%v", err)
	}
	if !found.Empty() {
		fail("%s carries pause points (%s): it was built with -tags statewalk", binary, found)
	}
	fmt.Printf("%s carries none of the %d pause points\n", binary, len(points))
}

// crossCheck mirrors `make cross-compile-check`.
func crossCheck() {
	for _, t := range [][2]string{{"windows", "amd64"}, {"darwin", "arm64"}} {
		fmt.Printf("==> Checking %s/%s build...\n", t[0], t[1])
		cmd := exec.Command("go", "build", "./...")
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0", "GOOS="+t[0], "GOARCH="+t[1])
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		if err := cmd.Run(); err != nil {
			fail("%s/%s build failed: %v", t[0], t[1], err)
		}
	}
	fmt.Println("Cross-compile check passed")
}

// vendorCheck mirrors `make vendor-check`: vendor into a temp directory and
// compare it with vendor/, leaving out on both sides files the repo's
// .gitignore excludes (go mod vendor writes vendor/cloud.google.com/go/go.work,
// which a clean checkout never has). GOWORK=off because a go.work puts go
// in workspace mode, where `go mod vendor` refuses to run.
func vendorCheck() {
	tmp, err := os.MkdirTemp("", "vendor-check")
	if err != nil {
		fail("%v", err)
	}
	defer os.RemoveAll(tmp)

	cmd := exec.Command("go", "mod", "vendor", "-o", filepath.Join(tmp, "vendor"))
	cmd.Env = append(os.Environ(), "GOWORK=off")
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		fail("go mod vendor failed: %v", err)
	}

	// Both sides drop ignored files: make vendor writes the same go.work
	// into the working tree, and it is no more committed there than here.
	want := withoutIgnored(listFiles(filepath.Join(tmp, "vendor")))
	have := withoutIgnored(listFiles("vendor"))
	var diffs []string
	wantSet := map[string]bool{}
	for _, f := range want {
		wantSet[f] = true
	}
	haveSet := map[string]bool{}
	for _, f := range have {
		haveSet[f] = true
		if !wantSet[f] {
			diffs = append(diffs, "only in vendor/: "+f)
		}
	}
	for _, f := range want {
		if !haveSet[f] {
			diffs = append(diffs, "missing from vendor/: "+f)
			continue
		}
		a, _ := os.ReadFile(filepath.Join("vendor", filepath.FromSlash(f)))
		b, _ := os.ReadFile(filepath.Join(tmp, "vendor", filepath.FromSlash(f)))
		if !bytes.Equal(a, b) {
			diffs = append(diffs, "differs: "+f)
		}
	}
	if len(diffs) == 0 {
		fmt.Println("vendor-check passed: vendor/ matches go.mod")
		return
	}
	fmt.Println("FAIL: vendor/ differs from what go.mod resolves to:")
	for i, d := range diffs {
		if i == 40 {
			fmt.Printf("... and %d more\n", len(diffs)-40)
			break
		}
		fmt.Println(d)
	}
	fmt.Println("A patch must not live only in vendor/ (it never reaches go install")
	fmt.Println("builds and the next go mod vendor drops it). Send it upstream and")
	fmt.Println("bump the version, or run make vendor if go.mod changed.")
	os.Exit(1)
}

// listFiles returns the slash-separated paths of regular files under dir,
// relative to dir, sorted.
func listFiles(dir string) []string {
	var out []string
	filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			rel, _ := filepath.Rel(dir, p)
			out = append(out, filepath.ToSlash(rel))
		}
		return nil
	})
	sort.Strings(out)
	return out
}

// withoutIgnored drops the vendor-relative paths the repo's .gitignore
// excludes.
func withoutIgnored(files []string) []string {
	ignore := exec.Command("git", "check-ignore", "--stdin")
	ignore.Stdin = strings.NewReader(strings.Join(prefixed("vendor/", files), "\n") + "\n")
	out, err := ignore.Output()
	if err != nil {
		if ee, ok := err.(*exec.ExitError); !ok || ee.ExitCode() != 1 { // 1: nothing ignored
			fail("git check-ignore: %v", err)
		}
	}
	ignored := map[string]bool{}
	for _, p := range strings.Fields(string(out)) {
		ignored[strings.TrimPrefix(p, "vendor/")] = true
	}
	kept := files[:0]
	for _, f := range files {
		if !ignored[f] {
			kept = append(kept, f)
		}
	}
	return kept
}

func prefixed(prefix string, in []string) []string {
	out := make([]string, len(in))
	for i, s := range in {
		out[i] = prefix + s
	}
	return out
}

func output(name string, args ...string) (string, error) {
	b, err := exec.Command(name, args...).Output()
	return string(b), err
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}
