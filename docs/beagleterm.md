# BeagleTerm mode

When `agnt run` starts inside a [BeagleTerm](https://github.com/standardbeagle) terminal, it switches on its BeagleTerm mode on its own. agnt keeps its PTY wrapper, because typing into the agent's input is still the only way a browser event reaches a terminal agent. It also drives BeagleTerm's own surfaces through the `beaglectl` CLI that BeagleTerm ships:

| Surface | What agnt does | `beaglectl` call |
|---|---|---|
| Browser panel | Opens each autostarted proxy in a BeagleTerm browser panel. BeagleTerm forwards a localhost port of this host first, so this works from WSL and SSH hosts too. | `open --panel <proxy url>` |
| Activity dock | Copies agnt's agent-activity monitor to the dock (`working` while the agent prints, `idle` when it goes quiet). Sends `idle` when the session ends. | `activity report --state working\|idle` |
| Notifications | Raises a notification for every alert batch the queue delivers to the agent. The title gives the count and the body gives the first line. | `activity report --notify <text> --notify-title <title>` |
| Mailbox (opt-in) | Also queues each delivered batch, in full, in a BeagleTerm mailbox, for example a lead agent's pane. | `msg send <address> <text>` |
| Process panes (opt-in) | Opens an unfocused pane per autostarted process that follows its output. | `tmux split-window -d 'agnt monitor --types process --process <id>'` |

Code: `internal/beagleterm/` (detection, client, bridge) and `cmd/agnt/beagleterm.go` (session wiring).

## Detection

BeagleTerm mode is on when both of these hold:

1. `BEAGLE_PROCESS_ID` is set. BeagleTerm sets it in every terminal it hosts.
2. `beaglectl` is found. agnt looks on `PATH`, then through `BROWSER` (BeagleTerm sets `BROWSER=beaglectl` on Linux hosts), then in `~/.beagle-term/`.

A BeagleTerm terminal with no `beaglectl` reachable gets a one-line warning saying the integration is off.

## Configuration

```kdl
beagleterm {
    enabled true           // omit = auto-detect; true = expected (warn if unavailable); false = off
    browser-panel true     // open autostarted proxies in a browser panel (default true)
    activity true          // mirror working/idle to the dock (default true)
    notify true            // notification per delivered alert batch (default true)
    mailbox "%3"           // also queue delivered alerts here (default: none)
    process-panes false    // a pane per autostarted process (default false)
}
```

`mailbox` takes any BeagleTerm address: `%N` (a pane), a processId, `@N` (every pane in a window), or a unique name. An address starting with `-` or spanning lines is rejected when the config is parsed.

If you installed BeagleTerm's own agent hooks (`beaglectl hooks install claude`), they already report activity, and their `needs-input` is more precise than agnt's output-based working/idle. In that case set `activity false` so the two don't overwrite each other.

## Guarantees

- **One alert path.** The notification and mailbox copies hang off the canonical alert queue's delivery callback (`setupAlertScanner`'s `onDelivered`). They run after dedup, batching, activity-defer and the forwarding pause. BeagleTerm sees exactly what the agent saw, never a second stream (see the `messaging-queue` skill).
- **Never blocks the session.** Every `beaglectl` call runs on one background worker with a bounded queue (64) and a 5s timeout per call. A hung BeagleTerm drops updates instead of stalling the PTY. At session end the queue gets 2s to flush.
- **No silent failures.** The first failure of each kind (`open`, `activity`, `notify`, `mailbox`, `pane`, `queue`) is shown once through the overlay and recorded in the self-error log (`agnt hook log`). Later failures of the same kind are not repeated.
- **Untrusted text.** A delivered batch can carry page text from a publicly tunnelled proxy, labelled `untrusted` (AGENTS.md § Exposure posture). A `mailbox` recipient receives that label along with the text. Treat a mailbox fed from a public proxy as visitor-authored input.

## Status and resume messages

A program can tell its terminal what it is doing (OSC 7501) and which command brings it back (OSC 7577). `agnt run` stands between the agent and the terminal, so it treats the two differently. This does not need `beaglectl`; it works in any terminal that reads the sequences.

| Message | What `agnt run` does |
|---|---|
| Status (OSC 7501) | Passes the agent's reports and queries to the terminal, and the terminal's answer to the agent, unchanged. |
| Resume (OSC 7577) | Keeps the agent's report to itself and sends one of its own: `agnt run <agnt's flags> -- <the agent's command>`. Resuming it brings the agent back inside agnt. |

For resume messages agnt is a terminal of its own:

- The terminal hands agnt a secret in `OSC7577_TOKEN`. agnt takes it out of its environment at once, so no program it starts inherits it. The agent gets a different one, made for this session. Reports not signed with that are dropped.
- The arguments agnt adds to the agent's command (its prompt, a session MCP server) are left out of the report, because the next `agnt run` adds them again. Claude Code gets the prompt through `--append-system-prompt-file` when the terminal supports resuming: a report is made from Claude's command line and cannot hold a text of that length.
- agnt withdraws the command when the agent does, when the agent ends by itself and when you quit. After a SIGTERM, a SIGHUP or a lost terminal it stays, since that is when you want it.
- A command that does not fit in a report (8192 bytes, 64 arguments) is not offered.
- The agent has to report. Claude Code does so through BeagleTerm's plugin for it.
- Nothing is sent when agnt's output is not a terminal, or in the first-run setup.

