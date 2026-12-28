//go:build linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
	"github.com/standardbeagle/go-sdk/mcp"
)

// world is one isolated agnt: a daemon on its own socket, HOME and XDG directories under root,
// the projects the fixture made, the apps they front, the MCP clients and the agnt run sessions.
type world struct {
	root     string
	env      []string
	projects map[string]string // name -> directory
	apps     map[string]*app   // project name -> its app
	clients  map[string]*mcpClient
	sessions map[string]*session
}

func agntBin() string {
	if b := os.Getenv("AGNT_BIN"); b != "" {
		return b
	}
	if p, err := exec.LookPath("agnt"); err == nil {
		return p
	}
	return "agnt"
}

func newWorld(ctx context.Context) (*world, error) {
	// A short root: the daemon's unix socket path must fit in 108 bytes.
	root, err := os.MkdirTemp("", "agsw")
	if err != nil {
		return nil, err
	}
	home := filepath.Join(root, "home")
	for _, d := range []string{home, filepath.Join(home, "run")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	env := []string{}
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if k == "HOME" || strings.HasPrefix(k, "XDG_") || strings.HasPrefix(k, "AGNT_") {
			continue
		}
		env = append(env, kv)
	}
	env = append(env,
		"HOME="+home,
		"XDG_STATE_HOME="+filepath.Join(home, ".local", "state"),
		"XDG_CONFIG_HOME="+filepath.Join(home, ".config"),
		"XDG_CACHE_HOME="+filepath.Join(home, ".cache"),
		"XDG_DATA_HOME="+filepath.Join(home, ".local", "share"),
		"XDG_RUNTIME_DIR="+filepath.Join(home, "run"),
		"AGNT_SOCKET="+filepath.Join(root, "d.sock"),
		// A world the driver loses track of still ends on its own.
		"AGNT_DAEMON_IDLE_EXIT=10m",
	)
	w := &world{root: root, env: env, projects: map[string]string{}, apps: map[string]*app{},
		clients: map[string]*mcpClient{}, sessions: map[string]*session{}}
	if _, err := w.agnt(ctx, "", "daemon", "ensure"); err != nil {
		_ = w.close()
		return nil, err
	}
	return w, nil
}

// agnt runs one agnt CLI command in dir (the world's root when empty).
func (w *world) agnt(ctx context.Context, dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, agntBin(), args...)
	cmd.Env = w.env
	cmd.Dir = w.root
	if dir != "" {
		cmd.Dir = dir
	}
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err := cmd.Run()
	if err != nil {
		return out.String(), fmt.Errorf("agnt %s: %v: %s", strings.Join(args, " "), err, strings.TrimSpace(out.String()))
	}
	return out.String(), nil
}

// project makes a project directory with the given .agnt.kdl (none when empty) and approves it.
func (w *world) project(ctx context.Context, name, kdl string) (string, error) {
	dir := filepath.Join(w.root, name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	if kdl != "" {
		if err := os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(kdl), 0o644); err != nil {
			return "", err
		}
		if _, err := w.agnt(ctx, dir, "allow"); err != nil {
			return "", err
		}
	}
	w.projects[name] = dir
	return dir, nil
}

// close ends the world. It reports the processes the world's daemon had launched that outlived
// `agnt daemon stop`, which stops them before it returns, and kills them.
func (w *world) close() error {
	for _, c := range w.clients {
		c.close()
	}
	for _, s := range w.sessions {
		s.kill()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, _ = w.agnt(ctx, "", "daemon", "stop")
	if pid := w.daemonPID(); pid > 0 {
		_ = syscall.Kill(pid, syscall.SIGKILL)
	}
	var left []string
	for _, p := range w.launched() {
		left = append(left, p.String())
		_ = syscall.Kill(p.pid, syscall.SIGKILL)
	}
	for _, a := range w.apps {
		a.close()
	}
	var err error
	if len(left) > 0 {
		err = fmt.Errorf("still running after `agnt daemon stop`: %s", strings.Join(left, "; "))
	}
	if os.Getenv("AGNT_DRIVER_KEEP") != "" {
		logf("driver: kept the world at %s", w.root)
		return err
	}
	_ = os.RemoveAll(w.root)
	return err
}

// proc is one process as /proc shows it.
type proc struct {
	pid  int
	args []string
	env  []string
}

func (p proc) String() string { return fmt.Sprintf("pid %d (%s)", p.pid, strings.Join(p.args, " ")) }

// procs lists the processes whose environment carries this world's socket. A process that has
// ended, a zombie too, has no environment left to read.
func (w *world) procs() []proc {
	sock := "AGNT_SOCKET=" + filepath.Join(w.root, "d.sock")
	entries, _ := os.ReadDir("/proc")
	var found []proc
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid == os.Getpid() {
			continue
		}
		environ, _ := os.ReadFile(filepath.Join("/proc", e.Name(), "environ"))
		env := strings.Split(string(environ), "\x00")
		if !slices.Contains(env, sock) {
			continue
		}
		cmdline, _ := os.ReadFile(filepath.Join("/proc", e.Name(), "cmdline"))
		args := strings.Split(strings.TrimRight(string(cmdline), "\x00"), "\x00")
		found = append(found, proc{pid: pid, args: args, env: env})
	}
	return found
}

