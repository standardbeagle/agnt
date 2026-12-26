//go:build !windows

package platform

import (
	"bufio"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// startReady starts cmd and returns once it has printed its first line, so its
// SIGTERM handler is in place.
func startReady(t *testing.T, cmd *exec.Cmd) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd.Stdout = w
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	t.Cleanup(func() { _ = r.Close() })
	if _, err := bufio.NewReader(r).ReadString('\n'); err != nil {
		t.Fatalf("the program never said it was ready: %v", err)
	}
}

func TestStopOnCancel_LetsTheProgramSave(t *testing.T) {
	saved := filepath.Join(t.TempDir(), "saved")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-c",
		`trap 'echo done > "$0"; exit 0' TERM; echo ready; while :; do sleep 0.05; done`, saved)
	StopOnCancel(cmd, 30*time.Second)
	startReady(t, cmd)
	cancel()
	_ = cmd.Wait()
	if _, err := os.Stat(saved); err != nil {
		t.Fatalf("the program was killed before it could save: %v", err)
	}
}

func TestStopOnCancel_KillsAProgramThatIgnoresIt(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-c", `trap '' TERM; echo ready; while :; do sleep 0.05; done`)
	StopOnCancel(cmd, 100*time.Millisecond)
	startReady(t, cmd)
	cancel()
	if err := cmd.Wait(); err == nil {
		t.Fatal("a program that ignores SIGTERM ended by itself")
	}
}

// The shell dies of the SIGTERM at once; the program it started is the one that
// saves, and takes longer.
func TestStopGroupOnCancel_WaitsForAChildThatOutlivesItsShell(t *testing.T) {
	saved := filepath.Join(t.TempDir(), "saved")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-c",
		`sh -c 'trap "sleep 0.3; echo done > \"$0\"; exit 0" TERM; echo ready; while :; do sleep 0.05; done' "$0" & wait`, saved)
	StopGroupOnCancel(cmd, 30*time.Second)
	startReady(t, cmd)
	cancel()
	_ = cmd.Wait()
	if _, err := os.Stat(saved); err != nil {
		t.Fatalf("Wait returned before the child had saved, or it was killed: %v", err)
	}
}

func TestStopGroupOnCancel_KillsTheWholeGroupAfterTheGrace(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, "sh", "-c",
		`sh -c 'trap "" TERM; echo ready; while :; do sleep 0.05; done' & wait`)
	StopGroupOnCancel(cmd, 100*time.Millisecond)
	startReady(t, cmd)
	cancel()
	_ = cmd.Wait()
	if members := MembersOfPGID(cmd.Process.Pid); len(members) != 0 {
		t.Fatalf("still running after the stop: %v", members)
	}
}
