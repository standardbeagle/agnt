package scripts

import (
	"os"
	"strings"
	"testing"
)

// The tests in this file are the always-on Go source guards for behaviour that
// is PROVEN in the vitest + jsdom tier (internal/proxy/scripts/jstest, run by
// `make test-js`). They need no node install, so `make test` keeps the contract
// even where the JS tier is skipped. Each names the JS test that proves it.

func mustContain(t *testing.T, name, src string, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(src, want) {
			t.Errorf("%s: missing %q", name, want)
		}
	}
}

func mustNotContain(t *testing.T, name, src string, bans ...string) {
	t.Helper()
	for _, ban := range bans {
		if strings.Contains(src, ban) {
			t.Errorf("%s: must not contain %q", name, ban)
		}
	}
}

// TestInteraction_KeystrokesAreMasked — behaviour: jstest/interaction.test.js
// ("keystroke capture"). A keydown record must be built by keyInfoFor, which
// withholds the key for password fields (unless the operator's
// record-passwords opt-in makes them ordinary editable fields) and masks typed
// characters in any editable target; the raw event.key must not be copied
// anywhere else.
func TestInteraction_KeystrokesAreMasked(t *testing.T) {
	mustContain(t, "interaction.js", interactionJS,
		"function keyTargetKind(el, target)",
		"function keyInfoFor(event, field)",
		"interaction.key = targets.keyInfoFor(event, field);",
		"if (isPasswordField(el, target)) return recordPasswords() ? 'editable' : 'password';",
		"return { key: '', code: '', masked: true };",
	)
	if got := strings.Count(interactionJS, "event.key || ''"); got != 1 {
		t.Errorf("interaction.js reads event.key at %d sites, want exactly 1 (inside keyInfoFor)", got)
	}
	if got := strings.Count(interactionJS, "event.code || ''"); got != 1 {
		t.Errorf("interaction.js reads event.code at %d sites, want exactly 1 (inside keyInfoFor)", got)
	}
}

// TestInteraction_TargetsTextAndQueueAreBounded — behaviour:
// jstest/interaction.test.js ("click targets", "text capture", "pending send
// queue").
func TestInteraction_TargetsTextAndQueueAreBounded(t *testing.T) {
	// innerText forces layout and serialises the subtree; scroll and mousemove
	// used to read it for the document root many times a second.
	mustNotContain(t, "interaction.js", interactionJS, ".innerText")
	mustContain(t, "interaction.js", interactionJS,
		"function boundedText(el, max)",
		"function resolveTarget(el)",
		"}, { skipText: true });",
		"getTargetInfo(target, { skipText: true })",
		"var MAX_PENDING_BATCH = 300;",
		"queueBatchRecord(interaction);",
	)
	mustNotContain(t, "interaction.js", interactionJS, "pendingBatch.push(interaction)")
}

// TestMutation_GatedOnFrameRole — mutation.js must apply the same
// content-frame gate interaction.js does, so the full bundle does not run
// observers and timers in passive foreign frames.
func TestMutation_GatedOnFrameRole(t *testing.T) {
	mustContain(t, "mutation.js", mutationJS,
		"function isTelemetryFrame()",
		"if (shared.observer || shared.disposed || !isTelemetryFrame()) return;",
		"if (spinnerObserver || shared.disposed || !domChanges.isTelemetryFrame()) return;",
		"if (shared.disposed || shared.rateCheckInterval || !domChanges.isTelemetryFrame()) return;",
	)
}

