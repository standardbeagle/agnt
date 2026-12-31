package crawldrive

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

type pipeClient struct{ state string }

func (c pipeClient) CrawlAttach(_ protocol.DirectoryFilter, id string) error {
	if id != "run" {
		return errors.New("unknown run")
	}
	return nil
}

func (c pipeClient) CrawlDrive(_ protocol.DirectoryFilter, _ string, q proto.Request) (proto.Reply, error) {
	switch q.Op {
	case "hello":
		return proto.Reply{Result: "ok", Driver: "agnt", Adapters: []string{"ui"}}, nil
	case "observe":
		return proto.Observed(c.state, nil), nil
	case "bye", "reset":
		return proto.OK(), nil
	}
	return proto.Reply{}, errors.New("daemon error")
}

func TestPipe(t *testing.T) {
	in := strings.NewReader("{\"op\":\"perform\",\"id\":7}\n{\"op\":\"bye\",\"id\":0}\n{}\n")
	var out bytes.Buffer
	if code := Pipe(t.Context(), pipeClient{}, "run", in, &out, io.Discard); code != 0 || out.String() != "{\"id\":7,\"result\":\"fault\",\"message\":\"daemon error\"}\n{\"id\":0,\"result\":\"ok\"}\n" {
		t.Fatal(code, out.String())
	}
}

func TestStatewalkObservationMismatch(t *testing.T) {
	if state := os.Getenv("AGNT_TEST_PIPE_STATE"); state != "" {
		os.Exit(Pipe(context.Background(), pipeClient{state}, "run", os.Stdin, os.Stdout, os.Stderr))
	}
	if runtime.GOOS == "windows" {
		t.Skip("statewalk --driver uses /bin/sh")
	}
	exe, err := exec.LookPath("statewalk")
	if err != nil {
		t.Skip("statewalk unavailable:", err)
	}
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	model := `model "tiny"
fixture "empty"
actor "buyer" role="customer"
machine "Cart" {
 state "Empty" initial=#true
 state "Full" terminal=#true
 instance "cart"
 action "add" {
  roles "customer"
  move from="Empty" to="Full"
  control "Add" adapter="ui"
 }
}`
	if err := os.WriteFile(filepath.Join(dir, "tiny.kdl"), []byte(model), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tiny.agnt.json"), []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, state := range []string{"?unmatched", "?ambiguous"} {
		t.Setenv("AGNT_TEST_PIPE_STATE", state)
		driver := crawlQuote(self) + " -test.run=^TestStatewalkObservationMismatch$"
		dest := t.TempDir()
		var log bytes.Buffer
		summary, code := (Options{Deadline: 30, NoConfirm: true}).model(t.Context(), &log, exe, driver, dir, ".", dest, "tiny")
		if code != 1 || summary.Summary.Failed == 0 || summary.Summary.Errors != 0 {
			t.Fatalf("exit %d, summary %+v: %s", code, summary, log.String())
		}
		if len(summary.Failures) == 0 || summary.Failures[0].Kind != "state-mismatch" || summary.Failures[0].At == "" {
			t.Fatalf("the summary does not say what failed: %+v", summary.Failures)
		}
		for _, path := range []string{"features/tiny/transitions.feature", "tiny.coverage.json", "tiny.junit.xml"} {
			if _, err := os.Stat(filepath.Join(dest, path)); err != nil {
				t.Fatal(err)
			}
		}
		data, err := os.ReadFile(filepath.Join(dest, "tiny.run.json"))
		var result struct {
			Scenarios []struct{ Failure struct{ Kind string } }
		}
		if err != nil || json.Unmarshal(data, &result) != nil || len(result.Scenarios) == 0 || result.Scenarios[0].Failure.Kind != "state-mismatch" || !bytes.Contains(data, []byte(state)) {
			t.Fatalf("%s: %v %s", state, err, data)
		}
	}
}

func TestRunSummary(t *testing.T) {
	for _, tc := range []struct {
		errors, failed      int
		transition, refusal string
		code                int
	}{
		{0, 0, "covered", "covered", 0},
		{0, 0, "no_surface", "no_route", 0},
		{0, 0, "missing", "covered", 3},
		{0, 0, "covered", "unsupported", 3},
		{0, 1, "missing", "missing", 1},
		{1, 1, "missing", "missing", 2},
	} {
		var summary crawlSummary
		summary.Summary.Errors = tc.errors
		summary.Summary.Failed = tc.failed
		summary.Coverage.Items.Transitions = []struct{ Status string }{{tc.transition}}
		summary.Coverage.Items.Refusals = []struct{ Status string }{{tc.refusal}}
		if got := summary.code(); got != tc.code {
			t.Errorf("%+v: %d", tc, got)
		}
	}
}

func TestCrawlFailures(t *testing.T) {
	const mismatch = `"kind":"data-mismatch","message":"the data differs","mismatches":[{"instance":"cart.total","expected":"1900","observed":"1400"}]`
	report := `{"scenarios":[
		{"outcome":"pass","failure":null},
		{"outcome":"not_checked","failure":{"kind":"unsupported","message":"no surface"}},
		{"outcome":"fail","failure":{` + mismatch + `,"at":"pairs.feature:72: Do undo","path":["add","code","remove","undo"],"shortestPath":["add","remove","undo","code","remove","undo"]}},
		{"outcome":"fail","failure":{` + mismatch + `,"at":"transitions.feature:76: Do undo","path":[],"shortestPath":["add","code","remove","undo"]}},
		{"outcome":"error","failure":{"kind":"driver-fault","message":"control missing","at":"pairs.feature:9: Do add","mismatches":[],"path":["open"],"shortestPath":[]}}
	]}`
	failures, err := crawlFailures([]byte(report))
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	for _, f := range failures {
		f.print(&out)
	}
	want := `data-mismatch in 2 scenario(s): the data differs
  1. add
  2. code
  3. remove
  4. undo
  cart.total: expected 1900, observed 1400
driver-fault in 1 scenario(s): control missing
  1. open
  at add
`
	if out.String() != want {
		t.Fatalf("got:\n%s", out.String())
	}
}
