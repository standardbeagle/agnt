<h1><img src="assets/logo.svg" width="34" height="34" alt=""> agnt</h1>

[![npm](https://img.shields.io/npm/v/@standardbeagle/agnt)](https://www.npmjs.com/package/@standardbeagle/agnt) [![PyPI](https://img.shields.io/pypi/v/agnt)](https://pypi.org/project/agnt/) [![Linux tests](https://github.com/standardbeagle/agnt/actions/workflows/test-linux.yml/badge.svg)](https://github.com/standardbeagle/agnt/actions/workflows/test-linux.yml) [![macOS tests](https://github.com/standardbeagle/agnt/actions/workflows/test-macos.yml/badge.svg)](https://github.com/standardbeagle/agnt/actions/workflows/test-macos.yml) [![Windows tests](https://github.com/standardbeagle/agnt/actions/workflows/test-windows.yml/badge.svg)](https://github.com/standardbeagle/agnt/actions/workflows/test-windows.yml) [![MCP](https://img.shields.io/badge/MCP-compatible-green.svg)](https://modelcontextprotocol.io) [![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

**agnt shows your AI coding tool the page you are working on (its layout, errors and network traffic) and your build output.**

agnt (pronounced "agent") is a local CLI. It runs your dev server behind a proxy
on your machine. You open your app through the proxy, and your AI coding tool
sees what that page shows and does.

![Animated: Claude says the dashboard is done, but a map pin ignores its click and the Incidents panel opens mid-page. agnt's layout check on the live page finds 14 layout problems; after Claude's fix it finds 0, the pin opens and the panel sits at the right edge](assets/readme-hero-demo.webp)

**The dashboard looked done. agnt found 14 layout problems on the live page, including a panel stuck mid-page and 9 map pins nobody could click. After Claude's fix: 0 layout problems.** [Watch the demo](https://dev.standardbeagle.com/agnt/demos/readme-hero)
<sub>In the demos, the AI's steps are scripted so each recording can be repeated. agnt's findings and numbers are real measurements, and a recording is rejected if any of them is wrong.</sub>

## Highlights

- **[Layout checks on the page you're using](#layout-check)**, with your data and your clicks: each problem with its element and a fix.
- **[Errors with their real cause](#incident-inbox)**: the failed request or JS error behind "Something went wrong".
- **[Build failures with file and line](#build-output)** from Vite, webpack or Next.js, instead of a stale page.
- **[Why a page breaks on a phone](#responsive-mode)**: each cause, and how many pixels it costs.
- **[Test a backend failure](#chaos-mode)**: make chosen requests fail and see what your page tells the user.
- **[A design grade](#design-audit)** for contrast, type, spacing and layout shift.

Works with Claude Code, Codex, opencode, Cursor CLI and Aider in the
terminal, and with any MCP client (Cursor, Windsurf, VS Code Copilot).

[Quickstart](#quickstart) · [Compared with browser MCPs](#how-is-this-different-from-a-browser-mcp) · [Features](#features) · [What agnt doesn't do](#what-agnt-doesnt-do) · [Privacy](#privacy-and-security) · [Demos](https://dev.standardbeagle.com/agnt/demos/) · [Docs](https://dev.standardbeagle.com/agnt/)

## Quickstart

In your project directory (Node.js 18+; macOS, Linux and Windows):

```bash
npx -y @standardbeagle/agnt
```

That starts your dev server behind agnt's proxy, then starts your AI coding
tool: the one on your PATH, or the one you pick when there are several. Claude
Code, Codex and opencode get agnt's tools for the session automatically; other
tools need [one registration step](#wrap-your-ai-coding-tool) first.

| You use | Start here | Errors reach your AI |
|---|---|---|
| A terminal AI tool (Claude Code, Codex, opencode, …) | [Wrap your AI coding tool](#wrap-your-ai-coding-tool) | typed into its session when it is idle |
| The Cursor editor or another MCP client | [Connect through MCP](#connect-through-mcp) | when your AI asks |

Optional: install the binary, then type `agnt` instead of `npx -y @standardbeagle/agnt`:

```bash
npm install -g @standardbeagle/agnt                          # Node.js 18+
pip install agnt                                             # Python 3.10+; or: uv tool install agnt
go install github.com/standardbeagle/agnt/cmd/agnt@latest    # Go 1.26+
```

### Wrap your AI coding tool

Your AI runs agnt's checks through agnt's MCP server. With Claude Code, Codex
and opencode, agnt adds the server to the session itself when the tool doesn't
already have one, and changes nothing in the tool's settings. For other tools,
register it once per machine with the JSON under
[Connect through MCP](#connect-through-mcp), step 2. Without it, errors still
reach your AI's session, but your AI cannot run agnt's checks.

In your project directory:

```bash
npx -y @standardbeagle/agnt               # starts the AI coding tool on your PATH; asks if there are several
npx -y @standardbeagle/agnt run claude    # or name one: codex, opencode, cursor-agent, aider, ...
```

1. agnt finds your dev command, starts your dev server behind a local proxy,
   then starts your AI coding tool.
2. Open the proxy URL from agnt's status bar on the bottom row of the
   terminal: the first link after ⇄, not your usual localhost port.

   ![agnt's status bar from a real first run: a green dot by the dev-server icon, then two links after ⇄: the proxy at http://localhost:36492, then the dev server's own port, http://localhost:41737](assets/first-run-status-bar.webp)

   From a real first run. The green dot marks the running dev script. The
   proxy port is derived from your dev server's URL, so it stays the same from
   run to run.
3. Ask your AI: "Check this page for layout problems." Each finding names the
   element, the cause and a fix; after the fix, ask it to check again. No
   findings means the check found none of the problems it looks for.

From then on, when your AI is idle, agnt types a one-line summary of each new
error into its session; while it is working, agnt holds the summary (for up to
2 minutes) so it doesn't land mid-reply.

agnt finds the dev command itself on common stacks (Node, Go, .NET, Python,
Ruby, PHP, Elixir, static sites, docker-compose, Procfile) and saves it in
`.agnt.kdl`. On anything else, your AI walks you through a one-time setup.

<details>
<summary>What a small <code>.agnt.kdl</code> looks like</summary>

```kdl
scripts {
    dev {
        run "npm run dev"
        autostart true
    }
}

proxies {
    dev {
        script "dev"   // proxy the dev server, wherever it says it is listening
    }
}
```

</details>

### Connect through MCP

1. Create `.agnt.kdl` once, in your project directory. `init` lets an AI
   coding tool in your terminal detect your dev command and write the file
   (Claude Code by default; `init codex` and so on for another). No terminal
   tool? Write the file by hand from the example under
   [Wrap your AI coding tool](#wrap-your-ai-coding-tool).

   ```bash
   npx -y @standardbeagle/agnt init
   ```

2. Add agnt to your MCP client. Most clients take this JSON; check your
   client's docs for where it goes. With `agnt` installed, use
   `"command": "agnt", "args": ["mcp"]`.

   ```json
   { "mcpServers": { "agnt": { "command": "npx", "args": ["-y", "@standardbeagle/agnt", "mcp"] } } }
   ```

   For Claude Code through MCP only:
   `claude mcp add agnt -s user -- npx -y @standardbeagle/agnt mcp`

3. When your client starts agnt, agnt starts the scripts `.agnt.kdl` marks
   `autostart` and the proxy in front of each. Ask your AI for the agnt proxy
   URL and open that.

Your AI asks agnt for errors with `get_incidents`; Claude Code can also get
them pushed in [channel mode](docs/channel-mode.md) (beta). Per-client steps:
[Cursor](https://dev.standardbeagle.com/agnt/guides/ai-tools/cursor) · [Windsurf, Copilot](https://dev.standardbeagle.com/agnt/guides/ai-tools/windsurf-copilot).

### Claude Code plugin (optional)

With either setup, the plugin adds agnt's skills and slash commands. In a
Claude Code session:

```text
/plugin marketplace add standardbeagle/standardbeagle-tools
/plugin install agnt@standardbeagle-tools
```

## How it works

```text
your browser ──► agnt proxy ──► your dev server
                    │                 │ build and server output
                    ▼                 ▼
          agnt: incidents, checks, verification ──► your AI
```

The proxy adds a small script to the HTML pages it serves; that script is how
agnt sees the page, its errors and its layout, and how it draws its cards and
panels on the page. Your source and your production build are untouched. Hot
reload and other WebSockets pass through the proxy, and cookies your app sets
are rewritten to work on the proxy's address. From the dev server, agnt reads
build and server output.

Your AI reads all of it through agnt's MCP tools, and a tool agnt wraps also
gets a one-line summary of each new error typed into its session when it is
idle. After a fix, agnt checks
again: a failed request is verified when the same request succeeds, a build
failure retires when the next rebuild succeeds, and a layout or design check
reruns when your AI asks.

## How is this different from a browser MCP?

| | Browser MCP (Playwright MCP, Chrome DevTools MCP) | agnt |
|---|---|---|
| Which browser | One your AI launches, or your own Chrome once you connect it | Any browser you open your app in, through agnt's proxy |
| What your AI gets | Page snapshots, screenshots, console, network; your AI works out what is wrong | What is wrong, what causes it and a fix; then the same check again |
| Build and server output | Not seen | Read from the dev server, with file and line |
| Errors | Seen when your AI looks | Typed into your AI's session when it is idle (wrapped tools) |
| Driving the page | Yes | Yes, through the same proxy |
| Best for | Scripted runs (Playwright), performance traces (DevTools) | Building and debugging the app you are working on |

They work together. [The same broken page through each of them](https://dev.standardbeagle.com/agnt/compare/browser-access) shows what every tool returned.

## Features

Each one is from a recorded demo. Full list: [what agnt catches](https://dev.standardbeagle.com/agnt/scenarios).

### Layout check

*"It says it's done, but nothing on the map responds."* agnt's layout check
runs five kinds of check on the live page (click interception, containing-block
traps, ignored z-index, clipped descendants, content that spills), and each
finding names the element, the cause and a fix. One finding:

```json
{
  "check": "ineffective-zindex",
  "selector": ".modal-overlay",
  "detail": "z-index 9999 is ignored: z-index only applies to positioned elements or flex/grid items, and this element is position:static with a non-flex/grid parent.",
  "fix": "Set position:relative on the element (or make the parent display:flex/grid) so the z-index takes effect."
}
```

In the [hero demo](https://dev.standardbeagle.com/agnt/demos/readme-hero), the
check finds 14 problems on a dashboard Claude called done, 9 of them map pins
an overlay blocks; after the fix it finds 0.

[Demo](https://dev.standardbeagle.com/agnt/demos/readme-hero) · [Docs](docs/walkthroughs/layout-diagnostics.md)

### Incident inbox

*"The error only says 'Something went wrong'."* agnt sees the real response
behind the message and sends your AI a summary:

```text
[agnt] 1 new error · POST /api/customers → 500 · TypeError: Cannot read properties of undefined (reading 'replace') at api.mjs:4
pull: get_incidents {severity: ["error"], mark_read: true}
```

A card on the page shows the same cause. After the fix, the same click succeeds and the card
turns from 500 to 201, verified.

[Demo](https://dev.standardbeagle.com/agnt/demos/incident-inbox) · [Docs](https://dev.standardbeagle.com/agnt/api/get_incidents)

### Build output

*"The build broke, and my AI kept editing a stale page."* agnt runs your dev
server, so it reads its output. A failed rebuild becomes an incident with its
file and line, sent to your AI and shown on the page; the next clean build
retires it. A crashed server is recorded with the end of its stderr.

[![agnt's Build failed card on the checkout page: Expected ")" but found ";", vite build, src/cart.ts:9:39, received by Claude](assets/build-break-still.webp)](https://dev.standardbeagle.com/agnt/demos/build-break)

[Demo](https://dev.standardbeagle.com/agnt/demos/build-break) · [Docs](https://dev.standardbeagle.com/agnt/api/get_incidents)

### Responsive mode

*"It works on my desktop, not on a phone."* Drag the edge of the live page. In
the demo, a lobby at 375px is still 1140px wide; agnt names six causes and the
pixels each costs (588 of the 765 extra), marks the other 177 as unexplained,
and previews each fix.

[![agnt's responsive mode at 375px: the page is 1140px wide, with numbered causes and the pixels each one costs](assets/drag-resize-still.webp)](https://dev.standardbeagle.com/agnt/demos/drag-resize)

[Demo](https://dev.standardbeagle.com/agnt/demos/drag-resize) · [Docs](https://dev.standardbeagle.com/agnt/api/frontend/responsive-mode)

### Chaos mode

*"It breaks when the backend fails."* agnt makes chosen requests fail. In the
demo, a console fed nothing but 500s froze while still saying LIVE; agnt
flagged the swallowed error, and after a status check and retry the page says
RECONNECTING.

[![Same injected 500s, before and after the fix: the console says LIVE over frozen data, then RECONNECTING](assets/chaos-testing-still.webp)](https://dev.standardbeagle.com/agnt/demos/chaos-testing)

[Demo](https://dev.standardbeagle.com/agnt/demos/chaos-testing) · [Docs](https://dev.standardbeagle.com/agnt/features/chaos-engineering)

### Design audit

*"It looks generic, and it jumps while it loads."* agnt grades the live page on
contrast, type and spacing, pins each finding to its element, and measures
layout shift. In the demo, a launch page goes from F to A, and its layout shift
from 0.119 to 0.

[![The same launch page before and after: F with a layout shift of 0.119, then A with 0](assets/design-audit-still.webp)](https://dev.standardbeagle.com/agnt/demos/design-audit)

[Demo](https://dev.standardbeagle.com/agnt/demos/design-audit) · [Docs](https://dev.standardbeagle.com/agnt/api/frontend/quality-auditing)

### More demos

- [A $0.00 bug on a flaky backend](https://dev.standardbeagle.com/agnt/demos/hero-tidepool): a finance dashboard hides a real 500 behind $0.00.
- [Three blind guesses vs one check](https://dev.standardbeagle.com/agnt/demos/vhs-spiral): three blind fixes each say "Fixed" before layout diagnostics find the invisible layer.
- [A bug two pages deep](https://dev.standardbeagle.com/agnt/demos/navigate-defect): your AI drives the app to a disputed invoice and follows the extra $450 to one line of source.
- [Palette-safe redesigns](https://dev.standardbeagle.com/agnt/demos/design-defaults): design mode refuses an off-palette option and flags one that overflows its slot.
- [Sketch it, get it built](https://dev.standardbeagle.com/agnt/demos/sketch-build): three boxes drawn on the live page become pricing cards, each within 0px of its box.
- [Debugging session to Playwright tests](https://dev.standardbeagle.com/agnt/demos/debug-to-e2e): a one-sentence bug report becomes a verified fix and two Playwright tests that fail on the old code.

## What agnt doesn't do

- **It only sees pages opened through its proxy.** A tab on your usual
  localhost port is invisible to it.
- **It only types errors into a tool it wraps.** Through MCP, your AI has to
  ask (Claude Code's channel mode, a beta, is the exception).
- **Layout and design checks run when asked**, not on every change. Errors and
  build failures are the parts that arrive by themselves.
- **It isn't a test suite.** It finds and verifies problems on the live page;
  [turning a session into Playwright tests](https://dev.standardbeagle.com/agnt/demos/debug-to-e2e)
  is a separate step.
- **A sign-in that redirects to your usual port leaves the proxy.** Register
  the proxy URL as a callback too, or use agnt's
  [dev sign-in personas](https://dev.standardbeagle.com/agnt/features/dev-auth).

## Privacy and security

- **No telemetry.** What agnt learns goes only to the AI coding tool you
  connect; the one call agnt makes on its own is an update check against
  GitHub's releases API.
- **Local by default.** Its listeners bind to `127.0.0.1` and its control
  sockets are private to your user. Tunnels and wider binds are opt-in
  ([configuration](https://dev.standardbeagle.com/agnt/agnt-kdl)).

## Documentation

| Topic | Where |
|---|---|
| MCP tools and parameters | [docs/mcp-tools.md](docs/mcp-tools.md) |
| Browser API (`window.__devtool`) | [Frontend API](https://dev.standardbeagle.com/agnt/api/frontend/overview) |
| `.agnt.kdl` configuration | [.agnt.kdl reference](https://dev.standardbeagle.com/agnt/agnt-kdl) |
| Setup guides by tool | [Claude Code](https://dev.standardbeagle.com/agnt/guides/ai-tools/claude-code) · [Codex](https://dev.standardbeagle.com/agnt/guides/ai-tools/codex) · [opencode](https://dev.standardbeagle.com/agnt/guides/ai-tools/opencode) · [Cursor](https://dev.standardbeagle.com/agnt/guides/ai-tools/cursor) · [Aider](https://dev.standardbeagle.com/agnt/guides/ai-tools/aider) · [Windsurf, Copilot](https://dev.standardbeagle.com/agnt/guides/ai-tools/windsurf-copilot) |
| Channel mode (Claude Code, beta) | [docs/channel-mode.md](docs/channel-mode.md) |
| Remote dev over SSH | [docs/remote-ssh.md](docs/remote-ssh.md) |
| Dev sign-in personas and protected sharing | [Dev auth](https://dev.standardbeagle.com/agnt/features/dev-auth) |
| Architecture | [Architecture](https://dev.standardbeagle.com/agnt/concepts/architecture) |
| Examples: MCP client configs, hooks, demo pages | [integrations/examples](integrations/examples) |

## Migrating from devtool-mcp

agnt is the new name for devtool-mcp. Replace `@standardbeagle/devtool-mcp`
with `@standardbeagle/agnt` (npm), or `devtool-mcp` with `agnt` (pip), and point
your MCP config at `agnt` with `["mcp"]`.

## Contributing and support

Found a bug, or a page agnt can't see? [Open an issue](https://github.com/standardbeagle/agnt/issues).
Contributions welcome; build and test instructions are in [AGENTS.md](AGENTS.md).
Licensed under Apache 2.0.
