//go:build !windows

package tools

import (
	"bufio"
	"context"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/standardbeagle/go-cli-server/protocol"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The MCP tool's restart asked the daemon to stop and started the next one on
// the reply, while the old process was still stopping its work: the new
// daemon's start kills such a process and leaves that work running untracked
// (models/races/daemon-replace-race.kdl).
//
// The old daemon here is a hub that closes its listener on SHUTDOWN, as a real
// one does first, and a process that finishes stopping only when released. The
// new one is a script. Both write to one log, whose order is the answer.
func TestDaemonToolRestart_WaitsForTheOldProcess(t *testing.T) {
	sock := shortDemoSock(t)
	dir := t.TempDir()
	logPath := filepath.Join(dir, "order.log")
	events := func() string {
		b, _ := os.ReadFile(logPath)
		return strings.Join(strings.Fields(string(b)), " ")
	}

	old := exec.Command("sh", "-c", `read _; echo old-stopped >>"$1"`, "sh", logPath)
	release, err := old.StdinPipe()
	require.NoError(t, err)
	require.NoError(t, old.Start())
	reaped := make(chan struct{})
	go func() { _ = old.Wait(); close(reaped) }()
	t.Cleanup(func() { _ = old.Process.Kill(); <-reaped })
	require.NoError(t, os.WriteFile(sock+".pid", []byte(strconv.Itoa(old.Process.Pid)), 0o600))

	next := filepath.Join(dir, "next-daemon")
	require.NoError(t, os.WriteFile(next, []byte("#!/bin/sh\necho new-started >>'"+logPath+"'\n"), 0o755))

	ln, err := net.Listen("unix", sock)
	require.NoError(t, err)
	t.Cleanup(func() { _ = ln.Close() })
	go serveUntilShutdown(ln)

	// The old process finishes only once the tool is waiting for it. A tool that
	// does not wait starts the new daemon first.
	real := waitForDaemonExit
	t.Cleanup(func() { waitForDaemonExit = real })
	waitForDaemonExit = func(ctx context.Context, socketPath string, pid int, bound time.Duration) error {
		assert.Equal(t, old.Process.Pid, pid)
		assert.Empty(t, events(), "the new daemon started before the wait for the old one")
		_ = release.Close()
		return real(ctx, socketPath, pid, bound)
	}

	dt := NewDaemonTools(daemonclient.AutoStartConfig{
		SocketPath: sock, DaemonPath: next, StartTimeout: 200 * time.Millisecond,
	}, "")
	t.Cleanup(func() { _ = dt.Close() })
	// The script never listens, so the restart itself ends in an error.
	_, _, err = handleDaemonRestart(context.Background(), dt)
	require.NoError(t, err)

	wait.Until(t, "the new daemon to start", func() bool { return strings.Contains(events(), "new-started") })
	assert.Equal(t, "old-stopped new-started", events())
}

// serveUntilShutdown answers every command OK and, on SHUTDOWN, closes the
// listener after the reply.
func serveUntilShutdown(ln net.Listener) {
	for {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		go func() {
			defer c.Close()
			r, w := bufio.NewReader(c), protocol.NewWriter(c)
			var frame strings.Builder
			for {
				b, err := r.ReadByte()
				if err != nil {
					return
				}
				frame.WriteByte(b)
				if !strings.HasSuffix(frame.String(), protocol.CommandTerminator) {
					continue
				}
				stop := strings.HasPrefix(frame.String(), "SHUTDOWN")
				frame.Reset()
				if stop {
					// Closed first, so nothing reaches this hub after the reply.
					_ = ln.Close()
				}
				_ = w.WriteOK("")
				if stop {
					return
				}
			}
		}()
	}
}
