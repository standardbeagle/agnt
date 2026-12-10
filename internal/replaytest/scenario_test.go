package replaytest

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestScenarioRoundTrip(t *testing.T) {
	s := &Scenario{
		Name:    "demo",
		Version: 1,
		BaseURL: "http://localhost:3000",
		Steps: []Step{{
			Index: 0, Kind: StepNavigate, Selector: "a",
			DOMSignature: "blake3:abc",
			Assertions:   []Assertion{{Selector: "h1", Type: AssertText, Expect: "Today"}},
		}},
		Recordings: []Recording{{
			Match:  MatchKey{Method: "GET", Path: "/api/items", QueryKeys: []string{"date"}},
			Status: 200, Headers: map[string]string{"content-type": "application/json"},
			BodyRef: "blob:0", Hits: 3,
		}},
		Blobs: map[string]string{"blob:0": `{"ok":true}`},
	}
	data, err := s.MarshalJSON()
	require.NoError(t, err)
	got, err := UnmarshalScenario(data)
	require.NoError(t, err)
	assert.Equal(t, s.Name, got.Name)
	assert.Equal(t, s.Steps[0].Assertions[0].Expect, got.Steps[0].Assertions[0].Expect)
	assert.Equal(t, 3, got.Recordings[0].Hits)
	assert.Equal(t, `{"ok":true}`, got.Blobs["blob:0"])
	assert.Equal(t, []string{"date"}, got.Recordings[0].Match.QueryKeys)
}

func TestTemplatePath(t *testing.T) {
	cases := []struct{ in, want string }{
		{"/api/items/42", "/api/items/:id"},
		{"/api/items/42/notes/7", "/api/items/:id/notes/:id"},
		{"/api/users/abc123def456ghi", "/api/users/:id"},
		{"/api/items", "/api/items"},
		{"/api/v2/items", "/api/v2/items"},
		// Plain words stay literal, however long (the version-1 rule made
		// this /api/:id, so every list endpoint collided).
		{"/api/conversations", "/api/conversations"},
		{"/api/notifications/unread-messages", "/api/notifications/unread-messages"},
		{"/oauth2/callback", "/oauth2/callback"},
		// Generated ids: UUID, cuid, Mongo ObjectId, ULID, hex.
		{"/api/c/277e1ee5-ba47-40cd-af22-166ed7c4cb2f", "/api/c/:id"},
		{"/api/worlds/cmxhexhxv001toth0dwgijga1", "/api/worlds/:id"},
		{"/api/o/64b7f0c2e1a9d3f4b5c6d7e8", "/api/o/:id"},
		{"/api/u/01HZX3K5Q8M9N2P4R6T8V0W2YA", "/api/u/:id"},
		{"/blob/ae83e9ce8654e49d", "/blob/:id"},
	}
	for _, c := range cases {
		assert.Equal(t, c.want, TemplatePath(c.in), "input %q", c.in)
	}
}

// TestTemplatePathFor_LegacyScenarioKeepsItsRule: a scenario saved at version
// 1 stored /api/conversations as /api/:id. Replay must keep templating
// requests with that rule, so the saved key still matches and nothing in the
// file is re-templated.
func TestTemplatePathFor_LegacyScenarioKeepsItsRule(t *testing.T) {
	assert.Equal(t, "/api/:id", TemplatePathFor("/api/conversations", 1))
	assert.Equal(t, "/api/:id", TemplatePathFor("/api/conversations", 0))
	assert.Equal(t, "/api/conversations", TemplatePathFor("/api/conversations", 2))

	legacy := Recording{Match: MatchKey{Method: "GET", Path: "/api/:id"}}
	assert.Equal(t, "GET /api/:id", recKeyFor(legacy, 1))
	data := []byte(`{"name":"old","version":1,"recordings":[{"match":{"method":"GET","path":"/api/:id"},"status":200,"body_ref":"blob:0","hits":1}],"blobs":{"blob:0":"{}"}}`)
	sc, err := UnmarshalScenario(data)
	require.NoError(t, err)
	assert.Equal(t, 1, sc.Version)
	assert.Equal(t, "/api/:id", sc.Recordings[0].Match.Path, "loading never re-templates saved data")
}

func TestAssembleScenario_WritesCurrentVersion(t *testing.T) {
	sc := AssembleScenario("v", "http://x", nil)
	assert.Equal(t, ScenarioVersion, sc.Version)
}
