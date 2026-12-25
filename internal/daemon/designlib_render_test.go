package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/css"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/standardbeagle/agnt/internal/coverage/designlib"
	"github.com/standardbeagle/agnt/internal/crawlsafe"
	"github.com/stretchr/testify/require"
)

func TestStates_RenderPlanBudget(t *testing.T) {
	var input renderSummary
	for i := 5; i >= 0; i-- {
		f := fmt.Sprintf("%08x", i)
		input.components = append(input.components, designlib.Component{Family: f, Name: "family" + f, Variants: []designlib.Variant{{FP: f, Example: designlib.Example{Route: "/a", Sel: "#example"}}}})
		v := designlib.VariantStates{FP: f, Examples: 1}
		for j := range 8 {
			v.Dims = append(v.Dims, designlib.Dimension{Anchor: "self", ID: fmt.Sprintf("self.class.c%d", j), Confidence: "medium", Kind: "class", Values: []string{"on", "off"}})
		}
		for j := 1; j <= 130; j++ {
			var all []designlib.StateAssignment
			for k, d := range v.Dims {
				if j&(1<<k) != 0 {
					all = append(all, designlib.StateAssignment{ID: d.ID, Value: "on"})
				}
			}
			v.Witnesses = append(v.Witnesses, designlib.StateWitness{Rule: j, All: all})
		}
		v.Witnesses = append(v.Witnesses, v.Witnesses[0], designlib.StateWitness{Confidence: "low", All: []designlib.StateAssignment{{ID: "self.class.c0", Value: "off"}}})
		input.states.Families = append(input.states.Families, designlib.FamilyStates{Family: f, Variants: []designlib.VariantStates{v}})
	}
	plan := planS2(input)
	slices.Reverse(input.components)
	slices.Reverse(input.states.Families)
	require.Equal(t, plan, planS2(input))
	total, skipped := 0, 0
	for _, b := range plan {
		if len(b.states) > 0 {
			require.Empty(t, b.states[0].assignment)
		}
		require.LessOrEqual(t, len(b.states), designlib.MaxFamilyEvidence)
		total += len(b.states)
		skipped += b.overBudget
	}
	require.Equal(t, "00000000", plan[0].example.Family)
	require.Len(t, plan[0].states, designlib.MaxFamilyEvidence)
	require.Equal(t, "00000005", plan[len(plan)-1].example.Family)
	require.Equal(t, 131, plan[len(plan)-1].overBudget)
	require.Equal(t, designlib.MaxEvidence, total)
	require.Equal(t, 6*131-designlib.MaxEvidence, skipped)
}

func TestStates_RenderConditions(t *testing.T) {
	for query, want := range map[string]int{"(width < 500px)": 499, "(min-width: 100rem)": 1600, "(400px <= width < 610px)": 609, "(max-width: 40em)": 640, "(width > 12000px)": 0} {
		require.Equal(t, want, renderWidth(query), query)
	}
	v := designlib.VariantStates{Dims: []designlib.Dimension{{Anchor: "media", Kind: "media", ID: "media.hover", Values: []string{"none", "hover"}, Confidence: "high"}}}
	s, ok := witnessState(v, designlib.StateWitness{All: []designlib.StateAssignment{{ID: "media.hover", Value: "none"}}, At: []string{"@media (hover: none)"}}, nil)
	require.True(t, ok)
	require.True(t, s.touch)
	require.Equal(t, []designlib.MediaCondition{{Query: "(hover: none)"}, {Query: "(hover:none)"}}, s.media)
}

func TestStates_RenderPaddedRect(t *testing.T) {
	box := renderBox{X: 100, Y: 200, Width: 40, Height: 30}
	require.Equal(t, designlib.Rect{X: 84, Y: 184, W: 72, H: 62}, paddedRect(box, nil))
	style := map[string]string{"outline-width": "6px", "outline-offset": "3px", "box-shadow": "rgb(1, 2, 3) 0px 8px 20px 0px, rgba(1, 2, 3, .4) -30px 0px 5px 4px"}
	require.Equal(t, designlib.Rect{X: 52, Y: 152, W: 136, H: 126}, paddedRect(box, style))
}

func TestStates_SealDispatch(t *testing.T) {
	g := guardedCrawl("http://app.test", func(string) { t.Fatal("fell through") }, func(string) { t.Fatal("stopped") })
	var seen []string
	g.seal("sealed", func(_ string, rt string) { seen = append(seen, rt) })
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"browserContextId":"sealed","targetId":"t","type":"page"}}}`,
		`{"method":"Target.attachedToTarget","sessionId":"s","params":{"sessionId":"child","targetInfo":{"targetId":"w","type":"worker"}}}`,
		`{"method":"Target.attachedToTarget","params":{"sessionId":"other","targetInfo":{"browserContextId":"live","targetId":"l","type":"page"}}}`,
		`{"method":"Fetch.requestPaused","sessionId":"child","params":{"requestId":"1","resourceType":"Image","request":{"url":"http://app.test/a","method":"GET"}}}`,
		`{"method":"Fetch.requestPaused","sessionId":"s","params":{"requestId":"2","resourceType":"Image","request":{"url":"http://app.test/b","method":"POST"}}}`,
		`{"method":"Fetch.requestPaused","sessionId":"other","params":{"requestId":"3","resourceType":"Fetch","request":{"url":"http://app.test/c","method":"GET"}}}`,
	}}
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Equal(t, []string{"Image", "Other"}, seen)
	require.Contains(t, socket.sent[4], "BlockedByClient")
	require.Contains(t, socket.sent[5], "BlockedByClient")
	require.Contains(t, socket.sent[6], "Fetch.continueRequest")
	g.rendering.Store(cdp.BrowserContextID("sealed"), new(renderStatus))
	for _, pair := range [][2]string{{"webSocketCreated", "webSocketClosed"}, {"webTransportCreated", "webTransportClosed"}, {"requestWillBeSent", "loadingFinished"}, {"requestWillBeSent", "loadingFailed"}} {
		params := []byte(`{"requestId":"1","type":"EventSource"}`)
		if pair[0] == "webTransportCreated" {
			params = []byte(`{"transportId":"2"}`)
		}
		for i, method := range pair {
			g.observeConnection(guardEvent{Session: "s", Method: "Network." + method, Params: params})
			require.Equal(t, i == 0, g.openConnection("sealed"))
		}
	}
	g.detach("child")
	g.sendGuard = func(session, method string, _ any, _ *target.Info, ack func() error) error {
		require.Empty(t, session)
		require.Equal(t, "Browser.getVersion", method)
		for _, sid := range []string{"s", "child"} {
			require.True(t, g.sealedRequest(sid, "http://app.test/a", "GET", network.ResourceTypeImage))
		}
		return ack()
	}
	require.NoError(t, g.retire(t.Context(), "sealed"))
	require.False(t, g.sealedRequest("s", "", "GET", network.ResourceTypeImage))
}

func TestStates_SealChannelSignals(t *testing.T) {
	g := guardedCrawl("http://app.test", nil, nil)
	id := cdp.BrowserContextID("ctx")
	g.rendering.Store(id, new(renderStatus))
	g.attachRenderTarget("s", "", &target.Info{TargetID: "page", Type: "page", BrowserContextID: id}, nil)
	for _, tc := range []struct{ open, close, params string }{
		{"webSocketWillSendHandshakeRequest", "webSocketClosed", `{"requestId":"a"}`},
		{"webTransportConnectionEstablished", "webTransportClosed", `{"transportId":"b"}`},
		{"requestWillBeSent", "loadingFinished", `{"requestId":"c","request":{"headers":{"Accept":"text/event-stream"}}}`},
		{"responseReceived", "loadingFailed", `{"requestId":"d","response":{"mimeType":"text/event-stream"}}`},
		{"eventSourceMessageReceived", "loadingFailed", `{"requestId":"e"}`},
	} {
		for i, method := range []string{tc.open, tc.open, tc.close} {
			g.observeConnection(guardEvent{Session: "s", Method: "Network." + method, Params: []byte(tc.params)})
			require.Equal(t, i < 2, g.refuseConnection(id), method)
		}
	}
	g.seal(id, func(string, string) {})
	g.observeConnection(guardEvent{Session: "s", Method: "Network.webSocketCreated", Params: []byte("{}")})
	require.ErrorIs(t, g.sealChildren(t.Context(), id, "page"), errSealIncomplete)
}

func TestStates_SealAlreadyRunningWorker(t *testing.T) {
	g := guardedCrawl("http://app.test", nil, nil)
	id := cdp.BrowserContextID("ctx")
	status := new(renderStatus)
	g.rendering.Store(id, status)
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Target.attachedToTarget","params":{"sessionId":"w","targetInfo":{"targetId":"w","type":"worker","browserContextId":"ctx"},"waitingForDebugger":false}}`,
		`{"method":"Target.detachedFromTarget","params":{"sessionId":"w"}}`,
	}}
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.True(t, status.failed.Load())
}

