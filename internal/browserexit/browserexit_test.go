package browserexit

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestTail_KeepsLastWholeLines(t *testing.T) {
	tail := NewTail(32)
	// Written in pieces that straddle the bound: the split is the case.
	for _, chunk := range []string{"first line that will be cut\n", "sec", "ond\nthird\n", "fourth\n"} {
		if _, err := tail.Write([]byte(chunk)); err != nil {
			t.Fatal(err)
		}
	}
	got := tail.String()
	if got != "second\nthird\nfourth" {
		t.Fatalf("tail = %q, want the whole lines that fit, without the cut one", got)
	}

	big := NewTail(DefaultTailBytes)
	for i := 0; i < 100; i++ {
		fmt.Fprintf(big, "line %d\n", i)
	}
	lines := strings.Split(big.String(), "\n")
	if len(lines) != maxTailLines || lines[len(lines)-1] != "line 99" {
		t.Fatalf("tail kept %d lines ending %q, want %d ending \"line 99\"", len(lines), lines[len(lines)-1], maxTailLines)
	}
}

func TestTombstones_BoundedByAgeAndCount(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	ts := NewTombstones[*int](time.Minute, 3)
	ts.now = func() time.Time { return now }

	vals := make([]*int, 5)
	for i := range vals {
		v := i
		vals[i] = &v
		ts.Put(fmt.Sprintf("b%d", i), vals[i])
		now = now.Add(time.Second)
	}
	if n := len(ts.Snapshot()); n != 3 {
		t.Fatalf("%d entries, want the count bound 3", n)
	}
	if _, ok := ts.Get("b0"); ok {
		t.Error("oldest entry survived the count bound")
	}
	if v, ok := ts.Get("b4"); !ok || v != vals[4] {
		t.Error("newest entry missing")
	}

	if ts.CompareAndDelete("b4", vals[3]) {
		t.Error("CompareAndDelete removed an entry holding a different value")
	}
	if !ts.CompareAndDelete("b4", vals[4]) {
		t.Error("CompareAndDelete did not remove the matching entry")
	}

	now = now.Add(time.Minute)
	if left := ts.Snapshot(); len(left) != 0 {
		t.Fatalf("entries outlived the age bound: %v", left)
	}
}

func TestRecord_Describe(t *testing.T) {
	crash := Record{ExitCode: 3, Status: "exit status 3", Crashed: true}
	if crash.Describe() != "crashed: exit status 3" || crash.StateName() != "crashed" {
		t.Errorf("crash: %q / %q", crash.Describe(), crash.StateName())
	}
	clean := Record{ExitCode: 0, Status: "exit status 0"}
	if clean.Describe() != "exited unexpectedly: exit status 0" || clean.StateName() != "exited" {
		t.Errorf("clean: %q / %q", clean.Describe(), clean.StateName())
	}
	unknown := FromProcessState(nil, nil, time.Now(), "")
	if !unknown.Crashed || unknown.ExitCode != -1 {
		t.Errorf("a missing status must read as a crash with code -1, got %+v", unknown)
	}
}
