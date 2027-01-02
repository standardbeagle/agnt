package daemon

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/testutil/wait"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const dotnetKDL = "mocks {\n dotnet\n}"

// standInApp is an app with the Agnt.ServiceMocks package, as far as the daemon
// can see one: it knows the variable and the lines, and nothing of the daemon.
type standInApp struct {
	t             *testing.T
	conn          net.Conn
	lines         *bufio.Reader
	launch, token string
	pid           int
}

// dialApp connects as the package does and says hello. env is the process's.
func dialApp(t *testing.T, env map[string]string, pid int) *standInApp {
	t.Helper()
	v := strings.SplitN(env["AGNT_SERVICE_MOCKS"], ":", 3)
	require.Len(t, v, 3, "AGNT_SERVICE_MOCKS is %q", env["AGNT_SERVICE_MOCKS"])
	conn, err := net.Dial("unix", v[2])
	require.NoError(t, err)
	t.Cleanup(func() { conn.Close() })
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second)) // bounds a failure, never paces a test
	a := &standInApp{t: t, conn: conn, lines: bufio.NewReader(conn), launch: v[0], token: v[1], pid: pid}
	a.say("SERVICE-MOCKS;;" + fmt.Sprintf(`{"op":"hello","launch":%q,"pid":%d,"app":"WinFormsOrders"}`, a.launch, pid))
	return a
}

func (a *standInApp) say(line string) {
	_, err := io.WriteString(a.conn, line+"\n")
	require.NoError(a.t, err)
}

func (a *standInApp) read() map[string]any {
	a.t.Helper()
	line, err := a.lines.ReadBytes('\n')
	require.NoError(a.t, err)
	var m map[string]any
	require.NoError(a.t, json.Unmarshal(line, &m), "%s", line)
	return m
}

const shopServices = `[{"service":"Shop.IOrderService","lifetime":"singleton","implementation":"Shop.OrderService","mockable":true,"created":0,"members":["Count()"]},` +
	`{"service":"Shop.Clock","lifetime":"singleton","implementation":"Shop.Clock","mockable":false,"reason":"a class","created":0,"members":[]}]`

// start checks the token, lists the services, takes what is sent and returns it
// once the daemon says ready.
func (a *standInApp) start() (taken []map[string]any) {
	a.t.Helper()
	hello := a.read()
	require.Equal(a.t, map[string]any{"id": 1.0, "op": "hello", "token": a.token}, hello)
	a.say(`{"id":1,"services":` + shopServices + `}`)
	for {
		r := a.read()
		a.say(fmt.Sprintf(`{"id":%v,"ok":true}`, r["id"]))
		if r["op"] == "ready" {
			return taken
		}
		delete(r, "id")
		taken = append(taken, r)
	}
}

// hungUp waits for the daemon to close the connection and returns what it said last.
func (a *standInApp) hungUp() string {
	a.t.Helper()
	rest, err := io.ReadAll(a.lines)
	require.NotErrorIs(a.t, err, os.ErrDeadlineExceeded, "the daemon kept the connection open")
	return string(rest)
}

func proDaemon(t *testing.T, pro *atomic.Bool) *Daemon {
	return NewForTest(t, DaemonConfig{SocketPath: shortSockPath(t), MaxClients: 30, WriteTimeout: 2 * time.Second, Advanced: pro.Load})
}

// dotnetProject has the dotnet node applied, and the environment of its script web.
func dotnetProject(t *testing.T, d *Daemon) (dir string, env map[string]string) {
	dir = normalizePath(t.TempDir())
	require.True(t, d.applyMocks(dir, outboxConfig(t, dotnetKDL)))
	return dir, envMap(d.launchEnviron(dir, makeProcessID(dir, "web"), nil))
}

func value(json_ string) []mocks.InjectedResponse {
	return []mocks.InjectedResponse{{Value: json.RawMessage(json_)}}
}

func serviceMocksLog(d *Daemon) (all string) {
	for _, e := range d.startupErrorStore.Query(StartupLogFilter{}) {
		all += e.EventType + ": " + e.Message + "\n"
	}
	return all
}

