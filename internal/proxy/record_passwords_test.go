package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const recordPasswordsFlag = "window.__devtool_record_passwords=true;"

// loginBackend serves one login page.
func loginBackend(t *testing.T) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(sampleDoc))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func startRecordPasswordsProxy(t *testing.T, target string, optIn bool) *ProxyServer {
	t.Helper()
	ps, err := NewProxyServer(ProxyConfig{
		ID: "rp", TargetURL: target, ListenPort: 0,
		MaxLogSize: 1000, Path: t.TempDir(), RecordPasswords: optIn,
	})
	require.NoError(t, err)
	require.NoError(t, ps.Start(context.Background()))
	t.Cleanup(func() { _ = ps.Stop(context.Background()) })
	return ps
}

// bindTunnel binds the URL of a quick tunnel agnt started. The local browser
// stays trusted under one, so what these tests see refused is refused by the
// public URL and not by the caller's trust.
func bindTunnel(ps *ProxyServer) {
	ps.SetTunnelURL("https://dev.trycloudflare.com", make(chan struct{}), TunnelKindCloudflareQuick)
}

// The opt-in reaches the page through the same inline config script as the
// auth-breakout rules: on the chrome shell and on the content frame, for a
// trusted caller only, and only while no public URL is bound.
func TestRecordPasswords_FlagDeliveredInPageConfig(t *testing.T) {
	backend := loginBackend(t)
	get := func(ps *ProxyServer, path string, header ...string) string {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(ps.BoundPort())+path, nil)
		require.NoError(t, err)
		for i := 0; i+1 < len(header); i += 2 {
			req.Header.Set(header[i], header[i+1])
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.Contains(t, string(body), "<script", "premise: the page is instrumented")
		return string(body)
	}
	frame := "/login?" + frameMarkerParam + "=" + frameIDForPath("/login")
	shell := []string{"Sec-Fetch-Dest", "document"}

	off := startRecordPasswordsProxy(t, backend.URL, false)
	assert.NotContains(t, get(off, "/login", shell...), recordPasswordsFlag, "default: the shell carries no opt-in")
	assert.NotContains(t, get(off, frame), recordPasswordsFlag, "default: the content frame carries no opt-in")

	on := startRecordPasswordsProxy(t, backend.URL, true)
	assert.Contains(t, get(on, "/login", shell...), recordPasswordsFlag)
	assert.Contains(t, get(on, frame), recordPasswordsFlag)
	assert.NotContains(t, get(on, frame, "X-Forwarded-For", "203.0.113.7"), recordPasswordsFlag, "a caller behind a reverse proxy is not trusted")

	bindTunnel(on)
	assert.NotContains(t, get(on, "/login", shell...), recordPasswordsFlag, "a bound public URL turns the page flag off")
	assert.NotContains(t, get(on, frame), recordPasswordsFlag, "a bound public URL turns the page flag off")
}

// passwordTelemetry is what the shipped scripts send for a password field
// with record-passwords on: an input value and a keydown, both marked.
func passwordTelemetry() *wsMessage {
	return &wsMessage{Type: "interactions", Data: map[string]interface{}{"events": []interface{}{
		map[string]interface{}{"event_type": "input", "value": "hunter2", "password": true,
			"target": map[string]interface{}{"tag": "input", "id": "pw"}},
		map[string]interface{}{"event_type": "keydown", "password": true,
			"key":    map[string]interface{}{"key": "Enter", "code": "Enter"},
			"target": map[string]interface{}{"tag": "input", "id": "pw"}},
		// Identified by the recorded type attribute alone.
		map[string]interface{}{"event_type": "input", "value": "hunter3",
			"target": map[string]interface{}{"tag": "input", "attributes": map[string]interface{}{"type": "Password"}}},
		// An ordinary field's value is kept whoever sends it.
		map[string]interface{}{"event_type": "input", "value": "alice@example.test",
			"target": map[string]interface{}{"tag": "input", "id": "email"}},
	}}}
}

