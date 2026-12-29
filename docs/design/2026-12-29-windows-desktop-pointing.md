# Pointing at a control of a desktop app

Status: design and a small working proof, 2026-12-29. Nothing here ships yet.
The build tasks in § 10 are approved.

This is task 8 of [WinForms and WPF apps](2026-12-29-windows-desktop-apps.md)
("Desktop §" below). On a web page, a person clicks a thing or draws on it and
tells their AI "this one". For a WinForms or WPF app nothing does that.

## 1. Recommendation

**Build the page: a browser page that shows the app's window as a picture, with
its controls marked.** agnt's **sketch**, its Element tool and the **panel** work
on it unchanged, and the AI gets the control's name. In the proof this took one
page and about 400 lines of Go. No line of agnt itself was changed.

Build it after the errors (Desktop task 3), not before. An AI that cannot see an
exception is stuck. One that is told "the second Remove button in Orders" usually
is not.

What it is worth depends on the control:

| The person means | Without this | With it |
|---|---|---|
| A control with a name of its own, `save` | Say so. The AI finds it with `winapp ui search` | Little gain |
| One of several alike, or one without a name | A description, and a guess | Exact |
| A place where something should go | A pasted screenshot with a scribble | A sketch, with sizes in the app's units |

## 2. The ways compared

| | A. Page with a picture | B. See-through window over the app | C. Build nothing |
|---|---|---|---|
| The person | points in the browser | points in the app itself | writes, or pastes a screenshot |
| Finds the control | yes, from `winapp ui inspect` | yes, by asking Windows what is at that point | the AI searches by the words |
| Sketch, comments | agnt's own, unchanged | all to be written again, for Windows | — |
| Can be out of date | yes (§ 4) | no | yes |
| New program on Windows | none | one | none |
| Who else could see it | needs care (§ 8) | nobody, it is not on the web | nobody |

B was tried too, in 47 lines of C#: a drag over the live app gives the right control,
also the right one of two alike, at all three scalings. It is better at pointing. But pointing is
the small part: a place to write, the drawing tools and the way to the AI would
all have to be built a second time, and kept the same as the web's. If people
find the picture's age a nuisance, B can later replace the *click* and leave the
rest.

Microsoft's own tool for this, `winapp devtools`, is for WinUI 3 and refuses
WPF and WinForms. We found no announcement that this will change. If it does, use
theirs and drop this.

## 3. How it works

```
browser ── proxy ──► the page: empty, the same for every app
   │         │
   │         └─ trusted callers only ─► picture and marks ◄─ winapp screenshot, inspect
   └─ sketch, message ─► control WebSocket ─► the AI       (as on any page)
```

- The page is served as if it were the user's app, so agnt puts its tools on it.
- It fetches the picture and the list of controls from a route for **trusted
  callers**.
- For each control it puts an invisible element over the picture, nested as the
  controls are: `<win-button id="save">`. To agnt's tools that is an ordinary page.
- agnt runs `winapp` only for the process it started, never by a window's title.
- The page shows the app's **front window**. When a dialog opens, that is the
  dialog; when it closes, the main window is back. The other windows' titles are
  listed. `winapp` lists the front window first; that is what we saw, its
  documentation does not promise it.

## 4. How the marks line up, and stay true

**Display scaling.** `winapp` gives positions in real screen pixels and each
window's scaling, and the picture is in real pixels too. So scaling needs no
arithmetic for the marks. It is used only to show the picture at the size the
window would have at 100%, so that "200×50" in a sketch means the app's units.

One correction is needed. Windows counts an invisible border as part of a window,
and the picture leaves it out. `winapp` does not say how wide it is, but the
difference between the two sizes does:

| Window | Border | Correction at 100% |
|---|---|---|
| ordinary | left, right, below | 7 px to the side |
| maximized | all four sides | 8 px both ways |
| WinForms without a border | none | none |
| WPF without a border | left, right, below | 6 px to the side |

If the sizes fit none of these, the page shows an error and no marks. Marks in the
wrong place would send the AI to the wrong control.

Measured by finding two colored fields in the picture itself:

| | 100% | 125% | 150% |
|---|---|---|---|
| WPF; WinForms that knows about scaling. Ordinary, maximized, borderless | 0 px | 0 px | 0 px |
| WinForms that does not (Windows enlarges it) | 0 px | 2 px | 1 px |

In the browser, on screens of density 1, 1.25 and 2, the marks are at most one
screen pixel off.

