package daemon

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/standardbeagle/agnt/internal/config"
)

// A proxy declared with `autostart true` but no target and no script can never
// be created. autostartProxy returned nil for it, so autostart logged
// proxy_started and listed it in the result as running.
func TestAutostartProxies_TargetlessProxyIsAnErrorNotStarted(t *testing.T) {
	d := newReviewBatchDaemon(t)
	dir := normalizePath(shortTempDir(t))
	cfg := &config.AgntConfig{Proxies: map[string]*config.ProxyConfig{
		"web": {Autostart: true},
	}}

	result := &AutostartResult{}
	d.startAutostartProxies(context.Background(), cfg, dir, map[string]bool{}, result)

	assert.NotContains(t, result.Proxies, "web", "a proxy that was never created must not be reported as started")
	if assert.Len(t, result.Errors, 1) {
		assert.True(t, strings.Contains(result.Errors[0], "no target"), result.Errors[0])
	}
	assert.Empty(t, startupEvents(d, makeProcessID(dir, "web"), "proxy_started"))
	assert.NotEmpty(t, startupEvents(d, makeProcessID(dir, "web"), "proxy_failed"))
}

func TestAutostartProxies_FullQueue(t *testing.T) {
	d := &Daemon{proxyEvents: make(chan ProxyEvent, 1), startupErrorStore: NewStartupLogStore(10)}
	d.proxyEvents <- ProxyEvent{}
	cfg := &config.AgntConfig{Proxies: map[string]*config.ProxyConfig{"web": {Port: 8080}}}
	result := &AutostartResult{}
	d.startAutostartProxies(t.Context(), cfg, t.TempDir(), nil, result)
	assert.Contains(t, strings.Join(result.Errors, ""), "channel full")
	assert.Empty(t, result.Proxies)
}

func TestAutostartProxies_DeferredNotStarted(t *testing.T) {
	d, dir := newFallbackTestDaemon(t)
	cfg := &config.AgntConfig{Proxies: map[string]*config.ProxyConfig{"web": {Autostart: true, Script: "dev"}}}
	result := &AutostartResult{}
	d.startAutostartProxies(t.Context(), cfg, dir, nil, result)
	assert.Empty(t, result.Proxies)
	assert.Empty(t, result.Errors)
	assert.NotEmpty(t, startupEvents(d, makeProcessID(dir, "web"), "proxy_deferred"))
	assert.Empty(t, startupEvents(d, makeProcessID(dir, "web"), "proxy_started"))
}
