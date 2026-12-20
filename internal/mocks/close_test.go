package mocks

import (
	"net"
	"runtime"
	"testing"
)

// The port is free when Close returns, also when Close comes before the
// server's goroutine has run. One P makes that order the usual one.
func TestSetClose_FreesThePortAtOnce(t *testing.T) {
	defer runtime.GOMAXPROCS(runtime.GOMAXPROCS(1))
	for range 20 {
		set, err := Open(Options{ProjectDir: t.TempDir(), Services: []ServiceConfig{{Name: "stripe"}}, Warn: func(_, m string) { t.Error(m) }})
		if err != nil {
			t.Fatal(err)
		}
		addr := set.Server("stripe").ln.Addr().String()
		set.Close()
		ln, err := net.Listen("tcp4", addr)
		if err != nil {
			t.Fatalf("the port is still held after Close: %v", err)
		}
		ln.Close()
	}
}
