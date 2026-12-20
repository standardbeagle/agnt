package daemon

import (
	"bufio"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strconv"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const portHelperArg = "-test.run=^TestPortListenerHelper$"

func TestPortListenerHelper(t *testing.T) {
	port := os.Getenv("AGNT_TEST_LISTEN_PORT")
	if port == "" {
		return
	}
	if os.Getenv("AGNT_TEST_IGNORE_TERM") == "1" {
		signal.Ignore(syscall.SIGTERM)
	}
	addr := "127.0.0.1:" + port
	ln, err := net.Listen("tcp", addr)
	// Winsock reports WSAEADDRINUSE rather than syscall.EADDRINUSE.
	if errors.Is(err, syscall.EADDRINUSE) || (runtime.GOOS == "windows" && errors.Is(err, syscall.Errno(10048))) {
		fmt.Fprintf(os.Stderr, "listen EADDRINUSE %s: %v\n", addr, err)
		os.Exit(1)
	}
	require.NoError(t, err)
	defer ln.Close()
	fmt.Println(ln.Addr().(*net.TCPAddr).Port)
	for {
		conn, err := ln.Accept()
		require.NoError(t, err)
		_ = conn.Close()
	}
}

type testPortHolder struct {
	port, pid int
	done      chan struct{}
}

func startPortHolder(t *testing.T, marker string) testPortHolder {
	t.Helper()
	return startPortHolderWith(t, marker, func(*exec.Cmd) {})
}

func startPortHolderWith(t *testing.T, marker string, configure func(*exec.Cmd)) testPortHolder {
	t.Helper()
	cmd := exec.Command(os.Args[0], portHelperArg, "--", "private-argument")
	cmd.Env = append(configuredEnv(os.Environ()), "AGNT_TEST_LISTEN_PORT=0")
	if marker != "" {
		cmd.Env = append(cmd.Env, launchMarkerEnv+"="+marker)
	}
	configure(cmd)
	out, err := cmd.StdoutPipe()
	require.NoError(t, err)
	require.NoError(t, cmd.Start())
	h := testPortHolder{pid: cmd.Process.Pid, done: make(chan struct{})}
	go func() {
		_ = cmd.Wait()
		close(h.done)
	}()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		h.requireExited(t)
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	require.NoError(t, err)
	h.port, err = strconv.Atoi(line[:len(line)-1])
	require.NoError(t, err)
	return h
}

func (h testPortHolder) requireExited(t *testing.T) {
	t.Helper()
	select {
	case <-h.done:
	case <-time.After(5 * time.Second):
		t.Fatalf("pid %d did not exit", h.pid)
	}
}

func (h testPortHolder) requireListening(t *testing.T) {
	t.Helper()
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", h.port), time.Second)
	require.NoError(t, err)
	_ = conn.Close()
	select {
	case <-h.done:
		t.Fatalf("holder %d exited", h.pid)
	default:
	}
}