func newRecordPasswordsProxy(t *testing.T, optIn bool) *ProxyServer {
	t.Helper()
	ps, err := NewProxyServer(ProxyConfig{
		ID: "rp", TargetURL: "http://localhost:3000", ListenPort: 8124,
		MaxLogSize: 100, Path: t.TempDir(), RecordPasswords: optIn,
	})
	require.NoError(t, err)
	t.Cleanup(func() { ps.pageTracker.Stop(); ps.StopChaos() })
	return ps
}

// recorded returns the interactions the proxy kept, and the whole traffic log
// and page sessions as JSON.
func recorded(t *testing.T, ps *ProxyServer) ([]*InteractionEvent, string) {
	t.Helper()
	var ins []*InteractionEvent
	entries := ps.Logger().Query(LogFilter{Limit: 1000})
	for _, e := range entries {
		if e.Type == LogTypeInteraction {
			ins = append(ins, e.Interaction)
		}
	}
	raw, err := json.Marshal([]any{entries, ps.PageTracker().GetActiveSessions()})
	require.NoError(t, err)
	require.Len(t, ins, 4, "premise: every interaction is recorded")
	return ins, string(raw)
}

func TestRecordPasswords_KeptOnlyForTrustedConnectionWithOptIn(t *testing.T) {
	t.Run("trusted with opt-in: recorded", func(t *testing.T) {
		ps := newRecordPasswordsProxy(t, true)
		c, _ := newGateConn(t, ps, true)
		dispatch(c, passwordTelemetry())
		ins, _ := recorded(t, ps)
		assert.Equal(t, "hunter2", ins[0].Value)
		assert.True(t, ins[0].Password)
		assert.Equal(t, "Enter", ins[1].Key.Key)
		assert.Equal(t, "hunter3", ins[2].Value)
		assert.Equal(t, "alice@example.test", ins[3].Value)
	})

	redacted := func(t *testing.T, ps *ProxyServer, trusted bool) {
		t.Helper()
		c, _ := newGateConn(t, ps, trusted)
		dispatch(c, passwordTelemetry())
		ins, raw := recorded(t, ps)
		assert.NotContains(t, raw, "hunter", "no password may reach the traffic log or a page session")
		assert.Equal(t, "[redacted]", ins[0].Value)
		assert.True(t, ins[0].Password, "the redacted event keeps its marker")
		assert.Equal(t, &KeyboardInfo{Masked: true}, ins[1].Key)
		assert.Equal(t, "[redacted]", ins[2].Value)
		assert.Equal(t, "alice@example.test", ins[3].Value, "a non-password value is still recorded")
	}

	t.Run("untrusted with opt-in: redacted", func(t *testing.T) {
		redacted(t, newRecordPasswordsProxy(t, true), false)
	})
	t.Run("trusted without opt-in: redacted", func(t *testing.T) {
		redacted(t, newRecordPasswordsProxy(t, false), true)
	})
	t.Run("trusted with opt-in while a public URL is bound: redacted", func(t *testing.T) {
		ps := newRecordPasswordsProxy(t, true)
		bindTunnel(ps)
		redacted(t, ps, true)
	})
}

// The beacon route decides trust for itself, per request.
func TestRecordPasswords_Beacon(t *testing.T) {
	ps := startRecordPasswordsProxy(t, loginBackend(t).URL, true)
	send := func(header ...string) *InteractionEvent {
		t.Helper()
		ps.Logger().Clear()
		body, err := json.Marshal(map[string]any{"type": "interactions", "data": passwordTelemetry().Data})
		require.NoError(t, err)
		req, err := http.NewRequest(http.MethodPost, "http://127.0.0.1:"+strconv.Itoa(ps.BoundPort())+beaconPath, bytes.NewReader(body))
		require.NoError(t, err)
		for i := 0; i+1 < len(header); i += 2 {
			req.Header.Set(header[i], header[i+1])
		}
		resp, err := http.DefaultClient.Do(req)
		require.NoError(t, err)
		_ = resp.Body.Close()
		require.Equal(t, http.StatusNoContent, resp.StatusCode)
		ins, _ := recorded(t, ps)
		return ins[0]
	}
	assert.Equal(t, "hunter2", send().Value)
	assert.Equal(t, "[redacted]", send("X-Forwarded-For", "203.0.113.7").Value)
	bindTunnel(ps)
	assert.Equal(t, "[redacted]", send().Value)
}
