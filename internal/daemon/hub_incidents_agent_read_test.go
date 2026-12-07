package daemon

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/require"
)

// The page's "your AI pulled it" step claims the agent read the incident. A
// human reading the same inbox (`agnt incidents`, the diagnose tool) must not
// light it: only a query that says it is the agent's read (AgentRead, set by
// the get_incidents MCP tool) notifies the pages. A filter without the flag,
// which is what every older client sends, is not an agent read.
func TestIncidentsQuery_OnlyAgentReadLightsPulled(t *testing.T) {
	d, c, _ := newBootedDaemonWithClient(t)
	dir := normalizePath(shortTempDir(t))
	activeSession(t, d.sessionRegistry, "sess-pull", dir, "-")
	d.addIncidentSession("sess-pull")
	_, err := d.proxym.Create(context.Background(), proxy.ProxyConfig{ID: "px-pull", TargetURL: ephemeralTargetURL(t), ListenPort: -1, Path: dir})
	require.NoError(t, err)

	var pulled atomic.Int32
	d.agentLoopBroadcast = func(_ *proxy.ProxyServer, ev proxy.AgentLoopEvent) int {
		if ev.Kind == "pulled" {
			pulled.Add(1)
		}
		return 1
	}

	d.incidentBus.Publish(incident.NewIncidentEvent(incident.SourceBrowserJS, incident.SeverityError, "TypeError",
		"TypeError: x is undefined", incident.Context{SessionID: "sess-pull", ProxyID: "px-pull", URL: "http://app/"}, nil))
	require.Eventually(t, func() bool {
		entries, _ := d.incidentBus.QuerySession("sess-pull", incident.QueryFilter{})
		return len(entries) == 1
	}, 3*time.Second, 10*time.Millisecond)

	// A human's read: the CLI and the diagnose tool send no AgentRead.
	res, err := c.IncidentQuery(protocol.IncidentQueryFilter{SessionCode: "sess-pull", Profile: "full", Limit: 20})
	require.NoError(t, err)
	require.Len(t, res.Incidents, 1)
	require.Zero(t, pulled.Load(), "a read that is not the agent's must not tell the page the AI pulled it")

	res, err = c.IncidentQuery(protocol.IncidentQueryFilter{SessionCode: "sess-pull", Profile: "full", Limit: 20, AgentRead: true})
	require.NoError(t, err)
	require.Len(t, res.Incidents, 1)
	require.Equal(t, int32(1), pulled.Load(), "the agent's read lights pulled")
}
