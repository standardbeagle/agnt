package replaytest

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A synthetic note editor's save (testdata/editorsave): its body carries the
// client's lastEditedAt and a client-generated clientId, new on every save.
func editorSave(t *testing.T) (*Scenario, *Recording) {
	t.Helper()
	data, err := os.ReadFile("testdata/editorsave/notes.json")
	require.NoError(t, err)
	sc, err := UnmarshalScenario(data)
	require.NoError(t, err)
	for i := range sc.Recordings {
		r := &sc.Recordings[i]
		if r.Match.Method == "POST" && r.Match.Path == "/api/notes/save" {
			require.Contains(t, r.RequestBody, `"lastEditedAt":"2026-12-10T14:17:37.284Z"`)
			return sc, r
		}
	}
	t.Fatal("the fixture has no editor save")
	return nil, nil
}

// rewrite changes top-level fields of a JSON body.
func rewrite(t *testing.T, body string, set map[string]any) string {
	t.Helper()
	var m map[string]any
	require.NoError(t, json.Unmarshal([]byte(body), &m))
	for k, v := range set {
		if v == nil {
			delete(m, k)
			continue
		}
		m[k] = v
	}
	out, err := json.Marshal(m)
	require.NoError(t, err)
	return string(out)
}

func TestReplayServer_EditorSaveMatchesWithANewClientTimestampAndID(t *testing.T) {
	sc, save := editorSave(t)
	live := rewrite(t, save.RequestBody, map[string]any{"lastEditedAt": "2026-12-11T09:02:11.007Z", "clientId": "0b1c2d3e-4f50-4617-8899-aabbccddeeff"})
	assert.True(t, requestBodyMatches(save, live, nil), "a new client timestamp matches")

	rs := newReplayServer(sc, "", nil)
	rec, err := rs.take(reqData, "POST", sc.BaseURL+"/api/notes/save", live)
	require.NoError(t, err, "the save replays")
	assert.Same(t, save, rec)

	// Everything else is still compared.
	assert.False(t, requestBodyMatches(save, rewrite(t, live, map[string]any{"content": "Other text."}), nil), "content is compared")
	assert.False(t, requestBodyMatches(save, rewrite(t, live, map[string]any{"version": 1}), nil), "version is compared")
	assert.False(t, requestBodyMatches(save, rewrite(t, live, map[string]any{"noteId": "note_9z8y7x"}), nil), "a server id is compared")
	assert.False(t, requestBodyMatches(save, rewrite(t, live, map[string]any{"clientId": "not-a-uuid"}), nil), "an id that is no UUID fails")
	assert.False(t, requestBodyMatches(save, rewrite(t, live, map[string]any{"lastEditedAt": nil}), nil), "the field must be there")
	assert.False(t, requestBodyMatches(save, rewrite(t, live, map[string]any{"lastEditedAt": "yesterday"}), nil), "a timestamp that is no timestamp fails")
}

