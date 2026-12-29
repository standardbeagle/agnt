package replaytest

import (
	"testing"

	"github.com/standardbeagle/agnt/internal/proxy"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLogOnlyCompleteness(t *testing.T) {
	sc := AssembleScenario("demo", "http://app", []proxy.LogEntry{
		{Type: proxy.LogTypeInteraction, Interaction: &proxy.InteractionEvent{EventType: "click"}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method: "POST", URL: "/api", RequestBody: "[request body not captured: chunked]",
			ResponseBody: "[content-encoded gzip body not captured: 796 bytes]",
		}},
	})
	assert.Equal(t, &RecordingCompleteness{LogOnly: true, Interactions: 1, RequestBodiesUnavailable: 1}, sc.Completeness)
}

func TestRecorderAssemblesScenario(t *testing.T) {
	entries := []proxy.LogEntry{
		{Type: proxy.LogTypeInteraction, Interaction: &proxy.InteractionEvent{
			EventType: "click",
			Target:    proxy.InteractionTarget{Selector: "a#log"},
		}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method:          "GET",
			URL:             "/api/items/7?date=x&_=1700000000",
			StatusCode:      200,
			ResponseBody:    `{"ok":true}`,
			ResponseHeaders: map[string]string{"Content-Type": "application/json"},
		}},
	}
	sc := AssembleScenario("demo", "http://localhost:3000", entries)
	require.NotNil(t, sc)
	assert.Equal(t, "demo", sc.Name)
	require.Len(t, sc.Recordings, 1)
	assert.Equal(t, "/api/items/:id", sc.Recordings[0].Match.Path)
	assert.Equal(t, []string{"date"}, sc.Recordings[0].Match.QueryKeys)
	assert.Equal(t, `{"ok":true}`, sc.Blobs[sc.Recordings[0].BodyRef])
	require.Len(t, sc.Steps, 2)
	assert.Equal(t, StepNavigate, sc.Steps[0].Kind)
	assert.Equal(t, StepClick, sc.Steps[1].Kind)
	assert.Equal(t, "a#log", sc.Steps[1].Selector)
}

func TestRecorderCoalescesIdenticalRecordings(t *testing.T) {
	mk := func() proxy.LogEntry {
		return proxy.LogEntry{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method: "GET", URL: "/api/ping", StatusCode: 200, ResponseBody: "pong",
		}}
	}
	sc := AssembleScenario("x", "http://h", []proxy.LogEntry{mk(), mk(), mk()})
	require.Len(t, sc.Recordings, 1)
	assert.Equal(t, 3, sc.Recordings[0].Hits)
	// Each HTTP entry out-lines its own blob during assembly, but coalescing
	// only keeps one Recording — the other two blob:N entries are orphaned
	// and must be garbage-collected, not kept forever in the persisted
	// scenario file.
	assert.Len(t, sc.Blobs, 1)
	assert.Equal(t, "pong", sc.Blobs[sc.Recordings[0].BodyRef])
}

// TestRecorderGCsOrphanBlobsAcrossDistinctRecordings confirms the blob GC
// keys off which Recordings actually survive, not just a per-group count —
// two distinct (non-coalescing) recordings each keep their own blob, while a
// third, duplicate recording's blob is collected.
func TestRecorderGCsOrphanBlobsAcrossDistinctRecordings(t *testing.T) {
	entries := []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/a", StatusCode: 200, ResponseBody: "a"}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/a", StatusCode: 200, ResponseBody: "a"}},
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{Method: "GET", URL: "/api/b", StatusCode: 200, ResponseBody: "b"}},
	}
	sc := AssembleScenario("x", "http://h", entries)
	require.Len(t, sc.Recordings, 2)
	assert.Len(t, sc.Blobs, 2, "one blob per surviving Recording, the duplicate's blob collected")
	for _, r := range sc.Recordings {
		_, ok := sc.Blobs[r.BodyRef]
		assert.True(t, ok, "every surviving Recording's BodyRef must resolve")
	}
}

func TestRecorderStripsSchemeAndHost(t *testing.T) {
	sc := AssembleScenario("x", "http://h", []proxy.LogEntry{
		{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
			Method: "GET", URL: "http://localhost:3000/api/items/42?q=1", StatusCode: 200,
		}},
	})
	require.Len(t, sc.Recordings, 1)
	assert.Equal(t, "/api/items/:id", sc.Recordings[0].Match.Path)
	assert.Equal(t, []string{"q"}, sc.Recordings[0].Match.QueryKeys)
}

