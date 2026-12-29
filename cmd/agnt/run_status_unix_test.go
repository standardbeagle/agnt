//go:build unix

package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// `agnt run` is no party to OSC 7501: the agent's reports reach the terminal and
// the terminal's answer to its query reaches the agent, byte for byte.
func TestRunStatusReportsPassThrough(t *testing.T) {
	resumeModes(t, func(t *testing.T, flags ...string) {
		tt := startAgntRun(t, "", flags...)
		for _, seq := range []string{statusReport, statusQuery} {
			if n := strings.Count(tt.output(), seq); n != 1 {
				t.Errorf("the terminal got %q %d times, want once", seq, n)
			}
		}
		// In two parts, as a slow terminal may send it.
		tt.key(statusAnswer[:9])
		tt.key(statusAnswer[9:])
		tt.await(t, "the answer to reach the agent", func() bool {
			got, _ := os.ReadFile(filepath.Join(tt.dir, "input"))
			return strings.Contains(string(got), statusAnswer)
		})
	})
}
