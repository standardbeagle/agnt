package replaytest

import (
	"testing"

	"github.com/chromedp/cdproto/runtime"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestExceptionMessage(t *testing.T) {
	assert.Equal(t, "Uncaught TypeError: x is not a function", exceptionMessage(&runtime.ExceptionDetails{
		Text: "Uncaught", Exception: &runtime.RemoteObject{Description: "TypeError: x is not a function\n    at a.js:1:1"}}))
	assert.Equal(t, "Uncaught (in promise) boom", exceptionMessage(&runtime.ExceptionDetails{
		Text: "Uncaught (in promise)", Exception: &runtime.RemoteObject{Value: []byte(`"boom"`)}}))
	assert.Equal(t, "Uncaught SyntaxError: bad", exceptionMessage(&runtime.ExceptionDetails{Text: "Uncaught SyntaxError: bad"}))
}

// Errors from every document count, each distinct one once; a benign view
// transition error and a scenario's ignore_errors are notes.
func TestErrorWatchSplit(t *testing.T) {
	w := &errorWatch{errs: []pageError{
		{url: "http://h/wp-login.php", msg: "Uncaught TypeError: a is undefined"},
		{url: "http://h/wp-login.php", msg: "Uncaught TypeError: a is undefined"},
		{msg: "Uncaught (in promise) InvalidStateError: Transition was aborted because of invalid state. ViewTransition opt-in disabled"},
		{msg: "Uncaught (in promise) AbortError: Transition was skipped"},
		{url: "http://h/settings", msg: "Uncaught Error: analytics blocked"},
		{url: "http://h/settings", msg: "Uncaught Error: settings failed"},
	}}
	failing, notes := w.split([]string{"analytics blocked"}, "http://h/fallback")
	require.Len(t, failing, 2)
	assert.Equal(t, pageError{url: "http://h/wp-login.php", msg: "Uncaught TypeError: a is undefined"}, failing[0])
	assert.Equal(t, "http://h/settings", failing[1].url)
	assert.Len(t, notes, 3)
	assert.Contains(t, notes[0], "Transition was aborted")

	w = &errorWatch{errs: []pageError{{msg: "Uncaught Error: x"}}}
	failing, _ = w.split(nil, "http://h/fallback")
	assert.Equal(t, "http://h/fallback", failing[0].url)
}

func TestEditSetIgnoreErrors(t *testing.T) {
	sc := &Scenario{Name: "e", Version: ScenarioVersion, BaseURL: "http://h", Steps: []Step{{Kind: StepNavigate, Selector: "/", DOMSkeleton: []string{"H1 - x"}}}}
	out, notes, err := ApplyEdits(sc, []EditOp{{Op: EditSetIgnoreErrors, Fields: []string{"analytics blocked"}}})
	require.NoError(t, err)
	assert.Equal(t, []string{"analytics blocked"}, out.IgnoreErrors)
	assert.Equal(t, []string{"ignore_errors: analytics blocked"}, notes)
	assert.NotEmpty(t, out.Steps[0].DOMSkeleton)
	_, _, err = ApplyEdits(sc, []EditOp{{Op: EditSetIgnoreErrors, Fields: []string{" "}}})
	assert.Error(t, err, "an empty substring would ignore everything")
}
