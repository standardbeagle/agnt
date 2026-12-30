//go:build statewalk && linux

package daemon

import (
	"context"
	"fmt"

	"github.com/standardbeagle/agnt/internal/scope"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/statewalk/racedriver"
	goprocess "github.com/standardbeagle/go-cli-server/process"
)

// proxyConfigBinding binds proxy-config-race: the event loop handling a detected URL (actor loop), and a
// reload of the edited config (actor reload).
type proxyConfigBinding struct {
	path   string
	before configuredProxy // what a proxy made from the config before the edit is recorded with
	again  bool            // the loop dropped its proxy and read the config again
}

const proxyConfigWeb = "proxies {\n    web {\n        script \"dev\"\n        max-log-size %d\n    }\n}\n"

func (cb *proxyConfigBinding) reset(w *raceWorld, fixture string) proto.Reply {
	if fixture != "dev-running-url-detected" {
		return proto.Unsupported("fixture " + fixture)
	}
	*cb = proxyConfigBinding{}
	d := newDriverDaemon(w, DaemonConfig{})
	cb.path = normalizePath(w.root)
	id, url := makeProcessID(cb.path, "dev"), "http://localhost:18093"
	// The URL is tracked before the project has a config, so that nothing is created for it yet and the
	// reload has it to replay.
	dev, err := d.hub.ProcessManager().StartCommand(context.Background(), goprocess.ProcessConfig{
		ID: id, ProjectPath: cb.path, WorkingDir: cb.path, Command: "sh",
		Args: []string{"-c", "echo " + url + "; exec sleep 300"},
	})
	if err != nil {
		return racedriver.Fault("start dev: %v", err)
	}
	if !eventually(func() bool { d.urlTracker.scanProcess(dev); return len(d.urlTracker.GetURLs(id)) == 1 }) {
		return racedriver.Fault("the URL of dev was not tracked")
	}
	drainProxyEvents(w.t, d)

	writeConfig(w.t, cb.path, fmt.Sprintf(proxyConfigWeb, 111))
	if cb.before, err = cb.onDisk(d); err != nil {
		return racedriver.Fault("load the config: %v", err)
	}

	armAll("proxy.events.url.config", "proxy.events.url.registered", "reconcile.urls.replay")
	loop := newActor("loop", func() any {
		handled := make(chan struct{})
		d.proxyEvents <- ProxyEvent{Type: URLDetected, ScriptID: id, URL: url, Path: cb.path, process: dev, handled: handled}
		<-handled
		return nil
	})
	w.actors["loop"] = loop
	w.unblock = func() { loop.Finish(settleWindow) } // it holds scriptProxyCreation, which the reload waits for
	w.actors["reload"] = newActor("reload", func() any {
		_, err := d.ReconcileProjectConfig(context.Background(), cb.path)
		return err
	})
	if err := loop.advance("proxy.events.url.config"); err != nil {
		return racedriver.Fault("%v", err)
	}
	return proto.OK()
}

// onDisk is what a proxy made from the config now on disk is recorded with.
func (cb *proxyConfigBinding) onDisk(d *Daemon) (configuredProxy, error) {
	cfg, err := d.loadExecutionConfig(context.Background(), cb.path)
	if err != nil {
		return configuredProxy{}, err
	}
	return configuredProxy{name: "web", signature: proxySignature(cfg.Proxies["web"])}, nil
}

func (cb *proxyConfigBinding) perform(w *raceWorld, r proto.Request) proto.Reply {
	if r.Action == "edit" {
		writeConfig(w.t, cb.path, fmt.Sprintf(proxyConfigWeb, 222))
		return proto.Done(nil)
	}
	target := map[string]string{
		"createOld": "proxy.events.url.registered", "keep": "end", "drop": "proxy.events.url.config", "createNew": "end",
		"stopOld": "reconcile.urls.replay", "replay": "end", "nothingToDo": "end",
	}[r.Action]
	a := w.actors[r.Instance]
	if a == nil || target == "" {
		return racedriver.Fault("no binding for %s.%s %s", r.Machine, r.Action, r.Instance)
	}
	if err := a.advance(target); err != nil {
		return racedriver.Fault("%s: %v", r.Action, err)
	}
	if err, _ := a.result.(error); err != nil {
		return racedriver.Fault("%s: %v", r.Action, err)
	}
	cb.again = cb.again || r.Action == "drop"
	return proto.Done(nil)
}

func (cb *proxyConfigBinding) observe(w *raceWorld, machine, instance string) proto.Reply {
	switch machine {
	case "Disk":
		now, err := cb.onDisk(w.d)
		if err != nil {
			return racedriver.Fault("load the config: %v", err)
		}
		if now == cb.before {
			return racedriver.State("Old")
		}
		return racedriver.State("New")
	case "Reload":
		return racedriver.State(map[string]string{
			"": "Waiting", "reconcile.urls.replay": "Stopped", "end": "Done",
		}[w.actors["reload"].at])
	case "Loop":
		switch at := w.actors["loop"].at; {
		case at == "end":
			return racedriver.State("Finished")
		case at == "proxy.events.url.registered":
			return racedriver.State("Registered")
		case cb.again:
			return racedriver.State("ReadNew")
		}
		return racedriver.State("ReadOld")
	case "Proxy":
		ps := w.d.proxym.ListScoped(scope.Project(cb.path))
		if len(ps) == 0 {
			return racedriver.State("Absent")
		}
		if len(ps) > 1 {
			return racedriver.Fault("%d proxies run", len(ps))
		}
		made, _ := w.d.proxyConfigs.Load(ps[0].ID)
		if made == cb.before {
			return racedriver.State("OldConfig")
		}
		if now, err := cb.onDisk(w.d); err != nil || made != now {
			return racedriver.Fault("the proxy runs with %v, on disk is %v (%v)", made, now, err)
		}
		return racedriver.State("NewConfig")
	}
	return racedriver.Fault("no observation for %s %s", machine, instance)
}