// TestAPI_CarriesForwardEarlierRegistrations — behaviour:
// jstest/bundle-namespace.test.js. api.js replaces window.__devtool and must
// carry forward what frames.js and the audit modules registered on it.
func TestAPI_CarriesForwardEarlierRegistrations(t *testing.T) {
	mustContain(t, "api.js", apiJS,
		"var priorDevtool = window.__devtool;",
		"window.__devtool[priorKey] = priorDevtool[priorKey];",
	)
	prior := strings.Index(apiJS, "var priorDevtool = window.__devtool;")
	assign := strings.Index(apiJS, "window.__devtool = {")
	if prior < 0 || assign < 0 || prior > assign {
		t.Error("api.js must capture the prior window.__devtool BEFORE replacing it")
	}
	// The modules whose registrations depend on it.
	mustContain(t, "audit-animations.js", auditAnimationsJS, "window.__devtool.audit.auditAnimations = auditAnimations;")
	mustContain(t, "audit-api.js", auditApiJS, "window.__devtool.audit.auditAPIEfficiency = auditAPIEfficiency;")
	mustContain(t, "responsive.js", responsiveJS, "window.__devtool.audit.highlight = highlight.highlight;")
	if moduleOrder[len(moduleOrder)-1].name != "api" {
		t.Error("api must stay the last module: it is the one that replaces window.__devtool")
	}
}

// TestAPI_DiagnosticsFallbackTestsARealMethod — behaviour:
// jstest/core-transport.test.js ("transport diagnostics global"). The chrome
// bundle has no diagnostics.js; __devtool.diagnostics must then be the "not
// loaded" stubs, which requires testing for a method, not truthiness.
func TestAPI_DiagnosticsFallbackTestsARealMethod(t *testing.T) {
	mustContain(t, "api.js", apiJS,
		"typeof diagnostics.outlineAll !== 'function'",
		"var transportDiag = window.__devtool_transport_diag;",
		"transport: transportDiag || {",
	)
}

// TestCore_ConsoleCaptureFormatsErrors — behaviour:
// jstest/core-transport.test.js ("console capture").
func TestCore_ConsoleCaptureFormatsErrors(t *testing.T) {
	mustContain(t, "core.js", coreJS,
		"function describeError(err)",
		"function formatConsoleArgs(args)",
		"var MAX_CONSOLE_ARG_CHARS = 2000;",
		"var MAX_CONSOLE_ARG_NODES = 500;",
	)
	if got := strings.Count(coreJS, "var formatted = formatConsoleArgs(arguments);"); got != 2 {
		t.Errorf("core.js formats console arguments at %d sites, want 2 (console.error and console.warn)", got)
	}
	// The old per-argument formatter: JSON.stringify(arg) of an Error is "{}".
	mustNotContain(t, "core.js", coreJS, "return JSON.stringify(arg);")
}

// TestAPITracker_NeverChangesRequestSemantics — behaviour:
// jstest/api-tracker.test.js, and the identity cases in
// jstest/security-probe-frame.test.js: an ordinary page's fetch/XHR reaches
// the native call with the caller's exact objects; only the security
// re-exercise frame adds its label header, to same-origin calls.
func TestAPITracker_NeverChangesRequestSemantics(t *testing.T) {
	mustContain(t, "api-tracker.js", apiTrackerJS,
		"function fetchTarget(resource)",
		"new URL(String(url), window.location.href)",
		"if (typeof originalFetch === 'function') {",
		// The caller's exact arguments, except a same-origin call in the
		// security re-exercise frame, which gets the probe header
		// (labelFetch; jstest/security-probe-frame.test.js).
		"var result = labelled ? originalFetch.apply(this, labelled) : originalFetch.apply(this, arguments);",
		// New args only with a live probe label (the agnt-secaudit:<nonce>
		// frame) and only for a same-origin target; the GraphQL operation
		// header rides only on a labelled call.
		"var labelled = label ? labelFetch(resource, options, label, call && call.graphql ? call.graphql.operation : '') : null;",
		"if (!sameOrigin(target)) return null;",
		"if (op) h.set(PROBE_OP_HEADER, op);",
		"if (xlabel && sameOrigin(xhr.__devtool_probe_target)) {",
		"xhr.setRequestHeader(PROBE_HEADER, xlabel);",
		"return originalXHRSend.apply(this, arguments);",
		"return result;",
		"String(method).toUpperCase()",
	)
	mustNotContain(t, "api-tracker.js", apiTrackerJS,
		": resource.url;",
		"method.toUpperCase()",
		"window.location.origin)",
	)
}

