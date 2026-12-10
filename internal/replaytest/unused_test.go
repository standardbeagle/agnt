package replaytest

import (
	"context"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A run that served the login page and its post but never loaded the
// settings page lists what it left, and says a page went unloaded.
func TestReplayServerListsUnusedRecordings(t *testing.T) {
	doc := func(method, path string, q map[string][]string) Recording {
		return Recording{Match: MatchKey{Method: method, Path: path, Query: q}, Kind: KindDocument, BodyRef: "b", Hits: 1}
	}
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://h", Blobs: map[string]string{"b": "<html>"},
		Recordings: []Recording{
			doc("GET", "/wp-login.php", nil),
			doc("POST", "/wp-login.php", nil),
			doc("GET", "/wp-admin/admin.php", map[string][]string{"page": {"demo-settings"}}),
			ajaxRec("load_b", "b"),
		}}
	sc.Recordings[2].Match.QueryKeys = []string{"page"}
	rs := newReplayServer(sc, "", nil)
	_, err := rs.take(reqDocument, "GET", "http://h/wp-login.php", "")
	require.NoError(t, err)
	_, err = rs.take(reqDocument, "POST", "http://h/wp-login.php", "")
	require.NoError(t, err)
	// A recording asked for more often than recorded is still used once.
	_, err = rs.take(reqDocument, "GET", "http://h/wp-login.php", "")
	require.NoError(t, err)

	unused := rs.Unused()
	assert.Equal(t, []string{
		"document GET /wp-admin/admin.php ?page (page=demo-settings)",
		"data GET /wp-admin/admin-ajax.php ?_ajax_nonce,action (action=load_b)",
	}, unused)
	note := unusedNote(unused, len(sc.Recordings))
	assert.Contains(t, note, "2 of 4 recording(s) were never requested")
	assert.Contains(t, note, "never loaded 1 recorded document(s)")
	assert.Contains(t, note, "fail_on_unused")
	assert.Empty(t, unusedNote(nil, 4))
}

func TestCommonUnused(t *testing.T) {
	assert.Equal(t, []string{"b", "c"}, commonUnused([][]string{{"a", "b", "c"}, {"c", "b"}, {"b", "c", "d"}}))
	assert.Nil(t, commonUnused(nil))
	assert.Empty(t, commonUnused([][]string{{"a"}, {}}))
}

type unusedLane struct{ unused []string }

func (u unusedLane) RunSeed(_ context.Context, sc *Scenario, _ string) (*Report, error) {
	rep := NewReport(sc.Name)
	rep.AddSeedResult("x", true, nil)
	rep.Seeds[0].DurationMs = 100
	rep.Seeds[0].Unused = u.unused
	return rep, nil
}

// compare reports what no replay run served; the live lane serves nothing
// and is not counted.
func TestCompareReportsUnusedRecordings(t *testing.T) {
	sc := &Scenario{Name: "u"}
	c, err := Compare(context.Background(), sc, 3, unusedLane{}, unusedLane{unused: []string{"document GET /settings"}}, nil)
	require.NoError(t, err)
	assert.Equal(t, []string{"document GET /settings"}, c.UnusedRecordings)
	for _, r := range c.Runs {
		if r.Lane == "replay" {
			assert.Equal(t, []string{"document GET /settings"}, r.Unused)
		}
	}
	c, err = Compare(context.Background(), sc, 3, unusedLane{}, unusedLane{}, nil)
	require.NoError(t, err)
	assert.Empty(t, c.UnusedRecordings)
	assert.False(t, strings.Contains(strings.Join(c.Runs[0].Notes, ""), "never requested"))
}
