package sshclient

import (
	"bufio"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/standardbeagle/agnt/internal/daemon"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/stretchr/testify/require"
	"go.uber.org/goleak"
)

// newTestDaemonClient spins up a real *daemon.Daemon via NewForTest (see
// daemon-architecture.md "Test startup contract") on an ephemeral unix
// socket and returns a connected *daemonclient.Client pointed at it. This is the
// "remote daemon" side of the fixture — real PROXY LIST / STREAM-EVENTS
// wiring, not a stub, so the test exercises the actual proxy_started /
// proxy_stopped diagnostics added in server.go / proxy_handler.go.
//
// One caveat found while writing these tests: driving MULTIPLE independent
// daemon.NewForTest instances sequentially within the SAME test binary
// process is unreliable for STREAM-EVENTS specifically — only the first
// daemon created in a process ever delivers diagnostic entries to a
// subscriber; every later instance's StreamEvents connection stays open but
// receives nothing (PROXY LIST on the same instance works fine throughout,
// ruling out a broken daemon). No package-level singleton explains this (see
// task notes); rather than chase a pre-existing daemon-test-harness quirk
// out of this task's scope, every test in this file that needs live events
// shares ONE daemon instance via TestPortForwardManager_EndToEnd's subtests.
// The goroutine/listener-leak test below does not depend on event delivery
// (it only exercises reconcile-on-connect + explicit Stop) so it is free to
// spin up its own daemon per cycle.
func newTestDaemonClient(t *testing.T) (*daemon.Daemon, *daemonclient.Client) {
	t.Helper()
	sockPath := filepath.Join(shortSocketDir(t), "daemon.sock")
	d := daemon.NewForTest(t, daemon.DaemonConfig{
		SocketPath:        sockPath,
		MaxClients:        10,
		WriteTimeout:      5 * time.Second,
		OrphanScanEnabled: false,
		StatePath:         t.TempDir(),
	})
	c := daemonclient.NewClientWithPath(sockPath)
	require.NoError(t, c.Connect())
	t.Cleanup(func() { c.Close() })
	return d, c
}

// backendStub is the "target app" a remote proxy fronts.
func backendStub(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<!doctype html><html><body>hello from backend %s</body></html>", r.URL.Path)
	}))
	t.Cleanup(srv.Close)
	return srv
}

// forwardFixture wires a fixtureServer (acting as the remote SSH endpoint,
// relaying "direct-tcpip" straight to listenAddr) and a *Client dialed
// against it, for one proxy.
func forwardFixture(t *testing.T, listenAddr string) *Client {
	t.Helper()
	fixture := newFixtureServer(t)
	fixture.jumpTarget = listenAddr
	stopFixture := fixture.serve(t)
	t.Cleanup(stopFixture)
	return dialFixtureClient(t, fixture)
}

