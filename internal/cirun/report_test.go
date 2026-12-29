package cirun

import (
	"encoding/xml"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/mocks"
)

func item(said Result, checks ...Result) Item {
	it := Item{Kind: "playbook", Name: "p", Reason: ""}
	for i, r := range checks {
		it.Checks = append(it.Checks, Check{Name: string(rune('a' + i)), Result: r, Detail: "why"})
	}
	it.settle(said)
	return it
}

func TestExitCodes(t *testing.T) {
	good := item(Passed, Passed)
	for _, tc := range []struct {
		name  string
		said  Result
		items []Item
		want  int
	}{
		{"all passed", Passed, []Item{good, good}, 0},
		{"a check does not apply", Passed, []Item{item(Passed, Passed, NotApplicable)}, 0},
		{"no items", Passed, nil, 3},
		{"no checks", Passed, []Item{good, item(Passed)}, 3},
		{"only checks that do not apply", Passed, []Item{item(Passed, NotApplicable)}, 3},
		{"an unchecked check in a playbook called passed", Passed, []Item{item(Passed, Passed, Incomplete)}, 3},
		{"an unfinished item", Passed, []Item{good, item(Incomplete, Passed)}, 3},
		{"a failed check in a playbook called passed", Passed, []Item{item(Passed, Passed, Failed)}, 1},
		{"a failure beats an unfinished item", Passed, []Item{item(Incomplete), item(Failed, Failed)}, 1},
		{"could not run beats a failure", Passed, []Item{item(Failed, Failed), item(CouldNotRun)}, 2},
		{"a result nobody knows", Passed, []Item{item("splendid", Passed)}, 2},
		{"a check nobody knows", Passed, []Item{item(Passed, Passed, "splendid")}, 2},
		{"the run could not start", CouldNotRun, nil, 2},
		{"stopped after a failure", Incomplete, []Item{item(Failed, Failed)}, 1},
		{"stopped", Incomplete, []Item{good}, 3},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &Report{Items: tc.items}
			if tc.said != Passed {
				r.Problem = "a problem"
			}
			r.settle(tc.said)
			if r.ExitCode != tc.want {
				t.Fatalf("exit %d (%s), want %d", r.ExitCode, r.Result, tc.want)
			}
			// A viewer of the JUnit must see red exactly when the job is red.
			b, err := r.JUnit()
			if err != nil {
				t.Fatal(err)
			}
			var got junitSuites
			if err := xml.Unmarshal(b, &got); err != nil {
				t.Fatalf("%v in\n%s", err, b)
			}
			if red := got.Failures+got.Errors > 0; red != (tc.want != 0) || got.Tests == 0 {
				t.Fatalf("exit %d but the JUnit has %d tests, %d failures, %d errors:\n%s", tc.want, got.Tests, got.Failures, got.Errors, b)
			}
		})
	}
}

func TestJUnitKeepsHostileText(t *testing.T) {
	it := item(Failed, Failed)
	it.Checks[0].Detail = "a </failure> & \x00\x1b[31m\nsecond line"
	r := &Report{Items: []Item{it}}
	r.settle(Passed)
	b, err := r.JUnit()
	if err != nil {
		t.Fatal(err)
	}
	var got junitSuites
	if err := xml.Unmarshal(b, &got); err != nil {
		t.Fatalf("%v in\n%s", err, b)
	}
	f := got.Suites[0].Cases[0].Failure
	if !strings.HasPrefix(f.Message, "a </failure> & ") || !strings.HasSuffix(f.Text, "second line") {
		t.Fatalf("lost text: %+v", f)
	}
}

func TestPlaybookMapping(t *testing.T) {
	for in, want := range map[string]Result{"passed": Passed, "failed": Failed, "incomplete": Incomplete,
		"stopped": Incomplete, "running": Incomplete, "could_not_run": CouldNotRun, "": CouldNotRun, "new": CouldNotRun} {
		if got := playbookResult(in); got != want {
			t.Errorf("result %q is %s, want %s", in, got, want)
		}
	}
	for _, tc := range []struct {
		in   mocks.Check
		want Result
	}{
		{mocks.Check{Result: "passed"}, Passed},
		{mocks.Check{Result: "failed"}, Failed},
		{mocks.Check{Result: "not_checked"}, Incomplete},
		{mocks.Check{Result: "not_checked", NotApplicable: true}, NotApplicable},
		{mocks.Check{Result: "new"}, CouldNotRun},
	} {
		if got := playbookCheck(tc.in).Result; got != tc.want {
			t.Errorf("check %+v is %s, want %s", tc.in, got, tc.want)
		}
	}
}
