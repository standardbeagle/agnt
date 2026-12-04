package main

import (
	"reflect"
	"testing"
)

func TestMergePathLists(t *testing.T) {
	inherited := `C:\WINDOWS\system32;C:\Users\a\AppData\Local\Microsoft\WindowsApps;;C:\Program Files\Go\bin`
	machine := `C:\WINDOWS\System32\;C:\Program Files\Go\bin`
	user := `C:\Users\a\AppData\Local\Microsoft\WindowsApps;C:\Users\a\AppData\Roaming\npm; C:\Users\a\.local\bin\`

	merged, added := mergePathLists(inherited, []string{machine, user}, ";")

	wantMerged := `C:\WINDOWS\system32;C:\Users\a\AppData\Local\Microsoft\WindowsApps;C:\Program Files\Go\bin;C:\Users\a\AppData\Roaming\npm;C:\Users\a\.local\bin\`
	if merged != wantMerged {
		t.Fatalf("merged:\n got %q\nwant %q", merged, wantMerged)
	}
	wantAdded := []string{`C:\Users\a\AppData\Roaming\npm`, `C:\Users\a\.local\bin\`}
	if !reflect.DeepEqual(added, wantAdded) {
		t.Fatalf("added = %q, want %q", added, wantAdded)
	}
}

func TestMergePathLists_NothingMissing(t *testing.T) {
	merged, added := mergePathLists(`C:\a;C:\b`, []string{`c:\A\;C:\b`}, ";")
	if merged != `C:\a;C:\b` || len(added) != 0 {
		t.Fatalf("merged %q added %q; want unchanged, none added", merged, added)
	}
}
