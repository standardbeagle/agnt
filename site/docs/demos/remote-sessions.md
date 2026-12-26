---
id: remote-sessions
title: "Close the laptop. The work keeps going."
description: Your AI coding assistant works in a session the dev box's agnt daemon owns. The SSH link drops and agnt ssh reconnects on its own; the terminal closes and a new one reattaches to the same session, with everything the AI did while nobody was watching.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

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

*Narrated, 1:24.*

**At a glance**

- **Situation:** Your AI is migrating a shop's checkout tests on a dev box you reach over SSH. Then the Wi-Fi drops, and later you close the terminal.
- **agnt features:** [`agnt ssh`](/features/remote-sessions) (a session the remote agnt daemon owns, automatic reconnect with backoff, reattach with scrollback replay) and `agnt run`.
- **Result:** Neither the dropped link nor the closed terminal stopped the work. Both times the same session came back, with what ran while nobody was attached.

## What happens

**The job (0:00).** Your AI has to move a shop's twelve checkout test files to
a new cart, on a dev box you log in to over the network.

**Connect.** In the laptop's terminal, `agnt ssh devbox:/tmp/harbor-shop`
connects to the dev box using the laptop's own `~/.ssh/config` and
`known_hosts`. It opens a session named after the project, and the dev box's
agnt daemon owns it.

**The AI starts.** Inside that session, `agnt run claude` starts the AI, which
works through twelve test files and prints a timestamped line for each.

**The Wi-Fi drops.** The TCP link to the dev box is cut. agnt ssh reports the
lost connection and keeps retrying, waiting longer each time (about 1, 2, 3 and
then 9 seconds in this recording). The pill at the top
shows the link's real state.

**The link comes back.** agnt ssh reconnects and reattaches the same session,
not a new one. The lines the AI printed while the link was down are there,
with their timestamps.

**Close the terminal.** The terminal window closes, taking `agnt ssh` with it.
The session keeps running on the dev box, and so does the AI in it.

**A new terminal.** The same `agnt ssh` command in a new terminal reattaches
the same session and replays its scrollback. The AI finishes the migration
live.

<MadeWithAgnt demo="remote-sessions">

The laptop and the dev box are the same machine: the laptop is a terminal running a real shell, and the dev box is a real OpenSSH server with its own agnt daemon. A local relay drops the connection to stand in for lost Wi-Fi, and closing the terminal really hangs up `agnt ssh`. Everything agnt prints is its own output. Claude is a scripted stand-in that prints one line per file on a timer and waits for a signal before the final line so the finish lands after reattach.

</MadeWithAgnt>
