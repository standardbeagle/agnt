package daemon

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/chromedp/cdproto/network"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/standardbeagle/agnt/internal/mocks"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/standardbeagle/go-cli-server/process"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestCrawlLaunchRecord(t *testing.T) {
	project := t.TempDir()
	live := "sk_live_" + strings.Repeat("do_not_disclose", 2)
	t.Setenv("STRIPE_SECRET_KEY", live)
	t.Setenv("SOME_OTHER_SECRET", "abc")
	for _, env := range [][]string{nil, {"STRIPE_SECRET_KEY=sk_test_" + strings.Repeat("x", 8), "STRIPE_SECRET_KEY=" + live, "SOME_OTHER_SECRET=abc"}} {
		rec := classifyLaunch(project, env)
		require.NotContains(t, fmt.Sprint(rec.values), live)
		require.Equal(t, "\x00stripe\x00live\x00sk_live_", rec.values["STRIPE_SECRET_KEY"])
		require.Equal(t, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", rec.values["SOME_OTHER_SECRET"])
		table := crawlsafe.ProviderTable(config.DefaultAgntConfig())
		result := crawlsafe.B4([]string{"stripe"}, table, crawlsafe.EnvRecord{"web": rec.values}, nil)
		require.False(t, result.OK)
		require.Contains(t, result.Refusal, "live key")
		require.NotContains(t, result.Refusal, "do_not_disclose")
	}
}

func TestCrawlSafetyDaemon_StopsOnLiveKey(t *testing.T) {
	set, err := mocks.Open(mocks.Options{NoListen: true, Services: []mocks.ServiceConfig{{Name: "postmark"}}})
	require.NoError(t, err)
	defer set.Close()
	m := &projectMocks{Set: set}
	ctx, stop := context.WithCancelCause(t.Context())
	release, err := m.holdCrawl("run", time.Minute, func(reason string) { stop(fmt.Errorf("%s", reason)) })
	require.NoError(t, err)
	defer release()
	require.ErrorContains(t, m.Reset(1), "a crawl owns the mocks")
	req := httptest.NewRequest("GET", "http://127.0.0.1/templates", nil)
	req.Header.Set("X-Postmark-Server-Token", "sk_live_"+strings.Repeat("must_not_escape", 2))
	w := httptest.NewRecorder()
	m.Server("postmark").ServeHTTP(w, req)
	require.Equal(t, 401, w.Code)
	require.NotContains(t, w.Body.String(), "must_not_escape")
	require.EqualError(t, context.Cause(ctx), "live key rejected by postmark")
	release()
	require.NoError(t, m.Reset(2))
}

