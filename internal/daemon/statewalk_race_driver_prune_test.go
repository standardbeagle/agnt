//go:build statewalk && linux

package daemon

import (
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
	"github.com/standardbeagle/agnt/internal/statewalk/racedriver"
	"github.com/standardbeagle/go-cli-server/script"
)

// autoRestartPruneBinding binds autorestart-prune-race: the monitor (actor m) of a crashed process that is
// not in the config, and autostart's prune of it (actor p), which has not begun.
type autoRestartPruneBinding struct{ crashedDev }

func (pb *autoRestartPruneBinding) reset(w *raceWorld, fixture string) proto.Reply {
	if fixture != "dev-crashed-relaunch-due" {
		return proto.Unsupported("fixture " + fixture)
	}
	if err := pb.start(w); err != nil {
		return racedriver.Fault("%v", err)
	}
	entry, err := w.d.scriptRegistry.Register("dev", pb.path, &script.Config{Run: "sleep 300"})
	if err != nil {
		return racedriver.Fault("register dev: %v", err)
	}
	if entry.ProcessID != pb.id {
		return racedriver.Fault("the entry of dev is for %s, not %s", entry.ProcessID, pb.id)
	}
	armAll("autostart.prune.locked")
	w.actors["p"] = newActor("p", func() any { w.d.pruneStaleScript(entry, pb.path); return nil })
	return proto.OK()
}

func (pb *autoRestartPruneBinding) perform(w *raceWorld, r proto.Request) proto.Reply {
	target := monitorTarget(r.Action)
	if r.Machine == "Prune" {
		target = map[string]string{"lock": "autostart.prune.locked", "skip": "end", "keep": "end", "prune": "end"}[r.Action]
	}
	a := w.actors[r.Instance]
	if a == nil || target == "" {
		return racedriver.Fault("no binding for %s.%s %s", r.Machine, r.Action, r.Instance)
	}
	if err := a.advance(target); err != nil {
		return racedriver.Fault("%s %s: %v", r.Action, r.Instance, err)
	}
	if cur, err := w.d.hub.ProcessManager().GetByPath(pb.id, pb.path); err == nil && cur != pb.old {
		pb.new = cur
	}
	return proto.Done(nil)
}

func (pb *autoRestartPruneBinding) observe(w *raceWorld, machine, instance string) proto.Reply {
	d := w.d
	switch machine {
	case "Gate":
		unlock, free := d.resourceOps.tryLock(procGateKey(pb.id, pb.path))
		if !free {
			return racedriver.State("Held")
		}
		unlock()
		return racedriver.State("Free")
	case "Registration":
		watched := d.autoRestarter.IsRegistered(pb.id)
		_, listed := d.scriptRegistry.Get("dev", pb.path)
		switch {
		case watched && listed:
			return racedriver.State("Registered")
		case !watched && !listed:
			return racedriver.State("Withdrawn")
		}
		return racedriver.Fault("dev is watched by auto-restart: %v, has a script entry: %v", watched, listed)
	case "Proc":
		cur, err := d.hub.ProcessManager().GetByPath(pb.id, pb.path)
		switch {
		case err != nil:
			return racedriver.State("None")
		case pidLive(cur.PID()):
			return racedriver.State("Running")
		}
		return racedriver.State("Exited")
	case "Monitor":
		return monitorState(w)
	case "Prune":
		return racedriver.State(map[string]string{
			"": "Found", "autostart.prune.locked": "Locked", "end": "Done",
		}[w.actors["p"].at])
	}
	return racedriver.Fault("no observation for %s %s", machine, instance)
}
