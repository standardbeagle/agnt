package protocol

import "testing"

func TestIsIsolatedSocket(t *testing.T) {
	t.Setenv("AGNT_SOCKET", "/tmp/agnt-ws-x-1000/d.sock")
	if IsIsolatedSocket(PlatformSocketPath()) {
		t.Error("the platform default is the shared daemon, even with AGNT_SOCKET set")
	}
	if !IsIsolatedSocket(DefaultSocketPath()) {
		t.Error("an AGNT_SOCKET daemon is isolated")
	}
	if IsIsolatedSocket("") {
		t.Error("an empty path is not isolated")
	}
	if l := LegacySocketPath(); l != "" && IsIsolatedSocket(l) {
		t.Error("the legacy shared path is not isolated")
	}
}