// TestRecorderEmitsReplayableSteps pins what a recording needs to replay from a
// blank browser: an opening navigate to the recorded page, only replayable
// events, one input step per field, and a presence check linking each step to
// the element the user touched next.
func TestRecorderEmitsReplayableSteps(t *testing.T) {
	ev := func(kind, sel, val string) proxy.LogEntry {
		return proxy.LogEntry{Type: proxy.LogTypeInteraction, Interaction: &proxy.InteractionEvent{
			EventType: kind, Value: val, URL: "http://localhost:41000/cart?tab=2#top",
			Target: proxy.InteractionTarget{Selector: sel},
		}}
	}
	sc := AssembleScenario("x", "http://localhost:3000", []proxy.LogEntry{
		ev("scroll", "body", ""),
		ev("focus", "#qty", ""),
		ev("input", "#qty", "1"),
		ev("input", "#qty", "12"),
		ev("click", "#buy", ""),
	})

	require.Len(t, sc.Steps, 3)
	assert.Equal(t, Step{Index: 0, Kind: StepNavigate, Selector: "/cart?tab=2",
		Assertions: []Assertion{{Selector: "#qty", Type: AssertPresent}}}, sc.Steps[0])
	assert.Equal(t, Step{Index: 1, Kind: StepInput, Selector: "#qty", Value: "12",
		Assertions: []Assertion{{Selector: "#buy", Type: AssertPresent}}}, sc.Steps[1])
	assert.Equal(t, Step{Index: 2, Kind: StepClick, Selector: "#buy"}, sc.Steps[2])
}

func TestRecorderStartPathFallsBackToDocumentThenRoot(t *testing.T) {
	doc := proxy.LogEntry{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
		Method: "GET", URL: "/orders/9", StatusCode: 200,
		ResponseHeaders: map[string]string{"content-type": "text/html; charset=utf-8"},
	}}
	api := proxy.LogEntry{Type: proxy.LogTypeHTTP, HTTP: &proxy.HTTPLogEntry{
		Method: "GET", URL: "/api/x", StatusCode: 200,
		ResponseHeaders: map[string]string{"Content-Type": "application/json"},
	}}
	assert.Equal(t, "/orders/9", AssembleScenario("x", "http://h", []proxy.LogEntry{api, doc}).Steps[0].Selector)
	assert.Equal(t, "/", AssembleScenario("x", "http://h", []proxy.LogEntry{api}).Steps[0].Selector)
}

func ia(kind, sel string, pageTime float64, seq int64) proxy.LogEntry {
	return proxy.LogEntry{Type: proxy.LogTypeInteraction, Interaction: &proxy.InteractionEvent{
		EventType: kind, Target: proxy.InteractionTarget{Selector: sel}, PageTime: pageTime, Seq: seq,
	}}
}

// The proxy receives a debounced input after the click that followed it; the
// steps follow the page's own stamps, so the value is typed before the form
// is submitted.
func TestRecorderOrdersStepsByPageStamp(t *testing.T) {
	typed := ia("input", "#description", 1000.5, 7)
	typed.Interaction.Value = "A world"
	sub := ia("submit", "#create-form", 1200.25, 9)
	sub.Interaction.Submitter = "#create"
	entries := []proxy.LogEntry{
		ia("click", "#create", 1200.25, 8),
		sub,
		typed, // arrived last: recorded 300ms after the last keystroke
	}
	sc := AssembleScenario("order", "http://h", entries)
	require.Len(t, sc.Steps, 3, "%+v", sc.Steps)
	assert.Equal(t, StepInput, sc.Steps[1].Kind)
	assert.Equal(t, "A world", sc.Steps[1].Value)
	assert.Equal(t, StepSubmit, sc.Steps[2].Kind)
}

// Same millisecond: Seq decides.
func TestRecorderOrdersSameMillisecondBySeq(t *testing.T) {
	entries := []proxy.LogEntry{ia("click", "#b", 50, 3), ia("click", "#a", 50, 2)}
	sc := AssembleScenario("seq", "http://h", entries)
	require.Len(t, sc.Steps, 3)
	assert.Equal(t, "#a", sc.Steps[1].Selector)
	assert.Equal(t, "#b", sc.Steps[2].Selector)
}