func TestServiceMocks_HelloTokenMocksReady(t *testing.T) {
	d := proDaemon(t, new(atomic.Bool))
	dir, env := dotnetProject(t, d)
	in := d.mocksFor(dir).Injected()
	// Set before the app starts, null being an answer; a later one takes its place.
	for _, v := range []string{"7", "null"} {
		_, err := in.Answer(t.Context(), "Shop.IOrderService", "Count", value(v))
		require.NoError(t, err)
	}

	app := dialApp(t, env, 4242)
	assert.Equal(t, []map[string]any{{"op": "answer", "service": "Shop.IOrderService", "member": "Count", "responses": []any{map[string]any{"value": nil}}}}, app.start())
	apps := in.Apps()
	require.Len(t, apps, 1)
	assert.Equal(t, "WinFormsOrders", apps[0].Name)
	assert.Equal(t, 4242, apps[0].ID.PID)
	assert.Equal(t, "a class", apps[0].Services[1].Reason)
	assert.Contains(t, serviceMocksLog(d), `the app "WinFormsOrders" (pid 4242) is connected; 1 of its 2 injected services can be mocked`)

	// Set while it runs, and its refusal comes back with nothing changed.
	type result struct {
		replies []mocks.AppReply
		err     error
	}
	done := make(chan result, 1)
	set := func(v string) {
		r, err := in.Answer(t.Context(), "Shop.IOrderService", "Count", value(v))
		done <- result{r, err}
	}
	go set("8")
	r := app.read()
	assert.Equal(t, "answer", r["op"])
	app.say(fmt.Sprintf(`{"id":%v,"ok":true}`, r["id"]))
	got := <-done
	require.NoError(t, got.err)
	require.Len(t, got.replies, 1)
	assert.Empty(t, got.replies[0].Error)

	go set(`"eight"`)
	app.say(fmt.Sprintf(`{"id":%v,"error":"Count returns an int"}`, app.read()["id"]))
	got = <-done
	assert.ErrorContains(t, got.err, `nothing has changed. the app "WinFormsOrders" (pid 4242) said: "Count returns an int"`)

	// The app leaves by itself; the next one gets the answer that was taken.
	app.conn.Close()
	wait.Until(t, "the app is gone and the log written", func() bool { return d.serviceMocksConns.Load() == 0 })
	assert.Empty(t, in.Apps())
	taken := dialApp(t, env, 4243).start()
	require.Len(t, taken, 1)
	assert.Equal(t, []any{map[string]any{"value": 8.0}}, taken[0]["responses"])
	assert.NotContains(t, serviceMocksLog(d), "service_mocks_disconnected", "an app that exits is no problem")
}

// The launch decides the project. One agnt did not give out gets nothing, and the
// token never leaves the daemon for it.
func TestServiceMocks_OnlyAnAppAgntStarted(t *testing.T) {
	d := proDaemon(t, new(atomic.Bool))
	dirA, envA := dotnetProject(t, d)
	dirB, envB := dotnetProject(t, d)
	assert.NotEqual(t, envA["AGNT_SERVICE_MOCKS"], envB["AGNT_SERVICE_MOCKS"])
	_, err := d.mocksFor(dirA).Injected().Answer(t.Context(), "Shop.IOrderService", "Count", value("1"))
	require.NoError(t, err)

	assert.Empty(t, dialApp(t, envB, 10).start(), "B's app is given nothing of A's")
	assert.Len(t, d.mocksFor(dirB).Injected().Apps(), 1)
	assert.Empty(t, d.mocksFor(dirA).Injected().Apps())

	unknown := map[string]string{"AGNT_SERVICE_MOCKS": "made-up:x:" + d.hub.SocketPath()}
	said := dialApp(t, unknown, 11).hungUp()
	assert.Contains(t, said, `"op":"refused","message":"agnt does not know this launch`)
	assert.NotContains(t, said, "token")
	dialApp(t, map[string]string{"AGNT_SERVICE_MOCKS": "other:x:" + d.hub.SocketPath()}, 12).hungUp()
	dialApp(t, unknown, 13).hungUp()
	wait.Until(t, "the log is written", func() bool { return d.serviceMocksConns.Load() == 1 })
	assert.Equal(t, 2, strings.Count(serviceMocksLog(d), "service_mocks_refused"), "an app that dials again and again does not fill the log")

	// A launch outlives its project's dotnet node, and is refused without it.
	require.True(t, d.applyMocks(dirB, outboxConfig(t, mocksKDL)))
	said = dialApp(t, envB, 12).hungUp()
	wait.Until(t, "the log is written", func() bool { return d.serviceMocksConns.Load() == 0 })
	assert.Contains(t, said, "no dotnet node")
	assert.NotContains(t, said, "token")
	assert.Len(t, startupEvents(d, makeProcessID(dirB, "web"), "service_mocks_refused"), 1, "the project's own log says so")
}

func TestServiceMocks_OneConnectionPerApp(t *testing.T) {
	d := proDaemon(t, new(atomic.Bool))
	dir, env := dotnetProject(t, d)
	in := d.mocksFor(dir).Injected()
	first := dialApp(t, env, 10)
	first.start()
	other := dialApp(t, env, 11) // another app of the same script
	other.start()
	again := dialApp(t, env, 10)
	again.start()
	assert.Empty(t, first.hungUp(), "the older connection of the app ends")
	require.Len(t, in.Apps(), 2)

	// The end of the older one did not take the newer one with it.
	go in.Answer(t.Context(), "Shop.IOrderService", "Count", value("1"))
	assert.Equal(t, "answer", again.read()["op"])
	assert.Equal(t, "answer", other.read()["op"])

	for pid := 12; pid < 26; pid++ {
		dialApp(t, env, pid).start()
	}
	full := dialApp(t, env, 99)
	full.read()
	full.say(`{"id":1,"services":[]}`)
	assert.Contains(t, full.hungUp(), "16 apps of this project are connected already")
	wait.Until(t, "the log is written", func() bool { return strings.Contains(serviceMocksLog(d), "16 apps of this project") })
	assert.NotContains(t, serviceMocksLog(d), "It keeps the mocks it has", "a refused app has none")
}

