---
title: "agnt with opencode - Browser Debugging for opencode"
description: "Run opencode under agnt so it can see your live browser: errors, screenshots, layout checks and your own notes from the page, through agnt's MCP tools."
keywords: [opencode, browser debugging, MCP server, AGENTS.md, OPENCODE_CONFIG_CONTENT]
sidebar_label: "opencode"
---

# agnt with opencode

opencode can read and change your code, but it cannot see the page your code
renders. agnt gives it that view: your dev server runs behind agnt's proxy,
and opencode gets agnt's MCP tools to read browser errors, take screenshots,
inspect elements and check the layout of the page you have open.

## Install

Install agnt and make sure `opencode` is on your PATH:

```bash
npm install -g @standardbeagle/agnt                          # Node.js 18+
pip install agnt                                             # Python 3.10+; or: uv tool install agnt
go install github.com/standardbeagle/agnt/cmd/agnt@latest    # Go 1.26+
```

Or skip the install and use `npx -y @standardbeagle/agnt` in place of `agnt` below.

## Start opencode through agnt

In your project directory:

```bash
agnt run opencode
```

Anything after `opencode` is passed to opencode unchanged. A bare `agnt`
starts the first coding tool it finds on your PATH, and looks for Claude Code
and Codex before opencode. Use `agnt run opencode` when you have several.

`agnt run opencode` does three things before opencode starts:

1. **Starts your project.** It reads `.agnt.kdl`, starts the scripts and
   proxies marked `autostart`, and shows them in a status bar on the bottom
   row of the terminal. Open the proxy URL from that bar (the first link after
   ⇄), not your usual localhost port.
2. **Gives opencode agnt's MCP server for this session,** if opencode does not
   already have one (see below).
3. **Writes agnt's guidance into `AGENTS.md`,** which opencode reads at the
   start of every session, so it knows which agnt tools to call and when (see
   [Project guidance](#project-guidance-agentsmd)).

While opencode is idle, agnt types a one-line summary of each new browser or
build error into its session. While opencode is working, agnt holds the
summary, for up to 2 minutes, so it does not land in the middle of a reply.
Messages you send from agnt's panel on the page are typed into the session too.

## agnt's MCP server

agnt runs `opencode debug config` in your project before opencode starts. If
no MCP server in the resolved config is agnt's, agnt adds one for this session
only, through `OPENCODE_CONFIG_CONTENT`, the variable opencode merges over your
own config files:

```json
{"mcp": {"agnt": {"type": "local", "command": ["/path/to/agnt", "mcp"], "enabled": true}}}
```

The command is the agnt binary that launched the session. Nothing is written
to your opencode config. If you already set `OPENCODE_CONFIG_CONTENT` to a JSON
object, agnt keeps it and merges its server in. If your value is not a JSON
object, agnt leaves it as it is, adds no server, and tells you so.

A server counts as agnt's when it is named `agnt`, or when its command runs
`agnt`, `agnt-daemon`, `devtool-mcp` or `@standardbeagle/agnt` with `mcp`, so a
server you registered under another name is not added twice.

agnt adds nothing when:

- the `opencode` adapter is disabled in `.agnt.kdl` (`ai { adapters { opencode { disabled true } } }`);
- the session is the one-time setup run (`agnt init opencode`);
- the check cannot finish within 5 seconds. agnt then prints how to register
  the server and records it in `agnt hook log`.

To register the server permanently instead, add it to `opencode.json`:

```json
{
  "mcp": {
    "agnt": { "type": "local", "command": ["agnt", "mcp"] }
  }
}
```

`agnt run opencode` sees it from then on and adds nothing.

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
`.agnt.kdl`. Disabling the `opencode` adapter also stops it.

## Project setup

On a common stack (Node, Go, .NET, Python, Ruby, PHP, Elixir, static sites,
docker-compose, Procfile) agnt finds the dev command itself and writes a
starter `.agnt.kdl`. Otherwise run the one-time setup, which starts opencode to
detect the dev command and write the file, then exits:

```bash
agnt init opencode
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

- **opencode reports no agnt tools.** Look for agnt's notice above the opencode
  screen, or run `agnt hook log`: the check may have timed out, or your
  `OPENCODE_CONFIG_CONTENT` is not a JSON object. Register the server once in
  `opencode.json`.
- **agnt's tools show up twice.** You registered agnt under a name and command
  agnt does not recognise as its own. Remove that entry, or name it `agnt`.
- **The page has no agnt panel.** You opened the dev server's own port. Use the
  proxy URL from the status bar.
- **`AGENTS.md` changed.** That is agnt's managed block. Commit it, or set
  `persist-context false`.

## See Also

- [Getting Started](/getting-started)
- [agnt with Codex](/guides/ai-tools/codex)
- [agnt with Claude Code](/guides/ai-tools/claude-code)
- [Debug Browser Errors with AI](/guides/debug-browser-errors-ai)
