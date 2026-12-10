package replaytest

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A tiny synthetic GraphQL app: one /graphql endpoint, two operations.
const (
	gqlListWidgets = `{"query":"query ListWidgets($color: String, $limit: Int) { widgets(color: $color, limit: $limit) { id name } }","variables":{"color":"blue","limit":10}}`
	gqlListRed     = `{"query":"query ListWidgets($color: String, $limit: Int) { widgets(color: $color, limit: $limit) { id name } }","variables":{"color":"red","limit":10}}`
	gqlWidgetCount = `{"operationName":"WidgetCount","query":"query WidgetCount { widgetCount }"}`
	gqlAnonymous   = `{"query":"# a comment\nquery ($id: ID!) {\n  w: widget(id: $id) { name }\n}","variables":{"id":"w1"}}`
	gqlMutation    = `{"query":"mutation { addWidget(name: \"gear\") { id } }"}`
)

func TestGraphQLOperation(t *testing.T) {
	for body, want := range map[string]string{
		gqlListWidgets:                   "ListWidgets",
		gqlWidgetCount:                   "WidgetCount",
		gqlAnonymous:                     "query{widget}",
		gqlMutation:                      "mutation{addWidget}",
		`{"query":"{ widgets { id } }"}`: "query{widgets}",
	} {
		got, ok := GraphQLOperation(body)
		assert.True(t, ok, body)
		assert.Equal(t, want, got, body)
	}
	for _, body := range []string{"", `{"name":"gear"}`, `[1]`, "a=b", `{"query":3}`} {
		_, ok := GraphQLOperation(body)
		assert.False(t, ok, body)
	}
}

func gqlRecording(body string) Recording {
	return Recording{Match: MatchKey{Method: "POST", Path: "/graphql"}, Kind: KindData, RequestBody: body, RequestBodySig: bodySig(body), Status: 200, BodyRef: "b", Hits: 1}
}

func TestMissNamesGraphQLOperationAndVariableDiff(t *testing.T) {
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://h", Blobs: map[string]string{"b": "{}"},
		Recordings: []Recording{gqlRecording(gqlListWidgets), gqlRecording(gqlWidgetCount)}}
	rs := newReplayServer(sc, "", nil)

	_, err := rs.take(reqData, "POST", "http://h/graphql", gqlListRed)
	require.Error(t, err)
	msg := err.Error()
	assert.Contains(t, msg, "POST /graphql (GraphQL ListWidgets)")
	assert.Contains(t, msg, "closest is POST /graphql op=ListWidgets #")
	assert.Contains(t, msg, "variables.color (value differs)")
	assert.NotContains(t, msg, "limit", "fields that match are not listed")
	assert.NotContains(t, msg, "red", "values are never shown")
	assert.NotContains(t, msg, "blue", "values are never shown")

	_, err = rs.take(reqData, "POST", "http://h/graphql", `{"query":"query Other { x }","variables":{"secret":"s3cr3t"}}`)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "no Other operation on this endpoint; it has ListWidgets, WidgetCount")
	assert.NotContains(t, err.Error(), "s3cr3t")
}

func TestMissListsTopDifferingJSONFields(t *testing.T) {
	rec := Recording{Match: MatchKey{Method: "POST", Path: "/api/widgets"}, Kind: KindData, Status: 200, BodyRef: "b", Hits: 1,
		RequestBody: `{"name":"gear","size":3,"tags":["a"],"meta":{"color":"blue"}}`}
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://h", Blobs: map[string]string{"b": "{}"}, Recordings: []Recording{rec}}
	rs := newReplayServer(sc, "", nil)
	_, err := rs.take(reqData, "POST", "http://h/api/widgets", `{"name":"cog","size":"3","tags":["a","b"],"meta":{},"extra":true}`)
	require.Error(t, err)
	msg := err.Error()
	for _, want := range []string{
		"name (value differs)",
		"size (a number in the recording, a string in the request)",
		"tags (1 items recorded, 2 in the request)",
		"meta.color (only in the recording)",
		"extra (only in the request)",
	} {
		assert.Contains(t, msg, want)
	}
	assert.NotContains(t, msg, "cog")
	assert.NotContains(t, msg, "gear")
}

