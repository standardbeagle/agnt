// Package bubble runs a test of servers and clients where waiting takes no
// time: a testing/synctest bubble whose network is in memory.
//
// Time in a bubble moves only when every goroutine in it waits for something
// in it. A goroutine that waits for a real socket does not count, so one real
// listener stops the clock for good. Serve, Listen, Dial and Transport give a
// test in a bubble its own network; in a test outside one they give this
// machine's, which a test about the connection itself (lost, slow, large)
// should use, because an in-memory connection has no buffers and no resets.
//
// What cannot be in a bubble: child processes, watched files, a browser, and
// a sync.Mutex held across a wait (use Mutex).
package bubble

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// networks holds the network of each test that is in a bubble.
var networks sync.Map // testing.TB -> *network

// Test runs f in a bubble with a network of its own. Its time starts at the
// real time, not at synctest's year 2000. Like any bubble, f can't call t.Run
// or t.Parallel.
func Test(t *testing.T, f func(t *testing.T)) {
	t.Helper()
	now := time.Now()
	synctest.Test(t, func(t *testing.T) {
		time.Sleep(time.Until(now))
		networks.Store(t, &network{listeners: map[string]*listener{}})
		t.Cleanup(func() { networks.Delete(t) })
		f(t)
	})
}

func of(t testing.TB) *network {
	n, _ := networks.Load(t)
	m, _ := n.(*network)
	return m
}

// Listen is the bubble's net.Listen, or nil outside a bubble.
func Listen(t testing.TB) func(network, addr string) (net.Listener, error) {
	if n := of(t); n != nil {
		return n.listen
	}
	return nil
}

// Dial is the bubble's net.Dialer.DialContext, or nil outside a bubble.
func Dial(t testing.TB) func(ctx context.Context, network, addr string) (net.Conn, error) {
	if n := of(t); n != nil {
		return n.dial
	}
	return nil
}

// Serve starts a server that ends with the test. Its Client reaches it too.
func Serve(t testing.TB, h http.Handler) *httptest.Server {
	t.Helper()
	srv := httptest.NewUnstartedServer(h)
	if n := of(t); n != nil {
		srv.Listener.Close()
		srv.Listener, _ = n.listen("tcp", "127.0.0.1:0")
	}
	srv.Start()
	if tr, ok := srv.Client().Transport.(*http.Transport); ok && of(t) != nil {
		tr.DialContext = Dial(t)
	}
	t.Cleanup(srv.Close)
	return srv
}

// Transport is how a client reaches the servers. Its connections end with the
// test.
func Transport(t testing.TB) *http.Transport {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	if n := of(t); n != nil {
		tr.DialContext = n.dial
	}
	t.Cleanup(tr.CloseIdleConnections)
	return tr
}

// Mutex is a lock that may be held across a wait. The time in a bubble stands
// still while a goroutine waits for a sync.Mutex.
type Mutex chan struct{}

func NewMutex() Mutex { return make(Mutex, 1) }

func (m Mutex) Lock()   { m <- struct{}{} }
func (m Mutex) Unlock() { <-m }

// network is a loopback in memory.
type network struct {
	mu        sync.Mutex
	listeners map[string]*listener
	port      int
}

var errRefused = errors.New("connection refused")

func (n *network) listen(_, addr string) (net.Listener, error) {
	at, err := net.ResolveTCPAddr("tcp", addr)
	if err != nil {
		return nil, err
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if at.Port == 0 {
		n.port++
		at.Port = 20000 + n.port
	}
	if n.listeners[at.String()] != nil {
		return nil, &net.OpError{Op: "listen", Net: "tcp", Addr: at, Err: errors.New("address already in use")}
	}
	l := &listener{net: n, addr: at, conns: make(chan net.Conn), closed: make(chan struct{})}
	n.listeners[at.String()] = l
	return l, nil
}

func (n *network) dial(ctx context.Context, _, addr string) (net.Conn, error) {
	n.mu.Lock()
	l := n.listeners[addr]
	n.port++
	from := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 20000 + n.port}
	n.mu.Unlock()
	if l != nil {
		near, far := net.Pipe()
		select {
		case l.conns <- conn{far, l.addr, from}:
			return conn{near, from, l.addr}, nil
		case <-l.closed:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return nil, &net.OpError{Op: "dial", Net: "tcp", Err: errRefused}
}

type listener struct {
	net    *network
	addr   *net.TCPAddr
	conns  chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func (l *listener) Accept() (net.Conn, error) {
	select {
	case c := <-l.conns:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}

func (l *listener) Close() error {
	l.once.Do(func() {
		close(l.closed)
		l.net.mu.Lock()
		delete(l.net.listeners, l.addr.String())
		l.net.mu.Unlock()
	})
	return nil
}

func (l *listener) Addr() net.Addr { return l.addr }

type conn struct {
	net.Conn
	local, remote net.Addr
}

func (c conn) LocalAddr() net.Addr  { return c.local }
func (c conn) RemoteAddr() net.Addr { return c.remote }
