package daemon

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// broadcastIncidentDigest must fan a synthetic incident_digest LogEntry out to
// STREAM-EVENTS subscribers (the cross-process transport for the unified inbox).
func TestBroadcastIncidentDigest_ReachesStreamSink(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	sink := d.eventHub.AddStreamSink(streamFilter{})
	defer d.eventHub.RemoveStreamSink(sink)

	payload := incident.PingPayload{
		Type:    "agnt.incident_ping",
		Version: 1,
		Summary: incident.PingStats{Error: 3, Warning: 1, New: 4},
	}
	// A digest must carry the owning project's path — broadcastIncidentDigest
	// drops empty-path digests to avoid an unscoped cross-project leak. The
	// unscoped sink above still receives a path-stamped digest.
	d.broadcastIncidentDigest("error", "/proj", "", "", payload)

	select {
	case entry := <-sink.Ch:
		assert.Equal(t, proxy.LogTypeIncidentDigest, entry.Type)
		require.NotNil(t, entry.Custom)
		assert.Equal(t, "error", entry.Custom.Level)
		assert.Contains(t, entry.Custom.Message, "3 errors, 1 warning")
		assert.Contains(t, entry.Custom.Message, "get_incidents")
	case <-time.After(time.Second):
		t.Fatal("digest never reached the stream sink")
	}
}

// A project-scoped digest must not leak into another project's stream sink.
// The empty-proxyID broadcast path could not exclude project-scoped sinks
// (empty proxyPath disables the project filter), so session A's pings reached
// every project's `agnt monitor`. BroadcastLogEntryForProject stamps the path.
func TestBroadcastIncidentDigest_ProjectScopedIsolation(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})

	own := d.eventHub.AddStreamSink(streamFilter{projectPath: "/proj/a"})
	defer d.eventHub.RemoveStreamSink(own)
	other := d.eventHub.AddStreamSink(streamFilter{projectPath: "/proj/b"})
	defer d.eventHub.RemoveStreamSink(other)

	payload := incident.PingPayload{Type: "agnt.incident_ping", Version: 1,
		Summary: incident.PingStats{Error: 1, New: 1}}
	d.broadcastIncidentDigest("error", "/proj/a", "", "", payload)

	select {
	case <-own.Ch:
		// expected: owning project receives it
	case <-time.After(time.Second):
		t.Fatal("owning project's sink never received the digest")
	}

	select {
	case <-other.Ch:
		t.Fatal("digest leaked into another project's stream sink")
	case <-time.After(100 * time.Millisecond):
		// expected: other project excluded
	}
}

// Full chain: a registered session's pinger must turn an HTTP 5xx storm on the
// incident bus into a digest LogEntry delivered over the stream — exercising the
// real production goroutines (bus dispatch, inbox, pinger coalescer, broadcast).
func TestIncidentDigest_EndToEnd_StormToStream(t *testing.T) {
	t.Parallel()
	d := NewForTest(t, DaemonConfig{})
	require.NotNil(t, d.incidentBus, "incident bus must exist")

	sink := d.eventHub.AddStreamSink(streamFilter{})
	defer d.eventHub.RemoveStreamSink(sink)

	// The pinger resolves the session's project fresh on each ping and drops
	// the push (fail closed) if the session isn't registered, so register it
	// before wiring the pipeline — mirroring the production connect ordering.
	registerSession(t, d, "sess-e2e", "/proj-e2e")
	d.addIncidentSession("sess-e2e")

	// Two distinct-URL 5xx collapse into one storm entry (count 2). A small
	// burst keeps the coalescer's per-occurrence backoff short (~1s); a large
	// burst would push the first event-driven ping out toward the 10s ceiling —
	// that promptness gap is what the Phase 4 heartbeat digest closes.
	for i := 0; i < 2; i++ {
		ev, ok := incident.FromHTTPEntry(
			proxy.HTTPLogEntry{Method: "GET", URL: fmt.Sprintf("/api/e%d", i), StatusCode: 500},
			"dev")
		require.True(t, ok)
		ev.Ctx.SessionID = "sess-e2e"
		d.incidentBus.Publish(ev)
	}

	// The pinger coalesces non-critical pings. Read the stream until a digest
	// arrives or we time out.
	deadline := time.After(5 * time.Second)
	for {
		select {
		case entry := <-sink.Ch:
			if entry.Type != proxy.LogTypeIncidentDigest {
				continue
			}
			require.NotNil(t, entry.Custom)
			assert.Regexp(t, `^\[agnt\] 1 new error · GET /api/e\d → 500`, entry.Custom.Message, "the digest leads with the failed operation")
			return
		case <-deadline:
			t.Fatal("no incident digest reached the stream within 4s")
		}
	}
}