// The apps of all projects together leave room for agnt's other clients.
func TestServiceMocks_LeaveRoomForOtherClients(t *testing.T) {
	d := proDaemon(t, new(atomic.Bool))
	_, env := dotnetProject(t, d)
	d.serviceMocksConns.Add(48)
	assert.Contains(t, dialApp(t, env, 10).hungUp(), `"op":"refused","message":"48 apps are connected`)
	wait.Until(t, "it is counted out", func() bool { return d.serviceMocksConns.Load() == 48 })
	d.serviceMocksConns.Add(-1)
	dialApp(t, env, 10).start()
}

// A crawl runs each of its scripts once, so their launches go with them.
func TestServiceMocks_LaunchOfAFinishedScript(t *testing.T) {
	d := proDaemon(t, new(atomic.Bool))
	dir, web := dotnetProject(t, d)
	id := makeProcessID(dir, "crawl-x")
	once := envMap(d.launchEnviron(dir, id, nil))
	d.dropMocksLaunch(id)
	assert.Contains(t, dialApp(t, once, 10).hungUp(), "agnt does not know this launch")
	dialApp(t, web, 11).start()
}

func TestServiceMocks_Variable(t *testing.T) {
	d := proDaemon(t, new(atomic.Bool))
	dir, env := dotnetProject(t, d)
	id := makeProcessID(dir, "web")
	assert.True(t, strings.HasSuffix(env["AGNT_SERVICE_MOCKS"], ":"+d.hub.SocketPath()), env["AGNT_SERVICE_MOCKS"])
	assert.Equal(t, env["AGNT_SERVICE_MOCKS"], envMap(d.launchEnviron(dir, id, nil))["AGNT_SERVICE_MOCKS"], "a restarted process keeps its launch")
	assert.NotEqual(t, env["AGNT_SERVICE_MOCKS"], envMap(d.launchEnviron(dir, makeProcessID(dir, "api"), nil))["AGNT_SERVICE_MOCKS"])
	assert.Contains(t, serviceMocksLog(d), "mocks_started")
	assert.NotContains(t, serviceMocksLog(d), "mocks_empty", "the node alone is a use of the block")
	assert.Contains(t, envMap(d.launchEnvironOn(true, dir, id, nil))["WSLENV"], "AGNT_SERVICE_MOCKS")

	// Another launch's is never handed on, not even by a client that sends it.
	t.Setenv("AGNT_SERVICE_MOCKS", "inherited")
	client := []string{"AGNT_SERVICE_MOCKS=sent"}
	assert.Equal(t, env["AGNT_SERVICE_MOCKS"], envMap(d.launchEnviron(dir, id, client))["AGNT_SERVICE_MOCKS"])
	for _, kdl := range []string{"", mocksKDL, "mocks {\n enabled false\n dotnet\n}"} {
		d.applyMocks(dir, outboxConfig(t, kdl))
		for _, kv := range d.launchEnviron(dir, id, client) {
			assert.False(t, strings.HasPrefix(kv, "AGNT_SERVICE_MOCKS="), "%q: %s", kdl, kv)
		}
	}
}

// A line that breaks the protocol ends the connection, and the log says why.
func TestServiceMocks_BadLines(t *testing.T) {
	for name, tc := range map[string]struct{ line, want string }{
		"unknown field":   {`{"id":2,"ok":true,"run":"calc.exe"}`, `unknown field \"run\"`},
		"not JSON":        {`hello`, "not understood"},
		"two objects":     {`{"id":2,"ok":true}{}`, "more than one JSON object"},
		"over 2 MB":       {`{"id":2,"error":"` + strings.Repeat("x", 2<<20) + `"}`, "over 2097152 bytes"},
		"no such request": {`{"id":77,"ok":true}`, "waits for no reply"},
		"no outcome":      {`{"id":2}`, "neither ok nor error"},
	} {
		t.Run(name, func(t *testing.T) {
			d := proDaemon(t, new(atomic.Bool))
			dir, env := dotnetProject(t, d)
			app := dialApp(t, env, 10)
			app.read()
			app.say(`{"id":1,"services":[]}`)
			require.Equal(t, "ready", app.read()["op"])
			_, _ = io.WriteString(app.conn, tc.line+"\n") // it may hang up while we write
			assert.Empty(t, app.hungUp())
			wait.Until(t, "the log says so", func() bool { return strings.Contains(serviceMocksLog(d), "service_mocks_disconnected") })
			assert.Contains(t, strings.ReplaceAll(serviceMocksLog(d), `"run"`, `\"run\"`), tc.want)
			assert.Empty(t, d.mocksFor(dir).Injected().Apps())
		})
	}
	t.Run("hello", func(t *testing.T) {
		d := proDaemon(t, new(atomic.Bool))
		for _, hello := range []string{`{"op":"hello","launch":"x"}`, `{"op":"list","launch":"x","pid":1}`, `{"op":"hello","launch":"x","pid":1,"token":"?"}`} {
			conn, err := net.Dial("unix", d.hub.SocketPath())
			require.NoError(t, err)
			_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
			_, _ = io.WriteString(conn, "SERVICE-MOCKS;;"+hello+"\n")
			said, _ := io.ReadAll(conn)
			assert.Empty(t, string(said), hello)
			conn.Close()
		}
	})
}

