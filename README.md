# agnt

[![npm](https://img.shields.io/npm/v/@standardbeagle/agnt)](https://www.npmjs.com/package/@standardbeagle/agnt) [![PyPI](https://img.shields.io/pypi/v/agnt)](https://pypi.org/project/agnt/) [![MCP](https://img.shields.io/badge/MCP-compatible-green.svg)](https://modelcontextprotocol.io) [![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

**Give your AI coding tool eyes on your live browser and your build output.**

![Animated: Claude says the dashboard is done, but a map pin ignores its click and the Incidents panel opens mid-page. agnt's layout check on the live page finds 14 layout problems; after Claude's fix it finds 0, the pin opens and the panel sits at the right edge](assets/readme-hero-demo.webp)

**The dashboard looked done. agnt found 14 layout problems on the live page, including a panel stuck mid-page and 9 map pins nobody could click. After Claude's fix: 0 layout problems.** [Watch the demo](https://dev.standardbeagle.com/agnt/demos/readme-hero)
<sub>In the demos, the AI's steps are scripted so each recording can be repeated. agnt's findings and numbers are real measurements, and a recording is rejected if any of them is wrong.</sub>

## Highlights

- **Checks the page you're actually using**, with your data and your clicks: layout problems, each with its element and a suggested fix.
- **Errors reach your AI as they happen.** A failed request, a JS error or a broken build arrives in its session; nobody pastes a log.
- **Reads your build output**, so a Vite, webpack or Next.js failure is reported with its file and line instead of leaving a stale page.
- **Explains why a page breaks on a phone**: drag the page narrower and agnt names each cause and the pixels it costs.
- **Breaks your backend on purpose** to find errors the page swallows.
- **Grades the design** on contrast, type and spacing, and measures layout shift.
- **Works with your AI coding tool**: Claude Code, Codex, Gemini CLI, opencode, Cursor CLI, Aider, or any MCP client.

**[Getting started →](https://dev.standardbeagle.com/agnt/getting-started)** · [Demos](https://dev.standardbeagle.com/agnt/demos/) · [Docs](https://dev.standardbeagle.com/agnt/)

## Install

Run it in your project directory, no install needed (Node.js 18+, macOS, Linux and Windows):

```bash
npx -y @standardbeagle/agnt
```

Or install the `agnt` binary:

```bash
npm install -g @standardbeagle/agnt                          # Node.js 18+
pip install agnt                                             # Python 3.10+; or: uv tool install agnt
go install github.com/standardbeagle/agnt/cmd/agnt@latest    # Go 1.26+
```

agnt starts your dev server behind a local proxy, then your AI coding tool.
Open the proxy URL from agnt's terminal status bar (not your usual localhost
port) and ask your AI: "Check this page for layout problems."

### Which setup do I need?

| You use | Setup | Your AI gets errors |
|---|---|---|
| A terminal AI tool (Claude Code, Codex, Gemini CLI, …) | [Wrap it](#wrap-your-ai-coding-tool) | pushed as they happen |
| The Cursor editor or another MCP client | [Connect through MCP](#connect-through-mcp) | when it asks ([channel mode](docs/channel-mode.md) pushes to Claude Code, beta) |
| Claude Code, and you want agnt's skills and slash commands | add the [plugin](#claude-code-plugin) to either | |

#### Wrap your AI coding tool

```bash
agnt                  # pick from the AI coding tools on your PATH
agnt run claude       # or name one: codex, gemini, opencode, cursor-agent (Cursor CLI), aider, ...
```

agnt finds your dev command itself on common stacks (Node, Go, .NET, Python,
Ruby, PHP, Elixir, static sites, docker-compose, Procfile) and writes it to
`.agnt.kdl`. On anything else, your AI walks you through a one-time setup
(`agnt init` runs only that). A small config looks like this:

```kdl
scripts {
    dev {
        run "npm run dev"
        autostart true
    }
}

proxies {
    app {
        script "dev"   // proxy the dev server, wherever it says it is listening
    }
}
```

#### Connect through MCP

Most MCP clients take this JSON; check your client's docs for where it goes.
With `agnt` installed, use `"command": "agnt", "args": ["mcp"]` instead.

```json
{ "mcpServers": { "agnt": { "command": "npx", "args": ["-y", "@standardbeagle/agnt", "mcp"] } } }
```

For Claude Code through MCP only, without `agnt run`:

```bash
claude mcp add agnt -s user -- npx -y @standardbeagle/agnt mcp
```

#### Claude Code plugin

```text
/plugin marketplace add standardbeagle/standardbeagle-tools
/plugin install agnt@standardbeagle-tools
```

## Features

Each one is from a recorded demo. Full list: [what agnt catches](https://dev.standardbeagle.com/agnt/scenarios).

### Incident inbox: "The error only says 'Something went wrong'."

agnt sees the real response behind the message and pushes a summary to your AI:

```text
[http error] 500 POST /api/customers
  TypeError: Cannot read properties of undefined (reading 'replace')
proxy: dev
```

A card on the page shows the file and line (`api.mjs:4`), and your AI gets them
when it opens the incident. After the fix, the same click succeeds and the card
turns from 500 to 201, verified.
[Demo](https://dev.standardbeagle.com/agnt/demos/incident-inbox) · [Docs](https://dev.standardbeagle.com/agnt/api/get_incidents)

### Build output: "The build broke, and my AI kept editing a stale page."

agnt runs your dev server, so it reads its output. A failed rebuild becomes an
incident with its file and line, pushed to your AI and shown on the page; the
next clean build retires it. A crashed server is recorded with the end of its
stderr.

[![agnt's Build failed card on the checkout page: Expected ")" but found ";", vite build, src/cart.ts:9:39, received by Claude](assets/build-break-still.webp)](https://dev.standardbeagle.com/agnt/demos/build-break)

[Demo](https://dev.standardbeagle.com/agnt/demos/build-break)

### Responsive mode: "It works on my desktop, not on a phone."

Drag the edge of the live page. In the demo, a lobby at 375px is still 1140px
wide; agnt names six causes and the pixels each costs (588 of the 765 extra),
marks the other 177 as unexplained rather than guess, and previews each fix.

[![agnt's responsive mode at 375px: the page is 1140px wide, with numbered causes and the pixels each one costs](assets/drag-resize-still.webp)](https://dev.standardbeagle.com/agnt/demos/drag-resize)

[Demo](https://dev.standardbeagle.com/agnt/demos/drag-resize) · [Docs](https://dev.standardbeagle.com/agnt/api/frontend/responsive-mode)

### Chaos mode: "It breaks when the backend fails."

agnt makes chosen requests fail. In the demo, a console fed nothing but 500s
froze while still saying LIVE; agnt flagged the swallowed error, and after a
status check and retry the page says RECONNECTING.

[![Same injected 500s, before and after the fix: the console says LIVE over frozen data, then RECONNECTING](assets/chaos-testing-still.webp)](https://dev.standardbeagle.com/agnt/demos/chaos-testing)

[Demo](https://dev.standardbeagle.com/agnt/demos/chaos-testing) · [Docs](https://dev.standardbeagle.com/agnt/features/chaos-engineering)

### Design audit: "It looks generic, and it jumps while it loads."

agnt grades the live page on contrast, type and spacing, pins each finding to
its element, and measures layout shift. In the demo, a launch page goes from F
to A, and its layout shift from 0.119 to 0.

[![The same launch page before and after: F with a layout shift of 0.119, then A with 0](assets/design-audit-still.webp)](https://dev.standardbeagle.com/agnt/demos/design-audit)

[Demo](https://dev.standardbeagle.com/agnt/demos/design-audit) · [Docs](https://dev.standardbeagle.com/agnt/api/frontend/quality-auditing)

### More demos

- [A $0.00 bug on a flaky backend](https://dev.standardbeagle.com/agnt/demos/hero-tidepool): a finance dashboard hides a real 500 behind $0.00.
- [Three blind guesses vs one check](https://dev.standardbeagle.com/agnt/demos/vhs-spiral): three blind fixes each say "Fixed" before layout diagnostics find the invisible layer.
- [A bug two pages deep](https://dev.standardbeagle.com/agnt/demos/navigate-defect): your AI drives the app to a disputed invoice and follows the extra $450 to one line of source.
- [Palette-safe redesigns](https://dev.standardbeagle.com/agnt/demos/design-defaults): design mode refuses an off-palette option and flags one that overflows its slot.
- [Sketch it, get it built](https://dev.standardbeagle.com/agnt/demos/sketch-build): three boxes drawn on the live page become pricing cards, each within 0px of its box.
- [Debugging session to Playwright tests](https://dev.standardbeagle.com/agnt/demos/debug-to-e2e): a one-sentence bug report becomes a verified fix and two Playwright tests that fail on the old code.

## How it works

```text
your browser ──► agnt proxy ──► your dev server
                    │                 │ build and server output
                    ▼                 ▼
          agnt: incidents, checks, verification ──► your AI
```

Through the proxy, agnt sees the page, its errors and its network traffic; from
the dev server, its build and server output. Your AI reads it all through
agnt's MCP tools. After a fix, agnt checks again: a failed request is verified
when the same request succeeds, a build failure retires when the next rebuild
succeeds, and a layout or design check reruns when your AI asks.

## What agnt doesn't do

- **It only sees pages opened through its proxy.** A tab on your usual
  localhost port is invisible to it.
- **It pushes errors only to a tool it wraps.** Through MCP, your AI has to ask
  (except Claude Code in [channel mode](docs/channel-mode.md), a beta).
- **Layout and design checks run when asked**, not on every change. Errors and
  build failures are the parts that arrive by themselves.
- **It doesn't guess.** When it can't explain something (like 177 of the
  765 extra pixels above), it says so.
- **It isn't a test suite.** It finds and verifies problems on the live page;
  [turning a session into Playwright tests](https://dev.standardbeagle.com/agnt/demos/debug-to-e2e)
  is a separate step.
- **It stays on your machine by default.** Network listeners bind to
  `127.0.0.1` and control sockets are private to your user. Tunnels and wider
  binds are opt-in ([configuration](https://dev.standardbeagle.com/agnt/agnt-kdl)).

## Documentation

| Topic | Where |
|---|---|
| MCP tools and parameters | [docs/mcp-tools.md](docs/mcp-tools.md) |
| Browser API (`window.__devtool`) | [Frontend API](https://dev.standardbeagle.com/agnt/api/frontend/overview) |
| `.agnt.kdl` configuration | [.agnt.kdl reference](https://dev.standardbeagle.com/agnt/agnt-kdl) |
| Setup guides by tool | [Claude Code](https://dev.standardbeagle.com/agnt/guides/ai-tools/claude-code) · [Cursor](https://dev.standardbeagle.com/agnt/guides/ai-tools/cursor) · [Aider, Gemini](https://dev.standardbeagle.com/agnt/guides/ai-tools/aider-gemini) · [Windsurf, Copilot](https://dev.standardbeagle.com/agnt/guides/ai-tools/windsurf-copilot) |
| Channel mode (Claude Code, beta) | [docs/channel-mode.md](docs/channel-mode.md) |
| Remote dev over SSH | [docs/remote-ssh.md](docs/remote-ssh.md) |
| Dev sign-in personas and protected sharing | [Dev auth](https://dev.standardbeagle.com/agnt/features/dev-auth) |
| Architecture | [Architecture](https://dev.standardbeagle.com/agnt/concepts/architecture) |
| Examples: MCP client configs, hooks, demo pages | [integrations/examples](integrations/examples) |

## Migrating from devtool-mcp

agnt is the new name for devtool-mcp. Uninstall `@standardbeagle/devtool-mcp`
(npm) or `devtool-mcp` (pip), install `agnt`, and point your MCP config at
`agnt` with `["mcp"]`.

## License and contributing

Apache License 2.0. Contributions welcome; build and test instructions are in
[AGENTS.md](AGENTS.md).