// TestAPITracker_XHRListenerInstalledOncePerObject — behaviour:
// jstest/api-tracker.test.js ("records each request on a reused XHR exactly
// once"). send() installs the loadend listener only on an XHR's first send and
// the listener reads the current request's metadata, so a reused XHR is not
// recorded once per earlier send.
func TestAPITracker_XHRListenerInstalledOncePerObject(t *testing.T) {
	mustContain(t, "api-tracker.js", apiTrackerJS,
		"if (!xhr.__devtool_api_listening) {",
		"xhr.__devtool_api_listening = true;",
		"var meta = xhr.__devtool_api;",
	)
	if got := strings.Count(apiTrackerJS, "addEventListener('loadend'"); got != 1 {
		t.Errorf("api-tracker.js adds a loadend listener at %d sites, want 1 (guarded by __devtool_api_listening)", got)
	}
}

// TestSession_FailsFastWhenNotSent — behaviour: jstest/session.test.js. A
// session request checks the transport before arming its 10s timeout (as
// store.js does) and rejects at once when core.send reports the frame unsent.
func TestSession_FailsFastWhenNotSent(t *testing.T) {
	mustContain(t, "session.js", sessionJS,
		"if (!core || typeof core.isConnected !== 'function' || !core.isConnected()) {",
		"var sent = core.send('session_request', {",
		"if (sent === false) {",
		"clearTimeout(timeout);",
	)
}

// TestWalkthrough_PlayDisarmsBeforeRearming — behaviour:
// jstest/walkthrough-play.test.js. play() must disarm the current step before
// arming it again, or the earlier click listener / timer / poll is orphaned
// and advances the run later.
func TestWalkthrough_PlayDisarmsBeforeRearming(t *testing.T) {
	mustContain(t, "walkthrough.js", walkthroughJS,
		"if (run) { run.playing = true; disarm(); renderPanel(); armStep();",
	)
}

// TestSketch_ShortcutsSkipShadowTextInputs — behaviour: jstest/sketch.test.js
// ("sketch keyboard shortcuts"). Sketch's text inputs live in the shadow-root
// mount, where document.activeElement is the host, so the keydown handler must
// judge the event's composed-path origin, not document.activeElement.
func TestSketch_ShortcutsSkipShadowTextInputs(t *testing.T) {
	mustContain(t, "sketch.js", sketchJS,
		"function keyEventOrigin(e)",
		"e.composedPath()",
		"if (isTextEntryTarget(keyEventOrigin(e))) return;",
	)
	mustNotContain(t, "sketch.js", sketchJS,
		"document.activeElement.tagName === 'INPUT'",
	)
}

// TestSketch_UndoRedoSwapTheLiveState — behaviour: jstest/sketch.test.js
// ("sketch undo / redo"). saveHistory() snapshots the state BEFORE each edit,
// so the live state is never in the array; undo/redo must swap it with the
// neighbouring snapshot rather than load history[index] after moving the
// index (which made the first undo a no-op and lost the newest state).
func TestSketch_UndoRedoSwapTheLiveState(t *testing.T) {
	mustContain(t, "sketch.js", sketchJS,
		"function swapLiveWith(index) {",
		"sketchState.history[index] = live;",
		"if (drawingState.sketchState.historyIndex >= 0) {",
	)
	mustNotContain(t, "sketch.js", sketchJS,
		"if (drawingState.sketchState.historyIndex > 0) {",
	)
}

