package daemonclient

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/protocol"
)

func TestCrawlVerifyConnection(t *testing.T) {
	c := NewClientWithPath("project.sock")
	defer c.Close()
	for _, filter := range []protocol.DirectoryFilter{{Directory: "project"}, {SessionCode: "session"}} {
		conn := c.crawlConnection("VERIFY", filter)
		if conn == c.conn || conn.SocketPath() != c.SocketPath() {
			t.Fatal("scoped verification needs an independent deadline on the same daemon")
		}
		conn.Close()
		if c.crawlConnection("CHECK", filter) != c.conn {
			t.Fatal("passive check changed connection")
		}
	}
	if c.crawlConnection("VERIFY", protocol.DirectoryFilter{}) != c.conn {
		t.Fatal("lost implicit session")
	}
}

func TestCrawlRunConnections(t *testing.T) {
	c := NewClientWithPath("project.sock")
	defer c.Close()
	for _, op := range []string{"START", "DRIVE", "END"} {
		conn := c.crawlConnection(op, protocol.DirectoryFilter{Directory: "project"})
		if conn == c.conn || conn.SocketPath() != c.SocketPath() {
			t.Fatalf("%s needs a dedicated deadline", op)
		}
		conn.Close()
	}
}