// One click on a submit button is one submit step that names the button.
func TestRecorderOneStepPerSubmit(t *testing.T) {
	sub := ia("submit", "#login", 20, 2)
	sub.Interaction.Submitter = "#login > button"
	sc := AssembleScenario("s", "http://h", []proxy.LogEntry{ia("click", "#login > button > span", 10, 1), sub})
	require.Len(t, sc.Steps, 2, "%+v", sc.Steps)
	assert.Equal(t, StepSubmit, sc.Steps[1].Kind)
	assert.Equal(t, "#login", sc.Steps[1].Selector)
	assert.Equal(t, "#login > button", sc.Steps[1].Submitter)

	// Enter in a field: a submit with no click, replayed by requestSubmit.
	sc = AssembleScenario("e", "http://h", []proxy.LogEntry{ia("submit", "#search", 5, 1)})
	require.Len(t, sc.Steps, 2)
	assert.Equal(t, StepSubmit, sc.Steps[1].Kind)
	assert.Empty(t, sc.Steps[1].Submitter)

	// An older page script names no submitter: a click inside the form
	// still merges.
	sc = AssembleScenario("old", "http://h", []proxy.LogEntry{ia("click", "html > body > form > button", 0, 0), ia("submit", "html > body > form", 0, 0)})
	require.Len(t, sc.Steps, 2)
	assert.Equal(t, "html > body > form > button", sc.Steps[1].Submitter)

	// A click elsewhere stays its own step.
	sc = AssembleScenario("other", "http://h", []proxy.LogEntry{ia("click", "#menu", 1, 1), ia("submit", "#search", 2, 2)})
	require.Len(t, sc.Steps, 3)
	assert.Equal(t, StepClick, sc.Steps[1].Kind)
}

// A legacy scenario's click+submit pair: the click submitted, so the submit
// step does not submit again.
func TestSubmittedByPreviousClick(t *testing.T) {
	sc := &Scenario{Steps: []Step{
		{Kind: StepNavigate, Selector: "/"},
		{Kind: StepClick, Selector: "html > body > form > button"},
		{Kind: StepSubmit, Selector: "html > body > form"},
		{Kind: StepSubmit, Selector: "#other"},
	}}
	assert.True(t, submittedByPreviousClick(sc, &sc.Steps[2]))
	assert.False(t, submittedByPreviousClick(sc, &sc.Steps[3]))
}

// A sign-in flow whose interaction batch was flushed after router.push('/')
// stamps every interaction with "/". The flow began on the recorded sign-in
// document, so that is where replay must start.
func TestStartPath_PrefersFirstRecordedDocument(t *testing.T) {
	entries := []proxy.LogEntry{
		{Type: proxy.LogTypeInteraction, Interaction: &proxy.InteractionEvent{
			EventType: "input", URL: "http://localhost:3848/",
			Target: proxy.InteractionTarget{Selector: "input[name=email]"},
		}},
	}
	capture := &proxy.ReplayRecording{Calls: []proxy.ReplayCall{
		{Kind: "api", Method: "GET", URL: "/api/auth/csrf"},
		{Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/auth/signin?callbackUrl=%2F"},
		{Kind: proxy.ReplayKindDocument, Method: "GET", URL: "/"},
	}}
	assert.Equal(t, "/auth/signin?callbackUrl=%2F", startPath(entries, capture))
	// Without a captured document the interaction URL is still used.
	assert.Equal(t, "/", startPath(entries, &proxy.ReplayRecording{}))
}

// A checkbox tick from an older page script arrives as a click and an input
// carrying the checkbox's value attribute: one step, the click.
func TestRecorderCheckboxTickIsOneStep(t *testing.T) {
	click := ia("click", `input[name="enabled"]`, 10, 1)
	click.Interaction.Target.Tag = "input"
	click.Interaction.Target.Attributes = map[string]string{"type": "checkbox", "name": "enabled"}
	in := ia("input", `input[name="enabled"]`, 11, 2)
	in.Interaction.Target = click.Interaction.Target
	in.Interaction.Value = "1"
	typed := ia("input", `input[name="title"]`, 12, 3)
	typed.Interaction.Target.Tag = "input"
	typed.Interaction.Target.Attributes = map[string]string{"type": "text"}
	typed.Interaction.Value = "Hello"
	sc := AssembleScenario("cb", "http://h", []proxy.LogEntry{click, in, typed})
	require.Len(t, sc.Steps, 3, "%+v", sc.Steps)
	assert.Equal(t, StepClick, sc.Steps[1].Kind)
	assert.Equal(t, StepInput, sc.Steps[2].Kind)
	assert.Equal(t, "Hello", sc.Steps[2].Value)
}

// A password recorded with record-passwords never reaches the scenario file,
// whatever the field's selector looks like; an ordinary value does.
func TestRecorderLeavesPasswordsOut(t *testing.T) {
	first, last, user := ia("input", "#f1", 100, 1), ia("input", "#f1", 200, 2), ia("input", "#f0", 50, 0)
	first.Interaction.Value, first.Interaction.Password = "hunt", true
	last.Interaction.Value, last.Interaction.Password = "hunter2", true
	user.Interaction.Value = "alice"
	sc := AssembleScenario("login", "http://h", []proxy.LogEntry{user, first, last})
	require.Len(t, sc.Steps, 3)
	assert.Equal(t, "alice", sc.Steps[1].Value)
	assert.Equal(t, StepInput, sc.Steps[2].Kind)
	assert.Empty(t, sc.Steps[2].Value)
}