func TestStates_SealBeforeChildResume(t *testing.T) {
	for _, tc := range []struct {
		kind  string
		steps []string
	}{
		{"iframe", []string{"Fetch.enable", "Network.enable", "Runtime.enable", "Runtime.addBinding", "Page.enable", "Page.addScriptToEvaluateOnNewDocument", "Target.setAutoAttach", "Log.enable"}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			steps := append(tc.steps, "Network.emulateNetworkConditions", "Network.setBypassServiceWorker", "Runtime.runIfWaitingForDebugger")
			for ack := 0; ack < len(steps); ack++ {
				g := guardedCrawl("http://app.test", nil, nil)
				g.rendering.Store(cdp.BrowserContextID("sealed"), new(renderStatus))
				g.seal("sealed", func(string, string) {})
				socket := &scriptedGuardSocket{events: []string{fmt.Sprintf(`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"browserContextId":"sealed","targetId":"t","type":%q,"url":"chrome-extension://component/background.js"},"waitingForDebugger":true}}`, tc.kind)}}
				for i := range ack {
					socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"result":{}}`, i+2))
				}
				require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
				require.Len(t, socket.sent, ack+2)
				require.Contains(t, socket.sent[0], `"waitForDebuggerOnStart":true`)
				require.Contains(t, socket.sent[ack+1], steps[ack])
				require.Equal(t, ack == len(steps)-1, g.session("s").isReady())
				require.Equal(t, ack == len(steps)-1, g.session("s").sealed.Load())
				if ack == len(steps)-1 {
					require.Contains(t, socket.sent[ack], `"bypass":true`)
					require.Contains(t, socket.sent[ack-1], `"offline":true`)
				} else {
					require.NotContains(t, strings.Join(socket.sent, ""), "Runtime.runIfWaitingForDebugger")
				}
			}
		})
	}
}

// Chrome holds Runtime and Network replies on a service worker until
// runIfWaitingForDebugger. Fetch and auto-attach acknowledge immediately.
type deferredWorkerSocket struct {
	scriptedGuardSocket
	held []string
}

func (s *deferredWorkerSocket) WriteJSON(v any) error {
	if err := s.scriptedGuardSocket.WriteJSON(v); err != nil {
		return err
	}
	var cmd struct {
		ID                int
		Method, SessionID string
	}
	if err := json.Unmarshal([]byte(s.sent[len(s.sent)-1]), &cmd); err != nil {
		return err
	}
	if cmd.SessionID == "" {
		return nil
	}
	reply := fmt.Sprintf(`{"id":%d,"result":{}}`, cmd.ID)
	switch cmd.Method {
	case "Fetch.enable", "Target.setAutoAttach":
		s.events = append(s.events, reply)
	case "Runtime.runIfWaitingForDebugger":
		s.events = append(s.events, reply)
		s.events = append(s.events, s.held...)
	default:
		s.held = append(s.held, reply)
	}
	return nil
}

func TestStates_SealLateServiceWorker(t *testing.T) {
	for _, component := range []bool{true, false} {
		url := "https://app.test/worker.js"
		if component {
			url = "chrome-extension://component/background.js"
		}
		g := guardedCrawl("http://app.test", nil, nil)
		g.seal("c", func(string, string) {})
		socket := &deferredWorkerSocket{}
		socket.events = []string{fmt.Sprintf(`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"browserContextId":"c","targetId":"sw","type":"service_worker","url":%q},"waitingForDebugger":true}}`, url)}
		require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
		require.Equal(t, component, g.session("s").isReady())
		require.Equal(t, component, g.session("s").sealed.Load())
		if component {
			require.Len(t, socket.held, 4)
			require.Contains(t, socket.sent[len(socket.sent)-1], "Runtime.runIfWaitingForDebugger")
			require.Contains(t, socket.sent[len(socket.sent)-2], `"bypass":true`)
			require.Contains(t, socket.sent[len(socket.sent)-3], `"offline":true`)
		} else {
			require.Len(t, socket.sent, 1)
		}
	}
}

func TestStates_SealAckTimeout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := guardedCrawl("http://app.test", nil, nil)
		g.seal("ctx", func(string, string) {})
		var sent string
		send := func(_, method string, _ any, _ *target.Info, _ func() error) error { sent = method; return nil }
		main := g.attachRenderTarget("main", "", &target.Info{BrowserContextID: "ctx", TargetID: "page", Type: "page"}, send)
		close(main.ready)
		start := time.Now()
		require.ErrorIs(t, g.sealChildren(t.Context(), "ctx", "page"), errSealIncomplete)
		require.Equal(t, "Network.emulateNetworkConditions", sent)
		require.Equal(t, 5*time.Second, time.Since(start))
		require.NoError(t, t.Context().Err())
	})
}

func TestStates_SealContextAttribution(t *testing.T) {
	for _, kind := range []string{"inferred", "opener", "frame", "unknown", "unowned", "request"} {
		t.Run(kind, func(t *testing.T) {
			g := guardedCrawl("http://app.test", nil, nil)
			seen := map[cdp.BrowserContextID]string{}
			send := func(_, _ string, _ any, _ *target.Info, done func() error) error { return done() }
			for _, id := range []cdp.BrowserContextID{"one", "two"} {
				g.rendering.Store(id, new(renderStatus))
				close(g.attachRenderTarget(string(id), "", &target.Info{BrowserContextID: id, TargetID: target.ID(id), Type: "page"}, send).ready)
				if id == "two" {
					g.seal(id, func(_, rt string) { seen[id] = rt })
				}
			}
			g.observeConnection(guardEvent{Session: "one", Method: "Page.frameAttached", Params: []byte(`{"frameId":"subframe"}`)})
			if kind != "request" {
				parent := "one"
				info := &target.Info{TargetID: "child", Type: "iframe"}
				switch kind {
				case "unknown":
					info.Type = "future"
					info.BrowserContextID = "one"
				case "unowned":
					parent = ""
				case "frame":
					parent = ""
					info.TargetID = "subframe"
				case "opener":
					parent = ""
					info.OpenerID = "one"
				}
				g.attachRenderTarget("child", parent, info, send)
				g.detach("child")
			}
			g.seal("one", func(_, rt string) { seen["one"] = rt })
			if kind == "request" {
				require.True(t, g.sealedFrameRequest("lost", "one", "", "GET", network.ResourceTypeImage))
				require.Equal(t, map[cdp.BrowserContextID]string{"one": unattributedRequest}, seen)
				clear(seen)
				require.True(t, g.sealedFrameRequest("lost", "subframe", "", "GET", network.ResourceTypeImage))
				require.Equal(t, map[cdp.BrowserContextID]string{"one": unattributedRequest}, seen)
				clear(seen)
				g.detach("one")
				require.True(t, g.sealedRequest("one", "", "GET", network.ResourceTypeImage))
				require.Equal(t, map[cdp.BrowserContextID]string{"one": unattributedRequest}, seen)
			} else {
				require.ErrorIs(t, g.sealChildren(t.Context(), "one", "one"), errSealIncomplete)
			}
			err := g.sealChildren(t.Context(), "two", "two")
			if kind == "unowned" {
				require.ErrorIs(t, err, errSealIncomplete)
			} else {
				require.NoError(t, err)
			}
		})
	}
}

func TestStates_RenderAttributeOperations(t *testing.T) {
	for _, tc := range []struct{ tag, op, value string }{
		{"absent", "absent", ""}, {"present", "present", ""}, {"=absent", "=", "absent"},
		{"=present", "=", "present"}, {"=off", "=", "off"}, {"=on", "=", "on"}, {"=", "=", ""},
		{"=^=a", "=", "^=a"}, {"==a", "=", "=a"}, {"~=a", "~=", "a"}, {"^=a", "^=", "a"},
		{"*=a", "*=", "a"}, {"|=a", "|=", "a"}, {"$=a", "$=", "a"}, {"off", "", ""},
	} {
		op, value := attributeOperation(tc.tag)
		require.Equal(t, tc.op, op, tc.tag)
		require.Equal(t, tc.value, value, tc.tag)
	}
}

func TestStates_RenderCompoundMedia(t *testing.T) {
	for q, w := range map[string]int{"(MIN-WIDTH:400PX)": 1280, "(MAX-WIDTH:400PX)": 400, "(500px < height)": 0, "(height:200px)": 0, "style(--x:1)": 0, "(width > 600px) and (height < 800px)": 0, "(20em < INLINE-SIZE <= 30em)": 480} {
		require.Equal(t, w, renderWidth(q), q)
	}
	const base = "@media (prefers-color-scheme: dark)"
	for _, suffix := range []string{" and (color)", " and (500px < height)", ", (min-resolution:5dppx)"} {
		for _, reverse := range []bool{false, true} {
			w := designlib.StateWitness{Confidence: "high", Selector: ".btn", All: []designlib.StateAssignment{{ID: "media.prefers-color-scheme", Value: "dark"}}, At: []string{base}}
			compound := w
			compound.At = []string{base + suffix}
			multiline := w
			multiline.At = []string{"@media (prefers-color-scheme:\n dark)"}
			long := w
			long.At = []string{base + strings.Repeat("x", 601)}
			v := designlib.VariantStates{FP: "12345678", Examples: 1, Dims: []designlib.Dimension{{ID: "media.prefers-color-scheme", Anchor: "media", Kind: "media", Values: []string{"dark"}}}, Witnesses: []designlib.StateWitness{w, compound, multiline, long}}
			if reverse {
				slices.Reverse(v.Witnesses)
			}
			input := renderSummary{states: designlib.StatesSummary{Families: []designlib.FamilyStates{{Family: "01234567", Variants: []designlib.VariantStates{v}}}}, components: []designlib.Component{{Family: "01234567", Variants: []designlib.Variant{{FP: v.FP, Example: designlib.Example{Route: "/", Sel: ".btn"}}}}}}
			plan := planS2(input)
			require.Len(t, plan, 2)
			require.Zero(t, plan[1].overBudget)
			require.Equal(t, 1, plan[1].invalidWitnesses)
			require.Len(t, plan[0].states, 3)
			unsupported := 0
			for _, s := range plan[0].states[1:] {
				require.True(t, s.assignment.FitsEvidence())
				require.NotContains(t, s.assignment.Canonical(), `\n`)
				if s.media[0].Unsupported {
					unsupported++
					require.Equal(t, "media not realised", (&renderPage{}).apply(s, &designlib.Evidence{}))
				}
			}
			require.Equal(t, 1, unsupported)
		}
	}
}

func TestStates_RenderRuleIdentity(t *testing.T) {
	w := designlib.MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".btn:hover", Index: 1, At: []string{"@container card (width > 300px)"}}
	s := renderState{witness: w, changes: []renderChange{{Kind: "container", Anchor: "card"}}}
	for _, change := range []func(*designlib.MatchedRule){
		func(r *designlib.MatchedRule) { r.Selector = ".other" },
		func(r *designlib.MatchedRule) { r.Index = 0 },
		func(r *designlib.MatchedRule) { r.PseudoElement = "before" },
		func(r *designlib.MatchedRule) { r.At = []string{"@container other (width > 300px)"} },
	} {
		r := w
		change(&r)
		require.Equal(t, "container query unmatched", confirmWitness(s, []designlib.MatchedRule{r}))
		require.Empty(t, confirmWitness(s, []designlib.MatchedRule{r, w}))
	}
	s.changes = nil
	require.Equal(t, "rule not matched", confirmWitness(s, nil))
}

func TestStates_RenderGeometry(t *testing.T) {
	for _, tc := range []struct {
		x, y float64
		want designlib.Rect
	}{
		{0, 0, designlib.Rect{W: 56, H: 46}},
		{60, 50, designlib.Rect{X: 44, Y: 34, W: 56, H: 46}},
	} {
		box := renderBox{X: tc.x, Y: tc.y, Width: 40, Height: 30, DocWidth: 100, DocHeight: 80}
		require.Equal(t, tc.want, paddedRect(box, map[string]string{"box-shadow": "rgb(0, 0, 0) 100px 100px 400px inset, 0px 2px 3px black"}))
	}
}

func TestStates_FractionalDocumentEdge(t *testing.T) {
	box := renderBox{X: 0.125, Y: 0.25, Width: 100, Height: 80, DocWidth: 100, DocHeight: 80}
	rect := paddedRect(box, nil)
	subject := subjectRect(box, rect)
	require.Equal(t, designlib.Rect{W: 100, H: 80}, subject)
	e := designlib.Evidence{Key: designlib.NewAssignment().LogicalKey(), Env: designlib.Environment{Chrome: "Chrome", ViewportW: 1280}, Origin: "rendered", Reachable: "unknown", Example: designlib.ExampleIdentity{Family: "01234567", BaseFP: "12345678", Route: "/", Selector: "#save"}, Longhands: map[string]string{"color": "red"}, Render: "pure", PadRect: rect, Subject: subject}
	require.True(t, e.FitsStorage())
	g := designlib.NewStateGraph()
	g.Add(e)
	e.Subject.W++
	g.Add(e)
	require.Len(t, g.Evidence, 1)
	c := g.Skipped[e.Example.Family]
	require.Equal(t, 1, c.RenderedPure)
	require.Equal(t, 2, c.Planned)
	require.Equal(t, 1, c.NotRendered["budget"])
}

func TestStates_TransientEvidenceBudget(t *testing.T) {
	e := designlib.Evidence{Render: "impure: page mutated", Longhands: map[string]string{"color": strings.Repeat("x", designlib.MaxEvidenceBytes)}, Witness: &designlib.MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".btn"}, Env: designlib.Environment{Media: map[string]string{"hover": "hover"}}}
	finalizeEvidence(&e, "impure: console error")
	require.Equal(t, "not_rendered: evidence budget", e.Render)
	require.NotNil(t, e.Witness)
	require.Equal(t, "hover", e.Env.Media["hover"])
	require.Equal(t, []string{"impure: page mutated", "impure: console error"}, e.Diagnostics)
}

func TestStates_RenderFinalization(t *testing.T) {
	for _, tc := range []struct {
		initial, want string
		reasons       []string
	}{
		{"not_rendered: shot budget", "not_rendered: shot budget", []string{"impure: page mutated", "impure: base differs"}},
		{"pure", "not_rendered: rule not matched", []string{"impure: console error", "not_rendered: rule not matched", "impure: base differs"}},
		{"impure: base differs", "impure: page mutated", []string{"impure: page mutated"}},
		{"", "not_rendered: measurement unavailable", nil},
	} {
		e := designlib.Evidence{Render: tc.initial}
		finalizeEvidence(&e, tc.reasons...)
		require.Equal(t, tc.want, e.Render)
		for _, why := range tc.reasons {
			if why != e.Render {
				require.Contains(t, e.Diagnostics, why)
			}
		}
	}
	e := designlib.Evidence{Render: "pure", Shot: strings.Repeat("f", 64), Longhands: map[string]string{"color": ""}}
	raw, _ := json.Marshal(e)
	e.Longhands["color"] = strings.Repeat("x", designlib.MaxEvidenceBytes-len(raw))
	finalizeEvidence(&e)
	require.Equal(t, "pure", e.Render)
	finalizeEvidence(&e, "impure: base differs")
	require.Equal(t, "impure: base differs", e.Render)
	require.Empty(t, e.Shot)
	require.Equal(t, "shot budget", e.ShotUnavailable)
	// When even the shot-free record overflows, retain its verdict.
	e.Longhands["color"] += strings.Repeat("x", 64)
	finalizeEvidence(&e)
	require.Equal(t, "not_rendered: evidence budget", e.Render)
	require.Contains(t, e.Diagnostics, "impure: base differs")
	raw, _ = json.Marshal(e)
	require.LessOrEqual(t, len(raw), designlib.MaxEvidenceBytes)
}

func TestStates_RenderDeadline(t *testing.T) {
	p := renderPage{ctx: t.Context(), renderSession: &renderSession{}}
	first, done := p.deadline()
	_, bounded := first.ctx.Deadline()
	require.True(t, bounded)
	nested, finish := first.deadline()
	independent, stop := p.deadline()
	defer stop()
	done()
	require.ErrorIs(t, nested.ctx.Err(), context.Canceled)
	finish()
	require.NoError(t, p.ctx.Err())
	require.NoError(t, independent.ctx.Err())
	require.Same(t, p.renderSession, independent.renderSession)
}

func TestStates_SealBarrier(t *testing.T) {
	for _, kind := range []string{"ready", "detached", "failed", "shared_worker", "service_worker", "unready", "channel"} {
		t.Run(kind, func(t *testing.T) {
			g := guardedCrawl("http://app.test", nil, nil)
			observed := 0
			g.sealed.Store(cdp.BrowserContextID("c"), &renderSeal{request: func(string, string) { observed++ }})
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			send := func(session, method string, _ any, _ *target.Info, done func() error) error {
				if session == "child" {
					switch kind {
					case "detached":
						g.detach(session)
						return nil
					case "failed":
						return io.ErrClosedPipe
					}
					if method == "Runtime.getIsolateId" {
						g.observeConnection(guardEvent{Session: session, Method: "Network.requestWillBeSent", Params: []byte(`{"type":"Image","request":{"url":"http://app.test/cached"}}`)})
						require.Zero(t, observed)
						if kind == "channel" {
							g.observeConnection(guardEvent{Session: session, Method: "Network.webSocketCreated", Params: []byte(`{"requestId":"ws"}`)})
						} else {
							g.sealedRequest(session, "", "GET", network.ResourceTypeImage)
						}
					}
				}
				return done()
			}
			close(g.attachRenderTarget("main", "", &target.Info{BrowserContextID: "c", TargetID: "page", Type: "page"}, send).ready)
			if strings.HasSuffix(kind, "_worker") {
				g.attachRenderTarget("child", "", &target.Info{TargetID: "w", Type: kind, URL: "https://cross-origin.test/worker.js"}, send)
			} else {
				child := g.attachRenderTarget("child", "main", &target.Info{BrowserContextID: "c", TargetID: "frame", Type: "iframe"}, send)
				if kind != "unready" {
					close(child.ready)
				} else {
					cancel()
				}
			}
			err := g.sealChildren(ctx, "c", "page")
			switch kind {
			case "ready":
				require.NoError(t, err)
				require.Equal(t, 1, observed)
			case "channel":
				require.NoError(t, err)
				require.Equal(t, 1, observed)
				require.True(t, g.refuseConnection("c"))
				g.mode = crawlsafe.Breakable
				require.False(t, g.refuseConnection("c"))
			default:
				require.ErrorIs(t, err, errSealIncomplete)
			}
		})
	}
}

func TestStates_RenderStructuredWitness(t *testing.T) {
	const anchor = `ancestor([type="button"])`
	const id = anchor + ".attr.data-x"
	v := designlib.VariantStates{Dims: []designlib.Dimension{{
		Anchor: anchor, ID: id, Kind: "context", Values: []string{"absent", "=a=b"}, Confidence: "high",
	}}}
	w := designlib.StateWitness{
		Confidence: "medium",
		All:        []designlib.StateAssignment{{ID: id, Value: "=a=b"}},
		Contexts:   map[string]designlib.ContextPath{id: {Combinator: "child", Path: ":scope > *"}},
		At:         []string{"@media (hover)"}, Media: []designlib.MediaCondition{{Query: "(hover)"}},
	}
	s, ok := witnessState(v, w, nil)
	require.True(t, ok)
	require.Equal(t, designlib.NewAssignment(designlib.StatePair(id, "=a=b")), s.assignment)
	require.Equal(t, []renderChange{{Anchor: anchor, Path: ":scope > *", Kind: "attr", Name: "data-x", Operation: "=", Value: "a=b"}}, s.changes)
	require.Equal(t, w.Media, s.media)
	w.AtTruncated = true
	s, ok = witnessState(v, w, nil)
	require.True(t, ok)
	require.True(t, s.invalid)
	w.AtTruncated = false
	w.Confidence = "low"
	_, ok = witnessState(v, w, nil)
	require.False(t, ok)
}

func TestStates_RenderWidthIntersection(t *testing.T) {
	const compound = "(width >= 400px) and (width < 600px)"
	lo, hi := widthBounds("(min-width: 300px)")
	require.Equal(t, 300, lo)
	require.Equal(t, 10000, hi)
	require.Equal(t, 599, renderWidth(compound))
	require.Equal(t, 1280, renderWidth("width > 0"))
	require.Zero(t, renderWidth("width > 2"))
	for _, values := range [][]string{{compound}, {"width >= 400px", "width < 600px"}} {
		v := designlib.VariantStates{Dims: []designlib.Dimension{{Anchor: "media", Kind: "media", ID: "media.width", Values: values}}}
		w := designlib.StateWitness{Confidence: "high"}
		for _, x := range values {
			w.All = append(w.All, designlib.StateAssignment{ID: "media.width", Value: x})
		}
		s, ok := witnessState(v, w, nil)
		require.True(t, ok)
		require.False(t, s.contradictory)
		require.Equal(t, designlib.NewAssignment("media.width="+compound), s.assignment)
		require.Equal(t, []designlib.MediaCondition{{Query: compound}}, s.media)
	}
}

func TestStates_RenderRuleContextOrder(t *testing.T) {
	container, ok := ruleContext(&css.Rule{ContainerQueries: []*css.ContainerQuery{{Name: "card", Text: "card\t\n(width > 2px)"}}})
	require.True(t, ok)
	require.Equal(t, []string{"@container card (width > 2px)"}, container)
	r := &css.Rule{Media: []*css.Media{{Text: "screen", Source: css.MediaSourceMediaRule}, {Text: "print", Source: css.MediaSourceImportRule}, {Text: "screen", Source: css.MediaSourceLinkedSheet}}, Supports: []*css.Supports{{Text: "(display: grid)"}}}
	for _, order := range [][]css.RuleType{nil, {css.RuleTypeMediaRule}, {css.RuleTypeMediaRule, css.RuleTypeMediaRule}} {
		r.RuleTypes = order
		_, ok := ruleContext(r)
		require.False(t, ok)
	}
	r.RuleTypes = []css.RuleType{css.RuleTypeMediaRule, css.RuleTypeSupportsRule}
	at, ok := ruleContext(r)
	require.True(t, ok)
	require.Equal(t, []string{"@supports (display: grid)", "@media screen"}, at)
	r.RuleTypes = append(r.RuleTypes, css.RuleTypeMediaRule)
	withSheet, ok := ruleContext(r)
	require.True(t, ok)
	require.Equal(t, at, withSheet)
	require.Equal(t, `.a [data-x="a  b"]`, cssWhitespace(".a\n\t[data-x=\"a  b\"]"))
	rules := []designlib.MatchedRule{{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".x"}, {RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".x"}}
	require.True(t, canonicalValid(rules, 1))
	rules[0].At = []string{strings.Repeat("a", 201)}
	require.False(t, canonicalValid(rules, 1))
	rules[0].At = nil
	rules[1].Selector = strings.Repeat("a", designlib.MaxSelectorLen+1)
	require.False(t, canonicalValid(rules, 1))
}

func TestStates_RenderOpenReasons(t *testing.T) {
	for err, want := range map[error]string{
		context.DeadlineExceeded: "navigation timeout", chromedp.ErrPollingTimeout: "ready timeout",
		context.Canceled: "crawl browser stopped", io.ErrClosedPipe: io.ErrClosedPipe.Error(), errSealIncomplete: "seal incomplete",
	} {
		require.Equal(t, want, renderSetupReason(t.Context(), err))
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	require.Equal(t, "cancelled", renderSetupReason(ctx, io.ErrClosedPipe))
	e := designlib.Evidence{Render: "pure", Shot: "pending"}
	finalizeEvidence(&e, "not_rendered: seal incomplete")
	require.Empty(t, e.Shot)
}

func TestStates_SealRacingMembership(t *testing.T) {
	for _, kind := range []string{"iframe", "shared_worker", "service_worker", "component", "unknown", "cancel"} {
		t.Run(kind, func(t *testing.T) {
			g := guardedCrawl("http://app.test", nil, nil)
			g.seal("context", func(string, string) {})
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var child []string
			var send guardSend
			flushes := 0
			send = func(session, method string, _ any, _ *target.Info, done func() error) error {
				if session == "child" {
					child = append(child, method)
				}
				if session == "main" && method == "Runtime.getIsolateId" {
					flushes++
					if flushes == 2 {
						info := &target.Info{BrowserContextID: "context", TargetID: "child", Type: kind}
						if kind == "component" {
							info.Type = "service_worker"
							info.URL = "chrome-extension://component/background.js"
						}
						if kind == "unknown" {
							info.BrowserContextID = ""
							info.Type = "shared_worker"
							info.URL = "https://elsewhere.test/code.js"
						}
						if kind == "cancel" {
							cancel()
						}
						close(g.attachRenderTarget("child", "", info, send).ready)
					}
				}
				return done()
			}
			close(g.attachRenderTarget("main", "", &target.Info{BrowserContextID: "context", TargetID: "main", Type: "page"}, send).ready)
			err := g.sealChildren(ctx, "context", "main")
			if kind == "unknown" || kind == "cancel" {
				require.ErrorIs(t, err, errSealIncomplete)
				return
			}
			if kind != "iframe" && kind != "component" {
				require.ErrorIs(t, err, errUnsupportedWorker)
				require.Empty(t, child)
				return
			}
			require.NoError(t, err)
			require.Equal(t, []string{"Network.emulateNetworkConditions", "Network.setBypassServiceWorker", "Runtime.getIsolateId"}, child)
		})
	}
}

func TestStates_RenderActiveSheetEvents(t *testing.T) {
	p := &renderPage{renderSession: &renderSession{}}
	p.listen(&css.EventStyleSheetAdded{Header: &css.StyleSheetHeader{StyleSheetID: "app"}})
	require.True(t, p.sheetsChanged.Swap(false))
	// Blink's synthetic inline style IDs and detached parser sheets have
	// no styleSheetAdded. Inline writes are checked by the DOM observer.
	p.listen(&css.EventStyleSheetChanged{StyleSheetID: "inline"})
	require.False(t, p.sheetsChanged.Swap(false))
	p.listen(&css.EventStyleSheetChanged{StyleSheetID: "app"})
	require.True(t, p.sheetsChanged.Swap(false))
	p.listen(&css.EventStyleSheetRemoved{StyleSheetID: "app"})
	require.True(t, p.sheetsChanged.Swap(false))
	p.listen(&css.EventStyleSheetAdded{})
	require.True(t, p.sheetOverflow.Load())
}

func TestStates_SealWaitsForAttachment(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := guardedCrawl("http://app.test", nil, nil)
		g.seal("ctx", func(string, string) {})
		send := func(_, _ string, _ any, _ *target.Info, done func() error) error { return done() }
		main := g.attachRenderTarget("main", "", &target.Info{BrowserContextID: "ctx", TargetID: "page", Type: "page"}, send)
		close(main.ready)
		child := g.attachRenderTarget("child", "main", &target.Info{BrowserContextID: "ctx", TargetID: "frame", Type: "iframe"}, send)
		result := make(chan error, 1)
		go func() { result <- g.sealChildren(t.Context(), "ctx", "page") }()
		synctest.Wait()
		require.Empty(t, result)
		close(child.ready)
		require.NoError(t, <-result)
		require.True(t, child.sealed.Load())

		// The same deadline bounds setup as well as CDP acknowledgements.
		pending := g.attachRenderTarget("pending", "main", &target.Info{BrowserContextID: "ctx", TargetID: "worker", Type: "worker"}, send)
		started := time.Now()
		require.ErrorIs(t, g.sealChildren(t.Context(), "ctx", "page"), errSealIncomplete)
		require.Equal(t, 5*time.Second, time.Since(started))
		require.False(t, pending.sealed.Load())
	})
}

func TestStates_RenderEvidenceBudgetFallback(t *testing.T) {
	a := designlib.NewAssignment("self.class.is-on=on")
	w := &designlib.MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".is-on"}
	for range 64 {
		w.At = append(w.At, strings.Repeat(">", 200))
	}
	e := designlib.Evidence{Assignment: a, Key: a.LogicalKey(), Origin: "rendered", Reachable: "unknown",
		Example: designlib.ExampleIdentity{Route: "/", Selector: "#b", Family: "01234567", BaseFP: "12345678"},
		Render:  "not_rendered: rule not matched", Witness: w}
	finalizeEvidence(&e)
	require.Equal(t, "not_rendered: evidence budget", e.Render)
	require.Contains(t, e.Diagnostics, "not_rendered: rule not matched")
	require.True(t, e.FitsStorage())
	g := designlib.NewStateGraph()
	g.Add(e)
	require.Len(t, g.Evidence, 1)
	require.Equal(t, 1, g.Skipped[e.Example.Family].NotRendered["evidence budget"])
}

func TestStates_RenderEmptyPlan(t *testing.T) {
	st, err := designlib.Open(t.TempDir())
	require.NoError(t, err)
	st.BeginCrawl([]string{"/"}, true)
	st.AddWithStates(designlib.PageObs{V: 1, URL: "/"}, time.Now(), &designlib.StatesPage{Version: designlib.StatesVersion, Variants: []designlib.VariantStates{{Family: "01234567", FP: "12345678", Examples: 1}}})
	states, _ := st.RenderInputs()
	require.NotEmpty(t, states.Families)
	v := designVisitor{store: st}
	require.NoError(t, v.renderStates(t.Context(), nil))
	require.Nil(t, st.StateGraph())
	require.Equal(t, "no eligible states", stateGraphReason(st.StateGraph()))
}

func TestStates_RenderNeedsSetup(t *testing.T) {
	for _, x := range []designlib.Example{{Persona: "member"}, {Fixture: "seed"}} {
		x.Sel = "#save"
		x.Route = "/"
		input := renderSummary{
			components: []designlib.Component{{Family: "01234567", Variants: []designlib.Variant{{FP: "12345678", Example: x}}}},
			states:     designlib.StatesSummary{Families: []designlib.FamilyStates{{Family: "01234567", Variants: []designlib.VariantStates{{FP: "12345678", Examples: 1}}}}},
		}
		plan := planS2(input)
		require.Len(t, plan, 1)
		r := stateRenderer{visitor: &designVisitor{}, guard: guardedCrawl("http://app.test", nil, nil)}
		e := r.renderBundle(t.Context(), plan[0])[0]
		require.Equal(t, x.Persona, e.Example.Persona)
		require.Equal(t, x.Fixture, e.Example.Fixture)
		require.Equal(t, "not_rendered: needs setup", e.Render)
		require.True(t, e.FitsStorage())
	}
}

func TestStates_RenderUnmeasuredReason(t *testing.T) {
	g := designlib.NewStateGraph()
	g.Evidence = []designlib.Evidence{{Render: "impure: container resize"}}
	require.Equal(t, "no states measured", stateGraphReason(g))
	require.Equal(t, 16.0, shotPadding(map[string]string{"outline-style": "none", "outline-width": "3px", "outline-offset": "42px"}))
}

func TestStates_SealWorkerAcknowledgement(t *testing.T) {
	for _, installed := range []bool{false, true} {
		g := guardedCrawl("http://app.test", nil, nil)
		id := cdp.BrowserContextID("render")
		g.rendering.Store(id, new(renderStatus))
		g.seal(id, func(string, string) {})
		socket := &scriptedGuardSocket{events: []string{
			`{"method":"Target.attachedToTarget","params":{"sessionId":"w","targetInfo":{"type":"worker","targetId":"w","browserContextId":"render"},"waitingForDebugger":true}}`,
		}}
		for i := 2; i <= 6; i++ {
			socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"result":{}}`, i))
		}
		socket.events = append(socket.events, fmt.Sprintf(`{"id":7,"result":{"result":{"value":%t}}}`, installed))
		socket.events = append(socket.events, `{"id":8,"result":{}}`)
		err := g.serve(socket, "root", make(chan struct{}))
		if installed {
			require.ErrorIs(t, err, io.EOF)
			require.Contains(t, socket.sent[7], "Log.enable")
			require.Contains(t, socket.sent[8], "__agntSealChannels()")
		} else {
			require.ErrorIs(t, err, io.EOF)
			require.ErrorIs(t, g.sealChildren(t.Context(), id, "w"), errSealIncomplete)
		}
		require.False(t, g.session("w").isReady())
		require.NotContains(t, strings.Join(socket.sent, "\n"), "Runtime.runIfWaitingForDebugger")
	}
}

