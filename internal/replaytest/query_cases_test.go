package replaytest

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/stretchr/testify/require"
)

// queryMatchCase is one row of testdata/query_match_cases.json, which the
// in-page worker's vitest test (internal/proxy/scripts/jstest/
// replay-worker-query.test.js) reads too: both matchers must agree on it.
type queryMatchCase struct {
	Name        string   `json:"name"`
	Version     int      `json:"version"`
	IgnoreQuery []string `json:"ignore_query"`
	Recorded    MatchKey `json:"recorded"`
	Live        string   `json:"live"`
	Match       bool     `json:"match"`
}

func loadQueryMatchCases(t *testing.T) []queryMatchCase {
	t.Helper()
	data, err := os.ReadFile("testdata/query_match_cases.json")
	require.NoError(t, err)
	var file struct {
		Cases []queryMatchCase `json:"cases"`
	}
	require.NoError(t, json.Unmarshal(data, &file))
	require.NotEmpty(t, file.Cases)
	return file.Cases
}

func TestReplayQueryMatchSharedCases(t *testing.T) {
	for _, c := range loadQueryMatchCases(t) {
		t.Run(c.Name, func(t *testing.T) {
			v := c.Version
			if v == 0 {
				v = ScenarioVersion
			}
			sc := &Scenario{Version: v, BaseURL: "http://127.0.0.1:8080", IgnoreQuery: c.IgnoreQuery,
				Recordings: []Recording{{Match: c.Recorded, Kind: KindData, Status: 200, BodyRef: "b", Hits: 1}},
				Blobs:      map[string]string{"b": "hit"}}
			_, err := newReplayServer(sc, "", nil).take(reqData, "GET", c.Live, "")
			if c.Match {
				require.NoError(t, err, "recorded %+v should answer %s", c.Recorded, c.Live)
			} else {
				require.Error(t, err, "recorded %+v should not answer %s", c.Recorded, c.Live)
			}
		})
	}
}
