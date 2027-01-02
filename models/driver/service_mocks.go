//go:build linux

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// serviceMocksBinding binds models/service-mocks.kdl (contract: models/README.md, "service-mocks"). The app
// is the driver: the project's script only hands on the variable agnt started it with.
type serviceMocksBinding struct {
	w                     *world
	launch, token, socket string
	conns                 map[string]*appConn
}

const (
	serviceMocksProject = "P"
	serviceMocksSession = "s1"
)

func (b *serviceMocksBinding) reset(ctx context.Context, w *world, fixture string) reply {
	if fixture != "app-started" {
		return unsupported("fixture " + fixture)
	}
	for _, c := range b.conns {
		_ = c.conn.Close()
	}
	b.w, b.conns = w, map[string]*appConn{}
	dir, err := w.project(ctx, serviceMocksProject, `scripts {
    app {
        run "printenv AGNT_SERVICE_MOCKS > launch.tmp; mv launch.tmp launch; exec sleep 86400"
        autostart true
    }
}
mocks {
    dotnet
}
`)
	if err != nil {
		return fault("project: %v", err)
	}
	if err := w.openSession(ctx, serviceMocksProject, serviceMocksSession); err != nil {
		return fault("agnt run: %v", err)
	}
	var given []byte
	if !within(30*time.Second, func() bool {
		given, err = os.ReadFile(filepath.Join(dir, "launch"))
		return err == nil
	}) {
		return fault("the script did not start: %v", err)
	}
	v := strings.SplitN(strings.TrimSpace(string(given)), ":", 3)
	if len(v) != 3 {
		return fault("AGNT_SERVICE_MOCKS has %d parts, not launch:token:socket", len(v))
	}
	b.launch, b.token, b.socket = v[0], v[1], v[2]
	return ok("")
}

func (b *serviceMocksBinding) observeAs(_, state string) string { return state }

func (b *serviceMocksBinding) perform(_ context.Context, r request) reply {
	want := "app"
	if r.Machine == "Project" {
		want = "developer"
	}
	if r.Role != want {
		return unsupported("a " + r.Role + " has no way to do this")
	}
	c := b.conns[r.Instance]
	switch r.Machine + "." + r.Action {
	case "Project.end": // S-4: the person leaves the wrapped shell
		if b.w.sessions[serviceMocksSession] == nil {
			return unsupported("the session has ended")
		}
		if err := b.w.endSession(serviceMocksSession); err != nil {
			return fault("end session: %v", err)
		}
		return done()
	case "Connection.dial", "Connection.dialLate": // S-1, S-5
		if c != nil {
			return unsupported(r.Instance + " has dialed already")
		}
		c, err := b.dial()
		if err != nil {
			return fault("dial: %v", err)
		}
		b.conns[r.Instance] = c
		return done()
	case "Connection.list", "Connection.listLate": // S-2, S-3, S-5
		if c == nil || c.now() != "Greeted" {
			return unsupported("the app lists its services once it has the token")
		}
		if err := c.say(`{"id":1,"services":[]}`); err != nil {
			return fault("list: %v", err)
		}
		return done()
	case "Connection.leave":
		if c == nil || c.now() != "Ready" {
			return unsupported("the app is not connected")
		}
		_ = c.conn.Close()
		return done()
	}
	return unsupported(r.Machine + "." + r.Action)
}

func (b *serviceMocksBinding) observe(ctx context.Context, machine, instance string) reply {
	if machine == "Project" {
		if b.w.sessionListed(ctx, serviceMocksProject, serviceMocksSession) {
			return ok("Open")
		}
		return ok("Ended")
	}
	if c := b.conns[instance]; c != nil {
		return ok(c.now())
	}
	return ok("Away")
}

// settleWindow: the daemon ends a project's mocks after the session's processes, some seconds after its end.
func (b *serviceMocksBinding) settleWindow() time.Duration { return 20 * time.Second }

// appConn is one connection of the app, and what it has shown so far.
type appConn struct {
	conn net.Conn
	mu   sync.Mutex
	seen string
}

func (b *serviceMocksBinding) dial() (*appConn, error) {
	conn, err := net.Dial("unix", b.socket)
	if err != nil {
		return nil, err
	}
	c := &appConn{conn: conn, seen: "Dialing"}
	go c.listen(b.token)
	// Both connections are of one process, so of one app.
	return c, c.say(fmt.Sprintf(`SERVICE-MOCKS;;{"op":"hello","launch":%q,"pid":%d,"app":"driver"}`, b.launch, os.Getpid()))
}

func (c *appConn) say(line string) error {
	_, err := io.WriteString(c.conn, line+"\n")
	return err
}

func (c *appConn) now() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.seen
}

func (c *appConn) shows(state string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.seen = state
}

// listen follows the daemon's lines to the end of the connection.
func (c *appConn) listen(token string) {
	lines := bufio.NewScanner(c.conn)
	end := "Closed"
	for lines.Scan() {
		var r struct {
			ID    int    `json:"id"`
			Op    string `json:"op"`
			Token string `json:"token"`
		}
		if err := json.Unmarshal(lines.Bytes(), &r); err != nil {
			c.shows("a line that is not JSON: " + lines.Text())
			return
		}
		switch {
		case r.Op == "hello" && r.Token == token:
			c.shows("Greeted")
		case r.Op == "ready":
			_ = c.say(fmt.Sprintf(`{"id":%d,"ok":true}`, r.ID))
			c.shows("Ready")
		case r.Op == "refused":
			end = "Refused"
		default:
			c.shows("an unexpected line: op " + r.Op)
			return
		}
	}
	c.shows(end)
}