func TestStates_SelectorEscapeAndHitCoordinates(t *testing.T) {
	for _, escape := range []string{"\\31 ", "\\000031 ", "\\A0\r\n", "\\a\t"} {
		prefix := "." + escape
		require.Equal(t, prefix+" .btn", cssWhitespace(prefix+"   .btn"))
		require.NotEqual(t, cssWhitespace(prefix+".btn"), cssWhitespace(prefix+" .btn"))
	}
	require.Equal(t, ".\\1234567 .btn", cssWhitespace(".\\1234567   .btn"))
	x, ok := hitCoordinate(10.2, 1, 0.25)
	require.True(t, ok)
	require.Equal(t, int64(11), x)
	_, ok = hitCoordinate(10.2, 0.5, 0.5)
	require.False(t, ok)
}

func TestStates_RenderDiagnosticLimit(t *testing.T) {
	a := designlib.NewAssignment("self.class.a=on")
	e := designlib.Evidence{Example: designlib.ExampleIdentity{Family: testFamily, BaseFP: testFamily, Route: "/", Selector: "#b"}, Origin: "rendered", Reachable: "unknown", Assignment: a, Key: a.LogicalKey(), Render: "not_rendered: covered", Witness: &designlib.MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".a"}, Env: designlib.Environment{Media: map[string]string{"hover": "hover"}}}
	for i := range 16 {
		e.Diagnostics = append(e.Diagnostics, fmt.Sprintf("impure: reason %d", i))
		e.MatchedRules = append(e.MatchedRules, designlib.MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: strings.Repeat(">", 200)})
	}
	// Refusal cleanup precedes sizing. Discarded matched rules must
	// never displace the actual reason or the last diagnostic.
	refused := e
	finalizeEvidence(&refused)
	require.Equal(t, "not_rendered: covered", refused.Render)
	require.Empty(t, refused.MatchedRules)
	require.Len(t, refused.Diagnostics, 16)
	require.Equal(t, "impure: reason 15", refused.Diagnostics[15])
	require.True(t, refused.FitsStorage())

	e.Render = "impure: page mutated"
	finalizeEvidence(&e)
	require.Equal(t, "not_rendered: evidence budget", e.Render)
	require.Len(t, e.Diagnostics, 16)
	require.Equal(t, "impure: page mutated", e.Diagnostics[0])
	require.NotNil(t, e.Witness)
	require.Equal(t, "hover", e.Env.Media["hover"])
	require.True(t, e.FitsStorage())
}

