---
id: agnt-init
title: "Set up a project with agnt init"
description: agnt init has your AI write a detailed .agnt.kdl with scripts, start order, a hook and a proxy. Nothing in it runs until you approve it with agnt allow, and every later change needs your approval too, unless you make it in agnt's own editor.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Set up a project with agnt init

Some projects need more than one dev command: an API, a worker, a web page,
started in the right order. `agnt init` opens your AI coding tool in a one-time
setup mode, and it writes one file, [`.agnt.kdl`](/agnt-kdl), that says how they
fit together. You read it and approve it with `agnt allow`. From then on
`agnt run` starts everything, and every change to the file comes back to you.

<DemoVideo
  src="/video/agnt-init.webm"
  poster="/img/agnt-init-poster.webp"
  label="Demo: a project with an API, a worker and a web page in plain folders. agnt init opens the AI in setup mode and it writes .agnt.kdl with three scripts, start order, an on-start hook, auto-restart and a proxy. Nothing runs until you type agnt allow; then agnt run starts the API first, then the worker, the web page and the proxy. Later the AI adds a mail catcher to the file. It does not run, and the next session starts nothing until you check the diff and approve it. Last, a setting is changed in agnt's own editor: the approval is kept, and only the worker restarts." />

*Narrated, 1:25. The project and the AI's replies are made up for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/agnt-init/upstream.mjs)).*

**At a glance**

- **Situation:** Your own project, with three processes that depend on each other and nothing that says so.
- **agnt features:** `agnt init`, start order with `depends-on`, an `on-start` hook, `auto-restart`, a proxy on a fixed port, approval with `agnt allow`, and the built-in config editor.
- **Result:** One command starts the whole project, and no change to the setup runs without your approval.

## Do you need agnt init?

Often not. In a project agnt recognizes, such as an npm app with a `dev`
script, the first `agnt` or `agnt run` writes `.agnt.kdl` itself and starts your
dev server. `agnt init` there writes the same file without opening your AI.
agnt approves the file in that case, because it generated every byte from your
project's own dev command. `agnt init` opens your AI when agnt can't work the
setup out, as in this video.

## The file

```kdl
scripts {
    api {
        run "node api/server.mjs"
        ports 18462
        url-matchers "API ready on {url}"
        autostart true
        hooks {
            on-start "node tools/seed.mjs"
        }
    }
    worker {
        run "node worker/run.mjs --every 5"
        depends-on "api"
        auto-restart true
        autostart true
    }
    web {
        run "node web/server.mjs"
        ports 18463
        url-matchers "Web ready on {url}"
        depends-on "api"
        autostart true
    }
}

proxies {
    web {
        script "web"
        listen-port 18464
    }
}
```

- **`url-matchers`** tells agnt when a script is ready: when it prints its URL.
- **`depends-on`** holds a script back until the one it names is ready.
- **`hooks`** run a command when a script starts, stops, crashes or restarts. This one loads sample data.
- **`auto-restart`** brings a script back when it exits.
- **`proxies`** puts agnt's proxy in front of a script's URL. `listen-port` keeps its address the same on every run.

Every setting is in the [`.agnt.kdl` reference](/agnt-kdl).

## Approval and updates

**Your AI wrote it, so you approve it.** agnt runs nothing from a file it hasn't
seen you approve. Read it, then run `agnt allow` in the project directory.

**A change made outside agnt** (by your AI, your editor or a `git pull`) needs a
new approval. Scripts that are already running keep running, and the change
waits. Open a new session and agnt says the file changed and starts nothing.
Check the diff, run `agnt allow`, and reopen the session.

**A change made in agnt's own editor** applies live. In an `agnt run` session
press Ctrl+→, type `:config`, edit, and save with Ctrl+S. If the file was
approved before the edit, it stays approved. agnt restarts only what you
changed: in the video the worker gets a new process, and the API, web page and
mail catcher keep theirs. The editor won't save a file that doesn't parse.

## Limits

- Approval covers `.agnt.kdl`, not the programs it runs.
- agnt doesn't watch the file. A change made outside its editor takes effect in the next session, after you approve it.
- agnt gives your AI no tool to approve a file, but an AI that can run shell commands could still type `agnt allow`.

See [Safe by default](./safe-by-default.md) for what this does with a cloned
repo you don't trust yet.

## How it's made

Recorded by the scripted demo engine in a throwaway world under
`/tmp/in-world`, with its own `HOME`, approval store and agnt daemon. The
terminal is a real shell in [ttyd](https://github.com/tsl0922/ttyd). The AI is a
scripted stand-in installed as `claude`: it is launched with agnt's real setup
prompt, and writes prepared files. Short waits while sessions close are cut.
The take reads processes and sockets from `/proc`, and throws if anything runs
before approval, if the worker or web page starts before the API is ready, if
the AI's edit runs without a new approval, or if the live edit restarts anything
but the worker.
