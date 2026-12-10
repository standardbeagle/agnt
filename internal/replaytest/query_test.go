package replaytest

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

func ajaxRec(action, body string) Recording {
	return Recording{
		Match: MatchKey{Method: "GET", Path: "/wp-admin/admin-ajax.php", QueryKeys: []string{"action", "_ajax_nonce"},
			Query: map[string][]string{"action": {action}, "_ajax_nonce": {"0f3a9c2b1d"}}},
		Kind: KindData, Status: 200, BodyRef: "blob:" + action, Hits: 1,
	}
}

// One endpoint, two operations in the query: each request gets its own
// recording, in whatever order the page asks.
func TestReplayMatchesQueryValues(t *testing.T) {
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://127.0.0.1:8080",
		Recordings: []Recording{ajaxRec("load_a", "a"), ajaxRec("load_b", "b")},
		Blobs:      map[string]string{"blob:load_a": `{"a":1}`, "blob:load_b": `{"b":1}`}}
	rs := newReplayServer(sc, "", nil)
	// b first: on the query keys alone it would take a's recording.
	rec, err := rs.take(reqData, "GET", "http://127.0.0.1:8080/wp-admin/admin-ajax.php?action=load_b&_ajax_nonce=77aa11bb22&_=1765400000000", "")
	require.NoError(t, err)
	assert.Equal(t, "blob:load_b", rec.BodyRef)
	rec, err = rs.take(reqData, "GET", "http://127.0.0.1:8080/wp-admin/admin-ajax.php?_ajax_nonce=x&action=load_a", "")
	require.NoError(t, err)
	assert.Equal(t, "blob:load_a", rec.BodyRef)

	// Another action is a miss that names the parameter, not its value.
	_, err = rs.take(reqData, "GET", "http://127.0.0.1:8080/wp-admin/admin-ajax.php?action=delete_all&_ajax_nonce=x", "")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "differs in action")
	assert.NotContains(t, err.Error(), "delete_all")
}

func TestReplayQueryVolatileAndIgnoredKeys(t *testing.T) {
	rec := Recording{Match: MatchKey{Method: "GET", Path: "/api/list",
		QueryKeys: []string{"page", "ver", "requestId", "ts", "sort"},
		Query: map[string][]string{"page": {"2"}, "ver": {"6.4"}, "requestId": {"3f1e2d4c-5b6a-4789-8abc-def012345678"},
			"ts": {"1765400000"}, "sort": {"asc"}}}}
	actual := queryValuesOf("/api/list?page=2&ver=6.5&requestId=9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d&ts=1765400999&sort=asc")
	assert.Empty(t, queryDiff(&rec, actual, nil))
	actual["sort"] = []string{"desc"}
	assert.Equal(t, []string{"sort"}, queryDiff(&rec, actual, nil))
	assert.Empty(t, queryDiff(&rec, actual, []string{"sort"}), "ignore_query")
	actual["page"] = []string{"3"}
	assert.Equal(t, []string{"page"}, queryDiff(&rec, actual, []string{"sort"}))
}

// A scenario saved before query values were kept matches on keys alone.
func TestReplayLegacyRecordingMatchesOnKeys(t *testing.T) {
	legacy := ajaxRec("load_a", "a")
	legacy.Match.Query = nil
	sc := &Scenario{Version: 2, BaseURL: "http://h", Recordings: []Recording{legacy}, Blobs: map[string]string{"blob:load_a": "{}"}}
	_, err := newReplayServer(sc, "", nil).take(reqData, "GET", "http://h/wp-admin/admin-ajax.php?action=anything&_ajax_nonce=x", "")
	assert.NoError(t, err)
}

// The recorder keeps the values (not "_"), and two calls that differ only in
// a value are two recordings even with the same answer.
func TestRecorderKeepsQueryValues(t *testing.T) {
	mk := func(u string) proxy.LogEntry {
		return proxy.LogEntry{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method: "GET", URL: u, StatusCode: 200, ResponseBody: `{"ok":true}`,
			ResponseHeaders: map[string]string{"Content-Type": "application/json"},
		}}
	}
	sc := AssembleScenario("q", "http://h", []proxy.LogEntry{
		mk("/wp-admin/admin-ajax.php?action=load_a&_=1"), mk("/wp-admin/admin-ajax.php?action=load_b&_=2"),
	})
	require.Len(t, sc.Recordings, 2)
	assert.Equal(t, map[string][]string{"action": {"load_a"}}, sc.Recordings[0].Match.Query)
	assert.Equal(t, map[string][]string{"action": {"load_b"}}, sc.Recordings[1].Match.Query)
}

// Redaction rewrites secret query values, and the placeholder matches any.
func TestRedactQueryValues(t *testing.T) {
	rec := ajaxRec("load_a", "a")
	rec.Match.Query["access_token"] = []string{"s3cr3t-value-123"}
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://h", Recordings: []Recording{rec}, Blobs: map[string]string{"blob:load_a": "{}"}}
	Redact(sc, RedactRules{})
	q := sc.Recordings[0].Match.Query
	assert.Equal(t, []string{redactedQuery}, q["access_token"])
	assert.Equal(t, []string{redactedField}, q["_ajax_nonce"])
	assert.Equal(t, []string{"load_a"}, q["action"])
	assert.Empty(t, queryDiff(&sc.Recordings[0], queryValuesOf("/x?action=load_a&_ajax_nonce=other&access_token=other"), nil))
}

func TestEditSetIgnoreQuery(t *testing.T) {
	sc := &Scenario{Name: "e", Version: ScenarioVersion, BaseURL: "http://h", Steps: []Step{{Kind: StepNavigate, Selector: "/", DOMSkeleton: []string{"H1 - x"}}}}
	out, notes, err := ApplyEdits(sc, []EditOp{{Op: EditSetIgnoreQuery, Fields: []string{"sort", " page "}}})
	require.NoError(t, err)
	assert.Equal(t, []string{"sort", "page"}, out.IgnoreQuery)
	assert.Equal(t, []string{"ignore_query: sort, page"}, notes)
	assert.NotEmpty(t, out.Steps[0].DOMSkeleton, "matching edits keep baselines")
	_, _, err = ApplyEdits(sc, []EditOp{{Op: EditSetIgnoreQuery, Fields: []string{"a=b"}}})
	assert.Error(t, err)
}