**Windows:** agnt sends no resume messages there, and the agent gets no token. ConPTY stands between the agent and agnt and may swallow sequences it does not know. Status messages are not filtered by agnt, but arrive only if ConPTY lets them through; neither has been tested on Windows.

## Verified against a live BeagleTerm

The unit tests (`internal/beagleterm`, `cmd/agnt/beagleterm_test.go`) pin the exact `beaglectl` argv. On 2026-12-04 each call was also run by hand with `beaglectl` 0.1.0 from inside a BeagleTerm terminal, and each exited 0:

- `open --panel http://127.0.0.1:<port>/` opened a browser panel on a loopback page;
- `activity report --state working|idle` and `--status <text>` updated the dock;
- `activity report --notify <text> --notify-title <title>` (both flags together) raised the notification;
- `msg send <own processId> <text>` queued the message in that same terminal's own mailbox;
- `tmux split-window -d '<command>'` opened an unfocused pane and ran the quoted string through a shell (`$((2+3))` printed `5`).

## BeagleTerm features that would deepen the integration

These are proposals for the BeagleTerm side. Each one names the agnt workaround it would replace.

### 1. Deliver-when-ready typed messages → drop agnt's PTY wrapper

`msg send --typed` is refused unless the target is idle or needs-input. agnt has its own wrapper mainly to get "type this when the agent is ready" with Enter retries, and to watch the screen for that state. A `--when-ready` mode would queue the message and type it once the target is next `needs-input`/`idle`, retrying Enter until the input box clears. With that, agnt could run with no PTY wrapper at all (a later `agnt run --beagleterm` that execs the agent directly): no double PTY, no reserved status row, no repaint jiggle.

### 2. Terminal output subscription

agnt's activity monitor, alert scanner and output-tap all read the agent's output stream. A subscription such as `beaglectl term watch <id> --json`, streaming screen deltas, cursor rows and state changes, would let agnt run those consumers without owning the PTY. It is the other half of proposal 1.

### 3. Structured status badges in the tab or dock

agnt reserves the bottom terminal row for its indicator (proxy/process state, alert count). A small API such as `beaglectl activity report --badge key=value --badge-action key=<cmd>` would let agnt show "2 errors · web ✓ · api ✗" in BeagleTerm's own chrome with click actions, and give the agent its full screen back.

### 4. Virtual (read-only) terminals fed by a stream

Process panes currently run `agnt monitor` in a tmux pane, which costs a shell and an agnt process per dev server. A `beaglectl term create --title web --readonly --from-stdin` (or a socket endpoint) would let the agnt daemon stream each managed process's output into a named, grouped BeagleTerm terminal. Those terminals would be searchable and scrollable, and could be closed without killing the process.

### 5. Browser panel telemetry for agnt

agnt captures page errors, network and interactions by injecting a script through its reverse proxy. BeagleTerm's panel already has `console` and `network` verbs. A push subscription (`beaglectl browser watch --panel <id> --json`) would let agnt record panel telemetry for pages it can't proxy, such as third-party OAuth pages or `file://` builds. A "send element to agent" context-menu item in the panel could also call agnt's `__devtool` selection.

### 6. Port-forward and panel lifecycle events

When BeagleTerm forwards a port from a WSL/SSH host, agnt can't learn the forwarded URL. A forward event (or `beaglectl open --json` returning the forwarded URL) would let agnt print the URL the user actually sees, and reopen the panel when a proxy restarts on a new port.

### 7. Capability probe

`beaglectl capabilities --json` (version, verbs, and whether a session server is reachable) would let agnt choose features up front instead of learning from failed calls, and show a single clear "BeagleTerm session server not reachable" message.

### 8. Session-server discovery

In a terminal where `TMUX` pointed at the BeagleTerm shim and `/run/user/<uid>/beagle-term/session-server.sock` existed, `beaglectl` looked only for `local-server.info` and `BEAGLE_DAEMON_SOCKET` and failed. Exporting `BEAGLE_DAEMON_SOCKET` into every hosted terminal, or falling back to `session-server.sock`, would make every integration above reliable. This is a bug report as much as a feature request.

### 9. Widgets for agnt data

BeagleTerm renders widgets (tables, git panels) whose data it can read back. Letting an external process register a widget (`beaglectl widget publish agnt.incidents --json -`) would give agnt's incident list, proxy table and process table a native, clickable home in the window.

### 10. Refresh the environment when Windows announces a change

On Windows the session server (`BeagleTerm.SessionServer.dll --local`) keeps the environment it started with. Seen on a tablet on 2026-11-25: the user PATH had since gained `%USERPROFILE%\.local\bin`, `AppData\Roaming\npm` and `.dotnet\tools`, but every terminal still got the old PATH. `agnt run claude` then could not find `claude`. agnt now works around this by re-reading the registry PATH when a lookup fails (`refreshProcessPATH`, `cmd/agnt/resolve_windows.go`). The real fix belongs in BeagleTerm: listen for `WM_SETTINGCHANGE` ("Environment") and rebuild PATH from the machine and user registry values for new terminals, as Explorer and Windows Terminal do.