func TestVolatileBodyValue(t *testing.T) {
	cases := []struct {
		key       string
		rec, live any
		want      bool
	}{
		{"lastEditedAt", "2026-12-10T14:17:37.284Z", "2026-12-11T01:00:00.000Z", true},
		{"anything", "2026-12-10T14:17:37+02:00", "2026-12-10T15:00:00Z", true},
		{"dueDate", "2026-12-10", "2026-12-11", false},           // a date a user typed
		{"start", "2026-12-10T14:17", "2026-12-10T15:17", false}, // datetime-local, no zone
		{"createdAt", 1796912248323.0, 1796999999999.0, true},    // epoch ms
		{"created_at", 1796912248.0, 1796999999.0, true},         // epoch s
		{"ts", "1796912248323", "1796912249000", true},           // epoch ms in a form field
		{"count", 1796912248323.0, 1796999999999.0, false},       // not a time-named field
		{"timeout", 30.0, 60.0, false},                           // time-named, not an epoch
		{"requestId", "8ebc7d26-39d3-4916-b09c-f75b37d0e0de", "0b1c2d3e-4f50-4617-8899-aabbccddeeff", true},
		{"title", "8ebc7d26-39d3-4916-b09c-f75b37d0e0de", "0b1c2d3e-4f50-4617-8899-aabbccddeeff", false}, // not id-named
		{"scenarioId", "cmxhn5oh7001xh9c7h5c2xz4b", "cmxhn5oh7001xh9c7h5c2xz4c", false},                  // a server id is compared
		{"id", "Rg3zugeqJF3rqeV6", "ujzOHVGKtQFatT12", true},                                             // AI SDK generateId, chat request id
		{"messageId", "V1StGXR8_Z5jdHi6B-myT", "Uakgb_J5m9g-0JDMbcJqLJ", true},                           // nanoid
		{"id", "Rg3zugeqJF3rqeV6", "conversation", false},                                                // a word is not a token
		{"title", "Rg3zugeqJF3rqeV6", "ujzOHVGKtQFatT12", false},                                         // not id-named
		{"orderId", "1234567890123", "1234567890124", false},                                             // a number is compared
		{"nonce", "a1", "b2", true},
		{"clientNonce", "x", "", false},
		{"lastEditedAt", "2026-12-10T14:17:37.284Z", nil, false},
	}
	for _, c := range cases {
		assert.Equal(t, c.want, volatileBodyValue(c.key, c.rec, c.live), "%s: %v vs %v", c.key, c.rec, c.live)
	}
}

func TestIgnoreBodyFields(t *testing.T) {
	rec := &Recording{RequestBody: `{"draft":{"title":"A","seed":42,"meta":{"tab":"x"}},"items":[{"pos":1},{"pos":2}],"seed":7}`}
	live := `{"draft":{"title":"A","seed":99,"meta":{"tab":"y"}},"items":[{"pos":5},{"pos":6}],"seed":8}`
	assert.False(t, requestBodyMatches(rec, live, nil))
	assert.False(t, requestBodyMatches(rec, live, []string{"seed"}), "draft.meta.tab and items still differ")
	assert.True(t, requestBodyMatches(rec, live, []string{"seed", "draft.meta.tab", "items.*.pos"}))
	assert.False(t, requestBodyMatches(rec, live, []string{"draft.seed", "draft.meta.tab", "items.*.pos"}), "a dot path matches only from the root: the top-level seed still differs")
	assert.False(t, requestBodyMatches(rec, `{"draft":{"title":"A","meta":{"tab":"y"}},"items":[{"pos":5},{"pos":6}],"seed":8}`, []string{"seed", "draft.meta.tab", "items.*.pos"}), "an ignored field must still be there")

	form := &Recording{RequestBody: "q=shoes&_ts=abc"}
	assert.False(t, requestBodyMatches(form, "q=shoes&_ts=def", nil))
	assert.True(t, requestBodyMatches(form, "q=shoes&_ts=def", []string{"_ts"}))
	assert.False(t, requestBodyMatches(form, "q=boots&_ts=def", []string{"_ts"}))
}

// Two saves that differ only in their timestamps: the queue order decides,
// as it always has.
func TestReplayServer_VolatileMatchKeepsRecordedOrder(t *testing.T) {
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://h", Blobs: map[string]string{"a": "first", "b": "second"}}
	for _, ref := range []string{"a", "b"} {
		sc.Recordings = append(sc.Recordings, Recording{Kind: KindData, Match: MatchKey{Method: "POST", Path: "/api/save"}, Status: 200, BodyRef: ref, Hits: 1,
			RequestBody: `{"text":"x","at":"2026-12-10T10:00:00.000Z"}`})
	}
	rs := newReplayServer(sc, "", nil)
	for _, want := range []string{"a", "b"} {
		rec, err := rs.take(reqData, "POST", "http://h/api/save", `{"text":"x","at":"2027-01-01T00:00:00.000Z"}`)
		require.NoError(t, err)
		assert.Equal(t, want, rec.BodyRef)
	}
	// Once both are used, the last keeps answering.
	rec, err := rs.take(reqData, "POST", "http://h/api/save", `{"text":"x","at":"2027-01-01T00:00:00.000Z"}`)
	require.NoError(t, err)
	assert.Equal(t, "b", rec.BodyRef)
}