// The end of the project's mocks, by its last session or a changed block, closes
// the connection without a word: a reset would send what a mock holds back.
func TestServiceMocks_EndWithoutAReset(t *testing.T) {
	d := proDaemon(t, new(atomic.Bool))
	dir, env := dotnetProject(t, d)
	app := dialApp(t, env, 10)
	app.start()
	require.True(t, d.applyMocks(dir, outboxConfig(t, "mocks {\n dotnet\n services {\n stripe\n}\n}")))
	assert.Empty(t, app.hungUp())
	again := dialApp(t, env, 10) // the block still has the node, so the app is welcome
	again.start()
	// A half-made connection when the session ends: it is told, and never attached.
	late := dialApp(t, env, 11)
	late.read()
	d.retireMocks(dir)
	assert.Empty(t, again.hungUp())
	late.say(`{"id":1,"services":[]}`)
	assert.Contains(t, late.hungUp(), "stopped or replaced")
	assert.Contains(t, dialApp(t, env, 10).hungUp(), "agnt does not know this launch")
	wait.Until(t, "every connection's log is written", func() bool { return d.serviceMocksConns.Load() == 0 })
	assert.NotContains(t, serviceMocksLog(d), "service_mocks_disconnected")
}

// Listing and one fixed answer are free. The rest is Pro, checked when it is set
// and again when an app is sent it, so a license that goes takes them along.
func TestServiceMocks_ProIsCheckedLive(t *testing.T) {
	var pro atomic.Bool
	d := proDaemon(t, &pro)
	dir, env := dotnetProject(t, d)
	in := d.mocksFor(dir).Injected()
	const orders = "Shop.IOrderService"
	paid := map[string]func() error{
		"delay": func() error {
			_, err := in.Answer(t.Context(), orders, "Slow", []mocks.InjectedResponse{{DelayMs: 5}})
			return err
		},
		"changing": func() error {
			_, err := in.Answer(t.Context(), orders, "Turns", append(value("1"), value("2")...))
			return err
		},
		"fault": func() error {
			_, _, err := in.AddFault(t.Context(), orders, "Count", mocks.InjectedFault{Type: "lost_response"})
			return err
		},
	}
	_, err := in.Answer(t.Context(), orders, "Count", value("8"))
	require.NoError(t, err, "a fixed answer is free")
	for name, set := range paid {
		assert.ErrorContains(t, set(), "part of agnt Pro (advanced_testing)", name)
	}
	assert.Len(t, dialApp(t, env, 10).start(), 1, "only the free answer is in place")

	pro.Store(true)
	d2 := dialApp(t, env, 10) // takes the first one's place, and replies to what follows
	require.Len(t, d2.start(), 1)
	go func() {
		for {
			line, err := d2.lines.ReadBytes('\n')
			if err != nil {
				return
			}
			var r struct{ ID int }
			_ = json.Unmarshal(line, &r)
			fmt.Fprintf(d2.conn, `{"id":%d,"ok":true}`+"\n", r.ID)
		}
	}()
	for name, set := range paid {
		require.NoError(t, set(), name)
	}
	taken := dialApp(t, env, 11).start()
	require.Len(t, taken, 4)
	for _, r := range taken {
		if r["op"] == "fault" {
			assert.Regexp(t, `^fault-\d+$`, r["fault_id"])
			assert.Equal(t, map[string]any{"type": "lost_response"}, r["fault"])
		}
	}

	pro.Store(false)
	taken = dialApp(t, env, 12).start()
	require.Len(t, taken, 1, "without the license only the free answer is sent again")
	assert.Equal(t, "Count", taken[0]["member"])
	wait.Until(t, "the log says so", func() bool { return strings.Contains(serviceMocksLog(d), "was not sent the") })
}