**When the app changes.** The page asks once a second. agnt then reads the
controls, which disturbs nobody, and takes a new picture **only if they changed**.
It must not take one every second: `winapp screenshot` waits for its turn and
holds the desktop, so it would get in the way of the AI's own clicks.

- The controls are read before and after each picture. If they differ, it is
  taken again, so picture and marks are of one moment.
- **Under a sketch nothing moves.** The picture stays until the sketch is done.
- **A change that only the picture shows is not noticed**: a color, a chart. Tried:
  it is not. The page says "as of 11:39:08" and has a Refresh button.
- A hidden browser tab asks for nothing.

## 5. A control without a name

It is described by its kind, its text and its place among its neighbours:
`button 'Remove', button no. 2 in orders`. `orders` is the nearest name above it.

- That is for reading, and true at that moment. It is not a name to store: another
  button before it, and the number is wrong. `winapp`'s own substitute changes with
  every start, so the AI is not given that.
- A name used twice counts as none.
- WinForms gives a control without a name a number that changes. It is not shown.
- **Something the app draws itself**, a chart for example, is one control in
  WinForms and none in WPF. There the click gives the window. A sketch still shows
  the AI the place.
- The best answer is a name in the code. The AI can add one, and the message
  should suggest it (task 2).

## 6. What the AI receives

This is the real text, from a run on Windows. A click on a control with a name:

```
from agnt browser: make this one green
proxy: window
page: http://127.0.0.1:50320/window/WpfPoint

element: #save
  tag: win-button
  id: save
  text: Save
  position: absolute
```

One without a name:

```
element: win-button[aria-label="button 'Remove', button no. 2 in orders"]
  tag: win-button
  classes: no-2-in-orders
  text: Remove
```

A sketch, with the path of a picture of the window and the drawing on it:

```
sketch: 2 shapes: 1) box around win-button.no-2-in-orders "Remove"; 2) box 200×50 inside img
  file: …\.agnt\audit\screenshots\screenshot-window-sketch-….png
```

`save` is the name in the code (`x:Name`, or `Name` in WinForms), so the AI can
search for it, and `winapp ui invoke save` presses it.

It is good enough to work with, and it is not yet good. It speaks of a web page:
"position: absolute" and "inside img" mean nothing here, and nothing says that
this is a desktop app or which command reaches the control. Task 2.

## 7. What it does not do

- Change the app. **Inspect**, **design mode**, **boards** and **redesign** need
  page elements that can be changed; here there is a picture. They should be off
  on this page (task 1).
- Click or type in the app through the picture. `winapp` does that.
- Show menus and drop-down lists that are open. They are windows of their own, and
  photographing them brings the app to the front.
- Show an app that runs as administrator, unless agnt does too.

## 8. Security review

Done with the `security-boundary-review` skill on this design and the proof. What
is new: the picture and the control names of a program on the developer's desktop
pass through a **proxy**, and a proxy can be given a **tunnel**.

| Attack | Answer | Evidence |
|---|---|---|
| A visitor of a tunnel asks for the picture or the controls | Refused by agnt's existing check for trusted callers, on both addresses, and `winapp` is not run | `TestOnlyTrustedCallersSeeTheWindow`; check taken out |
| The visitor claims to be local | The tunnel's own headers give it away | same |
| Another website open in the developer's browser | Refused as cross-site | same; that check taken out |
| A foreign name that points to this machine | Refused before the route, by the check of the host name | same |
| The visitor listens on the control WebSocket | No picture and no control tree is ever sent on it. All the visitor got was the refusal of its own message | `TestAVisitorHearsNothing` |
| The visitor sends a sketch or a message as if it were the person | Refused; nothing reaches the AI and no file is written | same; check taken out, and then both happened |
| The visitor reads the page itself | It is empty and the same for every app | `TestOnlyTrustedCallersSeeTheWindow` |
| Text in the app runs as code in the page | It is only ever set as text | `TestPointing`; taken out, and it ran |
| Text in the app speaks to the AI as the person | One line of at most 80 characters, so it cannot begin a line of its own. **It is not labelled as the app's** | tests, one with the guard taken out; the label is a gap |
| Another program's window is photographed | Only the process agnt started | design; **not tested** |

The proof uses agnt's own check, unchanged, by putting its page where the
**mocks** sit. The refusals are therefore the ones agnt ships. The tests used the
headers of a Cloudflare quick tunnel; those of tailscale and ngrok have tests of
agnt's own. No real tunnel was opened.

