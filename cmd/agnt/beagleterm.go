package main

import (
	"context"
	"os"
	"time"

	"github.com/standardbeagle/go-cli-server/script"

	"github.com/standardbeagle/agnt/internal/beagleterm"
	"github.com/standardbeagle/agnt/internal/config"
	"github.com/standardbeagle/agnt/internal/daemonclient"
	"github.com/standardbeagle/agnt/internal/overlay"
	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/selflog"
)

// BeagleTerm mode of `agnt run`.
//
// When agnt runs inside a BeagleTerm terminal it keeps its own PTY wrapper
// (the only path that puts browser events into the agent's input) and also
// drives BeagleTerm's surfaces through beaglectl:
//
//   - autostarted proxies open in a BeagleTerm browser panel;
//   - the agent-activity monitor's working/idle state goes to the dock;
//   - each alert batch the canonical queue delivers raises a notification
//     and, when `mailbox` is set, is queued in that BeagleTerm mailbox;
//   - with `process-panes true`, each autostarted process gets a pane
//     following its output (`agnt monitor --types process --process <id>`).
//
// The alert mirror hangs off the queue's delivery callback, after dedup,
// batching and activity-defer, so it is not a second alert path.

// beagleDetect is the detection seam; tests replace it.
var beagleDetect = beagleterm.DetectFromOS

// beagleOptionsFromConfig maps the `.agnt.kdl` beagleterm block to the
// surfaces the bridge drives.
func beagleOptionsFromConfig(c *config.BeagleTermConfig) beagleterm.Options {
	return beagleterm.Options{
		BrowserPanel: c.BrowserPanelEnabled(),
		Activity:     c.ActivityEnabled(),
		Notify:       c.NotifyEnabled(),
		Mailbox:      c.MailboxAddress(),
		ProcessPanes: c.ProcessPanesEnabled(),
	}
}

// newBeagleBridge returns the session's BeagleTerm bridge, or nil when the
// integration is off or agnt is not inside BeagleTerm. A config that asks
// for BeagleTerm (`enabled true`) where it is unavailable says so; so does
// a BeagleTerm terminal without a usable beaglectl.
func newBeagleBridge(projectPath string) *beagleterm.Bridge {
	var bcfg *config.BeagleTermConfig
	if cfg, err := loadResolvedConfig(projectPath); err == nil && cfg != nil {
		bcfg = cfg.BeagleTerm
	}
	mode := bcfg.Mode()
	if mode == "off" {
		return nil
	}
	info, ok, err := beagleDetect()
	if !ok {
		switch {
		case err != nil:
			notifyUser(overlay.LevelWarn, "beagleterm integration off: %v", err)
			selflog.Record("beagleterm", "integration off: %v", err)
		case mode == "on":
			notifyUser(overlay.LevelWarn, "beagleterm { enabled true } but this terminal is not a BeagleTerm terminal (%s unset); integration off", beagleterm.EnvProcessID)
		}
		return nil
	}
	client := &beagleterm.Client{Info: info, Run: beagleterm.ExecRunner}
	return beagleterm.NewBridge(client, beagleOptionsFromConfig(bcfg), func(kind string, err error) {
		notifyUser(overlay.LevelWarn, "beagleterm %s failed: %v (further %s failures are not shown)", kind, err, kind)
		selflog.Record("beagleterm", "%s failed: %v", kind, err)
	})
}

// closeBeagleBridge reports idle and flushes queued calls, bounded so a hung
// beaglectl cannot hold the session open.
func closeBeagleBridge(b *beagleterm.Bridge) {
	if b == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	b.Close(ctx)
}

// beagleProxyURLs returns, in the order of names, the browser URL of each
// autostarted proxy in a PROXY LIST result. Autostart reports config names;
// the list carries daemon IDs (`<project>-<hash>:<name>`), so each name is
// mapped through the daemon's own ID scheme. Proxies the list does not know,
// or that have no URL, are skipped.
func beagleProxyURLs(list map[string]interface{}, projectPath string, names []string) []string {
	byID := map[string]string{}
	if entries, ok := list["proxies"].([]interface{}); ok {
		for _, e := range entries {
			m, ok := e.(map[string]interface{})
			if !ok {
				continue
			}
			id, _ := m["id"].(string)
			url, _ := m["url"].(string)
			if id != "" && url != "" {
				byID[id] = url
			}
		}
	}
	var urls []string
	for _, name := range names {
		if u := byID[script.MakeProcessID(projectPath, name)]; u != "" {
			urls = append(urls, u)
		}
	}
	return urls
}

// beagleProcessPaneArgv is the command a process pane runs: agnt's own event
// stream, filtered to one process's output lines.
func beagleProcessPaneArgv(agntPath, socketPath, processID string) []string {
	argv := []string{agntPath}
	if socketPath != "" {
		argv = append(argv, "--socket", socketPath)
	}
	return append(argv, "monitor", "--types", "process", "--process", processID)
}

// beagleOnAutostart opens the autostarted proxies in browser panels and,
// when enabled, a pane per autostarted process. Runs after
// displayAutostartResults has returned, so the handle's autostart lists are
// final.
func beagleOnAutostart(b *beagleterm.Bridge, handle *daemonSessionHandle, socketPath string) {
	if b == nil || handle == nil {
		return
	}
	opts := b.Options()
	if opts.BrowserPanel && len(handle.autostartProxies) > 0 {
		if hc := handle.currentClient(); hc != nil && handle.IsConnected() {
			var list map[string]interface{}
			err := hc.WithClient(func(c *daemonclient.Client) error {
				var err error
				list, err = c.ProxyList(protocol.DirectoryFilter{Directory: handle.projectPath})
				return err
			})
			if err != nil {
				notifyUser(overlay.LevelWarn, "beagleterm: could not list proxies to open in the browser panel: %v", err)
			}
			for _, u := range beagleProxyURLs(list, handle.projectPath, handle.autostartProxies) {
				b.OpenPanel(u)
			}
		}
	}
	if opts.ProcessPanes && len(handle.autostartScripts) > 0 {
		exe, err := os.Executable()
		if err != nil {
			notifyUser(overlay.LevelWarn, "beagleterm: process panes off: cannot resolve the agnt binary: %v", err)
			return
		}
		for _, name := range handle.autostartScripts {
			b.OpenPane(beagleProcessPaneArgv(exe, socketPath, script.MakeProcessID(handle.projectPath, name)))
		}
	}
}