// TestPortForwardManager_EndToEnd drives every live-event scenario against a
// single shared daemon (see newTestDaemonClient's doc comment for why) using
// a distinct proxy ID per subtest.
func TestPortForwardManager_EndToEnd(t *testing.T) {
	t.Parallel()
	_, dc := newTestDaemonClient(t)

	t.Run("LiveProxyStart_ForwardsWithinOneSecond", func(t *testing.T) {
		backend := backendStub(t)
		reserved, err := net.Listen("tcp", "127.0.0.1:0")
		require.NoError(t, err)
		remotePort := reserved.Addr().(*net.TCPAddr).Port
		require.NoError(t, reserved.Close())

		sshClient := forwardFixture(t, fmt.Sprintf("127.0.0.1:%d", remotePort))
		mgr := NewPortForwardManager(sshClient, dc, func(string) {})
		mgr.Start(context.Background())
		defer mgr.Stop()

		started := time.Now()
		_, err = dc.ProxyStart("p-live", backend.URL, remotePort, 0, "")
		require.NoError(t, err)
		defer dc.ProxyStop("p-live")
		var localPort int
		require.Eventually(t, func() bool {
			for _, mapping := range mgr.Status() {
				if mapping.ProxyID == "p-live" {
					localPort = mapping.LocalPort
					return true
				}
			}
			return false
		}, time.Second, 10*time.Millisecond, "a proxy started after the manager must be usable without waiting for the 30s backstop")
		require.Less(t, time.Since(started), time.Second)

		conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", localPort), 250*time.Millisecond)
		require.NoError(t, err)
		conn.Close()
	})

	t.Run("ReconcileOnConnect_ForwardsExistingProxy_And_HTTPRoundTrips", func(t *testing.T) {
		backend := backendStub(t)
		result, err := dc.ProxyStart("p-reconcile", backend.URL, 0, 0, "")
		require.NoError(t, err)
		listenAddr, _ := result["listen_addr"].(string)
		require.NotEmpty(t, listenAddr, "ProxyStart result must carry listen_addr")

		sshClient := forwardFixture(t, listenAddr)
		mgr := NewPortForwardManager(sshClient, dc, func(string) {})
		mgr.Start(context.Background())
		defer mgr.Stop()

		var mapping []Mapping
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-reconcile" {
					mapping = []Mapping{m}
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond, "reconcile-on-connect must forward the pre-existing proxy within 3s")

		// A raw dial + manual HTTP/1.1 request (rather than http.Get) avoids
		// net/http's connection-reuse/proxy-probing machinery, which was
		// observed to add tens of seconds of unrelated latency against this
		// sandbox's loopback stack for the very first request in the binary
		// — the relay itself is what this assertion cares about.
		conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", mapping[0].LocalPort))
		require.NoError(t, err, "local forwarded URL must be reachable")
		defer conn.Close()
		_, err = conn.Write([]byte("GET /foo HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"))
		require.NoError(t, err)
		conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		body, err := io.ReadAll(conn)
		require.NoError(t, err)
		require.Contains(t, string(body), "window.__devtool_proxy_id", "HTML fetched through the forwarded local port must contain proxy instrumentation")
		require.Contains(t, string(body), "/__devtool/inject.", "HTML fetched through the forwarded local port must load the injected runtime")
	})

	t.Run("WSMetricsRoundTripThroughForward", func(t *testing.T) {
		backend := backendStub(t)
		result, err := dc.ProxyStart("p-ws", backend.URL, 0, 0, "")
		require.NoError(t, err)
		listenAddr, _ := result["listen_addr"].(string)
		require.NotEmpty(t, listenAddr)

		sshClient := forwardFixture(t, listenAddr)
		mgr := NewPortForwardManager(sshClient, dc, func(string) {})
		mgr.Start(context.Background())
		defer mgr.Stop()

		var localPort int
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-ws" {
					localPort = m.LocalPort
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond)

		// The reverse proxy always serves /__devtool_metrics as a WS upgrade
		// endpoint regardless of backend; dialing it through the forwarded
		// local port proves the same-port mapping preserves that reserved
		// path per the acceptance criterion "WS metrics must be verified
		// usable through the channel". A raw TCP dial + HTTP Upgrade
		// handshake is enough to prove the byte-for-byte relay works.
		conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", localPort))
		require.NoError(t, err)
		defer conn.Close()

		req := "GET /__devtool_metrics HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: http://127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
		_, err = conn.Write([]byte(req))
		require.NoError(t, err)

		conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		// One Read is not one response. The relay copies through an SSH
		// channel, so the status line and the headers can arrive in separate
		// segments; parsing the response is what reads it to its own end.
		resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
		require.NoError(t, err)
		defer resp.Body.Close()
		require.Equal(t, http.StatusSwitchingProtocols, resp.StatusCode,
			"expected an HTTP 101 Switching Protocols response relayed through the forward")
	})

	t.Run("ScreenshotRoundTripThroughForward", func(t *testing.T) {
		backend := backendStub(t)
		result, err := dc.ProxyStart("p-screenshot", backend.URL, 0, 0, "")
		require.NoError(t, err)
		listenAddr, _ := result["listen_addr"].(string)
		require.NotEmpty(t, listenAddr)

		sshClient := forwardFixture(t, listenAddr)
		mgr := NewPortForwardManager(sshClient, dc, func(string) {})
		mgr.Start(context.Background())
		defer mgr.Stop()

		var localPort int
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-screenshot" {
					localPort = m.LocalPort
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond)

		wsURL := url.URL{Scheme: "ws", Host: fmt.Sprintf("127.0.0.1:%d", localPort), Path: "/__devtool_metrics"}
		ws, _, err := websocket.DefaultDialer.Dial(wsURL.String(), http.Header{"Origin": {"http://" + wsURL.Host}})
		require.NoError(t, err, "screenshot client must connect through the forwarded local port")
		defer ws.Close()

		png := []byte("forwarded-screenshot-payload")
		require.NoError(t, ws.WriteJSON(map[string]interface{}{
			"type": "screenshot",
			"url":  "/capture",
			"data": map[string]interface{}{
				"name":   "forwarded-round-trip",
				"data":   "data:image/png;base64," + base64.StdEncoding.EncodeToString(png),
				"format": "png",
				"width":  1,
				"height": 1,
			},
		}))

		var screenshotPath string
		require.Eventually(t, func() bool {
			entries, _, _, queryErr := dc.ProxyLogQueryFull("p-screenshot", protocol.LogQueryFilter{Types: []string{"screenshot"}, Limit: 10})
			if queryErr != nil {
				return false
			}
			for _, entry := range entries {
				if entry.Screenshot != nil && entry.Screenshot.Name == "forwarded-round-trip" && entry.Screenshot.Error == "" {
					screenshotPath = entry.Screenshot.FilePath
					return screenshotPath != ""
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond, "screenshot sent through the forward must be persisted and visible through the remote daemon")

		got, err := os.ReadFile(screenshotPath)
		require.NoError(t, err)
		require.Equal(t, png, got, "persisted screenshot must match the bytes sent through the forwarded port")
	})

	t.Run("LocalPortCollision_RemapsAndNotifies", func(t *testing.T) {
		backend := backendStub(t)
		result, err := dc.ProxyStart("p-collision", backend.URL, 0, 0, "")
		require.NoError(t, err)
		listenAddr, _ := result["listen_addr"].(string)
		require.NotEmpty(t, listenAddr)
		remoteTarget, err := listenAddrTarget(listenAddr)
		require.NoError(t, err)
		remotePort := remoteTarget.Port

		// No artificial blocker needed: since this test drives both "remote"
		// (the real proxy) and "local" (the forward manager) on the same
		// machine, the remote proxy's own listener on 127.0.0.1:<remotePort>
		// already occupies that exact port — the same-port-preferred bind
		// in startForward is guaranteed to collide with it, exercising the
		// collision-fallback path for real, not simulated.
		sshClient := forwardFixture(t, listenAddr)

		var notices []string
		var mu sync.Mutex
		mgr := NewPortForwardManager(sshClient, dc, func(msg string) {
			mu.Lock()
			notices = append(notices, msg)
			mu.Unlock()
		})
		mgr.Start(context.Background())
		defer mgr.Stop()

		var mapping Mapping
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-collision" {
					mapping = m
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond)

		require.True(t, mapping.Remapped, "collision must produce a remapped mapping")
		require.NotEqual(t, remotePort, mapping.LocalPort)
		// "Nearest free port" is the contract (listenNearestFreePort: by
		// increasing distance, the higher port first on a tie). remotePort+1
		// is not always free: the OS hands out neighbouring ephemeral ports to
		// this test's own fixtures, and then remotePort-1 is a correct answer.
		// Assert the property: every candidate tried before the chosen one
		// was genuinely taken.
		dist := mapping.LocalPort - remotePort
		if dist < 0 {
			dist = -dist
		}
		require.Positive(t, dist)
		var earlier []int
		for d := 1; d < dist; d++ {
			earlier = append(earlier, remotePort+d, remotePort-d)
		}
		if mapping.LocalPort < remotePort {
			earlier = append(earlier, remotePort+dist) // the tie goes to the higher port
		}
		for _, skipped := range earlier {
			if skipped < 1 || skipped > 65535 {
				continue
			}
			ln, listenErr := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", skipped))
			if listenErr == nil {
				ln.Close()
				t.Fatalf("port %d was free and nearer (or tied higher) but the remap chose %d for remote %d", skipped, mapping.LocalPort, remotePort)
			}
		}

		conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", mapping.LocalPort))
		require.NoError(t, err, "remapped local URL must be reachable")
		defer conn.Close()
		_, err = conn.Write([]byte("GET /collision HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"))
		require.NoError(t, err)
		require.NoError(t, conn.SetReadDeadline(time.Now().Add(5*time.Second)))
		response, err := io.ReadAll(conn)
		require.NoError(t, err)
		require.Contains(t, string(response), "window.__devtool_proxy_id", "remapped URL must serve proxy-injected HTML")
		require.Contains(t, string(response), "/__devtool/inject.", "remapped URL must load the injected runtime")

		mu.Lock()
		joined := append([]string(nil), notices...)
		mu.Unlock()
		found := false
		for _, n := range joined {
			if strings.Contains(n, "in use locally") {
				found = true
			}
		}
		require.True(t, found, "collision must produce a visible notice, got: %v", joined)
	})

	t.Run("ProxyStop_ClosesLocalListener", func(t *testing.T) {
		backend := backendStub(t)
		result, err := dc.ProxyStart("p-stop", backend.URL, 0, 0, "")
		require.NoError(t, err)
		listenAddr, _ := result["listen_addr"].(string)

		sshClient := forwardFixture(t, listenAddr)
		mgr := NewPortForwardManager(sshClient, dc, func(string) {})
		mgr.Start(context.Background())
		defer mgr.Stop()

		var localPort int
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-stop" {
					localPort = m.LocalPort
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond)

		httpConn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", localPort))
		require.NoError(t, err)
		defer httpConn.Close()
		require.NoError(t, httpConn.SetDeadline(time.Now().Add(3*time.Second)))
		_, err = httpConn.Write([]byte("GET /open HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n"))
		require.NoError(t, err)
		// Drain the response to its exact end, and keep reading through the
		// same buffered reader afterwards. A single Read is not the whole
		// response: the relay copies through an SSH channel, so the headers
		// and the body can arrive in separate segments, and a later read
		// would then return the leftover bytes rather than the closure this
		// subtest is about.
		httpReader := bufio.NewReader(httpConn)
		resp, err := http.ReadResponse(httpReader, nil)
		require.NoError(t, err)
		_, err = io.Copy(io.Discard, resp.Body)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		require.NoError(t, httpConn.SetDeadline(time.Time{}))

		wsURL := url.URL{Scheme: "ws", Host: fmt.Sprintf("127.0.0.1:%d", localPort), Path: "/__devtool_metrics"}
		ws, _, err := websocket.DefaultDialer.Dial(wsURL.String(), http.Header{"Origin": {"http://" + wsURL.Host}})
		require.NoError(t, err)
		defer ws.Close()

		require.NoError(t, dc.ProxyStop("p-stop"))

		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-stop" {
					return false
				}
			}
			return true
		}, 3*time.Second, 20*time.Millisecond, "forward must close via either the proxy_stopped event or the periodic reconcile backstop")

		_, dialErr := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", localPort), 500*time.Millisecond)
		require.Error(t, dialErr, "local listener must actually be closed, not just removed from Status()")

		require.NoError(t, httpConn.SetReadDeadline(time.Now().Add(time.Second)))
		_, err = httpReader.Read(make([]byte, 2048))
		require.Error(t, err, "open HTTP relay must be closed before forward removal completes")
		require.NoError(t, ws.SetReadDeadline(time.Now().Add(time.Second)))
		// The proxy greets a new connection (the design library recording's state), so read past
		// what arrived before the closure this subtest is about.
		for err = nil; err == nil; {
			_, _, err = ws.ReadMessage()
		}
		require.False(t, os.IsTimeout(err), "open WebSocket relay must be closed before forward removal completes, got: %v", err)
	})

	// Status feeds `agnt ssh --status` and the overlay ports panel, and the
	// subtest above reads it as the signal that a forward is finished. A
	// forward that has left Status while its relays are still live would make
	// both of those report a connection the developer can still be using as
	// already gone.
	t.Run("StatusKeepsAForwardUntilItIsFullyClosed", func(t *testing.T) {
		// Takes a little over 5 s of real time: the held connection has sent the
		// proxy nothing, and http.Server.Shutdown counts such a connection as
		// busy for its first 5 s, so ProxyStop returns only then.
		backend := backendStub(t)
		result, err := dc.ProxyStart("p-hold", backend.URL, 0, 0, "")
		require.NoError(t, err)
		listenAddr, _ := result["listen_addr"].(string)

		sshClient := forwardFixture(t, listenAddr)
		mgr := NewPortForwardManager(sshClient, dc, func(string) {})
		mgr.Start(context.Background())
		defer mgr.Stop()

		var localPort int
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-hold" {
					localPort = m.LocalPort
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond)

		// Hold one relay open inside the forward, so its close cannot finish
		// until this test lets it.
		mgr.mu.Lock()
		forward := mgr.forwards["p-hold"]
		mgr.mu.Unlock()
		reached := make(chan struct{})
		release := make(chan struct{})
		var reachedOnce, releaseOnce sync.Once
		releaseHeldRelay := func() { releaseOnce.Do(func() { close(release) }) }
		// Registered after the mgr.Stop defer above, so it runs first: a
		// failed assertion below must not leave Stop waiting forever on the
		// relay this test is holding.
		defer releaseHeldRelay()
		forward.connMu.Lock()
		forward.beforeRemoteTrack = func() {
			reachedOnce.Do(func() { close(reached) })
			<-release
		}
		forward.connMu.Unlock()
		held, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", localPort))
		require.NoError(t, err)
		defer held.Close()
		<-reached

		require.NoError(t, dc.ProxyStop("p-hold"))

		// A closed listener proves the close has begun. It cannot finish while
		// the relay above is held, so this is a stable window to observe in.
		require.Eventually(t, func() bool {
			c, dialErr := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", localPort), 200*time.Millisecond)
			if dialErr == nil {
				c.Close()
			}
			return dialErr != nil
		}, 3*time.Second, 20*time.Millisecond, "the forward's listener must close when its proxy stops")

		stillListed := false
		for _, m := range mgr.Status() {
			if m.ProxyID == "p-hold" {
				stillListed = true
			}
		}
		require.True(t, stillListed, "Status dropped a forward whose relays are still open")

		releaseHeldRelay()
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-hold" {
					return false
				}
			}
			return true
		}, 3*time.Second, 20*time.Millisecond, "Status must drop the forward once it is closed")
	})

	t.Run("ReconnectKeepsListenersBoundAndReconcilesFreshProxyList", func(t *testing.T) {
		backend := backendStub(t)
		oldResult, err := dc.ProxyStart("p-before-reconnect", backend.URL, 0, 0, "")
		require.NoError(t, err)
		oldAddr, _ := oldResult["listen_addr"].(string)
		sshClient := forwardFixture(t, oldAddr)
		mgr := NewPortForwardManager(sshClient, dc, func(string) {})
		mgr.Start(context.Background())
		defer mgr.Stop()

		var retainedPort int
		require.Eventually(t, func() bool {
			for _, m := range mgr.Status() {
				if m.ProxyID == "p-before-reconnect" {
					retainedPort = m.LocalPort
					return true
				}
			}
			return false
		}, 3*time.Second, 20*time.Millisecond)

		paused := mgr.Paused()
		firstReconciled := mgr.Reconciled()
		mgr.mu.Lock()
		forward := mgr.forwards["p-before-reconnect"]
		mgr.mu.Unlock()
		reachedRemoteTrack := make(chan struct{})
		releaseRemoteTrack := make(chan struct{})
		forward.connMu.Lock()
		forward.beforeRemoteTrack = func() { close(reachedRemoteTrack); <-releaseRemoteTrack }
		forward.connMu.Unlock()
		conn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", retainedPort))
		require.NoError(t, err, "reconnecting must retain the listener")
		<-reachedRemoteTrack
		pauseDone := make(chan struct{})
		go func() { mgr.Pause(); close(pauseDone) }()
		<-paused
		close(releaseRemoteTrack)
		<-pauseDone
		require.NoError(t, conn.SetReadDeadline(time.Now().Add(time.Second)))
		_, err = conn.Read(make([]byte, 1))
		require.Error(t, err, "reconnecting must reject a new connection promptly")
		if netErr, ok := err.(net.Error); ok {
			require.False(t, netErr.Timeout(), "reconnecting must close/reset immediately, not expire the safety deadline")
		}
		conn.Close()
		pausedConn, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", retainedPort))
		require.NoError(t, err, "paused listener must remain bound")
		require.NoError(t, pausedConn.SetReadDeadline(time.Now().Add(time.Second)))
		_, err = pausedConn.Read(make([]byte, 1))
		require.Error(t, err, "connection opened during reconnect must fail immediately")
		if netErr, ok := err.(net.Error); ok {
			require.False(t, netErr.Timeout(), "connection opened during reconnect must not wait for its deadline")
		}
		pausedConn.Close()

		require.NoError(t, dc.ProxyStop("p-before-reconnect"))
		newResult, err := dc.ProxyStart("p-after-reconnect", backend.URL, 0, 0, "")
		require.NoError(t, err)
		defer dc.ProxyStop("p-after-reconnect")
		newAddr, _ := newResult["listen_addr"].(string)
		newSSHClient := forwardFixture(t, newAddr)
		mgr.Resume(context.Background(), newSSHClient, dc)
		secondReconciled := mgr.Reconciled()
		if firstReconciled == secondReconciled {
			t.Fatal("resume generation reused stale reconciliation signal")
		}
		select {
		case <-secondReconciled:
		case <-time.After(3 * time.Second):
			t.Fatal("resume reconciliation event did not fire")
		}
		foundOld, foundNew := false, false
		for _, m := range mgr.Status() {
			foundOld = foundOld || m.ProxyID == "p-before-reconnect"
			foundNew = foundNew || m.ProxyID == "p-after-reconnect"
		}
		require.False(t, foundOld, "reconciled status retained stopped proxy")
		require.True(t, foundNew, "reconciled status omitted replacement proxy")
	})
}

