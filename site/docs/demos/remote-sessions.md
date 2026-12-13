---
id: remote-sessions
title: "Close the laptop. The work keeps going."
description: Your AI coding assistant works in a session the dev box's agnt daemon owns. The SSH link drops and agnt ssh reconnects on its own; the terminal closes and a new one reattaches to the same session, with everything the AI did while nobody was watching.
---

import DemoVideo from '@site/src/components/DemoVideo';

# Close the laptop. The work keeps going.

When your AI coding assistant works on a dev box over SSH, a dropped Wi-Fi
link or a closed laptop normally kills the shell and the AI with it. With
`agnt ssh`, the session lives in the dev box's agnt daemon, not in your
terminal. The link can drop and the terminal can close, and the work goes on.
When you reconnect, the same session comes back, along with everything it
printed while you were away.

<DemoVideo
  src="/video/remote-sessions.webm"
  poster="/img/remote-sessions-poster.webp"
  label="Demo: on a laptop terminal, agnt ssh connects to a dev box and Claude starts migrating twelve checkout test files in a session the dev box's agnt daemon owns. The TCP link is cut; agnt ssh retries with backoff and reattaches the same session once the link is back, and the files migrated while it was down are on screen. The terminal window is closed; a new terminal runs the same agnt ssh command, reattaches the same session with its scrollback, and the migration finishes." />

*Narrated, 0:59. The dev box is a real OpenSSH server on the recording machine, reached through a relay the video cuts ([`upstream.mjs`](https://github.com/standardbeagle/agnt/tree/main/site/screenshots/demos/remote-sessions/upstream.mjs)).*

**At a glance**

- **Situation:** Your AI is migrating a shop's checkout tests on a dev box you reach over SSH. Then the Wi-Fi drops, and later you close the terminal.
- **agnt features:** [`agnt ssh`](/features/remote-sessions) (a session the remote agnt daemon owns, automatic reconnect with backoff, reattach with scrollback replay) and `agnt run`.
- **Result:** Neither the dropped link nor the closed terminal stopped the work. Both times the same session came back, with what ran while nobody was attached.

## What happens

**Connect (0:00).** In the laptop's terminal, `agnt ssh devbox:/tmp/harbor-shop`
connects to the dev box using the laptop's own `~/.ssh/config` and
`known_hosts`. It opens a session named after the project, and the dev box's
agnt daemon owns it.

**The AI starts.** Inside that session, `agnt run claude` starts the AI, which
works through twelve test files and prints a timestamped line for each.

**The Wi-Fi drops.** The TCP link to the dev box is cut. agnt ssh reports the
lost connection and retries with backoff (1 s, 2 s, 4 s …). The pill at the top
shows the link's real state.

**The link comes back.** agnt ssh reconnects and reattaches the same session,
not a new one. The lines the AI printed while the link was down are there,
with their timestamps.

**Close the terminal.** The terminal window closes, taking `agnt ssh` with it.
The session is still on the dev box's session list.

**A new terminal.** The same `agnt ssh` command in a new terminal reattaches
the same session and replays its scrollback. The AI finishes the migration
live.

## How it's made

The take runs everything for real on the recording machine:
- **The dev box** is an unprivileged `sshd` with its own host key, with this
  checkout's `agnt` on its `PATH` and its own daemon.
- **The laptop** is a `ttyd` terminal with its own home directory. Its SSH
  config points at the dev box through a small TCP relay.
- **The dropped link** happens when the relay closes every connection and
  refuses new ones for a few seconds.
- **Closing the terminal** unloads the `ttyd` page, which hangs up the shell
  and `agnt ssh`.

The take checks the dev box's own session list, the relay's connections and the
AI's progress at every step. It throws if the session is missing, if more than
one session exists after the reattach, or if no work happened while the link
was down.

The AI is a scripted stand-in (`claude-stub.sh`) installed on the dev box as
`claude`. It prints a line per test file on a clock and waits for a signal
before the last one, so the finish lands after the reattach. Everything agnt
prints is agnt's own output. `make demo NAME=remote-sessions` re-records it;
it needs `sshd` and `ttyd` on the recording machine.