func TestStates_InvalidWitnessAccounting(t *testing.T) {
	in := compoundInput()
	in.states.RuleKeys = []string{"sheet.2"}
	v := &in.states.Families[0].Variants[0]
	for _, mutate := range []func(*designlib.StateWitness){
		func(w *designlib.StateWitness) { w.All = nil },
		func(w *designlib.StateWitness) { w.All[1].ID = "self.class.missing" },
		func(w *designlib.StateWitness) { w.All[1].Value = "missing"; w.AtTruncated = true },
		func(w *designlib.StateWitness) { w.Rule = 42 },
		func(w *designlib.StateWitness) { w.SelectorIndex = -1 },
	} {
		w := v.Witnesses[0]
		w.All = slices.Clone(w.All)
		mutate(&w)
		v.Witnesses = append(v.Witnesses, w)
	}
	low := v.Witnesses[0]
	low.Confidence = "low"
	v.Witnesses = append(v.Witnesses, low)
	s2 := planS2(in)
	require.Len(t, s2, 2)
	require.Equal(t, 5, s2[1].invalidWitnesses)
	require.Equal(t, "sheet.2", s2[0].states[1].witness.RuleKey)
	plan := planStates(in, nil)
	require.Equal(t, 5, refusedPlan(t, plan).Skipped[testFamily].InvalidWitnesses)
}