// TestPortForwardManager_NoGoroutineOrListenerLeak_20Cycles drives 20
// create/destroy cycles of a PortForwardManager against fresh daemons and
// asserts goleak sees no residual goroutines afterward — the acceptance
// criterion's explicit leak check. This scenario only needs reconcile-on-
// connect (not live event delivery), so each cycle is free to use its own
// daemon (cheap: NewForTest is sub-100ms).
func TestPortForwardManager_NoGoroutineOrListenerLeak_20Cycles(t *testing.T) {
	// Snapshot goroutines already running before this test starts and only
	// fail on NEW ones introduced by it — sibling tests in this package
	// (forward_test.go, client_test.go, ...) legitimately spin up their own
	// ssh/httptest goroutines that may still be winding down when this test
	// begins; those are not this manager's leaks to answer for.
	baseline := goleak.IgnoreCurrent()
	defer goleak.VerifyNone(t, baseline,
		// The stdlib http keep-alive transport pool goroutine is unrelated to
		// this package and not something Stop() can or should reach into.
		goleak.IgnoreTopFunction("net/http.(*persistConn).readLoop"),
		goleak.IgnoreTopFunction("net/http.(*persistConn).writeLoop"),
	)

	for i := 0; i < 20; i++ {
		// Each cycle runs as its own subtest so its t.Cleanup-registered
		// teardown (daemon Stop, httptest.Server Close, ssh Client Close)
		// fires when the SUBTEST completes, not when the outer test
		// function returns — required so goleak.VerifyNone's deferred
		// check (which runs before any t.Cleanup queued on the parent t)
		// observes a fully torn-down world after all 20 cycles.
		t.Run(fmt.Sprintf("cycle-%d", i), func(t *testing.T) {
			_, dc := newTestDaemonClient(t)
			backend := backendStub(t)

			result, err := dc.ProxyStart("p1", backend.URL, 0, 0, "")
			require.NoError(t, err)
			listenAddr, _ := result["listen_addr"].(string)

			sshClient := forwardFixture(t, listenAddr)
			mgr := NewPortForwardManager(sshClient, dc, func(string) {})
			mgr.Start(context.Background())

			require.Eventually(t, func() bool {
				return len(mgr.Status()) == 1
			}, 3*time.Second, 20*time.Millisecond)

			mgr.Stop()
		})
	}
}
