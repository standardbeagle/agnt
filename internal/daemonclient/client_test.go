//go:build unix

package daemonclient

import (
	"context"
	"io"
	"net"
	"path/filepath"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/agnt/internal/testutil/sockdir"
)

// Ending a stream must not wait for the next event or keepalive: agnt ssh
// closes its port forwards only after it.
func TestClient_StreamEventsEndsWithItsContext(t *testing.T) {
	t.Parallel()
	path := filepath.Join(sockdir.Short(t), "d.sock")
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	subscribed := make(chan struct{})
	go func() { // a daemon that has nothing to say
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = c.Read(make([]byte, 1))
		close(subscribed)
		_, _ = io.Copy(io.Discard, c)
	}()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ended := make(chan error, 1)
	go func() {
		ended <- NewClientWithPath(path).StreamEvents(ctx, protocol.StreamEventFilter{}, func(proxy.LogEntry) error { return nil })
	}()
	select {
	case <-subscribed:
	case err := <-ended:
		t.Fatalf("the stream ended before it subscribed: %v", err)
	}
	cancel()
	select {
	case err := <-ended:
		if err != nil {
			t.Fatalf("a cancelled stream reported %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the stream did not end with its context")
	}
}

func TestClient_ConnectToNonExistentDaemon(t *testing.T) {
	t.Parallel()
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "test.sock")

	client := NewClient(WithSocketPath(sockPath))
	err := client.Connect()
	if err != ErrSocketNotFound {
		t.Errorf("Expected ErrSocketNotFound, got %v", err)
	}
}

func TestClient_NotConnected(t *testing.T) {
	t.Parallel()
	tmpDir := sockdir.Short(t)
	sockPath := filepath.Join(tmpDir, "nonexistent.sock")

	client := NewClient(WithSocketPath(sockPath))

	// Try to ping without daemon running - should get ErrSocketNotFound
	// (The client attempts lazy connection on first operation)
	err := client.Ping()
	if err != ErrSocketNotFound {
		t.Errorf("Expected ErrSocketNotFound, got %v", err)
	}
}

// TestSessionBasedCleanup verifies that when a client that registered a session
// disconnects, only resources for that session's project path are cleaned up.
