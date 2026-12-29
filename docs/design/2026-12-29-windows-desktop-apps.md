# WinForms and WPF apps

Status: design and a small working proof, 2026-12-29. Task 1 of § 12 is built.
The build tasks in § 12 are approved.

The question: can agnt do for a Windows desktop app what it does for a web page:
find and inspect controls, click and type, take screenshots, catch errors, and
record a run and play it again?

## 1. Recommendation

**Let the AI coding tool use Microsoft's `winapp` for everything it already
does, and build only what it lacks.** `winapp` 0.9.0 (free, MIT, in preview)
inspects, clicks, types into and photographs both kinds of app today, with
nothing added to them. agnt should not wrap those commands in tools of its own.

agnt adds four things:

| What agnt adds | Why `winapp` does not cover it |
|---|---|
| **Errors as incidents**, with type, message and stack | It sees a crash. An exception that WPF or WinForms catches for the app, it reports as a number or not at all (§ 5) |
| **Record what a person does, and replay it** | It records video. Recording steps is not there and not announced (§ 6) |
| **The app as part of the project**: started from `.agnt.kdl`, stopped with the session, given its **mocks** | It starts one app at a time and knows nothing of a project |
| **agnt in WSL, app on Windows** | Its commands work from WSL. Errors and recording need a way across (§ 8) |

The first two need a **small helper inside the app**. It is the same assembly
that mocks for [injected services](2026-12-29-dotnet-service-mocks.md) use (cited
as "Mocks §"), and agnt can load it **without a change to the project**.

If only one thing is built, build the errors: that is where the AI is blind.

## 2. What `winapp` does, tried on both apps

Tried on GitHub's `windows-latest` with a WinForms app on .NET 8 and a WPF app
on .NET 10, neither of which refers to agnt or `winapp`:

| Need | Command | Result |
|---|---|---|
| Find and inspect | `ui inspect --interactive`, `--json` | Both. Controls are found by the developer's own names (`customer`, `save`) |
| Click, type | `ui click`, `ui send-keys --via send-input` | Both. Real mouse and keyboard; needs an unlocked desktop |
| Act without the mouse | `ui invoke`, `ui set-value` | Both. Works by UI Automation |
| Wait for a result | `ui wait-for --value` | Both |
| Screenshot | `ui screenshot` | Both; the window alone |

A command takes about 0.2 s; a real mouse click 0.4 s (medians of 58 commands on
the CI machine).

Its limits, from its documentation unless marked:

- Its overlay for choosing an element and leaving a comment for the AI is for
  WinUI 3. It refuses WPF and WinForms.
- `winapp run` takes an ordinary WPF or WinForms project only with
  `-p WindowsPackageType=None` (tried).
- An ordinary program cannot use the window of an elevated one. That is a
  Windows rule.
- The value of a WPF `RichTextBox` cannot be set.
- It sends usage data to Microsoft unless `WINAPP_CLI_TELEMETRY_OPTOUT=1`.
- It is a preview. Commands and output may change, so agnt checks the version
  and says which one it was tested with.

## 3. Outside or inside

Outside means UI Automation, the interface screen readers use and `winapp` is
built on. Inside means code running in the app.

| | From outside | From inside | Use |
|---|---|---|---|
| Find, inspect | Complete for this purpose | Would add the view model and binding behind a control | Outside |
| Click, type | Real input, the same as a person's | Would skip the input path being tested | Outside |
| Screenshot | Yes, also of a covered window | WPF can draw itself; no gain | Outside |
| Exceptions | A crash. In WinForms also the dialog, or an error number | Type, message and stack of those that reach WPF or WinForms | **Inside** |
| WPF binding errors | Only as the app's debugger | Yes | **Inside** |
| Recording, WPF | Workable, a message for every key | One step for each action | **Inside** |
| Recording, WinForms | **Not enough**: .NET's own UI Automation client is not told of a button press or a check box | One step for each action | **Inside** |
| Replay | Yes | Not needed | Outside |
| Works on any app | Yes, .NET Framework and native too | .NET 8 and later | |