// Recordings answer in order, each for its recorded hits, then the last
// keeps answering: a page that asks once more than it did while recording
// gets the latest answer, not a miss.
func TestReplayHitsInOrderThenLastRepeats(t *testing.T) {
	first := Recording{Match: MatchKey{Method: "GET", Path: "/api/widgets"}, Kind: KindData, Status: 200, BodyRef: "b1", Hits: 2}
	second := Recording{Match: MatchKey{Method: "GET", Path: "/api/widgets"}, Kind: KindData, Status: 201, BodyRef: "b2", Hits: 1}
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://h", Blobs: map[string]string{"b1": "[]", "b2": "[1]"}, Recordings: []Recording{first, second}}
	rs := newReplayServer(sc, "", nil)
	var got []int
	for i := 0; i < 5; i++ {
		rec, err := rs.take(reqData, "GET", "http://h/api/widgets", "")
		require.NoError(t, err)
		got = append(got, rec.Status)
	}
	assert.Equal(t, []int{200, 200, 201, 201, 201}, got)
}

func TestShowLabelsGraphQLAndEditAddressesThem(t *testing.T) {
	sc := &Scenario{Name: "widgets", Version: ScenarioVersion, BaseURL: "http://h",
		Steps:      []Step{{Kind: StepNavigate, Selector: "/"}},
		Blobs:      map[string]string{"b": `{"data":{"widgets":[]}}`},
		Recordings: []Recording{gqlRecording(gqlListWidgets), gqlRecording(gqlWidgetCount), gqlRecording(gqlListRed)}}
	keys := RecordingKeys(sc)
	require.Len(t, keys, 3)
	assert.True(t, strings.HasPrefix(keys[0], "POST /graphql op=ListWidgets #"), keys[0])
	assert.True(t, strings.HasPrefix(keys[1], "POST /graphql op=WidgetCount #"), keys[1])

	// By the listed key, by the key before labels, and by operation with an
	// occurrence among that operation's recordings.
	i, err := findRecording(sc, keys[1], 0)
	require.NoError(t, err)
	assert.Equal(t, 1, i)
	i, err = findRecording(sc, recKey(sc.Recordings[1]), 0)
	require.NoError(t, err)
	assert.Equal(t, 1, i)
	_, err = findRecording(sc, "POST /graphql op=ListWidgets", 0)
	assert.ErrorContains(t, err, "2 recordings have key")
	i, err = findRecording(sc, "POST /graphql op=ListWidgets", 2)
	require.NoError(t, err)
	assert.Equal(t, 2, i)
}

// A form post that matches no recording names the form fields that differ,
// never their values; a redacted field matches any value.
func TestMissListsDifferingFormFields(t *testing.T) {
	rec := Recording{Match: MatchKey{Method: "POST", Path: "/settings"}, Kind: KindDocument, Status: 302, BodyRef: "b", Hits: 1,
		RequestBody: "title=Gearbox&mode=fast&tag=a&_token=%5Bredacted%3Afield%5D&gone=1", RequestContentType: "application/x-www-form-urlencoded"}
	sc := &Scenario{Version: ScenarioVersion, BaseURL: "http://h", Blobs: map[string]string{"b": ""}, Recordings: []Recording{rec}}
	rs := newReplayServer(sc, "", nil)
	_, err := rs.take(reqDocument, "POST", "http://h/settings", "title=Cogwheel&mode=fast&tag=a&tag=b&_token=xyz12345&extra=on")
	require.Error(t, err)
	msg := err.Error()
	for _, want := range []string{
		"title (value differs)",
		"tag (1 values recorded, 2 in the request)",
		"gone (only in the recording)",
		"extra (only in the request)",
	} {
		assert.Contains(t, msg, want)
	}
	for _, leak := range []string{"Gearbox", "Cogwheel", "xyz12345", "mode", "_token"} {
		assert.NotContains(t, msg, leak)
	}
}
