package daemonclient

import (
	"errors"
	"fmt"
	"path/filepath"
)

// Why a daemon did not start.
//
// The auto-starter (go-cli-server) launches the daemon and waits for the
// socket. Since go-cli-server v0.5.10 it writes the daemon's output to
// <socket>.output.log and, when the hub never comes up, adds how the daemon
// exited and the end of that output to its "max retries exceeded waiting
// for hub" error. The commonest such exit is the socket directory: the
// daemon refuses one it does not own (AGNT_SOCKET=/tmp/x.sock puts the
// socket in root's /tmp), a symlink, or one it cannot create.
// explainStartError checks the directory the same way the daemon will and,
// when it finds the cause, names it in plain words ahead of that detail.

// explainStartError returns err with the cause named when a check of the
// socket's directory finds why the daemon could not start; otherwise err,
// with a pointer to `agnt daemon start`, which runs the daemon in the
// foreground with its own error on the terminal. nil stays nil.
func explainStartError(socketPath string, err error) error {
	if err == nil {
		return nil
	}
	if socketPath == "" {
		socketPath = DefaultSocketPath()
	}
	if problem := socketDirProblem(filepath.Dir(socketPath)); problem != "" {
		return &StartError{Cause: problem, Err: err}
	}
	return &StartError{Err: err}
}

// StartError is a failed daemon start, with the cause when it is known.
type StartError struct {
	// Cause is what stopped the daemon, in words; empty when unknown.
	Cause string
	Err   error
}

func (e *StartError) Error() string {
	if e.Cause != "" {
		return fmt.Sprintf("the agnt daemon could not start: %s (%v)", e.Cause, e.Err)
	}
	return fmt.Sprintf("%v (run `agnt daemon start` to see the daemon's own error)", e.Err)
}

func (e *StartError) Unwrap() error { return e.Err }

// IsStartError reports whether err is a failed daemon start.
func IsStartError(err error) bool {
	var se *StartError
	return errors.As(err, &se)
}