func TestStates_SealWorkerException(t *testing.T) {
	g := guardedCrawl("http://app.test", nil, nil)
	g.rendering.Store(cdp.BrowserContextID("c"), new(renderStatus))
	g.seal("c", func(string, string) {})
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Target.attachedToTarget","params":{"sessionId":"w","targetInfo":{"type":"worker","targetId":"w","browserContextId":"c"},"waitingForDebugger":true}}`,
	}}
	for i := 2; i <= 6; i++ {
		socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"result":{}}`, i))
	}
	socket.events = append(socket.events, `{"id":7,"result":{"result":{"value":true}}}`, `{"id":8,"result":{}}`, `{"id":9,"result":{"result":{"value":true},"exceptionDetails":{}}}`)
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.ErrorIs(t, g.sealChildren(t.Context(), "c", "w"), errSealIncomplete)
	require.False(t, g.session("w").isReady())
	require.NotContains(t, strings.Join(socket.sent, "\n"), "Runtime.runIfWaitingForDebugger")
}

func TestStates_RenderTaintedBase(t *testing.T) {
	for _, reason := range []string{"impure: page mutated", "impure: unstable pixels", "impure: the page made a request"} {
		r := stateRenderer{visitor: &designVisitor{}, base: renderSample{evidence: designlib.Evidence{Render: reason, Longhands: map[string]string{"color": "red"}}, png: []byte{1}, sheetDigest: "sheet", baseDigest: "digest"}}
		b := Bundle{states: []renderState{{assignment: designlib.NewAssignment("a=b")}}}
		e := r.renderBundle(t.Context(), b)[0]
		require.Equal(t, "not_rendered: baseline unavailable", e.Render)
		require.Contains(t, e.Diagnostics, reason)
		r.base.evidence.Render = "not_rendered: not visible"
		r.base.evidence.Diagnostics = []string{reason}
		require.False(t, r.base.usable())
	}
}

// A mismatch that does not say what differed cannot be traced afterwards.
func TestStates_BaselineDifferencesNameEachPart(t *testing.T) {
	sample := func(change func(*renderSample)) renderSample {
		s := renderSample{sheetDigest: "sheet", baseDigest: "page", evidence: designlib.Evidence{
			MatchedRules: []designlib.MatchedRule{{Source: "sheet.0", Selector: ".btn"}},
			Longhands:    map[string]string{"color": "red", "width": "10px"},
			PadRect:      designlib.Rect{W: 32, H: 32}, Subject: designlib.Rect{W: 2, H: 2},
		}}
		change(&s)
		return s
	}
	base := sample(func(*renderSample) {})
	require.Empty(t, base.differences(sample(func(*renderSample) {})))
	for _, tc := range []struct {
		want   string
		change func(*renderSample)
	}{
		{"page styles", func(s *renderSample) { s.baseDigest = "other" }},
		{"style sheets", func(s *renderSample) { s.sheetDigest = "other" }},
		{"matched rules (1, now 0)", func(s *renderSample) { s.evidence.MatchedRules = nil }},
		{`1 properties: color "red", now "blue"`, func(s *renderSample) { s.evidence.Longhands["color"] = "blue" }},
		{`1 properties: width "10px", now ""`, func(s *renderSample) { delete(s.evidence.Longhands, "width") }},
		{"captured area", func(s *renderSample) { s.evidence.PadRect.X = 1 }},
		{"element box", func(s *renderSample) { s.evidence.Subject.X = 1 }},
	} {
		got := base.differences(sample(tc.change))
		require.Len(t, got, 1, tc.want)
		require.Contains(t, got[0], "not_rendered: baseline differs: "+tc.want)
	}
	// The store refuses evidence with a longer reason.
	long := base.differences(sample(func(s *renderSample) { s.evidence.Longhands["color"] = strings.Repeat("x", 5000) }))
	require.Len(t, long, 1)
	require.LessOrEqual(t, len(long[0]), 214)
	require.Equal(t, long[0], designlib.StateText(long[0], 214))
}

func TestStates_RenderRuleAttribution(t *testing.T) {
	original := designlib.MatchedRule{RuleKey: "key", Source: "sheet.0", Selector: ".btn", SourceFile: "app.css", Line: 9, Declarations: []designlib.Declaration{{Value: strings.Repeat("x", designlib.MaxEvidenceBytes)}}}
	e := designlib.Evidence{Render: "pure", MatchedRules: []designlib.MatchedRule{original}}
	finalizeEvidence(&e)
	require.Equal(t, "pure", e.Render)
	require.Empty(t, e.MatchedRules[0].Declarations)
	require.True(t, sameRuleIdentity(e.MatchedRules, []designlib.MatchedRule{original}))
	e.MatchedRules[0].Source = "sheet.1"
	require.False(t, sameRuleIdentity(e.MatchedRules, []designlib.MatchedRule{original}))
}

func TestStates_RenderRefusalRoundTrip(t *testing.T) {
	a := designlib.NewAssignment("self.keyboard-focus=on")
	rule := designlib.MatchedRule{RuleKey: "rule", Source: "inline:fixture:0.0", Selector: ".btn"}
	e := designlib.Evidence{Assignment: a, Key: a.LogicalKey(), Origin: "rendered", Reachable: "unknown", Example: designlib.ExampleIdentity{Family: "12345678", BaseFP: "11223344", Route: "/", Selector: ".btn"}, Render: "pure", Measurement: &designlib.StateMeasurement{Width: 30}, Subject: designlib.Rect{W: 2, H: 2}, PadRect: designlib.Rect{W: 32, H: 32}, Shot: "shot", Clamped: []string{"top"}, Longhands: map[string]string{"color": "red"}, MatchedRules: []designlib.MatchedRule{rule}, Witness: &rule, CanonicalWitness: &rule}
	finalizeEvidence(&e, "not_rendered: screenshot failed")
	require.True(t, e.FitsStorage())
	dir := t.TempDir()
	store, err := designlib.Open(dir)
	require.NoError(t, err)
	g := designlib.NewStateGraph()
	g.Add(e)
	require.NoError(t, store.SetStateGraph(g))
	require.NoError(t, store.Save())
	store, err = designlib.Open(dir)
	require.NoError(t, err)
	got := store.StateGraph().Evidence[0]
	require.Equal(t, "not_rendered: screenshot failed", got.Render)
	require.Equal(t, e, got)
	require.Empty(t, got.Measurement)
	require.Empty(t, got.MatchedRules)
	require.Empty(t, got.CanonicalWitness)
	require.Empty(t, got.Longhands)
	require.Empty(t, got.Shot)
	require.Empty(t, got.Clamped)
	require.Zero(t, got.Subject)
	require.Zero(t, got.PadRect)
	require.NotNil(t, got.Witness)
}

func TestStates_RenderPlanFirstRoute(t *testing.T) {
	c := designlib.Component{Family: "01234567"}
	for _, x := range []designlib.Example{{Route: "/z", Sel: "#first"}, {Route: "/a", Sel: "#z"}, {Route: "/a", Sel: "#a"}} {
		c.Variants = append(c.Variants, designlib.Variant{FP: "12345678", Example: x})
	}
	plan := planS2(renderSummary{components: []designlib.Component{c}, states: designlib.StatesSummary{Families: []designlib.FamilyStates{{Family: c.Family, Variants: []designlib.VariantStates{{FP: "12345678", Examples: 3}}}}}})
	require.Len(t, plan, 1)
	require.Equal(t, "/a", plan[0].example.Route)
	require.Equal(t, "#a", plan[0].example.Selector)
}

func TestStates_SealUnowned(t *testing.T) {
	for _, kind := range []string{"page", "iframe", "worker", "other"} {
		g := guardedCrawl("http://app.test", nil, nil)
		var seen []string
		g.seal("ctx", func(_, rt string) { seen = append(seen, rt) })
		socket := &scriptedGuardSocket{events: []string{
			fmt.Sprintf(`{"method":"Target.attachedToTarget","params":{"sessionId":"s","targetInfo":{"targetId":"x","type":%q}}}`, kind),
			`{"method":"Fetch.requestPaused","sessionId":"s","params":{"requestId":"1","resourceType":"Image","request":{"url":"http://app.test/a","method":"GET"}}}`,
		}}
		require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
		require.Contains(t, socket.sent[len(socket.sent)-1], "BlockedByClient")
		require.Equal(t, []string{"unattributed request"}, seen)
		seal, _ := g.sealed.Load(cdp.BrowserContextID("ctx"))
		require.True(t, seal.(*renderSeal).uncertain.Load())
	}
}

func TestStates_RenderPixelRefusal(t *testing.T) {
	j := stateJob{partners: []partner{{record: designlib.Evidence{Render: "pure"}, shot: []byte("bad")}}, equal: map[int]bool{}}
	for _, pair := range []string{"self.keyboard-focus=on", "self.pseudo.hover=on"} {
		e := designlib.Evidence{Assignment: designlib.NewAssignment(pair), Render: "pure", Measurement: &designlib.StateMeasurement{}}
		j.inspect(nil, renderState{}, &e, []byte("different bad png"))
		require.Equal(t, "not_rendered: pixel comparison failed", e.Render)
		require.Nil(t, e.Measurement)
	}
}

func TestStates_SealWorkerCommandError(t *testing.T) {
	g := guardedCrawl("http://app.test", nil, nil)
	id := cdp.BrowserContextID("sealed")
	g.rendering.Store(id, new(renderStatus))
	g.seal(id, func(string, string) {})
	g.seal("other", func(string, string) {})
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Target.attachedToTarget","params":{"sessionId":"w","targetInfo":{"browserContextId":"sealed","targetId":"w","type":"worker"},"waitingForDebugger":true}}`,
	}}
	for i := 2; i <= 6; i++ {
		socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"result":{}}`, i))
	}
	socket.events = append(socket.events, `{"id":7,"result":{"result":{"value":true}}}`, `{"id":8,"result":{}}`, `{"id":9,"error":{"code":-32000,"message":"Worker exited"}}`,
		`{"method":"Target.detachedFromTarget","params":{"sessionId":"w"}}`,
		`{"method":"Target.attachedToTarget","params":{"sessionId":"o","targetInfo":{"browserContextId":"other","targetId":"p","type":"page"}}}`)
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Nil(t, g.session("w"))
	require.NotNil(t, g.session("o"))
	require.NotContains(t, strings.Join(socket.sent, ""), "Runtime.runIfWaitingForDebugger")
	seal, _ := g.sealed.Load(id)
	require.True(t, seal.(*renderSeal).uncertain.Load())
	other, _ := g.sealed.Load(cdp.BrowserContextID("other"))
	require.False(t, other.(*renderSeal).uncertain.Load())
}

func TestStates_SealInferredContext(t *testing.T) {
	g := guardedCrawl("http://app.test", nil, nil)
	g.seal("ctx", func(string, string) {})
	send := func(_, _ string, _ any, _ *target.Info, done func() error) error { return done() }
	close(g.attachRenderTarget("main", "", &target.Info{BrowserContextID: "ctx", TargetID: "p", Type: "page"}, send).ready)
	close(g.attachRenderTarget("child", "main", &target.Info{TargetID: "x", Type: "iframe"}, send).ready)
	require.ErrorIs(t, g.sealChildren(t.Context(), "ctx", "p"), errSealIncomplete)
}

func TestStates_R9LateEvents(t *testing.T) {
	g := guardedCrawl("http://app.test", nil, nil)
	var errors, channels int
	g.rendering.Store(cdp.BrowserContextID("c"), new(renderStatus))
	g.sealed.Store(cdp.BrowserContextID("c"), &renderSeal{console: func() { errors++ }, request: func(_, rt string) { require.Equal(t, unattributedRequest, rt); channels++ }})
	other := &renderSeal{console: func() { t.Fatal("unrelated console") }, request: func(string, string) { t.Fatal("unrelated request") }}
	g.sealed.Store(cdp.BrowserContextID("other"), other)
	g.attachRenderTarget("worker", "", &target.Info{Type: "worker", BrowserContextID: "c"}, nil)
	observe := func(method, params string) {
		g.observeConnection(guardEvent{Session: "worker", Method: method, Params: []byte(params)})
	}
	observe("Log.entryAdded", `{"entry":{"level":"error"}}`)
	require.Equal(t, 1, errors)
	g.detach("worker")
	observe("Log.entryAdded", `{"entry":{"level":"warning"}}`)
	observe("Log.entryAdded", `{"entry":{"level":"error"}}`)
	observe("Runtime.consoleAPICalled", `{"type":"error"}`)
	observe("Runtime.exceptionThrown", `{}`)
	observe("Network.webSocketCreated", `{"requestId":"ws"}`)
	observe("Network.requestWillBeSent", `{"requestId":"es","type":"EventSource"}`)
	observe("Network.webTransportCreated", `{"transportId":"wt"}`)
	require.Equal(t, 4, errors)
	require.Equal(t, 3, channels)
	child := g.attachRenderTarget("late", "worker", &target.Info{Type: "worker"}, nil)
	require.Equal(t, cdp.BrowserContextID("c"), child.id)
	require.False(t, other.uncertain.Load())
	g.observeConnection(guardEvent{Session: "unknown", Method: "Runtime.exceptionThrown"})
	require.True(t, other.uncertain.Load())
}

type textHitRecorder struct{ calls int }

func (x *textHitRecorder) Execute(_ context.Context, method string, _, _ any) error {
	if method == "DOM.getNodeForLocation" {
		x.calls++
	}
	return io.EOF
}

func TestStates_R9TextHit(t *testing.T) {
	r := new(textHitRecorder)
	p := renderPage{ctx: cdp.WithExecutor(t.Context(), r)}
	require.False(t, p.clearText(10.2, 20, .3, 8))
	require.False(t, p.clearText(10, 20.2, 8, .3))
	require.Zero(t, r.calls)
}

func TestStates_R9BaselineDigest(t *testing.T) {
	digest := func(attrs ...string) string { return baselineDigest(map[string]string{"width": "1px"}, attrs) }
	require.NotEmpty(t, digest())
	require.Equal(t, digest("class", "a", "data-state", "open"), digest("data-state", "open", "class", "a"))
	for _, name := range []string{"class", "aria-expanded", "data-state", "disabled", "id"} {
		require.NotEqual(t, digest(), digest(name, ""))
		require.NotEqual(t, digest(name, "a"), digest(name, "b"))
	}
	require.Empty(t, digest("class", strings.Repeat("a", 65537)))
}

func TestStates_SealBlockedSubmission(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		g := guardedCrawl("http://app.test", nil, nil)
		g.seal("ctx", func(string, string) {})
		release := make(chan struct{})
		defer close(release)
		send := func(_, _ string, _ any, _ *target.Info, done func() error) error {
			select {
			case <-release:
			case <-time.After(time.Minute):
			}
			return done()
		}
		main := g.attachRenderTarget("main", "", &target.Info{BrowserContextID: "ctx", TargetID: "page", Type: "page"}, send)
		close(main.ready)
		start := time.Now()
		require.ErrorIs(t, g.sealChildren(t.Context(), "ctx", "page"), errSealIncomplete)
		require.Equal(t, 5*time.Second, time.Since(start))
		require.False(t, main.sealed.Load())
	})
}

func TestStates_SealDetachBeforeWorkerSubmission(t *testing.T) {
	g := guardedCrawl("http://app.test", nil, nil)
	id := cdp.BrowserContextID("sealed")
	g.rendering.Store(id, new(renderStatus))
	g.seal(id, func(string, string) {})
	g.seal("other", func(string, string) {})
	socket := &scriptedGuardSocket{events: []string{
		`{"method":"Target.attachedToTarget","params":{"sessionId":"w","targetInfo":{"browserContextId":"sealed","targetId":"w","type":"worker"},"waitingForDebugger":true}}`,
	}}
	for i := 2; i <= 6; i++ {
		socket.events = append(socket.events, fmt.Sprintf(`{"id":%d,"result":{}}`, i))
	}
	socket.events = append(socket.events, `{"id":7,"result":{"result":{"value":true}}}`,
		`{"method":"Target.detachedFromTarget","params":{"sessionId":"w"}}`,
		`{"id":8,"result":{}}`)
	require.ErrorIs(t, g.serve(socket, "root", make(chan struct{})), io.EOF)
	require.Len(t, socket.sent, 8)
	seal, _ := g.sealed.Load(id)
	require.True(t, seal.(*renderSeal).uncertain.Load())
	other, _ := g.sealed.Load(cdp.BrowserContextID("other"))
	require.False(t, other.(*renderSeal).uncertain.Load())
}

func TestRenderR11ShotBudget(t *testing.T) {
	e := designlib.Evidence{Render: "pure", Shot: designlib.StateShotKey([]byte("shot")), Longhands: map[string]string{"color": ""},
		Origin: "rendered", Reachable: "unknown", Key: designlib.Assignment(nil).LogicalKey(),
		Example: designlib.ExampleIdentity{Family: "01234567", BaseFP: "12345678", Route: "/", Selector: "#save"},
		PadRect: designlib.Rect{W: 100, H: 100}, Env: designlib.Environment{Chrome: "test", ViewportW: 1280}}
	for _, prop := range requiredLonghands[:16] {
		e.Longhands[prop] = strings.Repeat("x", 960)
	}
	e.Longhands["color"] = ""
	raw, err := json.Marshal(e)
	require.NoError(t, err)
	e.Longhands["color"] = strings.Repeat(">", (designlib.MaxEvidenceBytes-len(raw))/6+1)
	finalizeEvidence(&e)
	require.Equal(t, "pure", e.Render)
	require.Empty(t, e.Shot)
	require.Equal(t, "shot budget", e.ShotUnavailable)
	require.True(t, e.FitsStorage())
}

// Edge noise between two shots earns another; a painted change does not.
func TestStates_StablePaint(t *testing.T) {
	// A soft vertical edge whose middle column takes the given grey.
	shot := func(edge uint8, spot bool) []byte {
		s := designlib.PreviewScale
		m := image.NewNRGBA(image.Rect(0, 0, 9*s, 9*s))
		for y := range 9 {
			for x := range 9 {
				v := uint8(255)
				if x < 4 {
					v = 0
				} else if x == 4 {
					v = edge
				}
				if spot && x == 7 && y == 4 {
					v = 0
				}
				for dy := range s {
					for dx := range s {
						m.Set(x*s+dx, y*s+dy, color.NRGBA{v, v, v, 255})
					}
				}
			}
		}
		var b bytes.Buffer
		require.NoError(t, png.Encode(&b, m))
		return b.Bytes()
	}
	a, b, painted := shot(100, false), shot(130, false), shot(100, true)
	for _, tc := range []struct {
		name   string
		shots  [][]byte
		want   []byte
		stable bool
		taken  int
	}{
		{"same", [][]byte{a, a}, a, true, 2},
		{"noise settles", [][]byte{a, b, b}, b, true, 3},
		{"noise never settles", [][]byte{a, b, a, b}, b, false, 4},
		{"painted once", [][]byte{a, painted, painted}, a, false, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			taken := 0
			got, stable, err := stablePaint(designlib.Rect{W: 9, H: 9}, func() ([]byte, error) {
				taken++
				return tc.shots[taken-1], nil
			})
			require.NoError(t, err)
			require.Equal(t, tc.stable, stable)
			require.Equal(t, tc.taken, taken)
			require.True(t, bytes.Equal(tc.want, got))
		})
	}
}

// Chrome 148 can dispose of a context and never report that its service
// worker detached. The confirmed disposal ends that context's sessions only.
func TestStates_RetireEndsSessionsOfTheDisposedContext(t *testing.T) {
	g := &renderSeals{sendGuard: func(_, _ string, _ any, _ *target.Info, done func() error) error { return done() }}
	attach := func(session string, id cdp.BrowserContextID) *renderTarget {
		g.rendering.Store(id, new(renderStatus))
		return g.attachRenderTarget(session, "", &target.Info{BrowserContextID: id, TargetID: target.ID(session), Type: "service_worker"}, g.sendGuard)
	}
	gone, live := attach("w1", "disposed"), attach("w2", "live")
	require.NoError(t, g.retire(t.Context(), "disposed"))
	select {
	case <-gone.detached:
	default:
		t.Fatal("the disposed context's worker is still attached")
	}
	require.Nil(t, g.session("w1"))
	select {
	case <-live.detached:
		t.Fatal("another context's worker was dropped")
	default:
	}
	require.Same(t, live, g.session("w2"))
	g.detach("w1") // a late report of the same detach is harmless
}
