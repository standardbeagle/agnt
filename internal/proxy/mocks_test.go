package proxy

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeMocks struct{ served int }

func (f *fakeMocks) RewriteHTML(b []byte) []byte { return b }
func (f *fakeMocks) HeadJS() string              { return "" }
func (f *fakeMocks) PanelState() any             { return map[string]any{"active": true} }
func (f *fakeMocks) ServeWeb(w http.ResponseWriter, r *http.Request) {
	f.served++
	w.WriteHeader(http.StatusOK)
}
func (f *fakeMocks) Panel(string, map[string]any) (any, error) {
	f.served++
	return map[string]any{"calls": []any{}}, nil
}

// A visitor who could reach the mocks could mark an order paid.
func TestMocks_TrustedCallersOnly(t *testing.T) {
	ps := newGateProxy(t)
	f := &fakeMocks{}
	ps.SetMocks(f)
	serve := func(remote, host string) int {
		r := httptest.NewRequest(http.MethodPost, "http://"+host+mocksPrefix+"stripe/v1/payment_intents", nil)
		r.RemoteAddr = remote
		w := httptest.NewRecorder()
		ps.serveMocks(w, r)
		return w.Code
	}
	local := "127.0.0.1:50000"
	if u := ps.ListenerOrigin(); u != "" {
		r := httptest.NewRequest(http.MethodGet, u, nil)
		require.Equal(t, http.StatusOK, serve(local, r.Host), "premise: the local browser gets through")
		require.Equal(t, 1, f.served)
	}
	before := f.served
	assert.Equal(t, http.StatusForbidden, serve("203.0.113.9:4000", "demo.example.com"))
	assert.Equal(t, before, f.served, "a visitor reached the mocks")
}

func TestMocksRequest_UntrustedConnectionIsRefused(t *testing.T) {
	for _, trusted := range []bool{true, false} {
		ps := newGateProxy(t)
		f := &fakeMocks{}
		ps.SetMocks(f)
		c, stub := newGateConn(t, ps, trusted)
		dispatch(c, &wsMessage{Type: "mocks_request", Data: map[string]interface{}{"request_id": "r1", "action": "list"}})
		var reply map[string]interface{}
		require.Eventually(t, func() bool {
			for _, fr := range stub.frames(t) {
				if fr["type"] == "mocks_response" {
					reply = fr
				}
			}
			return reply != nil
		}, 3*time.Second, 5*time.Millisecond)
		if trusted {
			assert.Contains(t, reply, "result")
			assert.Equal(t, 1, f.served)
		} else {
			assert.Contains(t, reply["error"], "requires a local")
			assert.Zero(t, f.served)
		}
	}
}

func TestChaosMaxHitsAndLostResponse(t *testing.T) {
	hits := 0
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits++ }))
	defer up.Close()
	e := NewChaosEngine(nil)
	defer e.Stop()
	require.NoError(t, e.SetConfig(&ChaosConfig{Enabled: true, Rules: []*ChaosRule{{ID: "x", Type: ChaosLostResponse, Enabled: true, MaxHits: 2}}}))
	c := &http.Client{Transport: NewChaosTransport(http.DefaultTransport, e)}
	var failed []bool
	for range 4 {
		resp, err := c.Get(up.URL)
		if err == nil {
			resp.Body.Close()
		}
		failed = append(failed, err != nil)
	}
	assert.Equal(t, []bool{true, true, false, false}, failed, "two answers are lost, then the rule is spent")
	assert.Equal(t, 4, hits, "the server handled every request")
}

// A lost answer cannot also arrive late: lost_response wins over out_of_order,
// and a streaming answer is cut rather than read to its end.
func TestChaosLostResponseBeatsReorderAndCutsAStream(t *testing.T) {
	t.Parallel()
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		if r.URL.Path == "/stream" {
			<-r.Context().Done() // an SSE stream that never ends
		}
	}))
	defer up.Close()
	e := NewChaosEngine(nil)
	defer e.Stop()
	require.NoError(t, e.SetConfig(&ChaosConfig{Enabled: true, Rules: []*ChaosRule{
		{ID: "late", Type: ChaosOutOfOrder, Enabled: true, ReorderMinRequests: 5, ReorderMaxWaitMs: 5000},
		{ID: "lost", Type: ChaosLostResponse, Enabled: true},
	}}))
	c := &http.Client{Transport: NewChaosTransport(http.DefaultTransport, e)}
	began := time.Now()
	_, err := c.Get(up.URL)
	require.ErrorIs(t, err, ErrChaosLostResponse)
	assert.Less(t, time.Since(began), 4*time.Second, "the request waited in the reorder queue")
	began = time.Now()
	_, err = c.Get(up.URL + "/stream")
	require.ErrorIs(t, err, ErrChaosLostResponse)
	assert.Less(t, time.Since(began), lostResponseDrainTime+3*time.Second, "a lost stream was read to its end")
}
