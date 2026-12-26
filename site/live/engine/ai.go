//go:build js && wasm

package main

import (
	"encoding/json"
	"net"
	"net/http"
	"path/filepath"
	"syscall/js"
	"time"

	"github.com/standardbeagle/agnt/internal/agentmsg"
	"github.com/standardbeagle/agnt/internal/incident"
	"github.com/standardbeagle/agnt/internal/proxy"
)

const session = "live"

// ai stands where the AI coding assistant would: it takes what agnt types for
// one and shows it to the visitor instead.
type ai struct {
	ps      *proxy.ProxyServer
	bus     *incident.MPSCBus
	swallow *incident.SwallowDetector
}

func tell(text string) {
	js.Global().Call("postMessage", map[string]any{"ai": text})
}

func (a *ai) start(ps *proxy.ProxyServer) error {
	a.ps = ps
	a.bus = incident.NewMPSCBus(nil)
	a.bus.AddSession(session, a.showOnPage, nil, func(text string, _ bool) error { tell(text); return nil })
	a.swallow = incident.NewSwallowDetector(2 * time.Second)
	ps.Logger().SetOnLogEntry(a.entry)
	go func() {
		for now := range time.Tick(time.Second) {
			for _, ev := range a.swallow.Sweep(now) {
				a.publish(ev)
			}
		}
	}()

	sock := filepath.Join(projectDir, "ai.sock")
	l, err := net.Listen("unix", sock)
	if err != nil {
		return err
	}
	go http.Serve(l, http.HandlerFunc(a.message))
	ps.SetOverlayEndpoint(sock)
	return nil
}

// message is what the visitor sent from agnt's panel, written as the AI reads it.
func (a *ai) message(w http.ResponseWriter, r *http.Request) {
	var ev agentmsg.Event
	if err := json.NewDecoder(r.Body).Decode(&ev); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	parts, err := agentmsg.FormatParts(ev, nil)
	if err != nil {
		http.Error(w, err.Error(), http.StatusRequestEntityTooLarge)
		return
	}
	for _, p := range parts {
		tell(p)
	}
}

func (a *ai) publish(ev incident.IncidentEvent) {
	ev.Ctx.SessionID = session
	a.bus.Publish(ev)
}

// entry turns the proxy's log into incidents the way the daemon does.
func (a *ai) entry(e proxy.LogEntry) {
	id, now := a.ps.ID, time.Now()
	switch {
	case e.Type == proxy.LogTypeHTTP && e.HTTP != nil:
		if e.HTTP.Chaos {
			if e.HTTP.StatusCode >= 400 {
				a.swallow.RecordInjected(id, e.HTTP.URL, e.HTTP.StatusCode, now)
				if e.HTTP.ChaosSwallowWatch {
					a.swallow.RecordFault(id, e.HTTP.URL, e.HTTP.StatusCode, now)
				}
			}
			return
		}
		if ev, ok := incident.FromHTTPEntry(*e.HTTP, id); ok {
			a.publish(ev)
		}
	case e.Type == proxy.LogTypeError && e.Error != nil:
		fault, answered := a.swallow.RecordAppError(id, now)
		ev := incident.FromFrontendError(*e.Error, id, e.FrameID)
		if answered && incident.ReportsInjectedFault(*e.Error, fault) {
			ev = incident.ChaosReported(ev, fault)
		}
		a.publish(ev)
	case e.Type == proxy.LogTypeCustom && e.Custom != nil && e.Custom.Data["chaos_feedback"] == true:
		a.swallow.RecordAppError(id, now)
	case e.Type == proxy.LogTypeDiagnostic && e.Diagnostic != nil:
		if ev, ok := incident.FromProxyDiagnostic(*e.Diagnostic, id); ok {
			a.publish(ev)
		}
	}
}

// showOnPage puts the page's own "your AI was told" card up.
func (a *ai) showOnPage(_ string, p incident.PingPayload) error {
	var items []proxy.AgentLoopItem
	for _, t := range p.Top {
		if t.Title == "" {
			continue
		}
		items = append(items, proxy.AgentLoopItem{
			Fingerprint: t.Fingerprint, Source: string(t.Source), Severity: string(t.Severity), Count: t.Count,
			Title: t.Title, Detail: t.Detail, Method: t.Method, Path: t.Path, Status: t.Status, Summary: t.Summary,
			FirstSeen: t.FirstSeen.UnixMilli(),
		})
	}
	if len(items) > 0 {
		a.ps.BroadcastAgentLoop(proxy.AgentLoopEvent{Kind: "incident", Delivery: "sent", Via: "stdin", Items: items})
	}
	return nil
}
