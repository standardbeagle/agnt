package replaytest

import (
	"context"
	"fmt"
	"strings"
	"sync"

	"github.com/chromedp/cdproto/runtime"
	"github.com/chromedp/chromedp"
)

// Page errors.
//
// An uncaught exception or unhandled rejection in any document the run
// loaded fails the run, in replay and in both compare lanes alike. They are
// collected from the browser (Runtime.exceptionThrown) for every document,
// not read from the last page at the end: a run that submitted a form used
// to judge only the page the form led to.
//
// Some errors are the browser reporting a page feature that cannot run in a
// headless, scripted session, and fail runs at random. They are ignored
// (DefaultIgnoredErrors) and listed in the run's notes instead. A scenario
// adds its own with ignore_errors (edit set_ignore_errors): substrings of
// the error text.

// DefaultIgnoredErrors are page errors that do not fail a run: a cross-
// document or same-document view transition that the browser skipped or
// aborted ("InvalidStateError: Transition was aborted because of invalid
// state", "AbortError: Transition was skipped"), which happens when a step
// acts or navigates while a transition is still running, and the
// ResizeObserver loop notice.
var DefaultIgnoredErrors = []string{
	"Transition was skipped",
	"Transition was aborted",
	"ResizeObserver loop",
}

// errorWatch collects the page errors of every document of a run.
type errorWatch struct {
	mu   sync.Mutex
	errs []pageError
}

type pageError struct {
	url, msg string
}

func watchErrors(ctx context.Context) *errorWatch {
	w := &errorWatch{}
	chromedp.ListenTarget(ctx, func(ev interface{}) {
		e, ok := ev.(*runtime.EventExceptionThrown)
		if !ok || e.ExceptionDetails == nil {
			return
		}
		w.mu.Lock()
		w.errs = append(w.errs, pageError{url: e.ExceptionDetails.URL, msg: exceptionMessage(e.ExceptionDetails)})
		w.mu.Unlock()
	})
	return w
}

// exceptionMessage is the error as the console shows its first line:
// "Uncaught TypeError: x is not a function", "Uncaught (in promise) boom".
func exceptionMessage(d *runtime.ExceptionDetails) string {
	text := strings.TrimSpace(d.Text)
	var detail string
	if ex := d.Exception; ex != nil {
		switch {
		case ex.Description != "":
			detail, _, _ = strings.Cut(ex.Description, "\n")
		case len(ex.Value) > 0:
			detail = strings.Trim(string(ex.Value), `"`)
		}
	}
	detail = strings.TrimSpace(detail)
	switch {
	case detail == "":
		return text
	case text == "" || strings.Contains(detail, text):
		return detail
	default:
		return text + " " + detail
	}
}

// errorIgnored reports whether msg contains one of the default or the
// scenario's ignored substrings.
func errorIgnored(msg string, scenario []string) bool {
	for _, lists := range [][]string{DefaultIgnoredErrors, scenario} {
		for _, s := range lists {
			if s != "" && strings.Contains(msg, s) {
				return true
			}
		}
	}
	return false
}

// split returns the errors that fail the run (each distinct one once, with
// the URL it was thrown on, or fallback) and a note per distinct ignored one.
func (w *errorWatch) split(ignore []string, fallback string) (failing []pageError, notes []string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	seen := map[string]bool{}
	for _, e := range w.errs {
		if seen[e.msg] {
			continue
		}
		seen[e.msg] = true
		if errorIgnored(e.msg, ignore) {
			notes = append(notes, fmt.Sprintf("page error ignored (ignore_errors or a known benign error): %s", e.msg))
			continue
		}
		if e.url == "" {
			e.url = fallback
		}
		failing = append(failing, e)
	}
	return failing, notes
}
