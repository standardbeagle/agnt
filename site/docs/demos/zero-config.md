---
id: zero-config
title: "Just run agnt"
description: In a standard npm project with a dev script and no .agnt.kdl, type agnt. It starts your AI coding tool, runs npm run dev behind a proxy, and sends your AI short, filtered messages for build, server and browser errors, plus a Full Page Audit at the press of a button.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Just run agnt

You have a normal project with a `dev` script in `package.json`. You don't
need a config file first. Type `agnt`: it starts your AI coding tool, runs
`npm run dev`, puts a proxy in front of it, and keeps your AI told about what
breaks, without pasting whole logs into the conversation.

<DemoVideo
  src="/video/zero-config.webm"
  poster="/img/zero-config-poster.webp"
  label="Demo: in an npm project with a dev script and no .agnt.kdl, you type agnt. It starts the AI coding tool, the dev server and a proxy on 127.0.0.1. A missing bracket breaks the Vite build and the AI gets a few lines instead of the whole log. Placing an order returns a 500 and the AI gets the TypeError behind it. While the AI works, five clicks throw the same page error five times; agnt waits, then sends one message. Last, Full Page Audit in agnt's panel grades the page and Send delivers the result to the AI." />

*Narrated, 1:21. The shop and its bugs are made up for the video ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/zero-config/upstream.mjs)).*

**At a glance**

- **Situation:** A Vite project with `npm run dev`, no `.agnt.kdl`, and one AI coding tool installed.
- **agnt features:** the bare [`agnt`](/agnt-kdl) command, the generated `.agnt.kdl`, error forwarding into your AI's terminal, and the panel's Full Page Audit.
- **Result:** One word starts everything. Three layers break, and each reaches your AI as a short message that names the cause.

## What happens

**One word (0:00).** `ls -A` shows no `.agnt.kdl`. You type `agnt`. With one
coding tool on your `PATH`, agnt starts it straight away. With several, it
starts the first one it finds and names the others. agnt writes an `.agnt.kdl`
for the project, runs `npm run dev`, and opens a proxy on `127.0.0.1`.

**The build breaks.** A bracket goes missing from `src/cart.ts`. Vite prints
the failure twice, with a stack trace. Your AI gets a few lines: *Build
failed: Expected ")" but found ";"* with the file and line, and the request
that failed because of it. The video shows the line counts measured in that take.

**The server breaks.** Placing a guest order returns a 500, and the page only
says *Something went wrong*. The message your AI gets carries the cause from
the response: *TypeError: Cannot read properties of undefined (reading 'zip')*.

**The page breaks while your AI is busy.** Five clicks on *Apply* throw the
same error five times. agnt holds the message until your AI's terminal goes
quiet, then sends one, with the count in it: *(×5)*.

**Full Page Audit.** Open agnt's panel on the page, press the tools button,
then **Audit** and **Full Page Audit**. agnt attaches the result to a message.
Press **Send** and your AI gets the grade, the score and the area to look at
first, with a summary saved in `.agnt/audit/SUMMARY.md`.

## Limits

- agnt looks for a `dev` script to run. A project without one needs an
  [`.agnt.kdl`](/agnt-kdl).
- agnt trusts the `.agnt.kdl` it writes itself. One that arrives with a clone,
  or that changes later, runs nothing until you approve it: see
  [Safe by default](./safe-by-default.md).
- Each error is typed to your AI once. If it happens again before your AI has
  looked at it, agnt adds to the count in its incident inbox and does not send
  it again.
- "Busy" means your AI's terminal is still printing. If it never goes quiet,
  agnt delivers after two minutes anyway.

## How it's made

Recorded by the scripted demo engine in a throwaway world under
`/tmp/zc-world`, with its own `HOME`, state directory and agnt daemon. The
terminal is a real shell in [ttyd](https://github.com/tsl0922/ttyd). The AI is
a scripted stand-in installed as `claude`: it logs what agnt types to it and
applies a fixed one-line edit for each bug. The take reads the process table,
the kernel's socket table and the stand-in's log. It throws if a server or the
proxy doesn't start, if a message lacks its cause, if any error is
sent twice, if the message about the five page errors doesn't count five, if that message arrives before the AI is done,
or if the grade the AI receives isn't the one the panel computed.
