package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestActivationKeyReadsFileStdinOrLiteral(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "a@example.com.agnt-license.txt")
	if err := os.WriteFile(file, []byte("  MFRGG===\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	got, err := activationKey(file, nil)
	if err != nil || got != "MFRGG===" {
		t.Fatalf("file: got %q, %v; want the trimmed blob", got, err)
	}

	got, err = activationKey("-", strings.NewReader("MFRGG===\n"))
	if err != nil || got != "MFRGG===" {
		t.Fatalf("stdin: got %q, %v", got, err)
	}

	got, err = activationKey("MFRGG===", nil)
	if err != nil || got != "MFRGG===" {
		t.Fatalf("literal: got %q, %v", got, err)
	}

	// A directory is not a license file: the argument is taken as the key and
	// fails validation later, rather than being read.
	got, err = activationKey(dir, nil)
	if err != nil || got != dir {
		t.Fatalf("directory: got %q, %v", got, err)
	}
}

func TestActivationKeyRefusesEmptyAndOversizedInput(t *testing.T) {
	if _, err := activationKey("-", strings.NewReader("  \n")); err == nil || !strings.Contains(err.Error(), "no license") {
		t.Fatalf("empty stdin: err = %v", err)
	}
	big := filepath.Join(t.TempDir(), "big.txt")
	if err := os.WriteFile(big, []byte(strings.Repeat("A", maxLicenseFile+1)), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := activationKey(big, nil); err == nil || !strings.Contains(err.Error(), "larger than") {
		t.Fatalf("oversized file: err = %v", err)
	}
}