**Two rules for the build, stricter than the proof:**

1. **A proxy of its own for each app's window, and it cannot be exposed.** No
   tunnel, no `bind`. The AI may start a tunnel for a proxy by itself
   (`AGENTS.md`, "Exposure posture"), so for this one the daemon refuses. The
   proof does not have this. The check for trusted callers stays behind it as the
   second line.
2. **Never on the proxy of a web app.** Scripts of that app would have the same
   origin, and could fetch the picture of another program.

**Gaps, each with its task.**

- *Another page on this machine*, a dev server on another port, counts as the same
  site. The browser does not let it read the answer (we send
  `Cross-Origin-Resource-Policy: same-origin`; **not tested**). But it could make
  agnt take a picture, because the proof's Refresh is a plain GET. Task 1 makes it
  a request that needs the page's own origin.
- *Pictures are kept.* Each sketch is saved in `.agnt/audit`, as on the web, and
  shows whatever the window showed, a customer's data too. The folder
  stays out of git only if the project ignores `.agnt`. Nothing tells the person.
  Task 1 says it on the page.
- *What was typed* is not in the marks, but it is in the picture.
- *Text of the app* has to be labelled as the app's in the message. Task 2.
- *A program of the same user* is not defended against: it can photograph the
  window itself.

**How the guards were tested.** Seven were taken out one at a time on a CI
machine, four of them for security and one for the text that goes to the AI. Each
time the named test failed, and the workflow checks that it failed with the words
for that very guard.

`AGENTS.md` needs a line in its table of listeners when task 1 is built: a proxy
that is loopback-only, "widened only by: nothing".

## 9. The proof

On the branch `proof/windows-desktop-pointing`, not to be merged:
[`proofs/windows-desktop-pointing`](https://github.com/standardbeagle/agnt/tree/proof/windows-desktop-pointing/proofs/windows-desktop-pointing).
All 16 jobs of [run 52582516534](https://github.com/standardbeagle/agnt/actions/runs/52582516534)
passed, 2026-12-29, with `winapp` 0.9.0 on GitHub's `windows-latest`.

| Shown | Test |
|---|---|
| Marks fit the picture, eight kinds of window at three scalings | `TestMarksLineUp` |
| They fit in the browser, at three densities | `TestMarksLineUpInTheBrowser` |
| Refresh, change of color, dialog open and closed | `TestRefresh` |
| Click, sketch, nameless control, hostile text, and the text the AI gets | `TestPointing` |
| Who is refused | `TestOnlyTrustedCallersSeeTheWindow`, `TestAVisitorHearsNothing` |
| Way B | `TestNativeOverlay` |

125% and 150% are real scaled desktops: the CI machine signs in to itself by
Remote Desktop.

What it does not show:

- A real app. Both samples are one small window with about ten controls: no grids,
  long lists, tabs or third-party controls. The proof stops at 2000 controls.
- Two screens with different scaling, or a window half off the screen.
- agnt in WSL with the app on Windows. `winapp` works from there (Desktop § 8);
  the path of the picture has to be translated.
- What asking once a second costs with a large window. One `winapp` command took
  about 0.2 s with a small one (Desktop § 2).
- A person using it. Whether the picture's age bothers people is a guess until
  somebody has.

## 10. Build tasks

All four are approved (29 December 2026). In order; each can be built and tested
by itself. They come after Desktop task 3, and need Desktop task 1, which starts
the app and finds `winapp`.

1. **The window's page.** A proxy of its own that cannot be exposed; picture and
   marks for trusted callers; the border rule; refresh; front window; the tools
   that make no sense here turned off; the note about saved pictures. Starts with a
   `security-boundary-review`, and brings the proof's tests with it.
2. **What the AI is told.** "A control of a desktop app" in place of the web page's
   words, the `winapp` command that reaches it, where in the window an empty place
   lies, the label "text from the app", and the advice to name a nameless control.
3. **From WSL**, and tried on a real app with a grid, tabs and two screens.
4. **User guide**, a section on the page of Desktop task 7.

Not proposed: way B, clicking the app through the picture, and changing its look
from the page.

New glossary entry, with task 1: **Window page**, "the page on which agnt shows a
desktop app's window as a picture with its controls marked, so that the tools of
the panel work on it".

## 11. Decided by the user, 29 December 2026

All four tasks of § 10 are approved, to be built after the errors (Desktop task 3).

Free or Pro is left open, as in Desktop § 9.