// launched lists the live processes the world's daemon launched: they carry AGNT_LAUNCHED_BY.
func (w *world) launched() []proc {
	return slices.DeleteFunc(w.procs(), func(p proc) bool {
		return !slices.ContainsFunc(p.env, func(kv string) bool { return strings.HasPrefix(kv, "AGNT_LAUNCHED_BY=") })
	})
}

// daemonUp reports whether `agnt daemon status` says the world's daemon runs.
func (w *world) daemonUp(ctx context.Context) bool {
	out, err := w.agnt(ctx, "", "daemon", "status")
	return err == nil && contains(out, "is running")
}

// daemonPID finds the world's daemon: the process whose environment carries this world's socket.
// Used only for the crash environment action and for clean-up.
func (w *world) daemonPID() int {
	for _, p := range w.procs() {
		if len(p.args) >= 2 && strings.HasPrefix(filepath.Base(p.args[0]), "agnt") && p.args[1] == "daemon" {
			return p.pid
		}
	}
	return 0
}

// ---- MCP clients: `agnt mcp` in a project directory ----

type mcpClient struct {
	cs *mcp.ClientSession
}

func (w *world) client(ctx context.Context, project string) (*mcpClient, error) {
	if c := w.clients[project]; c != nil {
		return c, nil
	}
	dir, ok := w.projects[project]
	if !ok {
		return nil, fmt.Errorf("no project %q", project)
	}
	cmd := exec.Command(agntBin(), "mcp")
	cmd.Env = w.env
	cmd.Dir = dir
	logFile, _ := os.OpenFile(filepath.Join(w.root, "mcp-"+project+".log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if logFile != nil {
		cmd.Stderr = logFile
	}
	cl := mcp.NewClient(&mcp.Implementation{Name: "statewalk-driver", Version: "1"}, nil)
	cs, err := cl.Connect(ctx, &mcp.CommandTransport{Command: cmd, TerminateDuration: 3 * time.Second}, nil)
	if err != nil {
		return nil, fmt.Errorf("agnt mcp in %s: %w", project, err)
	}
	c := &mcpClient{cs: cs}
	w.clients[project] = c
	return c, nil
}

func (w *world) dropClient(project string) {
	if c := w.clients[project]; c != nil {
		c.close()
		delete(w.clients, project)
	}
}

func (c *mcpClient) close() { _ = c.cs.Close() }

// toolResult is one MCP tool call's answer: its structured output, its text, and whether the
// tool reported an error.
type toolResult struct {
	data  map[string]any
	text  string
	isErr bool
}

func (c *mcpClient) call(ctx context.Context, tool string, args map[string]any) (toolResult, error) {
	res, err := c.cs.CallTool(ctx, &mcp.CallToolParams{Name: tool, Arguments: args})
	if err != nil {
		return toolResult{}, err
	}
	var tr toolResult
	tr.isErr = res.IsError
	var sb strings.Builder
	for _, ct := range res.Content {
		if t, ok := ct.(*mcp.TextContent); ok {
			sb.WriteString(t.Text)
			sb.WriteString("\n")
		}
	}
	tr.text = sb.String()
	if res.StructuredContent != nil {
		raw, _ := json.Marshal(res.StructuredContent)
		_ = json.Unmarshal(raw, &tr.data)
	}
	if tr.data == nil {
		_ = json.Unmarshal([]byte(strings.TrimSpace(tr.text)), &tr.data)
	}
	return tr, nil
}

// callRetry is call for the step straight after a daemon restart, when `agnt mcp` may still be
// reconnecting: a transport-level failure is retried with a short back-off, a tool's answer never.
func (w *world) callRetry(ctx context.Context, project, tool string, args map[string]any) (toolResult, error) {
	var last error
	for delay := 200 * time.Millisecond; delay < 8*time.Second; delay *= 2 {
		c, err := w.client(ctx, project)
		if err == nil {
			var tr toolResult
			if tr, err = c.call(ctx, tool, args); err == nil {
				if !tr.isErr || !contains(tr.text, "connection refused", "daemon not running", "broken pipe", "reconnect") {
					return tr, nil
				}
				err = errors.New(strings.TrimSpace(tr.text))
			} else {
				w.dropClient(project)
			}
		}
		last = err
		time.Sleep(delay)
	}
	return toolResult{}, last
}

// ---- agnt run sessions, under a pseudo-terminal as a person's terminal would give them ----

type session struct {
	cmd  *exec.Cmd
	ptmx *os.File
	done chan struct{}
}

// openSession starts `agnt run --no-overlay --session code sh` in the project and waits, up to a
// deadline, until `agnt session list` lists the session.
func (w *world) openSession(ctx context.Context, project, code string) error {
	dir := w.projects[project]
	cmd := exec.Command(agntBin(), "run", "--no-overlay", "--session", code, "sh")
	cmd.Env = append(append([]string{}, w.env...), "TERM=dumb", "PS1=$ ")
	cmd.Dir = dir
	ptmx, err := pty.Start(cmd)
	if err != nil {
		return err
	}
	s := &session{cmd: cmd, ptmx: ptmx, done: make(chan struct{})}
	go func() { _, _ = io.Copy(io.Discard, ptmx) }()
	go func() { _ = cmd.Wait(); close(s.done) }()
	w.sessions[code] = s
	for delay := 50 * time.Millisecond; ; delay = min(delay*2, time.Second) {
		if w.sessionListed(ctx, project, code) {
			return nil
		}
		select {
		case <-s.done:
			return fmt.Errorf("agnt run exited before its session %s was listed", code)
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
	}
}

// endSession ends the wrapped shell the way a person would (exit), and waits for agnt run to exit.
func (w *world) endSession(code string) error {
	s := w.sessions[code]
	if s == nil {
		return fmt.Errorf("no session %s", code)
	}
	_, _ = s.ptmx.Write([]byte("exit\r"))
	select {
	case <-s.done:
	case <-time.After(20 * time.Second):
		s.kill()
		return fmt.Errorf("agnt run did not exit after its shell did")
	}
	_ = s.ptmx.Close()
	delete(w.sessions, code)
	return nil
}

func (s *session) kill() {
	if s.cmd.Process != nil {
		_ = s.cmd.Process.Signal(syscall.SIGTERM)
		select {
		case <-s.done:
		case <-time.After(5 * time.Second):
			_ = s.cmd.Process.Kill()
		}
	}
	_ = s.ptmx.Close()
}

func (w *world) sessionListed(ctx context.Context, project, code string) bool {
	// From the world's root, not the project: the project directory may have been deleted.
	out, err := w.agnt(ctx, "", "session", "list", "--global")
	if err != nil {
		return false
	}
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) >= 3 && f[0] == code && f[2] == "active" {
			return true
		}
	}
	return false
}

