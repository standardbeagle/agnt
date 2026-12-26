# Set up agnt in this project

You are an AI coding assistant. Someone asked you to set up agnt, an open source
dev tool that runs their dev server behind a local proxy and shows you the live
page and the build output. Follow the one route that fits them.

## Ground rules

- Show the user each file or setting before you change it.
- Do not run `agnt` or `agnt run` yourself. They take over the terminal, so the
  user runs them in a terminal of their own.
- Do not run `agnt allow` yourself. It approves the commands in `.agnt.kdl` to
  run on the user's machine, so the user reads the file and runs it.
- Do not open tunnels or bind the proxy to anything but this machine.

If the dev server is already running, ask the user to stop it first: agnt starts
its own copy, and two copies can fight over one port.

agnt needs Node.js 18 or later when it is run with `npx`. It works on macOS,
Linux and Windows.

## Route A: the user has an AI coding tool in the terminal

There is nothing to install. Tell the user to open a new terminal in the project
folder and run:

```bash
npx -y @standardbeagle/agnt               # uses the AI coding tool it finds; asks if there are several
npx -y @standardbeagle/agnt run claude    # or name one: codex, opencode, cursor-agent, aider, ...
```

agnt finds the dev command, starts the dev server behind its proxy, writes a
starter `.agnt.kdl` and starts the tool. Claude Code, Codex and opencode get
agnt's checks for that session. Any other tool also needs step 3 of route B,
once per machine.

Go to [Check that it works](#check-that-it-works).

## Route B: the user works in an editor, or in another MCP client

1. Find the command that starts the dev server. Write `.agnt.kdl` in the project
   folder, with that command in place of `npm run dev`:

   ```kdl
   scripts {
       dev {
           run "npm run dev"
           autostart true
       }
   }

   proxies {
       dev {
           script "dev"
       }
   }
   ```

2. Ask the user to read the file, then approve it from a terminal in the project
   folder. agnt starts nothing from it until they do:

   ```bash
   npx -y @standardbeagle/agnt allow
   ```

3. Add agnt to the MCP client. Most clients take this JSON; check the client's
   own docs for the file it goes in, and keep the servers already there:

   ```json
   { "mcpServers": { "agnt": { "command": "npx", "args": ["-y", "@standardbeagle/agnt", "mcp"] } } }
   ```

   For Claude Code:

   ```bash
   claude mcp add agnt -s user -- npx -y @standardbeagle/agnt mcp
   ```

4. Ask the user to restart the client, or to reconnect its MCP servers.

## Check that it works

1. The user opens the app through agnt's proxy link, not the usual localhost
   port. In a terminal it is the first link after ⇄ in the bottom row. Through
   MCP, get it from agnt's `proxy` tool with `action: "list"`.
2. They ask: "Check this page for layout problems." The answer names real
   elements on their page, or says that none of the checks found a problem.

If the page doesn't show up, it was most likely opened on the usual port.

## Optional: a permanent install

Only if the user wants to type `agnt` instead of `npx -y @standardbeagle/agnt`:

```bash
npm install -g @standardbeagle/agnt    # or: pip install agnt
```

More: [README](https://github.com/standardbeagle/agnt#readme) and
[docs](https://dev.standardbeagle.com/agnt/getting-started).
