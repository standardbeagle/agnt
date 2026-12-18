package absence

import (
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

// repoRoot is the module root: this file is internal/seams/absence/absence_test.go.
func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("no caller")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", ".."))
}

func build(t *testing.T, root, out string, args ...string) {
	t.Helper()
	cmd := exec.Command("go", append(append([]string{"build"}, args...), "-o", out, "./cmd/agnt")...)
	cmd.Dir = root
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("go build %v: %v\n%s", args, err, b)
	}
}

// TestNormalBuildHasNoSeams builds agnt as every shipped build does (no statewalk tag: make build's
// agntdev tag, and the release flags -s -w) and checks the binaries carry no pause point name and no
// symbol of package seams. It also builds with -tags statewalk and checks the same inspection finds
// them there, so the check cannot pass by looking for the wrong thing.
func TestNormalBuildHasNoSeams(t *testing.T) {
	if testing.Short() {
		t.Skip("builds agnt three times")
	}
	root := repoRoot(t)
	points, err := Points(root)
	if err != nil {
		t.Fatal(err)
	}
	if len(points) == 0 {
		t.Fatal("no seams.At call found in the sources: the scan is broken or every point is gone")
	}
	dir := t.TempDir()

	for name, args := range map[string][]string{
		"dev (make build)":     {"-tags", "agntdev"},
		"release (-s -w)":      {"-ldflags", "-s -w", "-trimpath"},
		"go install (default)": nil,
	} {
		bin := filepath.Join(dir, "agnt-"+filepath.Base(name[:3]))
		build(t, root, bin, args...)
		f, err := Inspect(bin, points)
		if err != nil {
			t.Fatal(err)
		}
		if !f.Empty() {
			t.Errorf("%s build carries seams: %s", name, f)
		}
	}

	seamed := filepath.Join(dir, "agnt-statewalk")
	build(t, root, seamed, "-tags", "statewalk")
	f, err := Inspect(seamed, points)
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Points) != len(points) || len(f.Symbols) == 0 {
		t.Errorf("the statewalk build should carry every point %v and seams symbols; found %s", points, f)
	}
}