func TestCrawlGuardPolicy(t *testing.T) {
	var blocked, stopped []string
	g := guardedCrawl("http://localhost:3000", func(s string) { blocked = append(blocked, s) }, func(s string) { stopped = append(stopped, s) })
	allowed := func(url, method string, document bool) bool {
		rt := network.ResourceTypeOther
		if document {
			rt = network.ResourceTypeDocument
		}
		ok, reason := g.allow(url, method, rt)
		require.Empty(t, reason)
		return ok
	}
	for _, method := range []string{"GET", "OPTIONS", "HEAD"} {
		require.True(t, allowed("http://localhost:3000/image", method, false))
	}
	require.False(t, allowed("http://localhost:3000/save?token=private", "POST", false))
	require.False(t, allowed("http://localhost:3000/logout", "GET", true))
	require.False(t, allowed("http://localhost:3001/frame", "GET", false))
	require.True(t, allowed("http://localhost:3000/__devtool_beacon", "POST", false))
	require.False(t, allowed("http://localhost:3000/__devtool_unknown", "POST", false))
	require.False(t, allowed("http://localhost:3001/__devtool_beacon", "POST", false))
	require.Empty(t, stopped)
	require.Equal(t, []string{"http://localhost:3000/save", "http://localhost:3000/logout", "http://localhost:3001/frame", "http://localhost:3000/__devtool_unknown", "http://localhost:3001/__devtool_beacon"}, blocked)
	set, err := mocks.Open(mocks.Options{NoListen: true, Services: []mocks.ServiceConfig{{Name: "postmark"}}})
	require.NoError(t, err)
	defer set.Close()
	g = breakableCrawl("http://localhost:3000", "https://issuer.test/oidc", &projectMocks{Set: set}, []string{"http://api.test"}, g.blocked, g.stop)
	for _, raw := range []string{"http://localhost:3000/delete", "https://issuer.test/token", "ws://api.test:80/socket"} {
		require.True(t, allowed(raw, "POST", true))
	}
	require.Empty(t, stopped)
	ok, reason := g.allow("wss://api.test/socket?private", "GET", "Other")
	require.False(t, ok)
	require.Equal(t, "off-allowlist request to https://api.test:443", reason)
	require.Empty(t, stopped)
	require.Equal(t, "wss://api.test/socket", blocked[len(blocked)-1])
	require.Equal(t, "MAP api.test 127.0.0.2, MAP app.test [::1], MAP * ~NOTFOUND", crawlBrowserFlags(map[string]string{"api.test": "127.0.0.2", "app.test": "::1"})["host-resolver-rules"])
	flags := designBrowserFlags(map[string]string{"api.test": "127.0.0.2"})
	require.Equal(t, "MAP api.test 127.0.0.2, MAP * ~NOTFOUND", flags["host-resolver-rules"])
	require.Equal(t, "primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4", flags["blink-settings"])
	require.Equal(t, crawlMouseBlinkSettings, designBrowserFlags(nil)["blink-settings"])
}

func TestCrawlSafetyDaemon_RefusesUnmanagedPort(t *testing.T) {
	d := NewForTest(t, DaemonConfig{})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	require.Contains(t, config.FindPIDsByPort(t.Context(), port), os.Getpid())
	path, id, ok := d.projectPortOwner(port)
	require.False(t, ok)
	require.Empty(t, path)
	require.Empty(t, id)
	dir := crawlProject(t)
	px := crawlProxy(t, d, dir, port)
	result := d.checkCrawl(t.Context(), dir, px, true, 0)
	require.Equal(t, "guarded", result.State)
	require.Len(t, result.Checks, 3)
	require.Equal(t, "B3", result.Checks[2].ID)
	require.Contains(t, result.Checks[2].Refusal, "has no managed owner")
	require.Contains(t, result.Checks[2].Refusal, fmt.Sprintf("pid %d", os.Getpid()))
	require.Empty(t, px.Logger().Query(proxy.LogFilter{Types: []proxy.LogEntryType{"http"}}))
	require.Nil(t, result.Receipt)
}

const crawlFixtureConfig = `scripts {
 reset-db {
  run "touch reset-ran"
 }
}
mocks {
 services {
  postmark
 }
}
crawl {
 breakable true
 providers "postmark"
 base-url-env {
  postmark "POSTMARK_URL"
 }
 no-sign-in true
 reset "reset-db"
 canaries {
  postmark "/canary"
 }
}`

func crawlProject(t *testing.T) string {
	t.Helper()
	t.Setenv("XDG_STATE_HOME", t.TempDir())
	dir := normalizePath(t.TempDir())
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(crawlFixtureConfig), 0600))
	require.NoError(t, config.SetProjectAllowed(dir, true))
	return dir
}

// Keep the shell alive as the managed wrapper. Only its child listens.
// crawlBackendEnv makes the test binary run as the crawl tests' dev backend
// (runCrawlBackend, Unix TestMain).
const crawlBackendEnv = "AGNT_TEST_CRAWL_BACKEND"