// The page card shows only what a page may show: proxy-scoped incidents with a
// headline from trusted callers, grouped by the proxy that produced them.
func TestAgentLoopItemsByProxy_FiltersAndGroups(t *testing.T) {
	t.Parallel()
	payload := incident.PingPayload{Top: []incident.TopEntry{
		{Fingerprint: "a", Source: incident.SourceHTTP5xx, ProxyID: "px1", Severity: incident.SeverityError, Count: 1,
			Headline: incident.Headline{Title: "POST /api/customers → 500", Method: "POST", Path: "/api/customers", Status: 500}},
		{Fingerprint: "b", Source: incident.SourceHTTP5xxUntrusted, ProxyID: "px1", Headline: incident.Headline{Title: "GET /x → 500"}},
		{Fingerprint: "c", Source: incident.SourceProcessCrash, Headline: incident.Headline{Title: "dev crashed"}},
		{Fingerprint: "d", Source: incident.SourceChaosSwallow, ProxyID: "px2", Headline: incident.Headline{Title: "Page swallowed"}},
		{Fingerprint: "e", Source: incident.SourceBrowserJS, ProxyID: "px2"}, // no headline
	}}
	got := agentLoopItemsByProxy(payload)
	require.Len(t, got, 2)
	require.Len(t, got["px1"], 1, "the untrusted report is not shown as a caught error")
	assert.Equal(t, "a", got["px1"][0].Fingerprint)
	assert.Equal(t, "/api/customers", got["px1"][0].Path)
	require.Len(t, got["px2"], 1)
	assert.Equal(t, "d", got["px2"][0].Fingerprint)
}

// A read carries the headlines of what it returned, so the page can resolve a
// swallowed card from a chaos report no ping carried yet; untrusted and
// proxy-less entries stay off the page.
func TestPulledByProxy_CarriesHeadlines(t *testing.T) {
	t.Parallel()
	rep := incident.ChaosReported(
		incident.NewIncidentEvent(incident.SourceBrowserJS, incident.SeverityError, "js", "Console Error: report b failed: HTTP 500",
			incident.Context{ProxyID: "px1"}, nil),
		incident.InjectedFault{URL: "/api/report?kind=b", Status: 500},
	)
	untrusted := incident.NewIncidentEvent(incident.SourceBrowserJSUntrusted, incident.SeverityWarning, "js", "x", incident.Context{ProxyID: "px1"}, nil)
	crash := incident.NewIncidentEvent(incident.SourceProcessCrash, incident.SeverityError, "crash", "dev crashed", incident.Context{}, nil)
	entries := []incident.InboxEntry{
		{Fingerprint: rep.Fingerprint, Count: 3, Severity: rep.Severity, Sample: &rep},
		{Fingerprint: "u", Count: 1, Severity: untrusted.Severity, Sample: &untrusted},
		{Fingerprint: "c", Count: 1, Severity: crash.Severity, Sample: &crash},
	}
	fps, items := pulledByProxy(entries)
	require.Len(t, fps, 1)
	assert.Equal(t, []string{rep.Fingerprint}, fps["px1"])
	require.Len(t, items["px1"], 1)
	it := items["px1"][0]
	assert.Equal(t, string(incident.SourceChaosReported), it.Source)
	assert.Equal(t, "/api/report", it.Path)
	assert.Equal(t, 500, it.Status)
	assert.Equal(t, "Console: report b failed: HTTP 500", it.Detail, "the console label is said once")
}

// The page needs the incident's first occurrence to tell a fix (success on a
// later page load) from a retry on the same load; the agent payload does not
// carry it (TopEntry.FirstSeen is json:"-").
func TestAgentLoopItems_CarryFirstSeen(t *testing.T) {
	t.Parallel()
	seen := time.UnixMilli(1_790_000_000_000)
	payload := incident.PingPayload{Top: []incident.TopEntry{
		{Fingerprint: "a", Source: incident.SourceHTTP5xx, ProxyID: "px1", FirstSeen: seen,
			Headline: incident.Headline{Title: "GET /api/cashflow → 500", Method: "GET", Path: "/api/cashflow", Status: 500}},
		{Fingerprint: "b", Source: incident.SourceHTTP5xx, ProxyID: "px1", // zero time: omitted, never 1970
			Headline: incident.Headline{Title: "GET /api/x → 500", Method: "GET", Path: "/api/x", Status: 500}},
	}}
	got := agentLoopItemsByProxy(payload)["px1"]
	require.Len(t, got, 2)
	assert.Equal(t, seen.UnixMilli(), got[0].FirstSeen)
	assert.Equal(t, int64(0), got[1].FirstSeen)
	raw, err := json.Marshal(payload.Top[0])
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "first_seen", "the agent ping schema is unchanged")
}
