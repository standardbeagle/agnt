---
id: any-tool-incidents
title: "Any tool. Every browser error."
description: A terminal coding tool with no MCP connection gets every browser error as its next input through agnt incidents watch. A shopper's search crashes the page, the error arrives with file and line, the shell command inside it arrives as plain text and never runs, and the tool's fix holds on the same search.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Any tool. Every browser error.

Not every coding tool talks MCP. `agnt incidents watch -- COMMAND` reaches
the ones that don't: agnt runs your tool's own command once for every
browser error, with the error as its input. The error text is handed over as
a plain argument, never through a shell, because it can carry whatever a user
typed.

<DemoVideo
  src="/video/any-tool-incidents.webm"
  poster="/img/any-tool-incidents-poster.webp"
  label="Demo: a seed catalog built by a terminal coding tool with no MCP connection. agnt incidents watch runs the tool once per browser error. A shopper pastes a query holding a shell command into the search box and the search crashes; within a second the tool receives agnt's error digest, naming the error, app.js and line 12, as one plain argument. ls shows the pasted command never ran. The tool escapes the search text, and after a reload the same search answers without a new error." />

*Narrated, 1:01. The app is a small seed catalog made for the film.*

**At a glance**

- **Situation:** Your coding tool runs in a terminal and has no MCP connection, so it can't see the browser. It just built a seed catalog with a search box.
- **agnt features:** `agnt incidents watch -- COMMAND` (runs a command once per incident digest, with `{message}`, `{level}`, `{session}` and `{json}` filled in, never through a shell), `--register` to own a session for a tool `agnt run` didn't start, and agnt's in-page error card. Reference: [`get_incidents`](/api/get_incidents) and [`docs/mcp-tools.md`](https://github.com/standardbeagle/agnt/blob/main/docs/mcp-tools.md#incident-pings-without-the-mcp-server-agnt-incidents).
- **Result:** The error reaches the tool with its file and line in under a second. The shell command the shopper pasted arrives as text and never runs, and the tool's fix holds on the same search.

## What happens

**Context (0:00).** The video shows the seed catalog and says the tool that
built it has no MCP connection.

**One command.** The tool's terminal runs
`agnt incidents watch -- my-coding-tool ask "{message}"`. agnt registers a
session for it and waits for browser errors.

**The crash.** A shopper pastes `+$(touch owned)` into the search box. The
page passes the text straight to `new RegExp`, which throws, and the list stops
updating. agnt's own error card on the page shows the error and that it was
sent on.

**The error arrives.** agnt starts the tool with the incident digest as its
input: `[agnt] 1 new error · Uncaught SyntaxError: Invalid regular
expression: /+$(touch owned)/i: Nothing to repeat · at app.js:12`. That is the
error, the file and the line, as one argument.

**Nothing ran.** The digest text contains the shopper's shell command. agnt
never runs the command through a shell; the text lands in a single argument,
so `ls owned` finds no such file.

**The fix.** The tool escapes the search text before building the pattern.
After a reload the same search answers "No seeds match your search.", no new
digest reaches the tool, and agnt's card still counts one occurrence.

<MadeWithAgnt demo="any-tool-incidents">

The browser crash, `agnt incidents watch`, the error digest, its timing and the check that the pasted shell command never ran are all real. The terminal coding tool is a scripted stand-in rather than a live model: it prints the exact argument agnt gave it and applies a prepared fix.

</MadeWithAgnt>