func crawlBackend(t *testing.T, d *Daemon, dir string, port int) (*process.ManagedProcess, int) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("requires sh wrapper")
	}
	self, err := os.Executable()
	require.NoError(t, err)
	file := filepath.Join(dir, "port")
	os.Remove(file)
	id := makeProcessID(dir, "web")
	env := []string{"POSTMARK_SERVER_TOKEN=POSTMARK_API_TEST", crawlBackendEnv + "=" + strconv.Itoa(port)}
	if m := d.mocksFor(dir); m != nil {
		env = append(env, "POSTMARK_URL="+m.Server("postmark").URL())
	}
	// The shell stays as the managed wrapper; only its child, the re-executed
	// test binary (crawl_backend_helper_test.go), listens.
	p, failure := d.startScriptWithRetry(t.Context(), id, dir, dir, "sh", []string{"-c", `"$@" & wait`, "wrapper", self, "-test.run=^$"}, env, nil, false)
	require.Nil(t, failure)
	t.Cleanup(func() { d.hub.ProcessManager().StopProcess(context.Background(), p) })
	ok := assert.Eventually(t, func() bool {
		b, err := os.ReadFile(file)
		if err != nil {
			return false
		}
		port, err = strconv.Atoi(string(b))
		return err == nil && port > 0
	}, 20*time.Second, 25*time.Millisecond)
	if !ok {
		out, _ := p.CombinedOutput()
		t.Fatalf("the crawl backend never wrote its port; its output:\n%s", out)
	}
	return p, port
}

func TestCrawlSafetyDaemon_AcceptsWrapperChild(t *testing.T) {
	d := NewForTest(t, DaemonConfig{})
	dir := crawlProject(t)
	p, port := crawlBackend(t, d, dir, 0)
	pids := config.FindPIDsByPort(t.Context(), port)
	require.Len(t, pids, 1)
	require.NotEqual(t, p.PID(), pids[0])
	path, id, ok := d.projectPortOwner(port)
	require.True(t, ok)
	require.Equal(t, dir, path)
	require.Equal(t, p.ID, id)
	record, found := d.crawlEnvs.Load(p)
	require.True(t, found)
	require.Equal(t, "\x00postmark\x00test\x00", record.(*crawlLaunch).values["POSTMARK_SERVER_TOKEN"])
	require.NoFileExists(t, filepath.Join(dir, "hits"))
}

func crawlProxy(t *testing.T, d *Daemon, dir string, port int) *proxy.ProxyServer {
	t.Helper()
	px, err := d.proxym.Create(t.Context(), proxy.ProxyConfig{ID: "crawl-test", Path: dir, TargetURL: fmt.Sprintf("http://127.0.0.1:%d", port)})
	require.NoError(t, err)
	return px
}

func TestCrawlSafetyDaemon_StopsOnReceiptChange(t *testing.T) {
	d := NewForTest(t, DaemonConfig{})
	dir := crawlProject(t)
	p, port := crawlBackend(t, d, dir, 0)
	px := crawlProxy(t, d, dir, port)
	_, hash, err := config.LoadAllowedConfigHash(dir)
	require.NoError(t, err)
	r := crawlReceipt(hash, px, nil)
	r.Pins = crawlsafe.Pins{"127.0.0.1": {"127.0.0.1"}}
	_, _, _, ok := (crawlOwners{ctx: t.Context(), d: d, backends: r.Backends}).Owner(port)
	require.True(t, ok)
	current := func(ctx context.Context) (crawlsafe.Receipt, error) { return d.currentCrawlReceipt(ctx, dir, px, r) }
	now, err := current(t.Context())
	require.NoError(t, err)
	require.Empty(t, r.Changed(now))
	stop := make(chan string, 1)
	join := watchCrawlReceipt(t.Context(), r, 25*time.Millisecond, current, func(reason string) { stop <- reason })
	defer join()
	require.NoError(t, d.hub.ProcessManager().StopProcess(t.Context(), p))
	next, _ := crawlBackend(t, d, dir, port)
	require.NotEqual(t, p.PID(), next.PID())
	select {
	case why := <-stop:
		require.True(t, strings.Contains(why, "PID") || strings.Contains(why, "start time"), why)
	case <-time.After(5 * time.Second):
		t.Fatal("receipt watcher did not stop")
	}
	require.NoFileExists(t, filepath.Join(dir, "reset-ran"))
}

