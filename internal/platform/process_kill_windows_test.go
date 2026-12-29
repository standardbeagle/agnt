//go:build windows

package platform

import (
	"bufio"
	"errors"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
)

// startKillTree starts a process with one child and returns both identities.
func startKillTree(t *testing.T) (root, child ProcessIdentity) {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestKillHelperProcess$")
	cmd.Env = append(os.Environ(), "AGNT_KILL_HELPER=tree")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	// Until Wait, cmd holds a handle, so the root keeps its PID even once dead.
	t.Cleanup(func() { _ = stdin.Close(); _ = cmd.Wait() })
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatalf("the helper did not report its child: %v", err)
	}
	childPID, err := strconv.Atoi(strings.TrimSpace(line))
	if err != nil {
		t.Fatal(err)
	}
	root, rootOK := IdentifyProcess(cmd.Process.Pid)
	child, childOK := IdentifyProcess(childPID)
	if !rootOK || !childOK {
		t.Fatalf("cannot identify the helper (%v) or its child (%v)", rootOK, childOK)
	}
	return root, child
}

func running(id ProcessIdentity) bool {
	birth, ok := ProcessBirthID(id.PID)
	return ok && birth == id.Birth
}

// No t.Parallel() in these: they start real OS processes.

func TestKillProcessTree_KillsDescendantsAndRefusesALaterHolder(t *testing.T) {
	root, child := startKillTree(t)

	err := KillProcessTree(ProcessIdentity{PID: root.PID, Birth: "1"})
	if !errors.Is(err, ErrProcessIdentityChanged) {
		t.Fatalf("KillProcessTree(earlier holder) = %v, want ErrProcessIdentityChanged", err)
	}
	if !running(root) || !running(child) {
		t.Fatal("the tree of the process that holds the PID now was killed")
	}

	if err := KillProcessTree(root); err != nil {
		t.Fatalf("KillProcessTree: %v", err)
	}
	if running(root) || running(child) {
		t.Fatalf("still running: root %v, child %v", running(root), running(child))
	}
}

// A hook's shell can exit before its children when the timeout comes.
func TestKillProcessTree_ReachesTheChildrenOfAnExitedRoot(t *testing.T) {
	root, child := startKillTree(t)
	if err := KillProcess(root, 0); err != nil {
		t.Fatal(err)
	}
	if !running(child) {
		t.Fatal("killing the root alone took the child: the test proves nothing")
	}
	if err := KillProcessTree(root); err != nil {
		t.Fatalf("KillProcessTree: %v", err)
	}
	if running(child) {
		t.Fatal("the child of an exited root survived")
	}
}

// KillWindowsPID used to end only the named process here, while under WSL
// taskkill /T takes the tree: a port holder's children survived.
func TestKillWindowsPID_NativeKillsTheTree(t *testing.T) {
	root, child := startKillTree(t)
	if err := KillWindowsPID(root.PID); err != nil {
		t.Fatal(err)
	}
	if running(root) || running(child) {
		t.Fatalf("still running: root %v, child %v", running(root), running(child))
	}
}
