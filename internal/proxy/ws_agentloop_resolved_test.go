package proxy

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A retired build failure reaches the page as kind "resolved" with the reason
// and the observation behind it, so the card can say what proved the fix.
func TestAgentLoop_ResolvedCarriesReasonAndEvidence(t *testing.T) {
	ps := newGateProxy(t)
	_, page := registerConn(t, ps, "conn-page", true)
	n := ps.BroadcastAgentLoop(AgentLoopEvent{Kind: "resolved", Reason: "rebuilt", Evidence: "built in 9ms.", Fingerprints: []string{"fp1"}})
	assert.Equal(t, 1, n)
	require.Eventually(t, func() bool { return len(framesOfType(t, page, "agent_loop")) == 1 }, 3*time.Second, 5*time.Millisecond)
	p := framesOfType(t, page, "agent_loop")[0]["payload"].(map[string]interface{})
	assert.Equal(t, "resolved", p["kind"])
	assert.Equal(t, "rebuilt", p["reason"])
	assert.Equal(t, "built in 9ms.", p["evidence"])
	assert.Equal(t, []interface{}{"fp1"}, p["fingerprints"])
}