func TestCrawlSafetyDaemon_PreflightSendsNothing(t *testing.T) {
	var lib, site atomic.Bool
	d, c := designDaemon(t, &lib, &site)
	dir := crawlProject(t)
	cfg, err := config.LoadAllowedConfig(dir)
	require.NoError(t, err)
	require.True(t, d.applyMocks(dir, cfg))
	_, port := crawlBackend(t, d, dir, 0)
	px := crawlProxy(t, d, dir, port)
	filter := protocol.DirectoryFilter{Directory: dir}
	out, err := c.Crawl("CHECK", filter, px.ID, 0)
	require.NoError(t, err)
	require.Equal(t, "breakable-eligible", out["state"], "%v", out)
	require.Len(t, out["checks"], 6)
	require.Empty(t, px.Logger().Query(proxy.LogFilter{Types: []proxy.LogEntryType{"http"}}))
	_, err = c.Crawl("VERIFY", filter, px.ID, 0)
	require.ErrorContains(t, err, "whole_site")
	require.NoFileExists(t, filepath.Join(dir, "hits"))
	m := d.mocksFor(dir)
	require.Empty(t, m.Calls("", false, 1))
	site.Store(true)
	marker := httptest.NewRequest("GET", "http://127.0.0.1/templates?Count=1&Offset=0", nil)
	marker.Header.Set("X-Postmark-Server-Token", "POSTMARK_API_TEST")
	m.Server("postmark").ServeHTTP(httptest.NewRecorder(), marker)
	before := m.Calls("", false, 1)
	require.Len(t, before, 1)
	// A failed preflight must neither reset the mocks nor send the canary.
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".env.local"), []byte("POSTMARK_SERVER_TOKEN=not-a-test-token"), 0600))
	refused, err := c.Crawl("VERIFY", filter, px.ID, 0)
	require.NoError(t, err)
	require.Equal(t, "guarded", refused["state"])
	require.Equal(t, before, m.Calls("", false, 1))
	require.Contains(t, fmt.Sprint(refused["checks"]), "POSTMARK_SERVER_TOKEN is not POSTMARK_API_TEST")
	require.Empty(t, px.Logger().Query(proxy.LogFilter{Types: []proxy.LogEntryType{"http"}}))
	require.NoFileExists(t, filepath.Join(dir, "reset-ran"))
	require.NoFileExists(t, filepath.Join(dir, "hits"))
	require.NoError(t, os.Remove(filepath.Join(dir, ".env.local")))
	out, err = c.Crawl("VERIFY", filter, px.ID, 42)
	require.NoError(t, err)
	require.Equal(t, "breakable", out["state"], "%v", out)
	require.Contains(t, fmt.Sprint(out["checks"]), "postmark attribution: verified")
	require.NotNil(t, out["receipt"])
	require.Equal(t, "42", out["run_seed"])
	b, err := os.ReadFile(filepath.Join(dir, "hits"))
	require.NoError(t, err)
	require.Equal(t, "/canary\n", string(b))
	require.NoFileExists(t, filepath.Join(dir, "reset-ran"))
	require.NoError(t, m.Reset(1))
}

// Exercise the approved fixture and class-only B4 path independently of
// the machine's ability to bind a listener.
func TestCrawlClassifiedCredentials(t *testing.T) {
	dir := crawlProject(t)
	cfg, hash, err := config.LoadAllowedConfigHash(dir)
	require.NoError(t, err)
	launch := classifyLaunch(dir, []string{"POSTMARK_SERVER_TOKEN=POSTMARK_API_TEST", "POSTMARK_URL=http://127.0.0.1:3001", "AGNT_MOCK_POSTMARK_URL=http://127.0.0.1:3001"})
	require.Equal(t, hash, launch.hash)
	require.Equal(t, "http://127.0.0.1:3001", launch.values["AGNT_MOCK_POSTMARK_URL"])
	require.Equal(t, "http://127.0.0.1:3001", launch.values["POSTMARK_URL"])
	require.NotContains(t, fmt.Sprint(launch.values), "POSTMARK_API_TEST")
	rec := crawlsafe.EnvRecord{"web": launch.values}
	table := crawlsafe.ProviderTable(cfg)
	require.True(t, crawlsafe.B4(cfg.Crawl.Providers, table, rec, nil).OK)
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".env"), []byte("POSTMARK_SERVER_TOKEN=\x00postmark\x00test\x00POSTMA"), 0600))
	files, err := crawlsafe.ReadEnvFiles(os.DirFS(dir))
	require.NoError(t, err)
	result := crawlsafe.B4(cfg.Crawl.Providers, table, rec, files)
	require.False(t, result.OK)
	require.Equal(t, "unverified", result.Status)
	require.Equal(t, ".env", result.Evidence)
	require.NoFileExists(t, filepath.Join(dir, "reset-ran"))
}

