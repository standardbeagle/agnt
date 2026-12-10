package replaytest

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func editFixture() *Scenario {
	return &Scenario{
		Name: "shop", Version: 1, BaseURL: "http://app.test",
		Steps: []Step{
			{Index: 0, Kind: StepNavigate, Selector: "/cart", DOMSignature: "sig0", DOMSkeleton: []string{"L main"}},
			{Index: 1, Kind: StepInput, Selector: "#coupon", Value: "SAVE10", DOMSignature: "sig1"},
			{Index: 2, Kind: StepClick, Selector: "#pay"},
		},
		Recordings: []Recording{
			{Match: MatchKey{Method: "GET", Path: "/api/cart"}, Status: 200, BodyRef: "blob:0", Hits: 1},
			{Match: MatchKey{Method: "GET", Path: "/api/user"}, Status: 200, BodyRef: "blob:1", Hits: 1},
			{Match: MatchKey{Method: "GET", Path: "/api/user"}, Status: 200, BodyRef: "blob:1", Hits: 1},
		},
		Blobs: map[string]string{
			"blob:0": `{"items":[{"sku":"a","price":3},{"sku":"b","price":5}],"total":8}`,
			"blob:1": `{"name":"alice","plan":"free"}`,
		},
	}
}

func TestApplyEditsOperations(t *testing.T) {
	orig := editFixture()
	origJSON, _ := orig.MarshalJSON()
	couponStep := 1
	coupon := "EXPIRED"
	out, notes, err := ApplyEdits(orig, []EditOp{
		{Op: EditSet, Recording: "GET /api/cart", Path: "items.*.price", Value: 0},
		{Op: EditRepeat, Recording: "GET /api/cart", Path: "items", Count: 5},
		{Op: EditRemove, Recording: "GET /api/cart", Path: "total"},
		{Op: EditSet, Recording: "GET /api/user", Occurrence: 2, Path: "plan", Value: "pro"},
		{Op: EditSetStatus, Recording: "GET /api/user", Occurrence: 1, Value: 503},
		{Op: EditSetStep, Step: &couponStep, Input: &coupon},
	})
	require.NoError(t, err)
	require.Len(t, notes, 6)

	cart := out.Blobs[out.Recordings[0].BodyRef]
	assert.Equal(t, `{"items":[{"sku":"a","price":0},{"sku":"b","price":0},{"sku":"a","price":0},{"sku":"b","price":0},{"sku":"a","price":0}]}`, cart, "key order kept")
	// The two /api/user recordings shared a body; editing one split it.
	assert.NotEqual(t, out.Recordings[1].BodyRef, out.Recordings[2].BodyRef)
	assert.Equal(t, `{"name":"alice","plan":"free"}`, out.Blobs[out.Recordings[1].BodyRef])
	assert.Equal(t, `{"name":"alice","plan":"pro"}`, out.Blobs[out.Recordings[2].BodyRef])
	assert.Equal(t, 503, out.Recordings[1].Status)
	assert.Equal(t, "EXPIRED", out.Steps[1].Value)
	for _, st := range out.Steps {
		assert.Empty(t, st.DOMSignature, "edited data renders differently; baselines are recaptured")
		assert.Empty(t, st.DOMSkeleton, "edited data renders differently; baselines are recaptured")
	}

	after, _ := orig.MarshalJSON()
	assert.Equal(t, string(origJSON), string(after), "ApplyEdits never modifies its input")
}

func TestApplyEditsDropAndWholeBody(t *testing.T) {
	out, _, err := ApplyEdits(editFixture(), []EditOp{
		{Op: EditDropRecording, Recording: "GET /api/cart"},
		{Op: EditSet, Recording: "GET /api/user", Occurrence: 1, Value: map[string]any{"error": "down"}},
	})
	require.NoError(t, err)
	require.Len(t, out.Recordings, 2)
	assert.Equal(t, `{"error":"down"}`, out.Blobs[out.Recordings[0].BodyRef])
	_, kept := out.Blobs["blob:0"]
	assert.False(t, kept, "the dropped recording's body is collected")
}

