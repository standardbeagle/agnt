package cirun

import (
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"slices"
	"strings"
)

// Result is how a run, or one item or check of it, ended.
type Result string

const (
	Passed      Result = "passed"
	Failed      Result = "failed"
	CouldNotRun Result = "could_not_run"
	// Incomplete means it did not fail, and did not show that the app is right.
	Incomplete Result = "incomplete"
	// NotApplicable is a check that has no meaning for this app. Checks only.
	NotApplicable Result = "not_applicable"
)

// worst orders results as the exit codes of agnt crawl run do: 2, 1, 3, 0. A
// value it does not know is a could_not_run, so that nothing new ever passes.
func worst(a, b Result) Result {
	order := []Result{CouldNotRun, Failed, Incomplete, Passed}
	i, j := slices.Index(order, a), slices.Index(order, b)
	if i < 0 || j < 0 {
		return CouldNotRun
	}
	return order[min(i, j)]
}

// ExitCode is the command's exit code for a run that ended with r.
func (r Result) ExitCode() int {
	switch r {
	case Passed:
		return 0
	case Failed:
		return 1
	case Incomplete:
		return 3
	}
	return 2
}

// Check is one thing an item looked at.
type Check struct {
	Name   string `json:"name"`
	Result Result `json:"result"`
	Detail string `json:"detail,omitempty"`
}

// Item is one playbook or one replay.
type Item struct {
	Kind    string  `json:"kind"` // playbook or replay
	Name    string  `json:"name"`
	Service string  `json:"service,omitempty"`
	Seed    uint64  `json:"seed,omitempty"`
	Result  Result  `json:"result"`
	Reason  string  `json:"reason,omitempty"`
	Millis  int64   `json:"duration_ms"`
	Checks  []Check `json:"checks"`
	// Steps is what a playbook did, in order.
	Steps []string `json:"steps,omitempty"`
}

// Report is one run of agnt ci run, saved as report.json.
type Report struct {
	ID       string `json:"id"`
	Started  string `json:"started"`
	Millis   int64  `json:"duration_ms"`
	Result   Result `json:"result"`
	ExitCode int    `json:"exit_code"`
	// Problem is why the run could not start, or why it ended early.
	Problem string `json:"problem,omitempty"`
	// Warnings do not change the result: the license ends soon, or a script
	// does not use a mock's address.
	Warnings []string `json:"warnings,omitempty"`
	Items    []Item   `json:"items"`
}

// settle works out the item's result from its checks and what was said of it.
// A pass needs a check that was made and passed.
func (it *Item) settle(said Result) {
	it.Result = worst(said, Passed)
	made := false
	for _, c := range it.Checks {
		if c.Result == NotApplicable {
			continue
		}
		made = made || c.Result == Passed
		it.Result = worst(it.Result, c.Result)
	}
	if it.Result == Passed && !made {
		it.Result, it.Reason = Incomplete, "nothing was checked"
	}
	if it.Result == Incomplete && it.Reason == "" {
		it.Reason = "a check was not made"
	}
}

// settle works out the run's result from its items and problem, which counts as
// said.
func (r *Report) settle(said Result) {
	r.Result = worst(said, Passed)
	for _, it := range r.Items {
		r.Result = worst(r.Result, it.Result)
	}
	if len(r.Items) == 0 && r.Result == Passed {
		r.Result, r.Problem = Incomplete, "the ci block of .agnt.kdl selects no playbook and no replay, so nothing was tested"
	}
	r.ExitCode = r.Result.ExitCode()
}

// JSON is the content of report.json.
func (r *Report) JSON() ([]byte, error) {
	b, err := json.MarshalIndent(r, "", "  ")
	return append(b, '\n'), err
}

type junitSuites struct {
	XMLName  xml.Name     `xml:"testsuites"`
	Name     string       `xml:"name,attr"`
	Tests    int          `xml:"tests,attr"`
	Failures int          `xml:"failures,attr"`
	Errors   int          `xml:"errors,attr"`
	Skipped  int          `xml:"skipped,attr"`
	Time     string       `xml:"time,attr"`
	Suites   []junitSuite `xml:"testsuite"`
}