// TestSketch_FromJSONResetsHistory — behaviour: jstest/sketch.test.js
// ("starts a fresh history when a drawing is loaded"). Loading a drawing must
// drop the undo history, or undo restores the drawing the load replaced.
func TestSketch_FromJSONResetsHistory(t *testing.T) {
	start := strings.Index(sketchJS, "function fromJSON(data) {")
	end := strings.Index(sketchJS, "function toDataURL() {")
	if start < 0 || end < start {
		t.Fatalf("sketch.js: fromJSON body not found")
	}
	mustContain(t, "sketch.js fromJSON", sketchJS[start:end],
		"sketchState.history = [];",
		"sketchState.historyIndex = -1;",
		"sketchState.selectedElements = [];",
	)
}

// TestStore_FailsFastWhenNotSent — behaviour: jstest/store.test.js. A store
// request rejects at once when core.send reports the frame unsent, instead of
// waiting out its 10s response timeout.
func TestStore_FailsFastWhenNotSent(t *testing.T) {
	mustContain(t, "store.js", storeJS,
		"if (!core || typeof core.isConnected !== 'function' || !core.isConnected()) {",
		"var sent = core.send('store_request', {",
		"if (sent === false) {",
		"clearTimeout(timeout);",
	)
}

// TestPanels_EscapePageDerivedStrings — behaviour: jstest/html-sinks.test.js.
func TestPanels_EscapePageDerivedStrings(t *testing.T) {
	mustContain(t, "diagnostics.js", diagnosticsJS,
		"function escapeHtml(value)",
		"escapeHtml(style.fontFamily)",
		"escapeHtmlList(mItem.changes).join(', ')",
		"escapeHtmlList(item.path).join(' &gt; ')",
		"escapeHtml(item.color)",
	)
	mustNotContain(t, "diagnostics.js", diagnosticsJS,
		"' + style.fontFamily + '",
		"mItem.changes.join(",
		"item.path.join(",
	)
	mustContain(t, "indicator.js", indicatorJS,
		"escapeHtml(String(attachment.data.text).substring(0, 100))",
		"escapeHtml(attachment.data.selector || '')",
		"escapeHtml(c.original)",
		"escapeHtml(c.current)",
		"escapeHtml(attachment.summary || '')",
	)
	mustNotContain(t, "indicator.js", indicatorJS,
		"attachment.data.text.substring(0, 100) + '\"'",
		"c.property + ': ' + c.original",
	)
}

// TestVariantEngine_QuietReconcileAndBoundedUndos — behaviour:
// jstest/variant-engine.test.js.
func TestVariantEngine_QuietReconcileAndBoundedUndos(t *testing.T) {
	mustContain(t, "variant-engine.js", variantEngineJS,
		"function surfaceMissing(selectors, changed)",
		"surfaceMissing(missing, missingKey !== lastMissingKey);",
		"function pruneUndos()",
		"var UNDO_PRUNE_THRESHOLD = 256;",
	)
}

// TestFeedbackClient_EndpointValidatedByResolvedOrigin — behaviour:
// jstest/public-feedback.test.js ("rejects the cross-origin or relative
// endpoint"). publish-security-review-lessons.md §3: the validator must reject
// equivalent spellings, which only resolving the URL can do.
func TestFeedbackClient_EndpointValidatedByResolvedOrigin(t *testing.T) {
	mustContain(t, "feedback-client.js", feedbackClientJS,
		"var resolved = new URL(s, here.href);",
		"return resolved.origin === here.origin;",
		"code <= 0x20 || code === 0x7f || code === 0x5c",
	)
}

// TestRecorderModuleStaysDeleted — recorder.js was an unbundled, unreferenced
// module. It must not come back as a stray file that looks shipped.
func TestRecorderModuleStaysDeleted(t *testing.T) {
	if _, err := os.Stat("recorder.js"); err == nil {
		t.Error("recorder.js exists but is not in moduleOrder; bundle it or delete it")
	}
	for _, m := range moduleOrder {
		if _, ok := moduleScript[m.name]; !ok {
			t.Errorf("module %q is in moduleOrder but has no embedded script", m.name)
		}
	}
}