// TestApplyEditsRefusesInvalid: every refusal names the operation, and
// nothing partial comes back.
func TestApplyEditsRefusesInvalid(t *testing.T) {
	bad := -1
	empty := ""
	val := "x"
	for name, ops := range map[string][]EditOp{
		"no ops":           nil,
		"unknown op":       {{Op: "rename", Recording: "GET /api/cart"}},
		"unknown key":      {{Op: EditSet, Recording: "GET /api/nope", Path: "a", Value: 1}},
		"ambiguous key":    {{Op: EditSet, Recording: "GET /api/user", Path: "plan", Value: 1}},
		"bad occurrence":   {{Op: EditSet, Recording: "GET /api/user", Occurrence: 3, Path: "plan", Value: 1}},
		"missing path":     {{Op: EditSet, Recording: "GET /api/cart", Path: "nope.deeper", Value: 1}},
		"index range":      {{Op: EditSet, Recording: "GET /api/cart", Path: "items.9.price", Value: 1}},
		"set no value":     {{Op: EditSet, Recording: "GET /api/cart", Path: "total"}},
		"bad status":       {{Op: EditSetStatus, Recording: "GET /api/cart", Value: 99}},
		"repeat non-array": {{Op: EditRepeat, Recording: "GET /api/cart", Path: "total", Count: 3}},
		"repeat too many":  {{Op: EditRepeat, Recording: "GET /api/cart", Path: "items", Count: MaxRepeat + 1}},
		"step range":       {{Op: EditSetStep, Step: &bad, Selector: &val}},
		"empty selector":   {{Op: EditSetStep, Step: new(int), Selector: &empty}},
		"input on click":   {{Op: EditSetStep, Step: func() *int { i := 2; return &i }(), Input: &val}},
		"later op fails":   {{Op: EditSetStatus, Recording: "GET /api/cart", Value: 500}, {Op: EditDropRecording, Recording: "GET /gone"}},
	} {
		out, _, err := ApplyEdits(editFixture(), ops)
		assert.Error(t, err, name)
		assert.Nil(t, out, name)
	}
}

func TestValidateScenarioCatchesBrokenFiles(t *testing.T) {
	for name, mutate := range map[string]func(*Scenario){
		"no steps":     func(s *Scenario) { s.Steps = nil },
		"bad kind":     func(s *Scenario) { s.Steps[1].Kind = "hover" },
		"no selector":  func(s *Scenario) { s.Steps[2].Selector = " " },
		"bad path":     func(s *Scenario) { s.Recordings[0].Match.Path = "api/cart" },
		"bad origin":   func(s *Scenario) { s.Recordings[0].Match.Origin = "api.test" },
		"bad status":   func(s *Scenario) { s.Recordings[0].Status = 0 },
		"missing blob": func(s *Scenario) { delete(s.Blobs, "blob:0") },
		"bad name":     func(s *Scenario) { s.Name = "../x" },
		"prev name":    func(s *Scenario) { s.Name = "x.prev" },
	} {
		sc := editFixture()
		mutate(sc)
		assert.Error(t, ValidateScenario(sc), name)
	}
	assert.NoError(t, ValidateScenario(editFixture()))
}

// TestStorePreviousIsNotAScenario: the pre-edit copy is kept beside the
// scenario but never listed as one.
func TestStorePreviousIsNotAScenario(t *testing.T) {
	st := NewStore(t.TempDir())
	sc := editFixture()
	require.NoError(t, st.SaveScenario(sc))
	require.NoError(t, st.SavePrevious(sc))
	names, err := st.List()
	require.NoError(t, err)
	assert.Equal(t, []string{"shop"}, names)
	prev, err := st.LoadPrevious("shop")
	require.NoError(t, err)
	assert.Equal(t, "shop", prev.Name)
	assert.True(t, strings.HasSuffix(st.dir, "replaytests"))
}

func TestApplyEditsMatchingOptionsKeepBaselines(t *testing.T) {
	out, notes, err := ApplyEdits(editFixture(), []EditOp{
		{Op: EditSetIgnoreBodyFields, Fields: []string{"lastEditedAt", "meta.sentAt"}},
		{Op: EditSetDOMSimilarity, Value: 0.8},
	})
	require.NoError(t, err)
	assert.Equal(t, []string{"ignore_body_fields: lastEditedAt, meta.sentAt", "dom_similarity 0.80"}, notes)
	assert.Equal(t, []string{"lastEditedAt", "meta.sentAt"}, out.IgnoreBodyFields)
	assert.Equal(t, 0.8, out.DOMSimilarity)
	assert.Equal(t, []string{"L main"}, out.Steps[0].DOMSkeleton, "matching options do not change what the page renders")

	cleared, _, err := ApplyEdits(out, []EditOp{{Op: EditSetIgnoreBodyFields, Fields: []string{}}})
	require.NoError(t, err)
	assert.Empty(t, cleared.IgnoreBodyFields)

	for _, bad := range []EditOp{
		{Op: EditSetIgnoreBodyFields, Fields: []string{"a..b"}},
		{Op: EditSetIgnoreBodyFields, Fields: []string{" "}},
		{Op: EditSetDOMSimilarity, Value: 0},
		{Op: EditSetDOMSimilarity, Value: 1.5},
		{Op: EditSetDOMSimilarity, Value: "high"},
	} {
		_, _, err := ApplyEdits(editFixture(), []EditOp{bad})
		assert.Error(t, err, "%+v", bad)
	}
}
