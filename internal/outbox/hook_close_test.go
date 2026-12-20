package outbox

import (
	"net"
	"runtime"
	"testing"
)

// The port is free when Close returns, also when Close comes before the
// server's goroutine has run. One P makes that order the usual one.
func TestHookClose_FreesThePortAtOnce(t *testing.T) {
	defer runtime.GOMAXPROCS(runtime.GOMAXPROCS(1))
	for range 20 {
		h, err := ListenHook(nil)
		if err != nil {
			t.Fatal(err)
		}
		addr := h.ln.Addr().String()
		h.Close()
		ln, err := net.Listen("tcp4", addr)
		if err != nil {
			t.Fatalf("the port is still held after Close: %v", err)
		}
		ln.Close()
	}
}