// ---- the apps the proxies front: plain HTTP servers that log what they receive ----

type app struct {
	name string
	url  string
	srv  *http.Server
	mu   sync.Mutex
	seen map[string]int
}

func (w *world) app(name string) (*app, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	a := &app{name: name, url: "http://" + ln.Addr().String(), seen: map[string]int{}}
	a.srv = &http.Server{Handler: http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.seen[r.URL.Path]++
		a.mu.Unlock()
		rw.Header().Set("Content-Type", "text/plain")
		fmt.Fprintf(rw, "app-%s %s\n", name, r.URL.Path)
	})}
	go func() { _ = a.srv.Serve(ln) }()
	w.apps[name] = a
	return a, nil
}

func (a *app) served(path string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.seen[path]
}

func (a *app) close() { _ = a.srv.Close() }

// outcome is what an HTTP client sees for one request.
type outcome struct {
	status int    // 0: no HTTP response
	body   string // the answer's body
	err    string // the transport error when there was no response
}

// get sends one request on a fresh connection, as a browser tab would, and records what came back.
func get(ctx context.Context, url string) outcome {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	tr := &http.Transport{DisableKeepAlives: true, Proxy: nil}
	defer tr.CloseIdleConnections()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	resp, err := (&http.Client{Transport: tr}).Do(req)
	if err != nil {
		return outcome{err: err.Error()}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return outcome{status: resp.StatusCode, body: string(body), err: "body: " + err.Error()}
	}
	return outcome{status: resp.StatusCode, body: string(body)}
}

// listening reports whether something accepts TCP connections at addr (host:port).
func listening(addr string) bool {
	c, err := net.DialTimeout("tcp", addr, 2*time.Second)
	if err != nil {
		return false
	}
	_ = c.Close()
	return true
}

func freePort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port, nil
}
