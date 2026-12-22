package license

import (
	"os"
	"runtime"
	"testing"
)

// These say what revocations.json may and may not do. They use only what a
// user's commands use.

// A hash written into the file by hand revives nothing: only a license signed
// by a key that stands can vouch.
func TestRevocationFile_ABareHashIsNothing(t *testing.T) {
	f := newRevokeFixture(t)
	forged := f.mint(f.a, "seat_9", 300, "")
	notice := f.notice(1, f.a.serial)
	if _, err := Activate(f.mint(f.b, "seat_1", 100, notice), false); err != nil {
		t.Fatal(err)
	}
	h := licenseHash(forged)
	for _, content := range []string{
		`{"notice":"` + notice + `","keep":[{"hash":"` + h + `","by":"` + f.b.serial + `"}]}`,
		`{"notice":"` + notice + `","keep":[{"hash":"` + h + `","by":""}]}`,
		`{"notice":"` + notice + `","keep":["` + h + `"]}`,
		`{"notice":"` + notice + `","licenses":["` + h + `"]}`,
	} {
		if err := writeAtomic(revocationsPath(), []byte(content)); err != nil {
			t.Fatal(err)
		}
		f.refused(forged, content[len(content)-40:])
	}
}

// News about a key can end the license of another seat that is in use. The user
// is never offered to switch back to it.
func TestRevocationFile_NeverOffersARefusedLicense(t *testing.T) {
	f := newRevokeFixture(t)
	if _, err := Activate(f.mint(f.a, "seat_1", 300, ""), false); err != nil {
		t.Fatal(err)
	}
	out, err := Activate(f.mint(f.b, "seat_2", 30, f.notice(1, f.a.serial)), false)
	if err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	if out.SavedID != "" {
		if _, err := Use(out.SavedID); err != nil {
			t.Fatalf("offered a license that is refused: %v", err)
		}
	}
}

// With nothing to remember the file is not written, so it cannot fail an
// install.
func TestRevocationFile_NothingToRemember(t *testing.T) {
	f := newRevokeFixture(t)
	if err := os.MkdirAll(revocationsPath(), 0o700); err != nil { // a directory in its place
		t.Fatal(err)
	}
	if out, err := Activate(f.mint(f.b, "seat_1", 30, ""), false); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
	// With something to remember a failure does not undo the install either.
	if out, err := Activate(f.mint(f.b, "seat_1", 60, f.notice(1, f.a.serial)), false); err != nil || !out.InUse {
		t.Fatalf("%+v, %v", out, err)
	}
}

// What could not be read is not overwritten.
func TestRevocationFile_UnreadableIsLeftAlone(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("permissions do not stop this user from reading")
	}
	f := newRevokeFixture(t)
	const content = `{"notice":"","licenses":[]}`
	if err := writeAtomic(revocationsPath(), []byte(content)); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(revocationsPath(), 0); err != nil {
		t.Fatal(err)
	}
	if _, err := Activate(f.mint(f.b, "seat_1", 60, f.notice(1, f.a.serial)), false); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(revocationsPath(), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(revocationsPath()); err != nil || string(got) != content {
		t.Fatalf("overwritten with %.80s (%v)", got, err)
	}
}
