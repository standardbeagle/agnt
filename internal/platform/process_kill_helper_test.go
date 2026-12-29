package platform

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"testing"
)

// TestKillHelperProcess is the process the kill tests start. It does nothing in
// a normal run. "wait" blocks until its stdin closes, which the test's own end
// does too. "tree" starts a "wait" child, prints its PID and waits for it.
func TestKillHelperProcess(t *testing.T) {
	switch os.Getenv("AGNT_KILL_HELPER") {
	case "wait":
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	case "tree":
		child := exec.Command(os.Args[0], "-test.run=^TestKillHelperProcess$")
		child.Env = append(os.Environ(), "AGNT_KILL_HELPER=wait")
		child.Stdin = os.Stdin
		if err := child.Start(); err != nil {
			os.Exit(2)
		}
		fmt.Println(child.Process.Pid)
		_ = child.Wait()
		os.Exit(0)
	}
}
