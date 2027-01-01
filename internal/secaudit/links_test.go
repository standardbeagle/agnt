package secaudit

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/testutil/bubble"
)

func TestSourceRefs(t *testing.T) {
	out := []ServerOutput{
		{Line: "TypeError: Cannot read properties of undefined (reading 'id')"},
		{Line: "    at handler (/srv/app/routes/items.js:42:17)"},
		{Line: "    at Layer.handle (/srv/app/node_modules/express/lib/router/layer.js:95:5)"},
		{Line: "    at handler (/srv/app/routes/items.js:42:17)"}, // repeated frame
		{Line: `  File "/srv/api/views.py", line 88, in search`},
		{Line: `  File "/usr/lib/python3/site-packages/django/core/handlers.py", line 1, in x`},
		{Line: "goroutine 7 [running]: main.items(...) /home/me/api/items.go:31 +0x1d"},
		{Line: "\t/usr/local/go/src/net/http/server.go:2136 +0x29"},
		{Line: "at com.acme.Items.find(Items.java:57)"},
	}
	require.Equal(t, []string{"/srv/app/routes/items.js:42", "/srv/api/views.py:88", "/home/me/api/items.go:31", "Items.java:57"}, sourceRefs(out))

	var many []ServerOutput
	for i := 0; i < 9; i++ {
		many = append(many, ServerOutput{Line: "at f (/a/f" + itoa(i) + ".ts:1:1)"})
	}
	require.Len(t, sourceRefs(many), maxSourceRefs, "source refs are not capped")
	require.Empty(t, sourceRefs([]ServerOutput{{Line: "Error: connection refused"}}))
}

// A finding about an endpoint the page reported an initiator for names the
// control and call site; a not-tested row and an unrelated endpoint do not.
func TestLinkInitiators(t *testing.T) {
	in := &Initiator{Control: "form#search button[type=submit]", Label: "Search", CallSite: "src/api.ts:12:3"}
	eps := []Endpoint{{Method: "GET", Path: "/api/search?q=phone", Initiator: in}, {Method: "GET", Path: "/api/other"}}
	fs := []Finding{
		{Check: "sql-injection", Side: "api", Status: StatusFound, Method: "GET", Where: "/api/search"},
		{Check: "cors", Side: "api", Status: StatusNotTested, Method: "GET", Where: "/api/search"},
		{Check: "cors", Side: "api", Status: StatusFound, Method: "GET", Where: "/api/other"},
	}
	linkInitiators(fs, eps)
	require.Equal(t, "form#search button[type=submit] (Search)", fs[0].Control)
	require.Equal(t, "src/api.ts:12:3", fs[0].CallSite)
	require.Empty(t, fs[1].Control, "a not-tested row was linked")
	require.Empty(t, fs[2].Control, "a finding was linked to another endpoint's control")
}

// End to end: Run carries an endpoint's initiator onto its findings, even
// when a duplicate of the endpoint without one came first.
func TestRun_LinksFindingsToTheirControl(t *testing.T) {
	bubble.Test(t, func(t *testing.T) {
		var hits, unl atomic.Int32
		srv := bubble.Serve(t, mutationApp(false, &hits, &unl))
		t.Cleanup(srv.Close)
		in := &Initiator{Control: "#find", CallSite: "src/find.ts:9"}
		eps := []Endpoint{{Method: "GET", Path: "/api/find?q=a"}, {Method: "GET", Path: "/api/find?q=a", Initiator: in}}
		rep := Run(context.Background(), loopbackTarget(t, srv), eps, Config{})
		linked := 0
		for _, f := range rep.Findings {
			if f.Where == "/api/find" && f.Status == StatusFound {
				require.Equal(t, "#find", f.Control)
				require.Equal(t, "src/find.ts:9", f.CallSite)
				linked++
			}
		}
		require.NotZero(t, linked, "no finding on /api/find to link (the fixture reflects q unescaped)")
	})
}

// The status report derives each finding's source from its server output.
func TestLedger_FindingSourceFromServerOutput(t *testing.T) {
	key := "links-" + t.Name()
	_, stop := startTracked(t, key, "/proj/links", &APIReport{Findings: []Finding{{Check: "verbose-errors", Where: "/api/items", Method: "GET", Status: StatusFound}}})
	AttachServerOutput(key, "GET /api/items?x=1", "output", "    at list (/srv/app/items.js:7:3)", time.Now())
	stop()
	require.Equal(t, []string{"/srv/app/items.js:7"}, RunStatusOf(key).Report.Findings[0].Source)
}
