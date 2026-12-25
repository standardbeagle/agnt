package pathutil

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWriteFileAtomicReplacesAndLeavesNoTemp(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "f.json")
	for _, body := range []string{"one", "two"} {
		if err := WriteFileAtomic(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(p); string(got) != body {
			t.Fatalf("got %q want %q", got, body)
		}
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("temp file left behind: %v", entries)
	}
}

func TestReplaceFileCleansUpOnRenameFailure(t *testing.T) {
	dir := t.TempDir()
	dst := filepath.Join(dir, "existing")
	if err := os.Mkdir(dst, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := ReplaceFile(dst, ".tmp-*", []byte("data"), 0o600, NoSync); err == nil {
		t.Fatal("replaced a directory with a file")
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 || !entries[0].IsDir() {
		t.Fatalf("want only the original directory, got %v, %v", entries, err)
	}
}

func TestReplaceFileKeeping(t *testing.T) {
	dir := t.TempDir()
	path, prev := filepath.Join(dir, "a"), filepath.Join(dir, "a.prev")
	for i, want := range []string{"", "one", "two"} {
		next := []string{"one", "two", "three"}[i]
		kept, err := ReplaceFileKeeping(path, prev, ".tmp-*", []byte(next), 0o600, NoSync)
		if err != nil || kept != (want != "") {
			t.Fatalf("%s: kept %v, %v", next, kept, err)
		}
		if got, _ := os.ReadFile(path); string(got) != next {
			t.Fatalf("path holds %q, want %q", got, next)
		}
		if got, _ := os.ReadFile(prev); string(got) != want {
			t.Fatalf("prev holds %q, want %q", got, want)
		}
	}
	if left, _ := filepath.Glob(filepath.Join(dir, ".tmp-*")); len(left) != 0 {
		t.Fatalf("temporary files left: %v", left)
	}
}
