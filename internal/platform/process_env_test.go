//go:build linux || darwin

package platform

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestProcessEnv(t *testing.T) {
	const key = "AGNT_TEST_PROCESS_ENV"
	if os.Getenv(key) == "child=value with spaces" {
		fmt.Println("ready")
		_, _ = io.Copy(io.Discard, os.Stdin)
		return
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestProcessEnv$")
	cmd.Env = append(os.Environ(), key+"=child=value with spaces")
	in, err := cmd.StdinPipe()
	require.NoError(t, err)
	out, err := cmd.StdoutPipe()
	require.NoError(t, err)
	require.NoError(t, cmd.Start())
	defer in.Close()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	line, err := bufio.NewReader(out).ReadString('\n')
	require.NoError(t, err)
	require.Equal(t, "ready\n", line)
	pid := cmd.Process.Pid
	value, ok := ProcessEnv(pid, key)
	require.True(t, ok)
	require.Equal(t, "child=value with spaces", value)
	_, ok = ProcessEnv(pid, key+"_MISSING")
	require.False(t, ok)
	require.NoError(t, in.Close())
	require.NoError(t, <-done)
	_, ok = ProcessEnv(pid, key)
	require.False(t, ok)
}