func TestCrawlSharedListeners(t *testing.T) {
	p := &process.ManagedProcess{ID: "web"}
	lookup := map[int]*process.ManagedProcess{10: p, 11: p, 12: {ID: "other"}}
	for _, last := range []int{11, 12, 13} {
		owner, pids, pid := sharedCrawlOwner([]int{10, last}, func(i int) *process.ManagedProcess { return lookup[i] })
		if last == 11 {
			require.Same(t, p, owner)
			require.Equal(t, []int{10, 11}, pids)
		} else {
			require.Empty(t, pids)
			require.Equal(t, last, pid)
		}
	}
}

func TestCrawlMocksInstanceID(t *testing.T) {
	first := newProjectMocks(nil, nil)
	a := crawlReceipt("", nil, first)
	b := crawlReceipt("", nil, newProjectMocks(nil, nil))
	require.Positive(t, a.MocksID)
	require.Greater(t, b.MocksID, a.MocksID)
	require.Empty(t, a.Changed(crawlReceipt("", nil, first)))
}

func TestCrawlCanaryLocalhost(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	require.ErrorIs(t, crawlCanary(ctx, "http://localhost:3000", "/", "nonce", 30, nil), context.Canceled)
	require.ErrorContains(t, crawlCanary(ctx, "http://other.test:3000", "/", "nonce", 30, nil), "loopback")
}

func TestCrawlVerifyWithoutProviders(t *testing.T) {
	d := NewForTest(t, DaemonConfig{})
	dir := crawlProject(t)
	raw := `scripts {
 reset-db {
  run "touch reset-ran"
 }
}
crawl {
 breakable true
 no-sign-in true
 reset "reset-db"
}`
	require.NoError(t, os.WriteFile(filepath.Join(dir, ".agnt.kdl"), []byte(raw), 0600))
	require.NoError(t, config.SetProjectAllowed(dir, true))
	_, port := crawlBackend(t, d, dir, 0)
	px := crawlProxy(t, d, dir, port)
	out := d.checkCrawl(t.Context(), dir, px, true, 0)
	require.Equal(t, "breakable", out.State, "%+v", out)
	require.Equal(t, "no providers declared", out.Checks[6].Evidence)
	require.NoFileExists(t, filepath.Join(dir, "hits"))
}

type recordingCrawlProxy struct {
	pins    map[string]string
	cleared bool
}

func (p *recordingCrawlProxy) SetCrawlPin(nonce string, pins map[string]string) { p.pins = pins }
func (p *recordingCrawlProxy) ClearCrawlPin(nonce string)                       { p.cleared = true }
func (*recordingCrawlProxy) URL() string                                        { return "http://localhost" }

