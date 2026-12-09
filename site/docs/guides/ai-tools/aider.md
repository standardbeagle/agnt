---
title: "agnt with Aider - Browser Debugging"
description: "Run Aider under agnt so browser errors and your notes from the page reach it as text, with your dev server and proxy started for you."
keywords: [Aider, browser debugging, error capture, AI coding tool, agnt run]
sidebar_label: "Aider"
---

# agnt with Aider

Aider edits your code from the terminal, but it cannot see the page your code
renders and it does not speak MCP. agnt still helps: `agnt run aider` starts
your dev server behind agnt's proxy and types what the browser reports into
Aider's session as plain text.

## Install

```bash
npm install -g @standardbeagle/agnt                          # Node.js 18+
pip install agnt                                             # Python 3.10+; or: uv tool install agnt
go install github.com/standardbeagle/agnt/cmd/agnt@latest    # Go 1.26+
```

## Start Aider through agnt

```bash
agnt run aider
```

Anything after `aider` is passed to Aider unchanged. agnt:

1. Reads `.agnt.kdl`, starts the scripts and proxies marked `autostart`, and
   shows them in a status bar on the bottom row of the terminal. Open the
   proxy URL from that bar (the first link after ⇄), not your usual localhost
   port.
2. Starts Aider in a terminal it controls.
3. While Aider is idle, types a one-line summary of each new browser or build
   error into its session. While Aider is working, it holds the summary, for up
   to 2 minutes, so it does not land in the middle of a reply. Messages you
   send from agnt's panel on the page are typed in the same way.

## What Aider does not get

- **No MCP tools.** Aider has no MCP client, so it cannot call agnt to take a
  screenshot or inspect an element. It works from the text agnt types in.
- **No standing guidance.** Aider reads a conventions file only when you pass
  it with `--read`, and agnt does not add that flag. agnt says so in a
  one-line notice at the start of the session. To give Aider standing
  instructions, pass your own file (`agnt run aider --read CONVENTIONS.md`), or
  silence the notice with `ai { adapters { aider { disabled true } } }` in `.agnt.kdl`.

For screenshots, element inspection and layout checks, use a tool with MCP
support: [Claude Code](/guides/ai-tools/claude-code),
[Codex](/guides/ai-tools/codex) or [opencode](/guides/ai-tools/opencode).

## Project setup

On a common stack (Node, Go, .NET, Python, Ruby, PHP, Elixir, static sites,
docker-compose, Procfile) agnt finds the dev command itself and writes a
starter `.agnt.kdl`. Otherwise `agnt init aider` types the setup instructions
into Aider, which detects the dev command and writes the file.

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

## See Also

- [Getting Started](/getting-started)
- [agnt with Codex](/guides/ai-tools/codex)
- [Debug Browser Errors with AI](/guides/debug-browser-errors-ai)
