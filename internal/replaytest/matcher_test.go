package replaytest

import (
	"fmt"
	"testing"
)

func TestReplayInterleavedHits(t *testing.T) {
	m := MatchKey{Method: "POST", Path: "/poll", QueryKeys: []string{"job"}}
	sc := &Scenario{BaseURL: "http://app", Recordings: []Recording{
		{Match: m, Kind: KindDocument},
		{Match: m, RequestBody: "a"},
		{Match: m, Hits: 2}, // legacy wildcard shared by both requests
		{Match: m, RequestBody: "b"},
		{Match: m, RequestBody: "a"},
	}}
	sc.Recordings[4].Match.Query = map[string][]string{"job": {"1"}}
	rs := newReplayServer(sc, "", nil)
	for _, tc := range []struct {
		kind      requestKind
		job, body string
		want      int
	}{
		{reqData, "1", "b", 2}, {reqData, "1", "a", 1}, {reqData, "1", "a", 2},
		{reqData, "1", "a", 4}, {reqData, "1", "b", 3}, {reqData, "1", "b", 3},
		{reqData, "2", "a", 2}, {reqDocument, "1", "a", 0},
	} {
		if got, err := rs.take(tc.kind, "POST", sc.BaseURL+"/poll?job="+tc.job, tc.body); err != nil || got != &sc.Recordings[tc.want] {
			t.Fatalf("%+v: got %v, %v", tc, got, err)
		}
	}
}

// A dashboard polls four jobs on the same endpoint. Each poll returns new
// progress, so coalesceHits cannot fold the responses into one recording.
func BenchmarkReplayPolling(b *testing.B) {
	for _, n := range []int{8, 128, 512} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://app"}
			var urls []string
			for i := range n {
				raw := fmt.Sprintf("http://app/api/progress?job=%d", i%4)
				urls = append(urls, raw)
				sc.Recordings = append(sc.Recordings, Recording{
					Match:   MatchKey{Method: "GET", Path: "/api/progress", QueryKeys: []string{"job"}, Query: queryValuesOf(raw)},
					BodyRef: fmt.Sprint(i), Hits: 1,
				})
			}
			for b.Loop() {
				rs := newReplayServer(sc, "", nil)
				for i, raw := range urls {
					if got, err := rs.take(reqData, "GET", raw, ""); got != &sc.Recordings[i] || err != nil {
						b.Fatalf("poll %d: got %v, %v", i, got, err)
					}
				}
			}
		})
	}
}