The rule: **act from outside, listen from inside.** The helper presses nothing.

## 4. The helper

**How it gets in.** .NET runs a "startup hook" before a program's `Main` when the
variable `DOTNET_STARTUP_HOOKS` names an assembly
([.NET's description](https://github.com/dotnet/runtime/blob/main/docs/design/features/host-startup-hook.md)).
agnt sets it for the scripts of a project it recognises as WinForms or WPF; one
line in `.agnt.kdl` turns it off. No package, no line of code, nothing to forget
in a release: the app does not contain it.

What the proof taught about that:

- Every .NET program the script starts runs the hook, the compiler too. The
  helper does nothing until it sees WPF or WinForms.
- In a WPF app WPF is loaded *before* the hook runs. In a WinForms app it comes
  later. The helper has to look for both.
- If the file is missing, the program dies at start. agnt sets the variable only
  after checking that the file is there. A hook the user already has is kept, and
  agnt's is added to it.
- **`dotnet watch` drops it.** It puts its own hook in place of the one it was
  given ([dotnet/sdk#56467](https://github.com/dotnet/sdk/issues/56467), open).
  Tried with SDK 11.0.101, on Linux with a small hook and a console app:

| Started with | Helper loaded |
|---|---|
| the `.exe`, `dotnet run` | yes |
| `dotnet watch` | **no** |
| `dotnet watch --no-hot-reload` | yes |
| `dotnet watch -e DOTNET_STARTUP_HOOKS=<file>` | yes |

  So agnt adds `-e` where it writes the command, and otherwise tells the user
  that errors and recording are off and why. Whether hot reload still works with
  `-e` was not tried.
- It does not work on .NET Framework, or in programs compiled ahead of time.
  There `winapp` alone remains.

**One helper with the mocks for injected services.** Same assembly, one
connection, one check of who is at the other end:

| | Mocks of injected services | Errors and recording |
|---|---|---|
| Starts through | `services.UseAgntMocks()`, in the app's code | the startup hook |
| Needs a change to the project | yes, a package and one line | no |
| Comes from | NuGet | the agnt installation |

**The hook has to be a file of its own.** An app with the package has its own copy
of the helper, seldom the same build as agnt's. If the hook *is* the helper, .NET
finds two builds of one name. Tried: **the app does not start**
(`FileLoadException`). So the hook is a tiny assembly with a name of its own. It
loads the app's copy if there is one and agnt's otherwise, and an error in it is
reported and never thrown. Tried both ways: the app's copy was used where there
was one, agnt's where there was not.

The app's copy may be older than agnt. The hello therefore carries a version and
what the helper can do, and agnt says what is missing.

**The connection** is that of Mocks § 8 and § 10: the app dials the daemon's
socket and never listens, checks the peer, and expects a token. Its new verb and
token are task 1 there and come first. One thing differs. agnt hands out
`AGNT_SERVICE_MOCKS` only for a project with a `dotnet` block, and
`UseAgntMocks()` waits for its mocks. Errors must not switch that on, so they get
a variable of their own, `AGNT_APP_SOCKET`. When both are set, both use the one
connection.

## 5. Errors

Each becomes an **incident**, like an error on a page.

| What happens | Seen from outside | From the helper |
|---|---|---|
| WPF: a button's code throws, the app swallows it | `winapp` says the button was pressed | type, message, stack, "handled by the app" |
| WPF: a binding names a property that does not exist | only under `winapp run --debug-output` | WPF's full message |
| WinForms: thrown by a real click | a second window, the error dialog | type, message, stack |
| WinForms: thrown by `ui invoke` | `HRESULT 0x80131509`, exit code 2 | **nothing**: it goes back to `winapp`, not to the app |
| Either: caught by the app's own `catch` | nothing | nothing |
| Either: the app crashes | the exception on stderr, an incident today; `winapp run` adds a dump | not needed |

`winapp run --debug-output` was tried as the other source. It shows WPF's binding
errors. For an exception it prints
`First-chance exception: CLR Exception (0xE0434352)`, with no type or message.
It also has to be the app's debugger, so Visual Studio cannot be.

Gaps:

- A WinForms app with its own `Application.ThreadException` handler. .NET allows
  only one, so the helper leaves it alone and looks for the standard dialog. With
  a handler there is no dialog and nothing is reported.
- An exception thrown by `ui invoke` in WinForms, and one the app's own `catch`
  takes.
- WPF errors before the first window has loaded.
- The helper takes the newest exception of the thread for the one in the WinForms
  dialog. Another thrown in between would be named instead.

Reporting exceptions as they are thrown would close all four, at the price of
noise from those an app expects. Task 3 decides, with numbers from a real app.

## 6. Record and replay

A person uses the app; agnt writes down steps, not mouse positions:

```json
{"action": "set-value", "id": "customer", "value": "Ada Lovelace"},
{"action": "set-value", "id": "password", "secret": true},
{"action": "toggle-on", "id": "express"},
{"action": "invoke", "id": "save"}
```

with the texts the window showed at the end. Replay does each step with `winapp`
and compares the texts. In the proof both apps were recorded under a real mouse
and keyboard and replayed. With Save broken on purpose, replay failed with
`status says "Saved Ada Lovelace", the recording said "Saved Ada Lovelace, express"`.

- **Recording from outside was tried too.** WPF reports every step, among a
  message for every key. WinForms reports the typing, but for a press on Save or
  a check box only that a "name" changed, which many other things also cause.
- **What is typed into a password box is not sent.** The step says that there was
  one, and replay stops until a variable with its name is set. A WinForms box seen
  masked once stays secret while the app shows its text. A WPF app that shows the
  password shows it in a second, ordinary box, which **is recorded** (§ 10).
- **Only when asked.** Without a recording running, the helper sends no steps, and
  text typed before it began is left out, unless the person goes on typing in the
  same box: a step holds the whole text of its box.
- **Alt shortcuts** in WinForms, such as Alt+S for Save, are not recorded yet.
- **A control needs a name.** WinForms designer names and WPF `x:Name` are used.
  `winapp`'s substitute for a control without one changes with every start, so
  recording names such controls instead of saving a step that cannot be replayed.
  The proof does not do this yet.

To users this is a **replay test**, and its file a **scenario**. The web version
answers the page's requests from the recording. A desktop app's requests do not
pass through agnt's **proxy**, so a desktop scenario runs against the app's real
services or its **mocks**. It needs its own kind of file: the web one is made of
pages, CSS selectors and requests.

## 7. agnt's web features on the desktop

"As is" means it works today or needs no design; "—" means there is no
counterpart.

| Web feature | On the desktop |
|---|---|
| `detect`, `run`, `proc`, autostart, `session`, `daemon`, `store`, `watch`, `channel_reply` | As is. `detect` has to recognise WinForms and WPF projects (task 1) |
| `proxy` (open, exec, navigate, resize) | — The app has no page or address. `winapp` drives the window; there is no script to run in it |
| `currentpage` | `winapp ui list-windows` and `ui inspect` |
| Indicator, **panel** | — in the app's window: agnt does not draw into it. See "pointing" below |
| **Inspect** | `winapp ui inspect` for reading. — for changing styles |
| **Sketch**, comments on an element | Not in version 1. Idea in task 8: a page that shows the window's screenshot with its controls marked |
| **Design mode**, **board**, **redesign**, `figma_export` | — They are made of page elements |
| **Design library**, **crawl** | — Reads CSS and links. XAML styles would be another product |
| Responsive mode, `responsive_audit` | — Window sizes can be tried with `winapp`; no widths to sweep |
| `get_incidents`, `error_queue`, `diagnose` | Errors of § 5 as incidents (task 3) |
| `verify_change` | Rechecks findings of page audits, so — here. New errors after a change: `get_incidents` with `since` |
| `snapshot` | Works on the files of `winapp ui screenshot`, tried on both apps at 100% and 150% scaling (task 6, done): `docs/mcp-tools.md`, "snapshot Tool: Windows desktop apps" |
| `replaytest` | § 6 (task 5) |
| `automation` | `winapp ui` |
| `mocks` | HTTP mocks reach a script agnt starts through its variables; from WSL they need task 1. Injected services: Mocks § 8 |
| `outbox` | As is when agnt runs on Windows: the app sends its mail to the outbox's address. From WSL not tried |
| Accessibility audit | Drive Microsoft's Axe.Windows, not a check of our own. Not in the list below |
| `api_audit`, `loading_audit`, `flow`, `proxylog`, chaos rules | — for the app's own requests, which do not pass the proxy. An HTTP **mock** has a log and **faults** |
| `security_audit`, `release_qa` | — Both check web pages |
| `devauth` | An app that signs in through a browser can use it by its address. Not tried |
| `walkthrough`, `demo` | — `winapp ui record` makes a video |
| `publish`, `tunnel` | — Nothing to serve |

**Pointing.** On a page, a person clicks a thing and tells the AI "this one".
`winapp` offers that only for WinUI 3, and nothing here replaces it yet. It is
the largest difference left between a web page and a desktop app under agnt.

## 8. agnt in WSL, the app on Windows

Three things have to cross.

1. **Driving.** `winapp.exe` is started from WSL like any Windows program.
   Tried from WSL 2: the
   same commands on both apps, no slower than on Windows itself.
2. **Starting.** agnt already starts scripts with a Windows path through
   `cmd.exe`. But variables cross only if `WSLENV` names them, and agnt never
   sets it, so the mocks' addresses do not reach a Windows app today. The variable
   that turns `winapp`'s usage data off needs it too (task 1).
3. **Listening.** An app on Windows cannot open a socket that lives in WSL 2. So
   agnt in WSL starts a **relay**: its own Windows program, `agnt.exe`. The relay
   opens the socket for one app on the Windows side, starts the app, and passes
   the lines on through its standard input and output.

```
WSL                          │ Windows
daemon ── stdin / stdout ────┼── relay (agnt.exe) ◄── dials ── helper in the app
AI coding tool ──────────────┼── winapp.exe ── UI Automation ──► the app
```

Nothing listens on a network, not even on `127.0.0.1`. When agnt goes, the
relay's input ends and it closes the app. The proof's relay ends only the program
it started; task 4 has to end that program's children as well, or the app outlives
`dotnet run`. The proof's relay is started the same
way on Windows and from WSL. Errors, recording and
replay all work with agnt's side in WSL 2.

The relay also closes the hole in Mocks § 8, "the daemon in WSL and the app on
Windows do not meet". It needs agnt installed on the Windows side in the same
version. If it is not, agnt says so, and `winapp` still works.

## 9. Free or Pro

Left open. The pricing task proposes it.

## 10. Security review

Done with the `security-boundary-review` skill on this design and the proof. The
boundary: who can see into, or act through, an app a developer is running.

| Attack | Answer | Evidence |
|---|---|---|
| A caller on another machine | No new listener on a network in any posture. The helper dials, and refuses `\\server\...` before it dials. The relay speaks through stdin and stdout | test `another machine` |
| A visitor of a tunnel or a page starts a recording or a replay | The control WebSocket gets no desktop message. Both are reached through the daemon's own socket only | design; task 5 tests it |
| Another user waits on the socket | The operating system says who is at the other end, before a byte is sent (the mocks' check, same file) | test `another user`, with a real second user |
| A program that did not start the app | It has to send the token agnt put into the app's environment | test `somebody who did not start the app` |
| A program of the same user | Not defended against: it can use UI Automation itself, or read the environment | none needed |
| Taking control through the helper | It understands two lines, "record on" and "record off", of at most 64 bytes. It cannot press, set or run anything | in the code; the limit is **not tested** |
| Secret text in a recording | The value of a password box is not sent. Ordinary boxes are recorded as typed, also the one in which a WPF app shows a password | test, and the guard taken out; the shown password is a gap |
| Text from before a recording | Steps are sent only after "record on", and what a box held until then is left out unless it is edited further | tests; both guards taken out, the second in the WinForms app only |
| Recording without the person's knowledge | **Not answered.** The AI, or any program of the user, can ask for one, and the window does not show it | gap |
| Secrets in an error | **Not answered.** Messages, stacks and binding errors are sent whenever the helper is loaded, and may hold a connection string or a customer's name | gap |
| An app agnt did not start is driven | agnt passes `winapp` the process id it started, never a title. What the AI does with `winapp` by itself is under the AI coding tool's own permissions, and reaches **every** window of the user | design |
| Text from the app steers the AI | Exception messages and control names are labelled as data from the app | task 3 |
| The app speaks as the relay, for example names another process id | The relay passes on only the helper's own kinds of message | in the code; **not tested** |
| A flood of errors | 1000 waiting messages, 8 KB a text, and the number of dropped ones is sent | in the code; **not tested** |

**Gaps, each with its task.**

- *A replayed password is on `winapp`'s command line*, where other programs of
  the user, and any log of started programs, can read it. The command takes it no
  other way; Microsoft's library behind it would. Task 5 chooses between the
  library and a request to `winapp`. Until then replay is for test accounts.
- *Recording is not visible to the person.* Task 5: agnt says so where the person
  is, in the terminal and by a message, and a recording ends by itself after a
  time.
- *Secrets in errors.* Task 3 decides what is cut out before an error leaves the
  app. The mocks keep exception messages out of their log for this reason, but an
  error without its message is worth little here.
- *The token stays in the app's environment*, so programs the app starts inherit
  it, and the hook with it. Only the first connection is accepted. Task 2 removes
  both variables once they are read.
- *A recorded text box can hold something secret* that is not a password box.
  The WPF box that shows a password is one. Task 5 shows the values before a
  scenario is saved.
- *Not tested*: the elevation check, because the CI user is always elevated; the
  limit on requests; the queue of errors; the relay's filter. Task 2 tests all but
  the last, task 4 the last.
- *The relay gives the token to whoever connects first* and does not check who
  that is. Its socket is in the user's own temporary folder. Task 4 adds the check.

**How the guards were tested.** Six were taken out one at a time on a CI
machine: address, peer, token, password, "not from before", "only when asked".
Each time the named test failed because the refusal was missing
(`tests/without-guard.sh`). The first round of this was wrong: "token" failed
because the helper was not running at all. The tests now ask what happened in place of the refusal.

A second reviewer, given the design and the code, found 23 points. Those in the
proof that could be fixed there are. Text from before a recording has a test now;
the WinForms box that shows its password has **none**. Three points had been
promises this document made and the code did not keep: that a password never
leaves the app, that nothing from before a recording is sent, and that an app with
the package would work beside the hook.

`AGENTS.md` needs no new row in its table of listeners. The "Daemon control
socket" row would name the helper, and the relay's per-app socket on Windows
needs an entry when task 4 is built.

## 11. The proof

On the branch `proof/windows-desktop`, not to be merged:
[`proofs/windows-desktop`](https://github.com/standardbeagle/agnt/tree/proof/windows-desktop/proofs/windows-desktop).
All 28 jobs of [run 52561397425](https://github.com/standardbeagle/agnt/actions/runs/52561397425)
passed on GitHub's `windows-latest`, 2026-12-29.

| Shown | Test |
|---|---|
| `winapp` inspects, sets, clicks, types and photographs both apps, with nothing of agnt's in them | `TestWinappDrivesTheApp`, `TestTheAppsHoldNothingOfAgnts` |
| Errors of both apps with type, message and stack | `TestErrors` |
| Record a person, replay, and fail on a broken app, naming the control | `TestRecordAndReplay`, `TestNothingFromBeforeTheRecording` |
| The same recording from outside | `TestRecordingFromOutside` |
| Who may talk to the helper | `TestWhoMayDriveTheHelper` |
| agnt's side in WSL 2 | job `wsl` |
| Startup hook, `dotnet watch`, and an app with another build of the helper | jobs `hook with …`, on Linux |

What it does not show:

- agnt itself. A small program stands in for the daemon and the relay.
- One connection for mocks and errors. The proof shares the peer check. Its hook
  is still the helper itself; the hook of its own (§ 4) was tried apart from it.
- A real app. Both samples are one window with six controls: no menus, lists,
  grids, radio buttons, drag and drop, second windows or third-party controls.
- Visual Studio, hot reload, .NET Framework, or a locked screen.
- What the helper costs a busy app.

## 12. Build tasks

All eight are approved (29 December 2026). In order. Each can be built and tested by itself. Mocks tasks 1 and 2 (the
daemon's verb, the token, the package) are approved there and come first; tasks
marked M need them.

1. **Desktop projects.** Recognise WinForms and WPF; start the app from
   `.agnt.kdl`; find `winapp`, check its version, and tell the AI coding tool when
   to use it; from WSL, pass agnt's variables on through `WSLENV` and check that
   the mocks can be reached. Shares detection with Mocks task 3. **Built.** Tried
   on `windows-latest`: a WinForms and a WPF app in Windows reach mocks on WSL 2's
   `127.0.0.1` under WSL's default settings, and not with
   `localhostForwarding=false`, which agnt then reports.
2. **One helper.** (M) Bring errors and recording into the mocks' assembly; the
   hook as a file of its own; a version in the hello; clear the variables once
   read; `-e` for `dotnet watch`; the switch in `.agnt.kdl`; a clear message when
   the helper cannot load; build and ship both files with agnt for Windows.
3. **Errors as incidents.** (M) § 5, with a source of its own, the "data from the
   app" label, what is cut out as secret, and the decision on the exceptions the
   helper misses.
4. **The relay for WSL.** (M) § 8, for the service mocks as well. Starts with a
   `security-boundary-review`.
5. **Record and replay.** (M) § 6: scenario file, `replaytest` actions, controls
   without a name, menus, lists, grids, second windows, Alt shortcuts, the notice to the
   person, the password gaps.
6. **Window snapshots.** Try `snapshot` on `winapp`'s screenshots, and describe it
   if it works as expected.
7. **CI and user guide.** The proof's tests, moved to the product, on a Windows
   runner; a page in `site/docs/features/`.
8. **Pointing at a control.** A design and a proof only: the window's screenshot
   with its controls marked, in a browser page, so that **sketch** and comments
   work on it. It would bring desktop content to the control WebSocket, so it
   needs a security review of its own.

Not proposed: agnt tools that repeat `winapp`'s commands, .NET Framework inside
the app, a desktop design library, an accessibility check of our own.

New glossary entries, with the task that builds them: **App helper**, "the part
of agnt that runs inside a .NET desktop app under development" (task 2), and
**Relay**, "agnt's Windows program that connects an agnt in WSL to an app on
Windows" (task 4). **Replay test** and **scenario** would say "a browser or a
desktop app" (task 5).

## 13. Decided by the user, 29 December 2026

1. All eight tasks of § 12 are approved.
2. The shared assembly and its package are named `Agnt.AppHelper`, because it now
   does more than mocks. This replaces `Agnt.ServiceMocks` (Mocks § 13) and has to
   be done before the first publication.
