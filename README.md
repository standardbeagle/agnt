# agnt

[![npm](https://img.shields.io/npm/v/@standardbeagle/agnt)](https://www.npmjs.com/package/@standardbeagle/agnt) [![PyPI](https://img.shields.io/pypi/v/agnt)](https://pypi.org/project/agnt/) [![MCP](https://img.shields.io/badge/MCP-compatible-green.svg)](https://modelcontextprotocol.io) [![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

**agnt wraps your AI coding tools, and gives them a supercharged view of your live browser and your build output.**

Your AI coding assistant reads your code, but it doesn't watch your web app
run. So it says "done" while an invisible layer swallows the clicks on your map, and you paste screenshots and logs to prove it. agnt lets it see for itself, on the page you
are actually using, with your data and your clicks.

![Animated: Claude says the dashboard is done, but a map pin ignores its click and the Incidents panel opens mid-page. agnt's layout check on the live page finds 14 layout problems; after Claude's fix it finds 0, the pin opens and the panel sits at the right edge](assets/readme-hero-demo.webp)

**The dashboard looked done. agnt found 14 layout problems on the live page, including a panel stuck mid-page and 9 map pins nobody could click. After Claude's fix: 0 layout problems.** [Watch the demo](https://dev.standardbeagle.com/agnt/demos/readme-hero)
<sub>In the demos, the AI's steps are scripted so each recording can be repeated. agnt's findings and numbers are real measurements, and a recording is rejected if any of them is wrong.</sub>

**[Getting started →](https://dev.standardbeagle.com/agnt/getting-started)** · [Demos](https://dev.standardbeagle.com/agnt/demos/) · [Docs](https://dev.standardbeagle.com/agnt/)

```bash
npx -y @standardbeagle/agnt    # in your project directory; Node.js 18+, macOS/Linux/Windows
```

1. agnt starts your dev server behind a local proxy, then your AI coding tool
   (Claude Code, Codex, Gemini CLI and others). It finds your dev command
   itself on [common stacks](#wrap-your-ai-coding-tool-recommended).
2. Open the proxy URL from agnt's terminal status bar, not your usual
   localhost port.
3. Ask your AI: "Check this page for layout problems." It gets each finding
   with its element and a suggested fix. After its fix, ask it to check again.

From then on, errors, failed requests and build failures reach your AI as they
happen. On the page, agnt adds a small overlay: a card for each incident, and
a panel for sending notes to your AI.

Using the Cursor editor or another MCP client instead of a terminal tool?
[Connect it through MCP](#connect-an-editor-through-mcp); your AI asks agnt for
errors rather than getting them pushed.

## Problems it solves

Five problems, each from a recorded demo. Full list:
[What agnt catches](https://dev.standardbeagle.com/agnt/scenarios).

### "The error only says 'Something went wrong'." (incident inbox)

In the demo, a customer leaves an optional field blank on a sign-up form and
gets "Something went wrong." agnt saw the real response behind it and pushed a
summary to Claude. Nobody pastes a log. agnt types this into Claude's session:

```text
[http error] 500 POST /api/customers
  TypeError: Cannot read properties of undefined (reading 'replace')
proxy: dev
```

(`proxy: dev` names the agnt proxy the page came through.)

The response body also names the file and line (`api.mjs:4`); agnt's card on
the page shows it, and Claude gets it when it opens the incident
(`get_incidents`). After a one-line fix, the same click
succeeds, and the card turns from 500 to 201, verified.
[Demo](https://dev.standardbeagle.com/agnt/demos/incident-inbox) · [Docs](https://dev.standardbeagle.com/agnt/api/get_incidents)

### "The build broke, and my AI kept editing a stale page." (build output)

agnt runs your dev server, so it reads its output. In the demo, Claude saves an
edit with a missing parenthesis; Vite's rebuild fails and the page in the browser
silently stays old. agnt files a build failure with the file and line
(`src/cart.ts:9:39`), pushes it to Claude, and shows it as a card on the page.
After a one-character fix, Vite's next clean build retires the incident and
the card turns verified. webpack and Next.js failures are read the same way,
and a crashed server is recorded with the end of its stderr.

[![agnt's Build failed card on the checkout page: Expected ")" but found ";", vite build, src/cart.ts:9:39, received by Claude](assets/build-break-still.webp)](https://dev.standardbeagle.com/agnt/demos/build-break)

[Demo](https://dev.standardbeagle.com/agnt/demos/build-break)

### "It works on my desktop, not on a phone." (responsive mode)

In agnt's responsive mode you drag the edge of the live page. In the demo, a
game lobby at 375px is still 1140px wide. agnt names six causes and the
pixels each one costs: 588 of the 765 extra. It marks the other 177 as
unexplained rather than guess. It lets you preview each fix, and hands the
report to Claude.
Recheck at 375px: no sideways scroll.

[![agnt's responsive mode at 375px: the page is 1140px wide, with numbered causes and the pixels each one costs](assets/drag-resize-still.webp)](https://dev.standardbeagle.com/agnt/demos/drag-resize)

[Demo](https://dev.standardbeagle.com/agnt/demos/drag-resize) · [Docs](https://dev.standardbeagle.com/agnt/api/frontend/responsive-mode)

### "It breaks when the backend fails." (chaos mode)

In the demo, agnt's chaos mode makes every telemetry request to a power-grid
console return a 500. The console stops
updating but still says LIVE. agnt flags the swallowed error, Claude adds a
status check and a retry with backoff, and under the same chaos the page now
says RECONNECTING.

[![Same injected 500s, before and after the fix: the console says LIVE over frozen data, then RECONNECTING](assets/chaos-testing-still.webp)](https://dev.standardbeagle.com/agnt/demos/chaos-testing)

[Demo](https://dev.standardbeagle.com/agnt/demos/chaos-testing) · [Docs](https://dev.standardbeagle.com/agnt/features/chaos-engineering)

### "It looks generic, and it jumps while it loads." (design audit)

agnt's design audit grades the live page on contrast, type and spacing and pins
each finding to its element; its performance audit measures layout shift. In
the demo, a launch page with a gradient headline, grey-on-grey text and a
layout shift goes from F to A, and from a shift of 0.119 to 0.

[![The same launch page before and after: F with a layout shift of 0.119, then A with 0](assets/design-audit-still.webp)](https://dev.standardbeagle.com/agnt/demos/design-audit)
[Demo](https://dev.standardbeagle.com/agnt/demos/design-audit) · [Docs](https://dev.standardbeagle.com/agnt/api/frontend/quality-auditing)

### More recorded demos

- [A $0.00 bug on a flaky backend](https://dev.standardbeagle.com/agnt/demos/hero-tidepool): a finance dashboard hides a real 500 behind $0.00.
- [Three blind guesses vs one check](https://dev.standardbeagle.com/agnt/demos/vhs-spiral): "Join lobby" ignores clicks; three blind fixes each say "Fixed" before layout diagnostics find the invisible layer.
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

agnt runs your dev server and puts a local proxy in front of it. Through the
proxy it sees the page, its errors and its network traffic; from the dev
server it sees build and server output. Your AI
reads it all through agnt's MCP tools, and gets errors pushed to it when agnt
wraps it. After a fix, agnt checks again: it marks a failed request verified
when the same request succeeds, retires a build failure when the next rebuild
succeeds, and reruns a layout or design check when your AI asks.

agnt's network listeners bind to `127.0.0.1` by default, and its control
sockets are private to your user. Tunnels and wider binds are opt-in
([configuration](https://dev.standardbeagle.com/agnt/agnt-kdl)).


## Install and use

`npx -y @standardbeagle/agnt` (above) needs no global install. To install the
`agnt` binary, pick one:

```bash
npm install -g @standardbeagle/agnt                          # Node.js 18+
pip install agnt                                             # Python 3.10+; or: uv tool install agnt
go install github.com/standardbeagle/agnt/cmd/agnt@latest    # Go 1.26+
```

Then choose how your AI talks to agnt.

### Wrap your AI coding tool (recommended)

agnt starts the tool for you and pushes errors, incidents and your notes from
the page into its session.

```bash
agnt                  # pick from the AI coding tools on your PATH
agnt run claude       # or name one: codex, gemini, opencode, cursor-agent (Cursor CLI), aider, ...
```

agnt writes its `.agnt.kdl` config itself for common stacks (Node, Go, .NET,
Python, Ruby, PHP, Elixir, static sites, docker-compose, Procfile). On anything
else, your AI walks you through a one-time setup. `agnt init` runs only that
setup, then exits. A small one looks like this:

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

### Connect an editor through MCP

For the Cursor editor or another MCP client, add agnt as an MCP server. Your AI
then pulls from agnt with tools like `get_incidents` and `proxy`, instead of
getting errors pushed. Most clients take this JSON; check your client's docs
for where it goes.

```json
{ "mcpServers": { "agnt": { "command": "npx", "args": ["-y", "@standardbeagle/agnt", "mcp"] } } }
```

With `agnt` installed, use `"command": "agnt", "args": ["mcp"]` instead.

To use Claude Code through MCP only, without `agnt run`:

```bash
claude mcp add agnt -s user -- npx -y @standardbeagle/agnt mcp
```

### Claude Code plugin

Either way, the plugin adds agnt's skills and slash commands. Inside Claude
Code:

```text
/plugin marketplace add standardbeagle/standardbeagle-tools
/plugin install agnt@standardbeagle-tools
```

## Reference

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

agnt is the new name for devtool-mcp.

- **npm:** uninstall `@standardbeagle/devtool-mcp`, install `@standardbeagle/agnt`.
- **pip:** uninstall `devtool-mcp`, install `agnt`.

Then point your MCP config at `agnt` with `["mcp"]`.

## License and contributing

Apache License 2.0. Contributions welcome; build and test instructions are in
[AGENTS.md](AGENTS.md).
