//go:build linux

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/standardbeagle/agnt/internal/testutil/wait"
)

// stubWorld is a world whose agnt is a shell script, so its `daemon stop` does what the test says.
func stubWorld(t *testing.T, script string) *world {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "agnt")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n"+script+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AGNT_BIN", bin)
	root := t.TempDir()
	return &world{root: root, env: append(os.Environ(), "AGNT_SOCKET="+filepath.Join(root, "d.sock"))}
}

// startStray starts a process that carries the world's socket, and waits until /proc shows it.
func startStray(t *testing.T, w *world, env ...string) (pid int, ended <-chan error) {
	t.Helper()
	cmd := exec.Command("sleep", "86400")
	cmd.Env = append(append([]string{}, w.env...), env...)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill() })
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	wait.Until(t, "the stray shows in /proc", func() bool {
		for _, p := range w.procs() {
			if p.pid == cmd.Process.Pid {
				return true
			}
		}
		return false
	})
	return cmd.Process.Pid, done
}

func TestCloseReportsAndKillsWhatOutlivesTheWorld(t *testing.T) {
	for name, tc := range map[string]struct {
		stop string   // the stub agnt
		env  []string // the stray's own environment
		want []string
	}{
		"a failed stop and a process the daemon did not launch": {
			stop: "echo no daemon here >&2; exit 1",
			want: []string{"`agnt daemon stop` failed", "no daemon here", "the daemon did not stop cleanly", "not launched by the daemon"},
		},
		"a clean stop and a script the daemon launched": {
			stop: "exit 0",
			env:  []string{"AGNT_LAUNCHED_BY=1"},
			want: []string{"the daemon stopped cleanly", ", launched by the daemon"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			w := stubWorld(t, tc.stop)
			pid, ended := startStray(t, w, tc.env...)
			err := w.close()
			if err == nil {
				t.Fatal("close reported nothing")
			}
			for _, want := range append(tc.want, fmt.Sprintf("pid %d, parent %d", pid, os.Getpid()), "sleep 86400") {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("the report lacks %q: %v", want, err)
				}
			}
			end := wait.For(t, "the stray to be killed", ended)
			if exit, ok := end.(*exec.ExitError); !ok || exit.Sys().(syscall.WaitStatus).Signal() != syscall.SIGKILL {
				t.Errorf("the stray ended with %v, not SIGKILL", end)
			}
		})
	}
}

func TestCloseStopsTheShimWatcherWithoutAReport(t *testing.T) {
	w := stubWorld(t, "exit 0")
	// A process whose arguments are those of `agnt shim watch`.
	cmd := exec.Command("sh", "shim", "watch")
	script := filepath.Join(w.root, "shim")
	if err := os.WriteFile(script, []byte("read never\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd.Dir, cmd.Env = w.root, w.env
	in, err := cmd.StdinPipe() // held open, so read blocks
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	wait.Until(t, "the watcher shows in /proc", func() bool { ps := w.procs(); return len(ps) == 1 && ps[0].shimWatcher() })
	if err := w.close(); err != nil {
		t.Errorf("close reported the watcher: %v", err)
	}
	wait.For(t, "the watcher to be stopped", ended)
}

func TestCloseOfACleanWorldReportsNothing(t *testing.T) {
	if err := stubWorld(t, "exit 0").close(); err != nil {
		t.Fatal(err)
	}
}

func TestReportReachesTheFileAndNamesTheScenario(t *testing.T) {
	path := filepath.Join(t.TempDir(), "report")
	t.Setenv("AGNT_DRIVER_REPORT", path)
	report(scenario{model: "mocks", fixture: "approved-project", reset: 7, steps: []string{"Session.open s1 by dev"}}.String())
	report("second")
	got, _ := os.ReadFile(path)
	if want := "model mocks, fixture approved-project, reset 7 [Session.open s1 by dev]\nsecond\n"; string(got) != want {
		t.Fatalf("the report is %q, want %q", got, want)
	}
}
