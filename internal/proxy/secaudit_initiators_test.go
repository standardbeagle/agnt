package proxy

import (
	"strconv"
	"testing"
	"time"

	"github.com/standardbeagle/agnt/internal/secaudit"
	"github.com/stretchr/testify/require"
)

func initiatorFrame(data map[string]interface{}) *wsMessage {
	return &wsMessage{Type: "api_initiator", Data: data}
}

// Only a trusted page's report about its own same-origin call is kept.
func TestAPIInitiator_TrustedSameOriginOnly(t *testing.T) {
	ps := secProxyToBackend(t, pageBackend(t))
	trusted, _ := newGateConn(t, ps, true)
	visitor, _ := newGateConn(t, ps, false)
	good := func(url string) map[string]interface{} {
		return map[string]interface{}{"method": "post", "url": url, "control": "form#login button", "label": "Sign\nin", "call_site": "src/api.ts:12:3"}
	}

	dispatch(visitor, initiatorFrame(good("/api/visitor")))
	dispatch(trusted, initiatorFrame(good("/api/login")))
	withProbe := good("/api/audit")
	withProbe["probe"] = "nonce"
	dispatch(trusted, initiatorFrame(withProbe))
	for _, bad := range []string{"https://evil.example/api", "//evil.example/api", "api/rel", "/api/x\r\nSet-Cookie: a"} {
		dispatch(trusted, initiatorFrame(good(bad)))
	}
	badMethod := good("/api/m")
	badMethod["method"] = "TRACE"
	dispatch(trusted, initiatorFrame(badMethod))
	empty := map[string]interface{}{"method": "GET", "url": "/api/empty"}
	dispatch(trusted, initiatorFrame(empty))

	in, ok := ps.initiators.get("POST", "/api/login")
	require.True(t, ok, "a trusted report was dropped")
	require.Equal(t, secaudit.Initiator{Control: "form#login button", Label: "Sign in", CallSite: "src/api.ts:12:3"}, in, "control characters must be stripped")
	ps.initiators.mu.Lock()
	n := len(ps.initiators.m)
	ps.initiators.mu.Unlock()
	require.Equal(t, 1, n, "an untrusted, labelled, cross-origin, bad-method or empty report was kept")

	// A report with a query is keyed by its path; the query value is dropped.
	q := good("/api/search?q=secret-term")
	q["method"] = "GET"
	dispatch(trusted, initiatorFrame(q))
	_, keptQuery := ps.initiators.get("GET", "/api/search?q=secret-term")
	require.False(t, keptQuery, "a query value was kept in the store key")

	eps := ps.WithInitiators([]secaudit.Endpoint{{Method: "POST", Path: "/api/login"}, {Method: "GET", Path: "/api/login"}, {Method: "GET", Path: "/api/search?q=phone"}})
	require.NotNil(t, eps[2].Initiator, "an endpoint with a query did not find its path's initiator")
	require.NotNil(t, eps[0].Initiator)
	require.Equal(t, "src/api.ts:12:3", eps[0].Initiator.CallSite)
	require.Nil(t, eps[1].Initiator, "another method's initiator was attached")
}

func TestInitiatorStore_BoundedOldestEvicted(t *testing.T) {
	var st initiatorStore
	base := time.Unix(1_700_000_000, 0)
	for i := 0; i < maxInitiators+10; i++ {
		st.note("GET", "/p/"+strconv.Itoa(i), secaudit.Initiator{Control: "#c"}, base.Add(time.Duration(i)*time.Second))
	}
	require.Len(t, st.m, maxInitiators)
	_, oldest := st.get("GET", "/p/0")
	require.False(t, oldest, "the oldest entry was not evicted")
	_, newest := st.get("GET", "/p/"+strconv.Itoa(maxInitiators+9))
	require.True(t, newest)
	// Updating an existing key at the cap evicts nothing.
	st.note("GET", "/p/"+strconv.Itoa(maxInitiators+9), secaudit.Initiator{Control: "#d"}, base.Add(time.Hour))
	require.Len(t, st.m, maxInitiators)
}
