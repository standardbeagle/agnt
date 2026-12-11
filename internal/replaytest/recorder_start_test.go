package replaytest

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/standardbeagle/agnt/internal/proxy"
)

// A request the page makes when an interaction begins (a fetch on mousedown,
// a search per keystroke) comes before the event the step is made from: it
// is the step's, counted from the interaction's start, not the step
// before's. A start before the previous step's event (a focus that came with
// that step's click) is not used, so it does not take that step's requests.
func TestRecorderStepExpectationsFromInteractionStart(t *testing.T) {
	t0 := time.UnixMilli(1_700_000_000_000)
	ms := func(d int) time.Time { return t0.Add(time.Duration(d) * time.Millisecond) }
	pt := func(d int) float64 { return float64(ms(d).UnixMicro()) / 1000 }
	with := func(e proxy.LogEntry, start int, seq int64, value string) proxy.LogEntry {
		e.Interaction.StartTime, e.Interaction.StartSeq, e.Interaction.Value = pt(start), seq, value
		return e
	}
	entries := []proxy.LogEntry{
		with(ia("click", "#open", pt(2000), 2), 1900, 1, ""),      // mousedown at 1900
		with(ia("input", "#search", pt(5000), 4), 4000, 3, "abc"), // first keystroke at 4000
		with(ia("click", "#name", pt(6000), 6), 5950, 5, ""),      // a click into a field
		with(ia("input", "#name", pt(7000), 8), 5970, 7, "x"),     // its focus came with that click
	}
	capture := &proxy.ReplayRecording{Calls: []proxy.ReplayCall{
		{Time: ms(0), Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/", Status: 200},
		{Time: ms(1950), Kind: "api", Method: "GET", URL: "/api/panel", Status: 200, Body: "{}"},
		{Time: ms(4100), Kind: "api", Method: "GET", URL: "/api/search?q=a", Status: 200, Body: "[]"},
		{Time: ms(4600), Kind: "api", Method: "GET", URL: "/api/search?q=ab", Status: 200, Body: "[]"},
		{Time: ms(5300), Kind: "api", Method: "GET", URL: "/api/search?q=abc", Status: 200, Body: "[]"},
		{Time: ms(6010), Kind: "api", Method: "GET", URL: "/api/suggest", Status: 200, Body: "[]"},
		{Time: ms(7050), Kind: "api", Method: "POST", URL: "/api/check", Status: 200, Body: "{}"},
	}}
	sc := Assemble("start", "http://h", entries, capture)
	require.Len(t, sc.Steps, 5)
	assert.Equal(t, []ExpectedRequest{{Method: "GET", Path: "/", Count: 1, AfterMs: 0}}, sc.Steps[0].Expects,
		"the request made on mousedown is not the opening page's")
	assert.Equal(t, []ExpectedRequest{{Method: "GET", Path: "/api/panel", Count: 1, AfterMs: 50}}, sc.Steps[1].Expects)
	assert.Equal(t, []ExpectedRequest{{Method: "GET", Path: "/api/search", Count: 3, AfterMs: 1300}}, sc.Steps[2].Expects,
		"every keystroke's search is the typing step's")
	assert.Equal(t, []ExpectedRequest{{Method: "GET", Path: "/api/suggest", Count: 1, AfterMs: 60}}, sc.Steps[3].Expects,
		"the click's request stays the click's")
	assert.Equal(t, []ExpectedRequest{{Method: "POST", Path: "/api/check", Count: 1, AfterMs: 50}}, sc.Steps[4].Expects,
		"a start before the previous step's event is not used")
}
