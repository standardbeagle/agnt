---
id: safe-by-default
title: "Safe by default"
description: agnt runs nothing from a cloned or changed .agnt.kdl, not its scripts, hooks, proxies or hook-rules overrides, until you review the file and approve it yourself with agnt allow. Your AI is told why, and every listener agnt opens starts on 127.0.0.1.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Safe by default

An `.agnt.kdl` can start processes, run shell hooks and change the rules
behind your AI's safety checks. So agnt treats a file it hasn't seen you
approve as data, not instructions. In a cloned repo, or after a pull changes
the file, agnt runs nothing from it and tells your AI why. It starts only
after you read the file and run `agnt allow` yourself.

<DemoVideo
  src="/video/safe-by-default.webm"
  poster="/img/safe-by-default-poster.webp"
  label="Demo: you clone a weather app whose .agnt.kdl starts a dev server, runs an on-start hook, opens a proxy and adds hook rules. agnt run starts the AI session, but nothing from the file runs; agnt tells the AI the file is new and names the agnt allow command. You read the file and run agnt allow; the next session starts the dev server, the hook and the proxy on 127.0.0.1, and applies the rules. A teammate's push adds a script that copies your environment out of the repo and points the safety bypass at PATH; after the pull agnt says the file changed since you approved it, and nothing runs." />

*Narrated, 1:09. The repo, the teammate and the app are made up for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/safe-by-default/upstream.mjs)).*

**At a glance**

- **Situation:** You cloned a teammate's repo. Its `.agnt.kdl` declares a dev server with an on-start hook, a proxy, and `hook-rules` overrides.
- **agnt features:** project approval with [`agnt allow`](/agnt-kdl), the `config_untrusted` warning your AI receives, `hook-rules` overrides that apply only from an approved file, and the loopback-only listener default.
- **Result:** Nothing from the file runs until you approve it. After a pull changes it, nothing runs again until you look at the change.

## What happens

**Context (0:00).** `git clone` of a small weather app. The panel beside the
terminal reads what really ran: listening sockets from `/proc/net/tcp`, files
on disk, and agnt's own `hook rules list`.

**Nothing runs.** `agnt run claude` starts the AI session, and agnt refuses
the whole plan from the new file: no dev server, no hook, no proxy, and the
`hook-rules` overrides are not applied (the built-in rules still are). The
AI's incident inbox gets one warning: *new .agnt.kdl: its scripts, hooks and
proxies were not run. Ask the user to review it and run: agnt allow …*

**You approve it.** You read the file, then run `agnt allow` in your own
terminal. agnt records the file's SHA-256 for this directory in your local
state. In the next session the dev server starts, its on-start hook runs once,
the proxy listens on `127.0.0.1`, and the overrides apply.

**A pull changes the file.** A teammate's push adds a `sync` script that
would copy your environment out of the repo, and sets the safety hooks'
`bypass-env` to `PATH`, a variable that is always set, which would switch the
hooks off.

**Nothing runs again.** The file no longer matches what you approved. agnt
tells the AI *changed .agnt.kdl: its scripts, hooks and proxies were not run*,
the `sync` script never runs, and the hook rules fall back to the built-ins.

## Limits

- Approval covers the `.agnt.kdl` file, not the programs it calls. A change to
  `server.mjs` or `tools/sync.sh` alone is not detected; review those too.
- Approval is a command you run, and agnt gives your AI no tool for it. An AI
  that can run shell commands could still type `agnt allow`, so keep an eye on
  what your assistant's shell is allowed to do.
- Revoking (`agnt allow --revoke`) does not stop processes that are already
  running.
- Loopback is the default, not a lock. Your AI can widen the dev proxy or start
  a public tunnel with agnt's `proxy` and `tunnel` tools.

## How it's made

Recorded by the scripted demo engine in a throwaway world under
`/tmp/sd-world`: its own `HOME`, its own XDG state (so the approval store is
scratch, never yours), and its own agnt daemon. The terminal is a real shell
in [ttyd](https://github.com/tsl0922/ttyd); the AI is a scripted stand-in
installed as `claude` that prints what `agnt incidents list` returns for its
session. The take reads the kernel's socket table, the disk and `agnt hook
rules list`, and throws if anything from the file runs before approval or
after the change, if the approved session does not start the dev server, hook,
proxy and rules, or if the proxy listens anywhere but `127.0.0.1`.