func TestCrawlVerifyPinsAndSeed(t *testing.T) {
	for _, seed := range []uint64{0, 42, 1<<64 - 2} {
		t.Run(strconv.FormatUint(seed, 10), func(t *testing.T) {
			px := &recordingCrawlProxy{}
			r := crawlsafe.Report{
				State:     crawlsafe.Verifying,
				Pins:      crawlsafe.Pins{"localhost": {"::1", "127.0.0.1"}},
				Endpoints: []crawlsafe.Endpoint{{Host: "localhost", Port: 8080}},
			}
			receipt := crawlsafe.Receipt{Pins: r.Pins}
			var observed atomic.Bool
			run := crawlVerification{
				proxy: px,
				current: func(context.Context) (crawlsafe.Receipt, error) {
					observed.Store(px.pins["localhost"] == "127.0.0.1" && !px.cleared)
					return receipt, nil
				},
				dial: func(_ context.Context, network, address string) (net.Conn, error) {
					require.Equal(t, "tcp", network)
					require.Equal(t, "127.0.0.1:8080", address)
					a, b := net.Pipe()
					b.Close()
					return a, nil
				},
			}
			live := newCrawlRun(t.Context(), seed)
			defer live.interrupt(nil)
			live.receipt = receipt
			run.verify(t.Context(), live, &config.CrawlConfig{}, &r)
			live.release()
			require.True(t, observed.Load())
			require.True(t, px.cleared)
			require.Equal(t, crawlsafe.Breakable, r.State)
			n := live.seed
			require.NotZero(t, n)
			if seed != 0 {
				require.Equal(t, seed, n)
			}
		})
	}
}

func TestCrawlDialCandidates(t *testing.T) {
	r := crawlsafe.Report{
		Pins:      crawlsafe.Pins{"localhost": {"::1", "127.0.0.1"}, "api.test": {"127.0.0.2"}},
		Endpoints: []crawlsafe.Endpoint{{Host: "localhost", Port: 8000}, {Host: "api.test", Port: 9000}},
	}
	var attempts []string
	run := crawlVerification{dial: func(_ context.Context, _, addr string) (net.Conn, error) {
		attempts = append(attempts, addr)
		if addr == "[::1]:8000" {
			a, b := net.Pipe()
			b.Close()
			return a, nil
		}
		return nil, net.ErrClosed
	}}
	pins, err := run.dialPins(t.Context(), &r)
	require.Nil(t, pins)
	require.EqualError(t, err, "no loopback address of api.test accepts connections on 9000")
	require.Equal(t, []string{"127.0.0.1:8000", "[::1]:8000", "127.0.0.2:9000"}, attempts)
	r.Endpoints = r.Endpoints[:1]
	pins, err = run.dialPins(t.Context(), &r)
	require.NoError(t, err)
	require.Equal(t, "::1", pins["localhost"])
}

