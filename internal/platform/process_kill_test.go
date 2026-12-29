//go:build linux || darwin || windows

package platform

import (
	"errors"
	"os"
	"os/exec"
	"testing"
)

// A PID found earlier may be another process's by the time it is killed. The
// identity taken then must refuse that process and still kill its own.
//
// No t.Parallel(): starts a real OS process.
func TestKillProcess_RefusesALaterHolderOfThePID(t *testing.T) {
	cmd := exec.Command(os.Args[0], "-test.run=^TestKillHelperProcess$")
	cmd.Env = append(os.Environ(), "AGNT_KILL_HELPER=wait")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = stdin.Close(); _ = cmd.Wait() })
	id, ok := IdentifyProcess(cmd.Process.Pid)
	if !ok {
		t.Fatalf("cannot identify pid %d", cmd.Process.Pid)
	}

	earlier := ProcessIdentity{PID: id.PID, Birth: "1"}
	if err := KillProcess(earlier, 0); !errors.Is(err, ErrProcessIdentityChanged) {
		t.Fatalf("KillProcess(earlier holder) = %v, want ErrProcessIdentityChanged", err)
	}
	if now, ok := ProcessBirthID(id.PID); !ok || now != id.Birth {
		t.Fatal("the process that holds the PID now was killed")
	}

	if err := KillProcess(id, 0); err != nil {
		t.Fatalf("KillProcess: %v", err)
	}
	_ = cmd.Wait() // returns only if it is dead
	if err := KillProcess(id, 0); err != nil {
		t.Fatalf("killing a process that is gone = %v, want success", err)
	}
}