type junitSuite struct {
	Name     string      `xml:"name,attr"`
	Tests    int         `xml:"tests,attr"`
	Failures int         `xml:"failures,attr"`
	Errors   int         `xml:"errors,attr"`
	Skipped  int         `xml:"skipped,attr"`
	Time     string      `xml:"time,attr"`
	Cases    []junitCase `xml:"testcase"`
	Output   string      `xml:"system-out,omitempty"`
}

type junitCase struct {
	Class   string     `xml:"classname,attr"`
	Name    string     `xml:"name,attr"`
	Time    string     `xml:"time,attr"`
	Failure *junitText `xml:"failure"`
	Error   *junitText `xml:"error"`
	Skipped *junitText `xml:"skipped"`
}

type junitText struct {
	Message string `xml:"message,attr"`
	Text    string `xml:",chardata"`
}

func (s *junitSuite) add(name string, r Result, detail string) {
	first, _, _ := strings.Cut(detail, "\n")
	text := &junitText{Message: first, Text: detail}
	c := junitCase{Class: s.Name, Name: name, Time: "0"}
	switch r {
	case Passed:
	case Failed:
		c.Failure = text
		s.Failures++
	case NotApplicable:
		c.Skipped = text
		s.Skipped++
	default:
		// Not made is no "skipped": viewers paint those green while the job is red.
		c.Error = text
		s.Errors++
	}
	s.Tests++
	s.Cases = append(s.Cases, c)
}

func seconds(ms int64) string { return fmt.Sprintf("%.3f", float64(ms)/1000) }

// JUnit is the content of junit.xml: a suite for each item and a case for each
// check. It is red whenever the exit code is not 0.
func (r *Report) JUnit() ([]byte, error) {
	out := junitSuites{Name: "agnt ci run", Time: seconds(r.Millis)}
	add := func(s junitSuite) {
		out.Tests, out.Failures, out.Errors, out.Skipped = out.Tests+s.Tests, out.Failures+s.Failures, out.Errors+s.Errors, out.Skipped+s.Skipped
		out.Suites = append(out.Suites, s)
	}
	if r.Problem != "" {
		s := junitSuite{Name: "agnt ci run", Time: seconds(r.Millis)}
		s.add("run", worst(r.Result, Incomplete), r.Problem)
		add(s)
	}
	for _, it := range r.Items {
		s := junitSuite{Name: it.Kind + " " + it.Name, Time: seconds(it.Millis), Output: strings.Join(it.Steps, "\n")}
		for _, c := range it.Checks {
			s.add(c.Name, c.Result, c.Detail)
		}
		shown := slices.ContainsFunc(it.Checks, func(c Check) bool { return c.Result == it.Result })
		if it.Result != Passed && !shown {
			s.add("run", it.Result, it.Reason)
		}
		add(s)
	}
	b, err := xml.MarshalIndent(out, "", "  ")
	return append([]byte(xml.Header), append(b, '\n')...), err
}

// print writes the run for a build log.
func (r *Report) print(w io.Writer) {
	for _, it := range r.Items {
		fmt.Fprintf(w, "%-13s %s %s", it.Result, it.Kind, it.Name)
		if it.Seed != 0 {
			fmt.Fprintf(w, " (seed %d)", it.Seed)
		}
		fmt.Fprintf(w, " %ss\n", seconds(it.Millis))
		if it.Reason != "" {
			fmt.Fprintf(w, "    %s\n", it.Reason)
		}
		for _, c := range it.Checks {
			if c.Result != Passed && c.Result != NotApplicable {
				fmt.Fprintf(w, "    %s: %s: %s\n", c.Result, c.Name, c.Detail)
			}
		}
	}
	if r.Problem != "" {
		fmt.Fprintln(w, r.Problem)
	}
	fmt.Fprintf(w, "%s (exit %d)\n", r.Result, r.ExitCode)
}