func TestCrawlIPv6OnlyPin(t *testing.T) {
	ln, err := net.ListenTCP("tcp6", &net.TCPAddr{IP: net.IPv6loopback})
	if err != nil {
		t.Skipf("IPv6 loopback unavailable: %v", err)
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	r := crawlsafe.Report{
		Pins:      crawlsafe.Pins{"localhost": {"127.0.0.1", "::1"}},
		Endpoints: []crawlsafe.Endpoint{{Host: "localhost", Port: port}},
	}
	run := crawlVerification{dial: (&net.Dialer{Timeout: time.Second}).DialContext}
	pins, err := run.dialPins(t.Context(), &r)
	require.NoError(t, err)
	require.Equal(t, "::1", pins["localhost"])
	require.NoError(t, ln.SetDeadline(time.Now().Add(time.Second)))
	conn, err := ln.Accept()
	require.NoError(t, err)
	defer conn.Close()
	require.NoError(t, conn.SetReadDeadline(time.Now().Add(time.Second)))
	n, err := conn.Read(make([]byte, 1))
	require.Zero(t, n)
	require.ErrorIs(t, err, io.EOF)
}

func TestCrawlUndeclaredLiveKey(t *testing.T) {
	dir := t.TempDir()
	prefix := strings.Join([]string{"sk", "live", ""}, "_")
	key := prefix + strings.Repeat("hidden", 5)
	table := crawlsafe.ProviderTable(config.DefaultAgntConfig())
	for _, source := range []string{"web", ".env.local", ".env.production.local", ".envrc"} {
		var rec crawlsafe.EnvRecord
		if source == "web" {
			values := classifyLaunch(dir, []string{"UNDECLARED=" + key, "UNDECLARED=other"}).values
			require.Equal(t, "\x00stripe\x00live\x00"+prefix, values["UNDECLARED"])
			rec = crawlsafe.EnvRecord{"web": values}
		} else {
			require.NoError(t, os.WriteFile(filepath.Join(dir, source), []byte("UNDECLARED="+key), 0600))
		}
		files, err := crawlsafe.ReadEnvFiles(os.DirFS(dir))
		require.NoError(t, err)
		r := crawlsafe.B4(nil, table, rec, files)
		require.Equal(t, "fail", r.Status)
		require.Equal(t, "UNDECLARED in "+source+" is a live key ("+prefix+"…)", r.Refusal)
		require.NotContains(t, fmt.Sprint(r), "hidden")
		if source != "web" {
			require.NoError(t, os.Remove(filepath.Join(dir, source)))
		}
	}
}

func TestCrawlExpiredLeaseCallback(t *testing.T) {
	set, err := mocks.Open(mocks.Options{NoListen: true, Services: []mocks.ServiceConfig{{Name: "stripe"}}})
	require.NoError(t, err)
	defer set.Close()
	m := &projectMocks{Set: set}
	old, err := m.holdCrawl("old", time.Nanosecond, func(string) { t.Error("old callback") })
	require.NoError(t, err)
	time.Sleep(time.Millisecond)
	var stopped string
	release, err := m.holdCrawl("new", time.Minute, func(reason string) { stopped = reason })
	require.NoError(t, err)
	defer release()
	old()
	req := httptest.NewRequest("GET", "http://127.0.0.1/stripe.js", nil)
	req.Header.Set("Authorization", strings.Join([]string{"sk", "live", strings.Repeat("x", 20)}, "_"))
	m.Server("stripe").ServeHTTP(httptest.NewRecorder(), req)
	require.Equal(t, "live key rejected by stripe", stopped)
}

type slowCrawlTransport struct{}

func (slowCrawlTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Header.Get("X-Agnt-Crawl-Run") != "run" {
		return nil, fmt.Errorf("missing run header")
	}
	select {
	case <-time.After(15 * time.Second):
		return &http.Response{StatusCode: 200, Body: http.NoBody}, nil
	case <-req.Context().Done():
		return nil, req.Context().Err()
	}
}

func TestCrawlCanaryTimeout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		get := func(seconds int) error {
			return crawlCanary(t.Context(), "http://localhost", "/slow", "run", seconds, slowCrawlTransport{})
		}
		require.NoError(t, get(config.DefaultCanaryTimeout))
		require.EqualError(t, get(2), "GET /slow timed out after 2s")
	})
}

func TestCrawlLeaseWithoutProviders(t *testing.T) {
	set, err := mocks.Open(mocks.Options{NoListen: true, Services: []mocks.ServiceConfig{{Name: "postmark"}}})
	require.NoError(t, err)
	defer set.Close()
	m := &projectMocks{Set: set}
	r := crawlsafe.Report{State: crawlsafe.Verifying, Pins: crawlsafe.Pins{"localhost": {"127.0.0.1"}}, Endpoints: []crawlsafe.Endpoint{{Host: "localhost", Port: 8080}}}
	run := crawlVerification{proxy: &recordingCrawlProxy{}, dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		mutation := make(chan error, 1)
		go func() { mutation <- m.Reset(1) }()
		assert.ErrorContains(t, <-mutation, "a crawl owns the mocks")
		req := httptest.NewRequest("GET", "http://127.0.0.1/templates", nil)
		req.Header.Set("X-Postmark-Server-Token", "sk_live_"+strings.Repeat("x", 20))
		m.Server("postmark").ServeHTTP(httptest.NewRecorder(), req)
		return nil, net.ErrClosed
	}}
	live := newCrawlRun(t.Context(), 1)
	defer live.interrupt(nil)
	live.mocks = m
	run.verify(t.Context(), live, &config.CrawlConfig{}, &r)
	require.NotEmpty(t, r.Results)
	last := r.Results[len(r.Results)-1]
	require.Equal(t, "live-key", last.ID)
	require.Contains(t, last.Refusal, "live key rejected by postmark")
	live.release()
	require.NoError(t, m.Reset(2))
}
