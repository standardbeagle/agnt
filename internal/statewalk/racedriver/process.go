//go:build statewalk

package racedriver

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
)

// Process is product code in a process of its own, for a model in which the operating system kills one:
// this test binary running a single test, which answers commands with Serve.
type Process struct {
	Pid    int
	Exited chan struct{} // closed once it has been reaped

	cmd *exec.Cmd
	in  io.WriteCloser
	out *bufio.Scanner
}

type processReply struct {
	State string `json:"state"`
	Err   string `json:"err,omitempty"`
}

// StartProcess runs the named test in dir, with env added to this process's own.
func StartProcess(test, dir string, env ...string) (*Process, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	p := &Process{cmd: exec.Command(exe, "-test.run=^"+test+"$"), Exited: make(chan struct{})}
	p.cmd.Dir, p.cmd.Env, p.cmd.Stderr = dir, append(os.Environ(), env...), os.Stderr
	if p.in, err = p.cmd.StdinPipe(); err != nil {
		return nil, err
	}
	// Not StdoutPipe: Wait would close it under a reader.
	read, write, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	p.cmd.Stdout, p.out = write, bufio.NewScanner(read)
	err = p.cmd.Start()
	_ = write.Close()
	if err != nil {
		_ = read.Close()
		return nil, err
	}
	p.Pid = p.cmd.Process.Pid
	go func() {
		defer close(p.Exited)
		_ = p.cmd.Wait()
	}()
	return p, nil
}

// Ask sends one command and returns the state it left the process in.
func (p *Process) Ask(command string) (string, error) {
	if _, err := fmt.Fprintln(p.in, command); err != nil {
		return "", fmt.Errorf("%s: %w", command, err)
	}
	if !p.out.Scan() {
		return "", fmt.Errorf("%s: the process ended", command)
	}
	var rep processReply
	if err := json.Unmarshal(p.out.Bytes(), &rep); err != nil {
		return "", fmt.Errorf("%s: %q: %w", command, p.out.Text(), err)
	}
	if rep.Err != "" {
		return rep.State, errors.New(rep.Err)
	}
	return rep.State, nil
}

// End lets the process return from Serve and waits for it to exit.
func (p *Process) End() {
	_ = p.in.Close()
	<-p.Exited
}

// Kill is the operating system's kill.
func (p *Process) Kill() {
	_ = p.cmd.Process.Kill()
	<-p.Exited
}

// Serve answers the commands of the process's driver until End, or until the driver is gone. The caller
// then exits the process: the test framework's own line must not follow on stdout.
func Serve(answer func(command string) (state string, err error)) {
	in, out := bufio.NewScanner(os.Stdin), json.NewEncoder(os.Stdout)
	for in.Scan() {
		state, err := answer(in.Text())
		rep := processReply{State: state}
		if err != nil {
			rep.Err = err.Error()
		}
		if out.Encode(rep) != nil {
			return
		}
	}
}
