---
title: "agnt with Codex - Browser Debugging for OpenAI's Codex CLI"
description: "Run OpenAI's Codex CLI under agnt so it can see your live browser: errors, screenshots, layout checks and your own notes from the page, through agnt's MCP tools."
keywords: [Codex, Codex CLI, OpenAI, browser debugging, MCP server, AGENTS.md]
sidebar_label: "Codex"
---

# agnt with Codex

Codex can read and change your code, but it cannot see the page your code
renders. agnt gives it that view: your dev server runs behind agnt's proxy,
and Codex gets agnt's MCP tools to read browser errors, take screenshots,
inspect elements and check the layout of the page you have open.

## Install

Install agnt and make sure `codex` is on your PATH:

```bash
npm install -g @standardbeagle/agnt                          # Node.js 18+
pip install agnt                                             # Python 3.10+; or: uv tool install agnt
go install github.com/standardbeagle/agnt/cmd/agnt@latest    # Go 1.26+
```

Or skip the install and use `npx -y @standardbeagle/agnt` in place of `agnt` below.

## Start Codex through agnt

In your project directory:

```bash
agnt run codex
```

Anything after `codex` is passed to Codex unchanged (`agnt run codex --model <name>`).
A bare `agnt` starts the first coding tool it finds on your PATH, and looks for
Claude Code before Codex. Use `agnt run codex` when you have both.

`agnt run codex` does three things before Codex starts:

1. **Starts your project.** It reads `.agnt.kdl`, starts the scripts and
   proxies marked `autostart`, and shows them in a status bar on the bottom
   row of the terminal. Open the proxy URL from that bar (the first link after
   ⇄), not your usual localhost port.
2. **Gives Codex agnt's MCP server for this session,** if Codex does not
   already have one (see below).
3. **Writes agnt's guidance into `AGENTS.md`,** the file Codex reads at the
   start of every session, so Codex knows which agnt tools to call and when
   (see [Project guidance](#project-guidance-agentsmd)).

While Codex is idle, agnt types a one-line summary of each new browser or
build error into its session. While Codex is working, agnt holds the summary,
for up to 2 minutes, so it does not land in the middle of a reply. Messages you
send from agnt's panel on the page are typed into the session too.

## agnt's MCP server

agnt runs `codex mcp list --json` in your project before Codex starts. If no
server in the list is agnt's, agnt adds one for this session only, by putting
Codex's per-run config overrides in front of your arguments:

```
-c mcp_servers.agnt.command="/path/to/agnt" -c mcp_servers.agnt.args=["mcp"]
```

The command is the agnt binary that launched the session. Nothing is written
to your Codex config. A server counts as agnt's when it is named `agnt`, or
when its command runs `agnt`, `agnt-daemon`, `devtool-mcp` or
`@standardbeagle/agnt` with `mcp`, so a server you registered under another
name is not added twice.

agnt adds nothing when:

- you pass an `mcp_servers` override yourself;
- the `codex` adapter is disabled in `.agnt.kdl` (`ai { adapters { codex { disabled true } } }`);
- the session is the one-time setup run (`agnt init codex`);
- the check cannot finish within 5 seconds. agnt then prints how to register
  the server and records it in `agnt hook log`.

To register the server permanently instead:

```bash
codex mcp add agnt -- agnt mcp
```

`agnt run codex` sees it from then on and adds nothing.

## Project guidance (AGENTS.md)

agnt keeps its guidance in a marked block in `AGENTS.md` at the project root:

```markdown
<!-- agnt:begin (managed by `agnt run` — do not edit inside this block) -->
…
<!-- agnt:end -->
```

The rest of the file is yours. agnt replaces only the text between the
markers, and leaves the file untouched when the block is already current. To
stop agnt writing the block, set `persist-context false` in the `ai` block of
`.agnt.kdl`. Disabling the `codex` adapter also stops it.

## Project setup

On a common stack (Node, Go, .NET, Python, Ruby, PHP, Elixir, static sites,
docker-compose, Procfile) agnt finds the dev command itself and writes a
starter `.agnt.kdl`. Otherwise run the one-time setup, which starts Codex to
detect the dev command and write the file, then exits:

```bash
agnt init codex
```

A small `.agnt.kdl`:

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

## Troubleshooting

- **Codex reports no agnt tools.** Look for agnt's notice above the Codex
  prompt, or run `agnt hook log`: the check may have timed out. Register the
  server once with `codex mcp add agnt -- agnt mcp`.
- **agnt's tools show up twice.** You registered agnt under a name and command
  agnt does not recognise as its own. Remove that entry, or name it `agnt`.
- **The page has no agnt panel.** You opened the dev server's own port. Use the
  proxy URL from the status bar.
- **`AGENTS.md` changed.** That is agnt's managed block. Commit it, or set
  `persist-context false`.

## See Also

- [Getting Started](/getting-started)
- [agnt with opencode](/guides/ai-tools/opencode)
- [agnt with Claude Code](/guides/ai-tools/claude-code)
- [Debug Browser Errors with AI](/guides/debug-browser-errors-ai)
