# Changelog - agnt

## [Unreleased]

### Added
- **`agnt ci run` (Pro): playbooks and replays as a build check.** Name them in a
  `ci` block in `.agnt.kdl`. The command starts the app with its mocks, fails the
  build when a check fails or could not be made, and leaves a JUnit and a JSON
  report. A build job uses a team CI key from a secret; see `docs/ci.md`.
- **Snapshots of Windows desktop apps, described.** `snapshot` compares
  screenshots of WinForms and WPF windows taken with Microsoft's
  `winapp ui screenshot`; `docs/mcp-tools.md` says how, and what changes such a
  picture.
- **WinForms and WPF projects.** agnt recognises them, starts the app like any
  script, and tells your AI how to use Microsoft's `winapp` to inspect, click,
  type and take screenshots in its window.
- **Mocks and outbox for Windows apps from WSL.** With agnt in WSL, a Windows
  program a script starts now gets the addresses of the mocks and the outbox. If
  Windows cannot reach the mocks, the startup log says so.

### Changed
- **`agnt crawl run` says which steps fail.** It printed only counts, and the
  steps were in the run's files. Each distinct failure is now printed with the
  steps that reach it, and what was expected and seen. `--json` has the same
  list.

### Fixed
- **`agnt crawl run` waits until the app has drawn its page.** It read the page
  as soon as the document had loaded, so an app that draws after a request
  failed scenarios that were right.
- **A missing field counts as a missing control in `agnt crawl run`.** With
  `absent_is_refusal`, a step that fills in a field the page no longer has is a
  refusal, as for a button, and not a driver fault.
- **The panel's tabs no longer run under its buttons.** With both an outbox and
  mocks, the narrow panel drew **More** under the panel-position button. Tabs that
  do not fit now sit behind More.
- **A daemon that is still stopping gets time to finish.** A client that started
  the next daemon in that moment killed it halfway, and scripts it had not stopped
  yet ran on. The start now waits up to 30 seconds for the old one. Replacing a
  daemon that really hangs takes that much longer.
- **A project stop also stops a script that is just being started.** It used to run
  once the stop was over.
- **Pages in a headless `automation` session get focus and blur events.** The page
  never had the focus, so a form that saves or validates on blur did neither.
- **`replaytest` replay names scripts and stylesheets that `base_url` does not
  serve.** The page could keep its recorded text without them and pass in silence.
- **`snapshot` no longer says "No visual changes detected" of a page that
  changed a little.** A difference below `diff_threshold` still passes, and is now
  named with its size and its diff image.
- **`snapshot` takes pages without a `viewport`**, as its own example shows them.
- **A crawl no longer crashes the daemon when Chrome stops.** If Chrome stopped
  between two steps of a crawl, the daemon panicked. The crawl now ends with an
  error.
- **The "AI is inspecting" marker no longer stays on the page.** When your AI
  looked at several elements in quick succession, one marker could be left
  behind until the page was reloaded.
- **Freeing a port no longer kills programs that only share a group with its
  owner (Linux, macOS).** If a server started by a script ignored the request to
  stop, the script and whatever else it had started were killed too.

## [0.20.0] - 2026-12-29

### Added
- **`record-passwords`, for development flows with test accounts.** Set
  `record-passwords true` on a proxy in `.agnt.kdl` and the values typed into
  its pages' password fields appear in recorded interactions, where your AI can
  read them. It is off by default, only you can turn it on, and every start of
  that proxy says so in the startup log. Only trusted callers are recorded, and
  nothing is while a public URL is bound.
- **Live demos on the docs site.** Ten guided demos run agnt itself, built for
  the browser, in the visitor's own tab: the design library beside the site it
  was read from, chaos testing, error alerts, the design audit, pointing at an
  element to change it, the Stripe mock and a playbook, the outbox, replay
  tests, walkthroughs, and sketching. Nothing to install and no server behind
  them.
- **Record a design library by walking your app (Pro).** Start it from the panel
  (Tools, Design library) or ask your AI, open the pages you care about, and
  stop. agnt reads them in your own browser, so pages behind a sign-in are
  included, and saves them as a library under a name. Compare two of them, or
  one with your last crawl, to see which styles went and which findings are
  fixed. Nothing is read until you start it, and typed text never is. Only
  starting needs a license: stopping, reading and comparing always work.
- **The design library shows the fonts the browser really drew.** A web font
  your CSS asks for and the browser replaced is named with the pages that show
  it, also in the free crawl of one component. Libraries saved by earlier
  versions still open; crawl again to add their fonts.
- **The design library shows elements of one kind that are not spaced alike
  (Pro).** The new Differences section compares the padding, margin and gap of
  every kind of element across the site, so a card with 20px where the others
  have 24px is found even though both are common values. After a crawl, each
  difference is drawn from a saved copy of its HTML and CSS where one could be
  made, as it is and merged, next to the usual one and the CSS rule that sets
  it. A recorded library lists the values only. **Open on the live page**
  previews the merge on the running app and says when your own CSS has been
  merged. Also `design_library {action: "summary", section: "differences"}`.
- **An agent started with `agnt run` can be resumed after its terminal
  restarts, and comes back inside agnt.** In a terminal that supports resume
  messages (OSC 7577), such as BeagleTerm, agnt reports `agnt run ...` with the
  agent's own resume command. Claude Code reports through BeagleTerm's plugin.
  Not on Windows. See `docs/beagleterm.md`.

### Fixed
- **The file of a React component is shown on React 19, and it is the right
  file.** The design library's "drawn by" and Inspect read a field React 19
  removed, so the file was missing. On earlier versions it named the file that
  uses the component; it now names the file the component is
  written in. The development server has to serve your source files. Bundled
  code, and `.js` files served by Vite, still show no file.
- **A held port is no longer taken for a free one on a busy machine.** When
  agnt could not name the program on a port, it tried a connection for 100 ms
  and took a timeout for a free port. A free port refuses at once, so a timeout
  now counts as held, and agnt says `port_cleanup_failed`.
- **A lost answer is in the mock's log before the app can retry.** The mock
  closed the connection first and logged the call after, so a fast retry could be
  logged ahead of the call it repeated, and the `charge-timeout-retry` playbook
  then said "The app did not repeat the call."
- **On Windows, agnt no longer kills a process that only got the PID of one it
  meant.** Windows gives a dead process's PID to a new one quickly, and agnt
  killed by PID alone. When you answered a port-conflict question after the
  program had exited, or a lifecycle hook ran out of time, an unrelated program
  could die, also when agnt runs under WSL. agnt now checks that it is still the
  same process, or still holds the port. Clearing a port
  for autostart also ends the children of the program that held it. Ctrl+C in
  `agnt ai` has the same check on every system.
- **A component crawl that cannot be saved changes nothing.** The library kept
  showing the unsaved pages until the daemon restarted, and the free library
  lost the component it had shown. A crawl that would take the library over its
  16 MB limit is refused; it used to drop every component's states. A route
  whose CSS could not be read again no longer keeps the component's old states,
  nor counts as checked.
- **`agnt --socket PATH run claude` works.** `--socket` was started as the
  command. It now picks the daemon for the agent and everything it starts.
- `agnt init --no-autostart` starts Claude Code, as `agnt init` does, instead of
  failing with "command is required".
- **Downloads are checked before they are used in two more places.** An agnt
  installed on an SSH host from a release, and the binary the PyPI package
  fetches, must match the release's `SHA256SUMS`. A release without that file is
  refused there.
- **`agnt daemon stop` no longer leaves scripts running.** The daemon could exit
  while it was still stopping its scripts, and one that had not ended by then
  kept running with nothing tracking it. `agnt daemon restart` and
  `agnt upgrade` stop the daemon the same way. The daemon now exits once its
  scripts have stopped.
- **Stopping the daemon during a crawl no longer cuts the app's reset off
  without a trace.** A reset could take 120 seconds, longer than `agnt daemon
  stop` or an upgrade waited, and the next daemon's start then killed the old
  one in the middle of it. All resets now share 30 seconds when the daemon stops,
  and `agnt daemon stop`, `restart` and upgrades wait long enough for that. A
  reset that takes longer is stopped and recorded as failed in `run.json`.
- When autostart prunes a removed script, it also drops the exited process.
  This prevents restarting it without a script entry. Its old output is no
  longer available through `PROC`.
- A config reload could leave a proxy running after the script that printed its
  URL had stopped.
- **`go install github.com/standardbeagle/agnt/cmd/agnt` works again.** It
  stopped with "downloaded zip file too large": the docs site's videos had taken
  the repository over Go's 500 MB limit. They are now on a branch of their own.
  0.19.0 itself still cannot be installed this way.
- **A dev server gets the whole `graceful-timeout` to save.** Several stops
  (restart, changed config, session end, the daemon's end) carried a limit of
  their own of 5 to 20 seconds and killed a program that needed longer, however
  high the setting. A lifecycle hook that ran out of time, a command of an ACP
  agent, the ACP agent itself, a tunnel and a browser agnt started were killed
  at once; on Linux and macOS they now get SIGTERM and time to finish first. A
  process agnt stops by its number gets one SIGTERM, not two.
- **Programs agnt starts no longer inherit the terminal's `OSC7577_TOKEN`**, the
  secret with which a program tells its terminal how to bring it back. The agent
  under `agnt run` gets one of its own, and a command run through a shim keeps
  what it would have without agnt.
- **agnt says "Verified" only when every problem count is zero.** One count
  reaching zero was enough while another stayed above it. The result now says
  what got better and names what is left to fix. A count that is missing from the
  second answer, or too small to show, no longer passes for zero.
- **An action that ran and failed now says `success: false`.** The `daemon`,
  `automation` and `session` tools left `success` out of the result when it was
  false, so a `stop_all` that could not stop every process said nothing about
  success. This replaces the 0.19.0 note that `stop_all` omits the field.
  `status` and `list` still have no `success`, and neither has a call that was
  refused with a tool error.
- **`proc` and `proxy` say `success: false` too.** A script that failed in
  `proxy exec`, or a `navigate` or `resize` the page refused, came back with no
  `success` at all. `proc run`, `proc run_group` and `proxy start` never had the
  field and now do; a group is false when any of its processes did not start.
- **Installing `@standardbeagle/agnt` on Node <18 now reports the Node version
  needed.** Instead of failing with `Cannot find module 'stream/promises'`, the
  postinstall script prints the running Node version and states that Node >=18
  is required.
- **A password typed into a page no longer reaches the agent inside the page's
  HTML.** Some pages, such as React forms, copy what is typed into the field's
  `value` attribute. The mutation log, DOM captures and snapshots, element info,
  accessibility and DOM audits, and the context sent from Design and Inspect
  passed that attribute on. They now show `[redacted]` in its place.
- **A password field stays one when a "show password" button shows its text.**
  Its value is withheld from recorded interactions and page markup like before
  the switch, and so is that of a password field inside a web component. The
  React props Inspect sends with "Edit via AI" redact passwords too.
- **A misspelt screenshot viewport is refused.** `automation {action:
  "screenshot"}` guessed at a name it did not know: `p` gave the mobile size and
  `not-a-tablet` the tablet size. It now takes a preset, an alias such as
  `phone`, or the start (3 letters or more) of exactly one preset name, and
  otherwise lists the valid names.
- **A Chrome that crashes is reported.** A browser started with the `browser` or
  `automation` tool that ended on its own used to vanish, and `status` answered
  "not found". The agent session that started it now gets an incident
  (`browser_crash` or `automation_crash`), and the project's startup log an
  entry. For 15 minutes `status` and `list` show it as `crashed`, or `exited`
  for exit code 0, with the exit status and the end of its output. `stop`
  dismisses that record.
- **The Windows install script works again.** `install.ps1` stopped with "no
  checksum" for every release that has a `SHA256SUMS` file, because it could not
  read the file as text.
- **A script whose port could not be checked no longer starts without a word.**
  A port scan that failed counted as a free port. agnt now scans again, and
  records `port_cleanup_failed` with the reason if it never finds the holder.
- **On Windows, a command keeps its exit code when its session ends.** A shim
  removed while its command still ran lost it.
- **On Windows, the daemon no longer leaves its startup lock file behind.** A
  client that starts during the daemon's own start now waits for it.
- **agnt's panel is drawn when your app is opened inside another page's frame.**
  Nothing was drawn there before.

## [0.19.0] - 2026-12-25

### Added
- **Redesign a component in place (free).** On a page open through agnt,
  select an element in Inspect and choose **Design ▾ › Redesign this
  element**. Edit a static copy in place. The original returns when you close
  the board. Select a regular HTML component with a visible box. Captures are
  limited to 2,000 nodes, 32 levels of nesting and 512 KiB. Capture notes
  explain omissions and placeholders.
- **Send a component to Figma (free in agnt).** In Inspect, choose
  **Design ▾ › Send to Figma** to export up to 500 editable layers and 8 MiB
  of images. Open your app through agnt and connect your AI to the project
  and Figma's remote MCP server. You need a paid Figma Full seat, file edit
  access and `curl` for images. Check text and images before sending;
  unmapped CSS and font substitutions are listed.
- **Check component states in the design library.** Choose **Design ▾ › Check
  its states** in Inspect to compare hover, keyboard focus, disabled and
  forced-colors states and recheck supported findings. Requires Chrome or
  Chromium. Single-component crawls render states unless `plan: true` requests
  a count only. Crawling one component from one page is free and replaces the
  previous result. Keeping the full library and crawling the whole site
  require agnt Pro; full-library crawls render states only when enabled.
- **Edit multiple elements in Inspect (free).** On a page open through agnt,
  Shift-click or use **Select matching** to edit up to 200 elements together.
  Edit a stylesheet rule or selector, combine states with a width or
  container query and a pseudo-element, and use visual shadow, gradient and
  font editors. Copy and paste styles, resize the panel or queue an undoable
  removal with the palette's Delete button.
- **Run statewalk models against your app (agnt Pro).** From the approved
  project root, run `agnt crawl run` with your disposable local app and proxy
  running under agnt. Requires Chrome or Chromium, statewalk 1.1.0+ with
  driver protocol 1, `.agnt.json` model bindings and an approved
  [breakable crawl configuration](docs/configuration.md). agnt runs your
  reset script and cannot verify that your database is disposable.
- **Find WordPress templates and styles in Inspect (free).** For a local
  WordPress 6.1+ site, install the development-only mu-plugin printed by
  `agnt wordpress plugin`; it runs only when `WP_ENVIRONMENT_TYPE` is `local`
  or `development`. Inspect identifies template files, template parts and
  database posts. Without the plugin, it infers the theme and template,
  matches local stylesheets and finds tokens in `theme.json` and
  `styles/*.json`.
- **A new agnt logo.** Four corners closing on a dot, the mark from the demo
  films. It is on agnt's button and panel in the page, the waiting and error
  pages, the MCP server entry, the README and the docs site.
- **Inspect's pickers work in Redesign.** Redesign Properties shares Inspect's
  colour mixer, contrast readout, font picker and box and text shadow editors.
  Token choices stay as `var(--name)` in the saved design and AI request. The
  board draws them from the capture. Tools stay open across edits, undo and
  redo. Each picker has a CSS field. Opacity uses a 0 to 1 slider.
- **Review a Redesign before sending.** Compare Before and After, check each
  changed element and add an optional note. Confirm once to save and send the
  request with the panel attachments. Your panel draft stays in place.
  Click a long entry or press Enter or Space to expand it. Review distinguishes scoped
  CSS from content and structure changes that apply everywhere.
  In full screen, Fit centres small captures and enlarges them up to 2×.

### Changed
- **Breakable crawl configs need canaries and `persona-check`.** With
  `breakable true`, declare a GET canary for every provider and a
  `persona-check` path if the app uses sign-in. Each canary now has 30 seconds
  by default, up from 10. Set `canary-timeout` to 1–600 seconds to change it.
  After editing `.agnt.kdl`, approve it again and restart managed backends.
- **Check the models path in projects with a `crawl` block.** agnt now expects
  `models` to be a directory inside the project if it exists, even without a
  breakable crawl. If that name is already a file, set `models` in the `crawl`
  block to another directory and approve the configuration again.
- **Crawl checks now follow environment precedence.** By default, `.env`,
  `.env.local`, `.env.development` and `.env.development.local` override
  launch values, with later files winning. Set `env-files` to match your app's
  load order or `env-precedence "process"` to prefer launch values. Known live
  keys now fail checks under any variable name, including in example and
  sample files and for undeclared providers.
- **Design library crawls fetch external assets by default.** Crawls now load
  external stylesheets, fonts and images over HTTPS without cookies or
  credentials. To switch this off, set `static-assets "off"` in the `crawl`
  block of `.agnt.kdl`.
- **`stop_all` reports partial failures.** When a process remains running, the
  `daemon` tool's `stop_all` action now omits `success` instead of returning
  `success: true`. Check `processes_failed` and the returned message before
  starting another copy.
- **The `crawl` tool rejects numeric seeds above 2^53.** When replaying a
  verification, pass the decimal string returned in `run_seed` as `seed`.
  Numeric `seed` values above 2^53 are now rejected.
- **Check existing flow names.** Back up any recording named `<name>.prev`
  before recording `<name>` again: agnt saves the previous recording under
  that filename and overwrites any existing one. New flow names have at most
  59 characters and cannot end in a dot or `.prev`.

### Fixed
- **agnt no longer loses track of a script that is being restarted.** When a
  project's autostart ran while auto-restart was replacing a crashed script that
  `.agnt.kdl` does not have, agnt forgot the script. The new process was missing
  from the script list, was not restarted, and could outlive the session.
- **Ending Pro work never needs a license, and what it made stays readable.**
  `flow stop`, `replaytest stop` and `cancel`, and `design_library stop` work
  after a license ends; so do `replaytest undo`, `flow report` and `compare`, and
  `summary` and `export` of a saved design library. Starting stays Pro.
- **A stop no longer costs an earlier recording.** `replaytest stop` keeps the
  scenario it replaces for `undo`, and `flow stop` keeps the recording it replaces
  as `<name>.prev`. A flow recording that could not be saved is kept until the
  session ends, and the next `stop` saves it. New flow names have at most 59
  characters and cannot end in a dot or `.prev`. A crawl that ends without state results
  keeps the last ones.
- **`flow stop` keeps the last call.** A call answered just before the stop could
  be missing from the recording without a word. Stop now waits up to a second for
  requests that have not ended, and the report says how many still had not. A
  recording holds only requests that began after its start.
- **A long replay no longer overwrites a newer recording.** `replaytest replay`,
  `compare` and `refine` saved the scenario as they had loaded it, minutes later,
  over a recording, edit or undo made meanwhile. They now save nothing then, fail
  and say so, also when they had nothing to save.
- **A scheduled message is never typed twice.** When the daemon ended, or the
  answer was lost, while a message was being delivered, it was sent again, so an
  agent could get the same instruction twice. Such a message is now kept as
  `unconfirmed`: the project's startup log and `agnt session tasks` show it,
  also after a restart, and you decide whether to schedule it again.
  `agnt session cancel` removes it.
- **Redesign: dragging an element by its words moves the element.** Only the
  words moved before, and left the element empty. Words directly in the
  component itself still move on their own.
- **Redesign keeps what the page pins to an edge at that edge.** An image, icon,
  button or a box with generated content set to `bottom: 0` or `right: 0` stayed
  where it was when its container grew. Offsets in per cent now follow the
  container too. Boards captured before this keep their old offsets.
- **agnt's re-check no longer says "still failing" about a count it cannot read.**
  It reads longer names such as `overflowCount` or `totalIssues`. When the
  answer changed under a name it does not know, it says "could not compare". A
  later run of the same check now replaces an earlier failed result.
- **Inspect and Send stay in view in a short window.** A long conversation pushed
  the panel's buttons below its edge. The conversation now gives way first and
  scrolls on its own.
- **Redesign shows a canvas as it looks on the page.** A chart or sparkline was
  a pale block in the copy. The copy now has its pixels at capture, with
  transparency. If they cannot be read, a see-through box marked **Canvas**
  keeps the space and Capture notes says why. Your AI is told to keep the live
  canvas and not to replace it with an image.
- **Redesign works on a component whose text keeps changing.** A reading that
  updated every second made Redesign refuse to open, or put the original back
  while you worked. The board now keeps the text it copied. Only your own text
  edits reach your AI. A changed structure, class, link or key still refuses.
- **A proxy always runs with the config you saved last.** One created for a
  detected URL while `.agnt.kdl` was being reloaded kept the old settings until
  the next edit.
- **Ending a session no longer leaves a "context canceled" alert** for the next
  session of the project to find.
- **Starting agnt after a crash no longer ends another program.** The cleanup
  of processes left by the last daemon knew them by number only, and the system
  may have given that number to something else since. It now compares the start
  time too, on every system.
- **A stop lets a program finish cleaning up.** A command that a program started
  because it was asked to stop, such as `docker compose down` in a shell trap,
  could be ended at once. Each process is now asked once. A program that still
  runs after the grace period is ended.
- **A stop always answers.** Stopping a process the system cannot end, such as
  one waiting for a network drive that is gone, hung. `proc stop` now gives up
  after some seconds and says that the process still runs. agnt keeps listing it
  and starts no second copy beside it, and `stop_all` names what still runs.
- **Redesign: text you make larger gets a taller line.** A unitless
  `line-height` is kept as the number the page uses. The board held it at the
  captured pixels, so a larger heading ran over the text around it and did not
  match the page your AI then built.
- **Typing a number in Inspect keeps every digit.** The first digit moved the
  row into CHANGED and dropped the cursor, so typing 400 set 4. A row now stays
  put while you type or drag, and moves once you leave the field.
- **agnt's button and status capsule keep off the sketch compare bar** instead of
  covering its left end, also after the page reloads. They return to their place
  when you dismiss the bar.
- **agnt's button and status capsule keep off the failure injection bar.** The
  button could slide behind it, leaving only its badge in view.
- **agnt's button finds clear space when the page is shifted or scaled.** Beside a
  side panel it checked the wrong part of the page and could settle on text.
  It also no longer rests with its edge over a heading or a control.
- **agnt's status capsule stays with its button** when the window is resized or
  the page moves the button. It used to stay where it was first drawn.
- **A failure your page already reported no longer returns as a new card.** When
  a page starts reporting an injected failure, the card resolves in place. The
  next alert could show the same report again as a second card.
- **Hi-fi boards look finished.** The dotted and dashed outlines around
  component copies and links now show in the wireframe only. They used to stay
  on top of a Hi-fi design, and around copies in Play too. An image
  placeholder's caption sits in its middle again.
- **A second daemon no longer stops the first.** A daemon started with
  `AGNT_SOCKET` shared the main daemon's saved proxies and process list. On
  start it could stop the main daemon and everything it ran. Each such daemon
  now keeps its own files.
- **On-page Redesign follows the component height.** Small headings keep
  their size and edits move the content below. Properties shares Inspect’s
  numeric controls, shows transparency and hides single-row Layers. Grid
  rows use an R prefix. The track count sits outside the grid.
- **Redesign sends clearer changes.** Styled inline moves, alt text,
  scoped animation and existing state rules survive handoff. Breakpoint
  edits show the value inherited from narrower widths. Reorders survive sibling
  insertions and removals. Uncertain sources stay labelled as unverified.
  The message limit includes the note.
- **Inspect distinguishes suggestions from measured results.** Attachments
  qualify inferred tokens, name winning selectors and give revert guidance
  for unreadable stylesheets. Selector suggestions skip utility classes
  when a component class is available. Dock and **⋯** share the Scope row
  while the quick palette floats.
- **Inspect no longer raises a “ResizeObserver loop” error on your page**
  while it fits its header.
- **Inspect keeps base and breakpoint edits together.** The message lists
  all winning ranges and avoids repeated revert scopes. Copy styles omits
  defaults and inapplicable container settings. The panel uses available
  space above or below wide selections.
- **Freeing a port stops only what holds the port.** On Linux, stopping a
  program that was slow to exit also force-killed every other process in its
  process group, such as the script or tool that had started it.
- Script launches, restarts and port-in-use retries now ask before stopping
  an unrelated listener unless the approved project sets `port-conflict "auto-kill"`.
  agnt still clears leftovers marked for the same daemon and script.
- **Redesign cards can grow with their content.** New captures keep automatic
  sizes where the board can reproduce them. Capture notes flag browsers that
  save fixed pixels. Before and After use the larger view, favouring side by
  side when close. Review flags size differences over 1px at the original width.
- **Inspect and Redesign preserve edits through handoff.** A failed opening
  restores the forced preview and keeps pending changes in Inspect. A successful
  opening clears Inspect notices. CSS wraps above **Open in Redesign**.
- **Design changes are clearer in review and AI requests.** Redesign includes
  added links, markup, classes and attributes, distinguishes at-rest styles
  from scoped edits and labels paired overrides by container width. Repeated
  missing declarations share a note. Inspect warns about unreadable stylesheets
  when adding a rule.
- **Redesign keeps formatted text together in Layers.** Grid and clip fields
  stay available when transforms or CSS zoom prevent dragging handles.
- **agnt no longer stops processes it did not start when a session opens.** The
  duplicate scan stopped every `node`, `dotnet`, `python` (and similar) process
  in the project but the oldest, so a session opened in a home directory could
  stop unrelated programs. It now only logs what it found, and skips `/`, the
  home directory and its parents.
- **Saving or sending a board waits for its images.** Save, Share and Send to
  AI could go out without an image that was still uploading. They now wait, and
  stop with the reason if an upload fails.

## [0.18.0] - 2026-12-17

### Added
- Paddle adds `subscription-webhooks-replayed` and `pause-resume`, checks upgrade entitlements, recovery and refund amounts, and fixes deferred credits, refund limits, scheduling and overdue resumes.
- Paddle's `cancel-at-period-end` playbook uses the new `cancel` request and
  optional `account.access` reading. Paddle checks now cover access during
  dunning, automatic recovery, the following renewal, pending refunds and
  asynchronous totals. Plan changes credit billed units and defer full
  changes to renewal when requested.
- **Paddle Billing mocks and playbooks.** Advance subscriptions through renewals,
  payment recovery and cancellation. Check prorated upgrades, totals with tax
  added or included, lost checkout responses, refused or rejected refunds and
  the five-second webhook deadline. The mock also supports scheduled pauses
  and resumes, plan previews and configurable tax and dunning settings.
- **Mocks: time control.** The Stripe mock serves Stripe's test clock API
  (`/v1/test_helpers/test_clocks`): customers join a clock, and advancing it runs
  trial-ending warnings, trial ends, renewals and failed-renewal retries in time
  order, with Stripe's limits and list rules. Subscriptions without a clock run
  on the mocks' shared clock, which the new `advance_time` event moves. Failed
  renewals are retried on a schedule (Smart Retries, or a custom one set with
  `retry_settings`), hard declines wait for a new payment method, and the
  account's outcome (cancel, unpaid or past_due) follows the last retry. A trial
  that ends without a card is canceled, paused or left past due as its
  `trial_settings` say. New playbooks: `renewal-retry-recovers`,
  `dunning-unpaid` and `trial-ends-no-card`; `app.json` gains `subscribe_trial`
  and `account.fulfilled`. Other mocks can schedule time-based work with the
  same shared schedule (Pro).
- **Mocks: Stripe ACH Direct Debit.** `us_bank_account` payment methods from the
  published test account numbers and tokens, microdeposit verification
  (`verify_microdeposits`) for accounts entered by hand, then processing and the
  documented failure codes (Pro).
- **Inspect: one queue for resizes, moves and style edits.** Letting go of a
  resize or move handle no longer sends the new size on release: it joins the
  element's changes, for the state or width being edited, and goes out with
  them on **Attach Changes**, in the order made and marked `resized with the
  handles` (or `moved with the drag handle`). Ctrl+Z and the new Ctrl+Shift+Z
  (redo) work across every kind of edit; a redo that no longer applies (another
  element selected, another state or width) is skipped and says why. Changes
  not attached are attached before the page unloads, and an element that left
  the page (a client-side navigation) still has its changes attached, marked,
  with a warning. Without agnt's shell around the page, the browser asks
  before a reload discards unattached changes. A scripted resize made without
  Inspect open is still sent on release.
- **Inspect is one click or one key away.** An **Inspect** button sits in the
  panel's composer bar (it stays under **Tools** too), Alt+Shift+I (⌥⇧I)
  toggles Inspect from the page or the panel, and the panel names it once on
  first open.
- **Mocks: Postmark edge cases on demand, matched to a Postmark sandbox.**
  Every bounce-testing address produces its bounce type; a hard bounce
  suppresses the address per stream; a send with some inactive recipients is
  200 "Message OK, but will not deliver to these inactive addresses"; spam
  complaint, unsubscribe, open and click are `mocks` events with their
  documented webhooks; reactivation, suppressions, message streams, message and
  bounce dumps, opens and clicks and `GET /server` are served; templates render
  Mustachio sections and each-loops, and `POST /templates/validate` answers as
  Postmark's did. Webhooks answered non-2xx are retried on Postmark's schedule
  (compressed to seconds) with `X-PM-Retries-Remaining`, and can be held and
  released late or reversed (`webhooks_hold`, `webhooks_release`). Senders
  (`senders`) and extra streams (`streams`) can be declared. Evidence:
  `docs/mocks/postmark-observed.md`.
- **Design library (Pro).** `design_library {action: "crawl"}` crawls the app
  through its agnt proxy in headless Chrome, one page per route, never
  following a sign-out or delete link, and builds a library of what the pages
  render: colours by role, text styles, spacing, radii, shadows and component
  families with a screenshot of each variant and its contrast. Off-system
  values (a near-twin of a value the site uses far more, such as `#2463eb`
  beside `#2563eb` or 15px beside 16px) are listed with the page and selector
  that use them. The library is a page at `/__agnt/design-library/` on the
  project's proxy, JSON for the AI assistant (`summary`), and a `DESIGN.md`
  in the google-labs-code format (`export`). Needs `component_extract`, and
  `whole_site` to crawl. A library cut short by any budget (pages, time, elements
  read, screenshots) says so on the page, in every answer and in the export,
  naming what is missing; it is called complete only when nothing is.
- **Mocks: the Postmark mock checks a declared server token.** With
  `token "<guid>"` on `services.postmark`, a wrong token is refused (401,
  ErrorCode 10) even when it is shaped like a GUID, so an app sending the wrong
  server's token is caught. Without one the mock cannot know the right token
  and accepts any GUID-shaped token, as before; the service's status says so.
- **Security audit: `session_header` for the authenticated half.** The active
  probe (`api`, `run-test`, `regress`) takes a test account's credential as one
  header (`Authorization: Bearer ...` or `Cookie: ...`) and sends it on every
  probe request, so the checks reach code behind sign-in; a bearer JWT also lets
  `jwt` and `jwt-weak-key` run. `missing-auth` compares each request with and
  without it. It is held in memory for the run only, scrubbed from findings,
  and never logged or stored. Checks it exercised read
  `exercised_as: direct_supplied_session`.
- **Mocks: webhooks with basic auth and an event list.** A loopback webhook
  URL may carry credentials (`http://user:pass@localhost/...`); they are sent
  as `Authorization` and the password never shows. A service's `events` list
  limits its webhook to those types (`events "Bounce" "SpamComplaint"`), as a
  Postmark webhook gets only the types it subscribes to.
- **Security audit (page + API).** The `security_audit` tool runs a page audit,
  and, with `active: true`, probes the API endpoints agnt saw the app call. The
  probe covers document and API headers, CSP quality, session cookie flags,
  source maps, CORS, TRACE, account data served without signing in, SQL, path
  and template injection, NoSQL and command injection, open redirects, reflected
  XSS, mass assignment, wrong-typed and oversized bodies, cross-site writes,
  stack traces and rate limiting. It sends no session.
  Requests that change data, and DELETE, each need their own opt-in. Only the
  proxy's own upstream is contacted, and only on a loopback or private address,
  under caps on count, rate, concurrency, body size and duration. It also lists
  recommended mutation tests, which agnt does not run. This is a baseline for
  moving out of development, not a penetration test or a code review. What it
  leaves out: `docs/design/2026-12-15-security-audit-baseline.md`.
- **Security audit: browser-engine page checks.** The page half now also flags
  a service worker that can cache and replay responses, scripts that merge input
  by key path (prototype pollution), an untrusted DOM source (URL, `window.name`,
  `postMessage`, storage) flowing into an HTML or script sink, and secrets or
  tokens in bootstrap JSON the page already ships. These four run in the page
  (`audit-security-checks.js`) and are listed in the shared check registry, so
  the coverage table can never claim a check the code does not run. An **opt-in,
  off-by-default** active probe drives the page's own inputs with an inert
  marker and observes whether it reaches a sink, proving a DOM-XSS path without
  running a payload, contacting the network, or leaving the page instrumented —
  every hook and value is restored even if a page handler throws.
- **Security audit: findings name the control and the code that made the call
  (page half).** The app's content frame now reports, once per method and path
  per page load, which control the user last acted on before each of its own
  same-origin fetch/XHR calls (selector and visible label, never an input's
  value) and the first app stack frame that made it. It is never sent from
  agnt's shell, for the audit's own labelled calls, for cross-origin calls or
  for agnt's routes; the proxy keeps it only from a trusted connection.
- **Security audit: the page audit's 17 issue types are in the check registry.**
  The passive page audit's issue types (exposed secrets, XSS vectors, `eval`,
  insecure storage, mixed content, insecure and HTTP login forms, missing CSRF
  tokens, sensitive query parameters, clickjacking, redirects, unchecked
  `postMessage`, third-party scripts, inline scripts without a nonce, missing
  SRI, missing `noopener`) are listed in `secaudit.Checks` as browser checks, so
  the coverage table names everything the page audit can report. A guard reads
  the types straight from the shipped script and fails on drift, and each type
  has a planted hole and a near-miss twin in the JS tier.
- **Security audit: `signin-fail-open` (chaos).** A second opt-in, off-by-default
  browser check, run from the panel's **Active in-page checks** opt-in. On a
  signed-in page it faults the session/auth request the page made, re-exercises
  the gated view in a hidden frame, and reports **found** if the page still
  renders authenticated content (fails open) or **passes** if it fails closed to
  an error or login. It runs inside the security run's in-page phase: the run
  owns the fault (a 503 on that one path, applied only to requests carrying the
  run's random label) and removes it when the phase ends — done, Cancel, a
  closed tab, or a 60s cap. The chaos engine's state and your own rules are never
  touched, and the re-exercised frame's failed calls and errors stay off your
  incidents, the agent and the overlay. It reports **not tested** unless the
  fault demonstrably reached the page. Known limits: subresource loads in the
  frame cannot be labelled, and app script in the frame can read the run's
  label while the phase is open (at most 60s). Provenance is `page_session`.
- **Security audit panel (preview → progress → report).** **Tools → Security:
  attack the dev API** now opens a three-state panel instead of a one-click run:
  a dry-run **preview** (target, skipped routes, data-changing opt-ins shown
  unticked, honest-billing note), a **running** state with a progress bar, live
  findings count and a **Cancel** button, and a combined page-and-API **report**
  with fixes and the recommended mutation tests. It drives the daemon's
  `dry-run`/`run`/`status`/`cancel` actions and `security_progress` frames,
  refuses to run from an untrusted connection, and surfaces "already running"
  rather than spinning.
- **Mock services.** A `mocks` block in `.agnt.kdl` runs stand-ins for Stripe,
  PayPal, SendGrid, Resend, Postmark, Mailgun, Amazon SES and Twilio SMS on your
  machine: test cards, idempotency, signed webhooks, and browser stand-ins for
  Stripe.js and the PayPal buttons. Each has a coverage table made from its code;
  a call it does not support fails and says so. Describe your own services in
  `.agnt/mocks/<name>.json`. Calls show in the panel's **Mocks** tab and the
  `mocks` tool. They are not the real services: test in the provider's sandbox
  before launch.
- **Postmark mock: template sends.** `POST /email/withTemplate` and
  `POST /email/batchWithTemplates` (free, like `/email`; the bounce test address
  stays Pro), and the Templates API's create, get, list, edit and delete. Until a
  template is made, any alias is accepted and the send is captured with its alias
  and model in the outbox headers `X-Agnt-Mock-Template` and
  `X-Agnt-Mock-Template-Model`; once one is made, an unknown alias is 1101 as on
  Postmark. Errors 1101, 1109, 1122, 1123, 300 and 406 (a recipient a playbook
  bounce made inactive, now on `/email` too) follow Postmark. Design:
  `docs/design/2026-12-15-mock-services.md` § Postmark templates.
- **Postmark mock: Messages and Bounce APIs.** `GET /messages/outbound`,
  `GET /messages/outbound/{id}/details`, `GET /bounces`, `GET /bounces/{id}`,
  `PUT /bounces/{id}/activate` and `GET /deliverystats` report the sends and
  hard bounces the mock captured, so an app can look a send up before sending
  again, or reactivate a bounced address. They apply the filters Postmark
  documents, outbound `metadata_<key>`, `subject` and `messagestream` included,
  so an app that checks for a send by its metadata before sending again can be
  tested; any other query parameter is refused with 501 rather than ignored.
- **Postmark mock: a 406 without a playbook.** An address at
  `inactive.agnt.test` hard-bounces and becomes inactive, so the next send to it
  is 406 until `PUT /bounces/{id}/activate` (Pro, like Postmark's own bounce
  test address, which never deactivates).
- **Mock faults (Pro).** `mocks {action: "fault"}` makes one service fail on its
  own listener until cleared, spent (`max_hits`), reset or a playbook runs: an
  error status in the provider's error format, a delay, a dropped connection, or
  a lost response. No chaos proxy in front of the mock is needed.
- **Mollie mock (Pro).** Payments API v2 one-off payments and refunds, in test
  mode only: `test_` keys work, `live_` keys are refused. A payment's
  `_links.checkout` opens the mock's own page (plainly labelled, no script)
  where the outcome is picked (paid, failed, canceled or expired), as in
  Mollie's test mode. The documented magic EUR amounts give their
  `failureReason`. Webhooks are what Mollie sends: a form POST of the payment
  `id` and nothing else, with no signature, so the app fetches the payment
  back. Errors are Mollie's `application/hal+json` problem objects;
  recurring payments, captures, orders and the rest of the API answer 501.
- **Paddle mock (Pro).** Paddle Billing products, prices, customers,
  transactions and refund adjustments, with Paddle's error format and
  sortable Paddle IDs. Paddle's API takes no card details, so a transaction's
  `checkout.url` opens the mock's own page, where one of Paddle's published
  sandbox test cards is picked: paid and completed, or declined
  (`transaction.payment_failed`). Refunds are approved 2 seconds later.
  Webhooks carry `Paddle-Signature` (`ts`, and an `h1` HMAC-SHA256 of
  `ts:body`) as Paddle documents, with the secret in
  `AGNT_MOCK_PADDLE_WEBHOOK_SECRET`. Live keys (`pdl_live_`) are refused.
  Subscriptions, recurring prices, invoicing, discounts and the rest of the API
  answer 501.
- **Adyen mock (Pro).** Checkout API v72 card payments at `/v72/payments` with
  Adyen's published test card numbers (raw, or with the documented `test_`
  prefix on the encrypted fields), and captures, cancels (also by merchant
  reference), refunds and reversals. The result-code testing values
  (`holderName` or `RequestedTestAcquirerResponseCode`) trigger the documented
  refusals. Standard webhooks are signed with `hmacSignature` exactly as Adyen
  documents, with the key in `AGNT_MOCK_ADYEN_HMAC_KEY`. 3D Secure, other
  payment methods and the rest of the API answer 501.
- **Braintree mock (Pro).** Braintree's GraphQL API at `/graphql`: `ping`,
  `chargePaymentMethod`, `authorizePaymentMethod`, `captureTransaction`,
  `voidTransaction`, `refundTransaction` and `reverseTransaction`, with the
  published `fake-valid-*-nonce` values and the sandbox test amounts (processor
  declined, failed, gateway rejected). `apiRequestKey` returns the same
  transaction. The server SDKs call an XML gateway Braintree does not document,
  so they cannot use the mock; webhooks are not sent, because Braintree does not
  document how `bt_signature` and `bt_payload` are made.
- **Square mock (Pro).** Card payments from Square's published Sandbox card
  tokens: create, get, list, complete, cancel (also by idempotency key), and
  refunds that settle shortly after. The failure tokens (declined, bad CVV,
  postal code or expiry, token already used) answer with Square's error codes
  and a FAILED payment. `payment.*` and `refund.*` webhooks are signed with
  `x-square-hmacsha256-signature`. Other Sandbox sources and the rest of the API
  answer 501.
- **Free and Pro mock tiers.** The free tier is the basic happy-path Stripe mock
  (a successful charge, payment intent or payment-mode checkout), the mocks you
  write yourself, and the mail/SMS catcher that captures what an app sends.
  **agnt Pro** (`advanced_testing`) adds every other prebuilt gateway (PayPal,
  SendGrid, Resend, Postmark, Mailgun, SES, Twilio), the Stripe depth beyond a
  plain payment (subscriptions, invoices, coupons, setup intents, disputes, the
  billing portal), and every failure or chaos mode on any mock — the
  decline/3-D Secure/dispute test cards, SEPA and iDEAL, the provider
  failure/bounce test addresses, Twilio's magic numbers, and the failure
  playbooks. A Pro call on the free tier is refused with HTTP 402 and a message
  that names what to use instead (the basic Stripe mock, or your own mock); it is
  never treated as a success, so an app can never pass a failure test it did not
  really run. The gate is live: installing or removing the licence takes effect
  at the next request, with no daemon restart. The coverage table marks each
  operation's tier.
- **Failure playbooks (Pro).** `mocks run` takes your app through a late,
  repeated, reordered or lost webhook, a charge whose answer never arrives,
  abandoned 3-D Secure, a refund then a dispute, a declined renewal, email limits
  and bounces, and a provider outage, then reports what the app did right and
  wrong. A seed repeats a run.
- **Chaos: `lost_response` and `max_hits`.** The server handles the request and
  its answer never arrives; a rule can stop after a number of requests.
- **Page structure.** **Tools → Page structure** in the panel breaks the live
  page into its container boxes: an outline of the containers that matter,
  with wrapper runs folded, each tagged with what it starts and why
  (`positioned: sticky`, `containing block for 1 fixed descendant · transform`,
  `stacking context · opacity: 0.85`, `scroll container`, `grid 2 cols`).
  Overlaps, containing-block traps, ineffective z-index, click interception
  and clipped content are flagged in the outline. Hover an entry to outline
  it on the page with its stacking root and containing block, turn on **Show
  on page** to draw every context box colour-coded, and **Send to AI** to
  attach the structure as compact text. The same reading is
  `__devtool.pageStructure()` over `proxy exec`.
- **Overlap check.** `__devtool.findOverlaps()` reports a box drawn over
  another one's visible area, naming the box on top and what put it there.
- **Element context.** An element you pick in the panel now tells your AI
  where it sits: its parent chain up to `<body>`, with its containing block
  and stacking context marked and their causes, and a summary of its
  children, flagging any that overflow it or overlap a sibling. Hover the
  chip to see the chain before you send. Also `__devtool.elementContext()`.
- **Design on the live page.** **Tools → Design on this page** runs the design
  board in place: in the empty content area of a new route, with your app's
  header and navigation around it, or before, after or inside an element you
  point at. The canvas has the real width of its place and shows the
  breakpoint that width gets. It stays put through re-renders, route changes
  and reloads, and closing it puts the page back. Full screen is one click
  away and keeps your work. The board saves where it belongs (`target`), the
  request to your AI says it, and the `board` tool's `create` takes `path`,
  `selector` and `relation`.
- **Chaos rules match the request body and one GraphQL operation.** A rule
  takes `body_pattern` (a regex on the request body) and `graphql_operation`
  (an operation name: the body's `operationName`, else the one its `query`
  declares, any entry of a batch, or a GET's `operationName` parameter), so one
  mutation on a shared `POST /graphql` can be faulted without touching the
  rest. The proxy reads a body up to 256 KB only while such a rule exists; a
  larger, chunked or empty body never matches one.

### Fixed
- **Daemon races (#21).** Each fix has a statewalk race model and a test that fails without it:
  - **Restarts of one process:** two restarts of the same process, or a restart beside a stop or start, no longer leave a second process running that nothing can reach.
  - **Proxy restarts:** two proxy restarts, or a stop during a restart, keep the proxy's incident owner, and a stopped proxy no longer comes back on the next daemon start.
  - **Sessions ending together:** a project's last two sessions ending together now retire its processes, proxies and mocks. A session that joins as the last one ends, whether by register, reconnect or session-host, keeps its work.
  - **Idle exit:** it no longer kills work it has just served.
  - **Stop, restart, upgrade and overlay reconnect:** `agnt daemon stop`, `restart`, `agnt upgrade` and the overlay's reconnect wait for the old daemon's process to exit, not only its socket. So agnt's own commands no longer kill a daemon that is still stopping and orphan its processes.
  - **Still open:** a new daemon auto-starting during another's stop can still kill it, through go-cli-server's start-up check. That fix is upstream (standardbeagle/go-cli-server#4).
- **Inspect: undoing or resetting a resize made in a state or width** took
  it out of the message but left it on the page; the scoped preview rule now
  goes back too.
- **Inspect: rules written with CSS nesting** were not found, so the AI could
  be told no rule set a value that one did. Nested rules (`&.wide`, a nested
  descendant selector, declarations after a nested rule) are found and named
  as written, with the rule they sit in.
- **Inspect: a resize names the rule for the state or width being edited**
  (the `:hover` rule, the `@media` rule) and says how many other elements
  that rule styles, as typed edits already did.
- **Inspect: undoing a state, width or token edit already attached** now
  warns that the attachment still carries it, as other edits did.
- **Inspect: Reset All no longer removes the page's own inline size** when it
  resets a resize.
- **Mocks: faults act the way a provider fails.** On one request
  `packet_loss` beats `http_error`, which beats `lost_response`, and a latency
  fault now delays any of them instead of being skipped. A latency fault holds
  the answer after the work, so a caller that times out finds the send made. A
  fault another one beat keeps its `max_hits` and is not named in the log. The
  license is read per request, so faults stop when Pro is removed, and a
  playbook started over the daemon socket meets the Pro gate too. A lost answer
  on a writer that cannot be hijacked aborts the connection instead of
  answering 502, and through the dev proxy the lost answer is read before its
  connection closes. A fault refuses fields its type does not use, unknown
  methods and paths over 512 characters, and `clear` with an `id` removes one
  fault. The mock refuses an `Origin` that is not http or https.
- **Mocks: the Postmark Messages and Bounce APIs follow Postmark's published
  docs.** Error codes are 700 and 1000 for bad message and bounce queries and
  1001 for a bounce not found (1100 and 407 were wrong); an injected 401 carries
  ErrorCode 10 and an oversized body is 413. `status=processed` and
  `messagestream` on `/bounces` are accepted, a bad bounce `type` and a second
  `metadata_` filter are refused, searches cover the `outbound` stream unless
  one is named, and dates are US Eastern. The Bounce webhook's `Inactive` and
  `CanActivate` agree with the API. A batch body that is not a JSON array is
  refused instead of answered 200 with nothing sent. Message bodies are capped
  (256 KB each, 32 MB in all), inactive addresses count toward the mock's
  object limit, and the last bounce of an inactive address is never evicted.
  Messages list attachment names and display names.
  Activating a bounce whose `CanActivate` is false is refused (ErrorCode 1003);
  a send to more than 50 recipients or with a bad Cc or Bcc address is refused
  (300); an offset near the integer limit is refused instead of panicking. A
  search refused for an unknown filter is logged as unsupported, and a
  `lost_response` call's log keeps the answer the caller never saw.
  Round 2: a latency fault also holds a dropped request; fault ids are unique
  across services, so clearing by id removes one fault; once Pro is removed a
  request a fault would hit is refused with 402 instead of succeeding. Postmark
  webhooks and message events name the bare address and the Messages API keeps
  display names; To is required, a non-JSON body is 415, a filter given twice
  or an empty `metadata_` is refused, `inactive` reads any boolean spelling,
  `ChallengeVerification` is a bounce type, a date-only `todate` ends at the
  next midnight on clock-change days, and the logs' byte cap counts every
  field. Through the dev proxy, `lost_response` beats `out_of_order` and a lost
  stream is read for at most 2 seconds.
  Round 3: the idempotency key is in flight only while the work runs, so a
  retry during a fault's delay gets the stored answer; a caller that gives up
  during a delay, and a lost answer, are logged with the answer they missed
  and the replay flag; a fault's path is matched without the query string, and
  a fault that matches no operation comes back with a warning; adding a fault
  and starting a playbook no longer race. Through the dev proxy, `packet_loss`
  drops the connection too, instead of a 502. Postmark: the inactive limit
  counts the addresses a send would deactivate, an already-inactive recipient
  is 406 before the limit, a ReceivedAt read back is an exact date filter, and
  Metadata is shown redacted but searched as sent.
  Round 4: the idempotency key is released as soon as the work is done, so a
  retry sent while the first call is still delayed gets the stored answer
  (marked replayed); a 409 for a key in flight gives the matched faults their
  hits back; a call that outlives a reset is not logged into the new log. A
  fault's "matches no operation" warning stays in status. `reset` refuses a
  `service` and adding a fault refuses an `id`, instead of ignoring them.
  Postmark: TrackLinks, Metadata (an object of strings) and Attachments (Name,
  base64 Content, ContentType) are checked (300); a malformed query string is
  refused; searches match the values sent, not the cut copies shown; each
  recipient's webhook has its own event id; the inactive limit keeps a slot
  free in the bounce log. Dev proxy tests assert the upstream saw a
  lost_response and never saw a packet_loss.
- **Proxies survive a daemon restart, an upgrade, the installer and a crash.**
  The daemon never turned on its state file, and a graceful stop would have
  emptied it, so `agnt daemon restart`, `agnt upgrade`, the installer and a
  crash all dropped every proxy while its client still held the address. Each
  running proxy is now written to the state file when it starts (one per
  daemon socket), a graceful stop keeps the file, and the next daemon restores
  every proxy on the address it had. A restored proxy whose project no session
  claims within two minutes is stopped (`proxy_reaped` in the startup log). An
  MCP client that reconnects checks the proxies it started and tells its agent
  which did not come back, as a log notification and in `lost_proxies` on the
  next `proxy` result. Stopping a proxy tells the project's other sessions,
  through their incidents, since the proxy was theirs too.
- **MCP `proxy` `status` reported `running` false for a running proxy.** The
  daemon's reply had no `running` field; it now has one, matching `state`.
- **An `agnt run` session ending no longer stops what an MCP client's agent
  started.** An `agnt mcp` outside `agnt run` attached to an `agnt run` session
  in the same directory, so the scripts and mocks its agent started belonged
  to that session and stopped when it ended. It now works under its own
  session only, before and after a reconnect.
- **A plain `agnt mcp` no longer leaves mocks, scripts and proxies running
  after it exits.** Without a `channel` block, and outside `agnt run`, the MCP
  server registered no session, so what its autostart started belonged to none
  and nothing retired it until the config changed or the daemon stopped. It now
  registers a session for its project; the last-session rule stops them when it
  exits, or when it is killed and its connection drops.
- **Chaos `lost_response` through the dev proxy came back as a 502.** The app
  learned the request had arrived, which a lost response must hide. The proxy
  now drops the connection with no response; the traffic log records the
  request with status 0 and the error, and raises no incident.
- **The Postmark mock accepted any server token.** A token that is neither
  `POSTMARK_API_TEST` nor shaped like a Postmark server token (a GUID) is now
  401 with ErrorCode 10, so an app's bad-token handling can be tested.
- **Security audit: a check that only ever got 401/403 no longer reads
  "passed".** On an app where every call needs sign-in, CORS, method
  tampering, injection, body checks and GraphQL introspection all passed on
  refusals. Such a check is now `not_tested` with "needs a session"; checks for
  which a refusal is the pass (`security-headers`, `missing-auth`, the JWT
  checks, a 403 for `csrf-origin`) are unchanged. A document that answers 401
  says so instead of "nothing observed gave this check something to test".
- **Security audit: static assets no longer eat the request cap.** Endpoints
  were probed in path order, so `/assets/*` came first and a run could spend all
  300 requests on bundles. Data endpoints now go first, two static assets stand
  for the class and the rest are listed as skipped. A bundle named like a
  sensitive route (`/assets/invoices-3f2a.js`) is no longer skipped as one.
- **Security audit: the report reads as one run, not one endpoint.** A
  `not_tested` reason lists every distinct reason instead of the last
  endpoint's; the same result on many endpoints of one class is one finding
  with `count` and `also_at`; the `jwt` reason says the proxy redacts
  `Authorization`, so the app's token is never on hand; and a run that saw a
  GraphQL endpoint states in its limits that operations and variables are not
  varied. `security-headers` now flags a `Server` header (and the ASP.NET
  version headers) naming the stack, as it already did `X-Powered-By`.
- **The `proxy` tool's chaos rule schema left out `lost_response`.** The
  proxy accepted it, but the rule's `type` description did not list it; it
  does now, and `url_pattern` is described as the regex it is.
- **Chaos stats carried across `set`.** A new rule set kept the old one's
  `affected_count` and hit log while `rule_stats` started from zero; `set` now
  starts a fresh run, as `clear` does. A rule's `max_hits` is in the state the
  page reads, and the page's chaos HUD says "Spent · max hits reached" instead
  of "Injecting" once every live rule has used its hits.
- **Swallowed-error detection fired on apps that show errors on screen.** Only
  a console error counted as the app handling an injected failure, so an app
  that renders its errors in the page and logs nothing raised a
  `chaos_swallowed_error` for every fault. After a response the proxy faulted,
  the app's frame now watches the page for 1.5 s and reports an alert, status
  or live region, or new text that reads as an error; from a trusted
  connection that counts as handled.
- **Mocks outlived a deleted project.** A project's mocks and outbox kept
  their ports after its directory was deleted (a removed worktree): nothing
  retires them while a session stays registered, or when `agnt mcp` started
  them with no session at all. agnt now watches the project directory and
  stops both when it goes, saying so in the log (`mocks_stopped`).
- **An open session did not see `agnt allow`.** After the user approved a
  `mocks` or `outbox` block, the session kept answering that the project had
  none until a new session. The next `mocks` or `outbox` call now applies the
  approved file, and when the file is not approved the hint says so and names
  the `agnt allow` command.
- **Security audit: `signin-fail-open` works on a GraphQL app.** The session
  request was found by URL path only, and the fault was sent GET-only, so an
  app whose session is a `POST /graphql` query could never be checked. The
  page now records each call's GraphQL operation, finds a session query by its
  name (`Me`, `Viewer`, `CurrentUser`, `Session`, …), and faults only that
  operation, with the method the page used: the audit frame names the
  operation in `X-Agnt-Security-Probe-Op` and the run's rule matches it. When
  no session-like request was seen the check says so; it no longer reports
  that it "could not run without a signed-in session" on a signed-in page.
- **Security audit: the panel and `status` show every in-page result.** The
  panel listed only findings. Its report now lists every check, page and API,
  with passed or not tested and the reason, and includes the four passive
  browser checks. The in-page results also go to the run with `page-done`, so
  `security_audit {action:"status"}` reports them, and `action:"page"` gives
  each browser check's own passed or not-tested status instead of a
  placeholder.
- **Security audit: the two page-script readers agree.** The browser checks
  read only inline scripts, so a page whose code is all in a `type=module`
  bundle got "no page scripts were readable" after the page audit had already
  fetched and scanned that bundle. They now read the page audit's fetch cache,
  and say the fetch is in progress when it is.
- **Security audit: the first page audit is complete.** `security_audit
  {action:"page"}` and the panel's Security action wait (up to 10 seconds) for
  the page's same-origin scripts before scoring. A result taken while the fetch
  still ran is marked `provisional` and the tool says so beside the score.
- **Security audit: no xss-vector for React's own innerHTML.** innerHTML
  writes inside React DOM (its `dangerouslySetInnerHTML` handling) and
  writes of one constant string are no longer counted, and the note says how
  many were left out; the app's own `dangerouslySetInnerHTML` use is flagged
  instead. `innerHTML ==` comparisons are no longer read as writes. Script
  findings name each file with `line:col` locations, and a bundle is scanned up
  to 4 MB instead of being cut at 500 KB.
- **Security audit: in-page checks ran in agnt's shell, not the app.** Under
  the always-wrap model the security panel's active in-page phase read the
  chrome shell's window: the sink probe drove the shell, and sign-in fail-open
  booted the shell URL and read the shell's network log, so both reported a
  pass on any app. They now target the app's content frame, and a real-shell
  Chrome test plants one hole per browser check in the app frame and finds
  each through the indicator and panel. The sink probe also waits 400ms for
  the app's async handlers instead of 50ms.
- **Security panel: the in-page opt-in never reached the server.** The panel's
  request builder copied only the two data-changing opt-ins onto the frame, so
  `in_page` (and a page fault's `path` and `methods`) were dropped and the run
  never opened its page window. It now sends every parameter; the server reads
  only the fields it knows and treats an opt-in as on only when it is exactly
  `true`.
- **Draw on a design board.** The board's Draw button said sketch mode was not
  available. It opens the sketch tools now.
- **The Element picker on a zoomed page.** With CSS zoom on agnt's shell, the
  picker measured the pointer in the wrong units and picked whatever sat at
  the unscaled point (often the whole page). It divides by the zoom now.
- **Overlaps and open menus.** The overlap check no longer reports an open
  menu, listbox, dialog, tooltip or popover drawn over the page around it. A
  box drawn over an open menu is still reported, and so is any absolute box
  with no popup signal.
- **Inspect closed on the first click inside it.** Clicking a field in the
  style editor, or its Re-select button, closed Inspect at once. A click
  anywhere in agnt's own editor, palette, resize handles or panel now keeps
  it open, and hiding the small style palette no longer closes the editor.
- **Resize handles left behind.** The handles now go away when the editor
  closes, when you press Escape, and when the element is deselected.
- **Re-select left the palette and handles on the old element.** They now
  move to whatever you pick.
- **A resize could vanish without a word.** Releasing a resize handle now
  tells you on the page whether your AI got the change, whether no AI
  session is attached (the change is kept in agnt's proxy log), or why it
  was not sent. Channel mode now passes resizes to your AI as `design_edit`
  events.
- **Resizing in Inspect.** A small W × H label shows the snapped size while
  you drag, the editor's box model shows the new size after you let go, and
  the palette moves off the resized element.

### Changed
- **Mocks: Postmark answers as a sandbox server did.** Error texts and codes
  for search, bounces, templates, tokens and sends are Postmark's own; Cc-only
  sends are accepted; search never forgets a send it accepted (old bodies are
  replaced by a marker instead, and past 10,000 messages a send is refused);
  request limits are Postmark's 10 MB per message and 50 MB per batch.

## [0.17.1] - 2026-12-14

### Fixed
- **Panel menus on a zoomed page.** On a page that sets CSS `zoom`, the Tools,
  More and panel-position menus opened off screen and could not be clicked
  (new in 0.17.0). They are placed in the page's own zoom now. Known gap: the
  Audit menu is larger than a small window and can still run past its edge.

## [0.17.0] - 2026-12-14

Headline: **design boards, recorded tests, and a config nothing runs until you
approve it.**

### Before you upgrade
- **`.agnt.kdl` runs only after you approve it.** Scripts, hooks, proxies and
  shims from the file start once you run `agnt allow` in the project. A later
  change to the file waits for a new approval. The one exception is the file
  agnt writes itself on a first run you started.
- **The dev proxy checks the `Host` header,** which closes a DNS rebinding
  hole. Loopback names work on any port.

### Added: design
- **Design board.** Lay out a page from real HTML and CSS, as a hand-drawn
  wireframe or in hi-fi: templates, flexbox and grid containers, your own
  breakpoints side by side, colour and font tokens, image upload, reusable
  components, and several pages linked into a prototype you can click
  through. Boards are saved in `.agnt/designs` beside your code. Open one
  from the panel under **Tools → Design board**, then **Send to AI** to have
  it built. Boards and components are never started for you: your AI is told
  to use them only when you ask for one or send it one.
- **`board` MCP tool** (list, templates, create, validate, export, open), and
  read-only board links with comments through `publish`.
- **Sketch: Make room and New page in this layout.** Drag a section of the
  live page down and draw in the gap, or keep the app's header and footer and
  draw a new page between them.
- Design mode shows options in the page at once, and refuses ones that break
  the page's colour scheme.

### Added: running and errors
- **Just run `agnt`.** In a project with a dev script and no `.agnt.kdl`, it
  starts the first AI coding tool it finds, the dev server and a proxy.
- Claude Code, Codex and opencode get agnt's MCP server for the session when
  they have none configured.
- **Incident cards in the page** follow an error from report to fix, and a
  failed build gets one too.
- **`agnt incidents`** (`read`, `watch`) gives tools without MCP the same
  errors, and can run a command for each digest.
- The panel keeps a conversation with your AI, says whether each message was
  delivered, and docks as a left drawer.
- **BeagleTerm mode** for `agnt run`.
- Dev sign-in persona handoffs finish the other people's steps of a flow.

### Added: Pro tools
- **`replaytest`** also records third-party calls and replays them offline,
  compares live with replayed timing, redacts recordings before saving, and
  can edit and undo.
- **`flow`** records a whole flow and names its duplicate, N+1 and computable
  API calls, plus React render storms.

### Changed
- **Each error reaches your AI once, in one line.** The terminal wrapper and
  the daemon used to type the same error separately. The message now names the
  error, how often that error happened, the source line and the page, and its
  `get_incidents` hint asks for the severity it reports. Several errors at
  once arrive together.
- **`alerts.auto-forward.severity` defaults to `warning`,** so a failed
  request (a 4xx) reaches your AI without extra config.
- **An isolated daemon exits when nothing uses it.** A daemon on a socket other
  than the platform default (`AGNT_SOCKET`, `AGNT_DAEMON_SOCKET`, `--socket`)
  exits after 30 minutes with no client and no process, proxy, tunnel or
  browser. It stops as it would on SIGTERM. `AGNT_DAEMON_IDLE_EXIT` sets the
  time for any daemon (`45m`, or `off`). The shared daemon on the default
  socket never exits on its own.
- **Scripts and hooks run through PowerShell skip your profile.** A script
  or hook with `shell powershell` or `shell pwsh` and no `shell-args` now
  runs `-NoLogo -NoProfile -Command`. A profile made the result depend on the
  machine, and a slow one (7 s on one Windows box) outlasted a hook's timeout
  before the command started. To load it, set `shell-args` (for example
  `"-NoLogo" "-Command"`) or dot-source it in the script. `agnt run` still
  loads the profile, to find your aliases and functions.

### Security
- Fixes for command injection and redaction gaps, private file modes for
  stored secrets, and more reserved address ranges refused by the public
  plane's fetch guard.
- Hook-rule overrides apply only from an approved `.agnt.kdl`.
- Visitors on a public tunnel don't receive chaos or AI activity state, and
  page text typed into a terminal is flattened and capped.

### Fixed
- Many fixes across the overlay, proxy, SSH, Windows support and the daemon's
  handling of processes. The larger ones:
- A script's `env` block adds to the environment instead of replacing it.
- `agnt run` exits with the wrapped command's own status.
- A newer daemon is never replaced by an older one.
- `agnt ssh` reconnects after the connection drops.
- **Under WSL, a Windows shell or agent path is read by its file name.** A
  script with `shell "C:\\Program Files\\PowerShell\\7\\pwsh.exe"` and no
  `shell-args` was started with `-c`, which PowerShell refuses, because the
  path was not split on `\` on Linux. It now gets `-NoLogo -NoProfile
  -Command`, as `pwsh` does. An ACP agent given as a Windows path no longer
  puts the whole path, backslashes included, in the session code.
- **A Windows process that dies before it runs is launched once more.** A
  managed process that exits with `STATUS_DLL_INIT_FAILED` (0xC0000142)
  during the startup window never ran its own code; Windows could not
  initialise it, usually because the desktop heap was exhausted by many
  processes starting at once. agnt waits half a second and launches it once
  more. If it fails again, the error says so in words ("Windows could not
  initialise the process (STATUS_DLL_INIT_FAILED, 0xC0000142); this is
  usually desktop-heap or resource exhaustion") instead of
  `exited with code -1073741502`. A missing DLL (0xC0000135) is not retried
  and is named too. Exit codes in crash incidents, auto-restart logs, shim
  results and `agnt attach` show the status name and hex beside the number.

## [0.16.0] - 2026-09-28

Headline: **dev sign-in and protected sharing.** Sign the app you are building
in as any test user, from the browser, the terminal, or your agent, and put a
dev proxy on a stable hostname behind Cloudflare Access or on your tailnet.
Guide: https://dev.standardbeagle.com/agnt/features/dev-auth

### Added: dev sign-in and protected sharing
- **Dev OIDC issuer with personas** (`dev-oidc` in `.agnt.kdl`). Every proxy
  of the project serves a dev-only OIDC provider at `/__agnt/oidc/`
  (discovery, authorize, token incl. refresh, userinfo, jwks, logout). Test
  users (`personas`) with roles and extra claims live in the file; the RS256
  signing key is generated per daemon and never written to disk.
- **Switch persona anywhere.** A persona chip in the indicator panel,
  `:as <persona>` in the `agnt run` overlay, and the new `devauth` MCP tool
  (`personas`, `as`, `token`) all make the same switch: set the persona,
  expire the app's session cookies, send the app back through its login.
- **Sign in over the tailnet.** On a `bind "tailscale"` proxy the issuer
  identifies the browser's owner with `tailscale whois` and grants only the
  personas `allow` lists for that login.
- **Listener-scoped trust.** Loopback gets every persona (and
  `default-persona` skips the picker for agent logins); tailnet and
  Cloudflare Access callers get only what `allow` grants their verified
  identity; anything else, including an unauthenticated tunnel, gets `403`.
- **Named Cloudflare tunnel with Access** (`cloudflare-tunnel` in a proxy
  block). Runs a named tunnel by UUID at a hostname you own. The block fails
  closed without `access { team-domain aud }` or an explicit
  `allow-unauthenticated true`, and a dedicated origin listener re-verifies
  the `Cf-Access-Jwt-Assertion` on every request, WebSockets included.
  Tunnelled requests reach the app as `X-Forwarded-Proto: https`.
- **Tailnet proxies.** `bind "tailscale"` serves a proxy on this node's
  tailnet address; `:tailscale` in the overlay moves a proxy there, and
  `tunnel`/`tailscale-url` palette commands manage sharing.
- **HTTPS on the tailnet.** When the tailnet issues HTTPS certificates and
  this user may fetch the node's (`sudo tailscale set --operator=$USER`), a
  tailnet-bound proxy serves `https://<MagicDNS name>:<port>` with it,
  renews it in the background, and tells the app `X-Forwarded-Proto: https`.
  Otherwise it stays on http and its start diagnostic says why. Proxy
  payloads carry the real `url`, and every consumer (overlay, MCP tools,
  `devauth`, automation, doctor) uses it; `dev_oidc_scheme_mismatch` flags
  dev-oidc URLs left on `http://`. `:tailscale` no longer pins a
  `status-url`.

### Added
- `verify_change` MCP tool rechecks the session's recorded findings after a
  fix. Agents are steered to audit first and drill into failures second.
- `auditCSS` reports modern-CSS opportunities.
- `demo` MCP tool and demo-engine upgrades for narrated demo videos:
  schema validator (`make demo-check`), `--inspect` contact sheets, cached
  TTS and assembly, brand overlay and EBU R128 loudness, walkthrough-driven
  segments, `make demo-publish`.
- Overlay: edit `.agnt.kdl` in a panel with `:config`, a notification stack
  above the status bar, and proxies addressed by their `.agnt.kdl` name.
- Proxy `status-url` (display-only), `listen-port`, and atomic multi-property
  config edits; the daemon reconciles proxies against `.agnt.kdl` by name.
- Project detection: apps inside a multi-project root, published ports from
  compose files, `.slnx` solutions, and more project shapes auto-configured.
- `automation.max-sessions` caps concurrent chromedp browser sessions.
- Public walkthrough plane: guarded subresource route for live-upstream
  shares, HMAC-bound subresource URLs, rate caps on the artifact route and
  per-origin outbound, `public-plane {}` rate-limit config,
  `--rotate-on-resume`.
- Alerts use a severity-scaled batch window, so fatal errors reach the agent
  fast.

### Changed
- Every HTTP listener goes through one bounded server constructor
  (timeouts, header cap, connection cap). `agnt publish serve` binds loopback
  by default.
- A scope failure returns the candidate sessions instead of an error.

### Fixed
- MCP schemas: explicit output schemas and normalized boolean subschemas, so
  Claude's SDK client no longer rejects tools.
- Overlay terminal fidelity: escape sequences read to their end, a lone Esc
  is released, mouse reports are swallowed, cursor restored by CUP, open
  menus are not repainted over, and the child is repainted from the virtual
  screen.
- `agnt daemon restart` returns and leaves the new daemon detached.
- Session process-group reaps refuse groups the session does not own and
  record every reap.
- Fractional timeouts in config are refused or honoured, never silently 0.
- Proxy: untargeted exec stays out of the chrome shell, stopping a proxy
  retires the right one, only the proxy's own Origin is rewritten, and the
  injected public URL is tied to the tunnel that supplied it.
- Publish: two-poll confirm before mass revoke, fingerprint before the first
  pass, `503` for feedback with nowhere to store it.
- `replaytest` resolves its store directory explicitly, never from cwd.

## [0.15.4] - 2026-08-07

### Fixed
- **`PROXY EXEC` / agent navigation works after page navigation.** The frame
  identity lived only in the `?__devtool_frame=` URL marker and the
  injector's first-load inline script, so a `location.assign`/`reload` left
  the re-injected page with no frame id — every exec from then on targeted a
  ghost frame and hung (interim `state:"running"` status, never delivered).
  `frames.js` now persists the frame id to sessionStorage on the first
  wrapped load and recovers it on later documents in the same frame
  (content-role only — same-origin frames share the tab's sessionStorage, so
  the shell must never read it). Multi-hop agent navigation works.

## [0.15.3] - 2026-08-06

### Fixed
- **Design-mode preview iframe follows the page theme.** `renderInFrame`
  hardcoded `background:#fff`, so alternatives for dark-themed apps previewed
  as dark text on a forced white sheet. The frame and srcdoc now inherit the
  page body's computed background and color.
- **`design.applyAlternative()` no longer corrupts state when called with no
  argument.** The index was unguarded, so a bare call set `currentIndex` to
  `undefined` and the panel badge rendered `NaN / N`. Non-numeric or
  out-of-range indexes are now a no-op; the docs note the function is
  preview navigation only (shipping an alternative is a source edit + HMR).

## [0.15.2] - 2026-08-06

### Added
- **Design mode payloads now carry page-level and neighborhood context.**
  `design_state` gains a whole-page thumbnail (saved as a JPEG,
  `page_thumb_path`), the parent container's slot geometry (box + grid
  tracks / flex mode), and up to two same-signature exemplar components from
  elsewhere on the page. `design_request` and `design_chat` gain an explicit
  `constraints` block: `preserve` (scheme axes that stay fixed), `vary`
  (`layout`, `hierarchy`, `density`, `affordance` — UX variation over core-UI
  variation), and `steer` (the user's latest message, highest precedence).
  Alternatives now default to staying on-scheme and on-slot while remaining
  steerable by the prompt.

### Fixed
- `saveScreenshot` picks the file extension from the data-URL MIME instead of
  hardcoding `.png` (design page thumbnails are JPEG).

## [0.15.1] - 2026-08-06

### Fixed
- **Sketch mode default ink is now theme-aware.** The Excalidraw-style
  default stroke `#1e1e1e` is invisible on dark UIs — most of what sketch
  mode gets opened on. `sketch.init()` now measures the page's effective
  background through the frame-context adapter (`__devtool_context.contentFrame()`)
  and opens with light ink (`#e8e9ee`) when the page is dark. The override
  only applies while the factory default is untouched, so a saved or chosen
  stroke color is never overridden.

## [0.15.0] - 2026-08-05

### Added
- **`auditDesign` — delay-loaded design anti-pattern audit**
  (`__devtool.audit.auditDesign`). Backed by the vendored
  [Impeccable](https://impeccable.style) browser detector (Apache-2.0): 59
  deterministic rules for the design tells AI-generated frontends share —
  overused fonts, purple-to-blue gradients, gradient text, cards nested in
  cards, gray text on colored backgrounds, side-tab borders, low contrast.
  Only Impeccable's live-DOM engine is bound; the package's static-HTML and
  source-tree engines are deliberately out of scope, because an audit answers
  for the rendered page. The ~366KB detector never enters the injected
  instrumentation: the first call injects it from `/__devtool_impeccable`
  (served `charset=utf-8` — the bundle carries UTF-8 regex character classes)
  with auto-scan disabled. Advisory findings surface as `info` and never
  score. Not folded into `auditAll`, which would make the aggregate's first
  run silently heavyweight.

## [0.14.0] - 2026-08-04

### Added
- **`auditAnimations` — compositor-load audit** (`__devtool.audit.auditAnimations`,
  new `audit-animations` module in the injected bundle). Finds the performance
  class every JS profiler is blind to: work that runs entirely on the
  compositor thread. An infinite CSS animation (Tailwind `animate-pulse` on a
  status dot is the canonical case) never touches the DOM, never runs script,
  and reads as an ordinary visible element — yet it forces a compositor commit
  at display refresh rate forever, pegging the browser's GPU process from a
  visually static page on high-refresh HiDPI displays and draining batteries
  on mobile.

  Detectors: `infinite-animation` (the frame pump, from
  `document.getAnimations()` — the one registry MutationObserver and
  visual-state snapshots cannot see), `layout-property-animation`
  (width/top/margin animations forcing main-thread layout per frame),
  `viewport-overlay-amplifier` (full-viewport noise/grain layers),
  `backdrop-filter-amplifier` (large-area filters only — a small composer-bar
  blur is not flagged), and `will-change-overuse`. Amplifiers escalate to
  `error` only while a frame pump is live; without one they cost a single
  paint and report as `info`.

  `{sampleMs: N}` adds a bounded requestAnimationFrame idle sample
  (`frameSample.effectiveFps` at refresh rate on a static page = conviction;
  ≤5 fps = the page idles). The probe is time-bounded and honest: a
  backgrounded/occluded tab resolves `rafStarved: true` and reports the sample
  inconclusive instead of hanging or faking an idle reading; a browser without
  `document.getAnimations()` returns `notApplicable`, never an unmeasured
  passing grade.

  Because the audit ships inside the proxy-injected instrumentation, it runs
  on-device — point a phone at the proxy URL (or a tunnel) and the same call
  answers for that device's own refresh rate, animation registry, and GPU. No
  USB debugging, no desktop inspector attach. Guide with a full reproduction
  of the T3 Code / "Fable Broke My App" incident:
  `docs-site/docs/guides/gpu-compositor-debugging-ai.md`.

### Fixed
- **`automation {action:"evaluate"}` no longer silently runs content-scoped
  scripts in the proxy shell.** The content-frame wrapper used to fall back to
  `window` when the app iframe was not yet available, so an evaluate racing a
  navigation executed in the SHELL realm — the exact wrong-frame failure the
  content default exists to remove. A wrapped shell now waits (bounded, 5s)
  for the app frame to become ready — its realm carries the injected content
  role, or a non-instrumented document has fully loaded off `about:blank` —
  and on timeout fails loud, naming the real states and the `frame:"top"`
  escape hatch. Only a genuinely unwrapped page still evaluates in `window`
  directly.

### Removed
- **`get_errors` is gone. `get_incidents` is the only error surface.** The
  migration was gated on a measured superset, not a judgement call: an oracle
  drove both tools' real filter builders and projections over one seeded state
  and reduced every difference to a recorded divergence. It was allowed to land
  only once no divergence remained where information was *unreachable*.

  Closing the last four blockers changed real behaviour, so read this even if
  you never called `get_errors`:
  - Incidents now carry `context.location` (`file:line:col`, resolved by the
    browser adapter at ingest) and `context.frame_id`.
  - **Browser incident fingerprints changed.** The emitting content frame is
    part of the fingerprint, so the same error raised in two content frames is
    now two incidents rather than one. Incidents with no frame attribution
    fingerprint exactly as before.
  - `get_incidents` returns `collection_warnings`, naming every way the view is
    partial — events the bus dropped before reaching any inbox, and
    `detail:"full"` payloads the blob store could not hydrate. The latter was
    previously swallowed and rendered as an incident that simply had no payload.
  - The readiness gate's `agnt_proxy_not_ready` 503 is filtered at ingest
    (`incident.FromHTTPEntry`) instead of in `get_errors`. Without that move,
    retiring the tool would have filled the inbox with agnt's own retry signal
    for the whole startup race.

  Migration is a rename in most cases: `get_incidents` already accepted
  `error_id`/`tag`/`action` with `get_errors` spelling. Two things do not carry
  over — `include_warnings:false` becomes `severity:["critical","error"]`, and
  there is no `global`, because the inbox is per-session hard-isolated, which is
  a stronger guarantee than the project scoping `global` overrode.

  `proc {action:"snapshot"}` is unchanged: it kept the per-source collectors,
  now in `internal/tools/unified_error.go`, because it is project-scoped and may
  be global where the inbox cannot be.

- **`ALERTS PIN` / `UNPIN` / `CLEAR` and the alert-store pin are gone with it.**
  `get_errors` was their only client, so nothing could set an alert-store pin
  any more — `internal/alert/pinned.go`, the `pinned` field on `ALERTS QUERY`,
  and the `AlertPin`/`AlertUnpin`/`AlertClear` daemonclient methods were
  unreachable code. Pinning lives on `get_incidents`, which is per-session
  rather than per-project. The automatic retention triggers (`alerts.retention`)
  are untouched; they call the store directly and never used these verbs.

### Fixed
- **Background `run` no longer opens a dedicated daemon connection.** Only the
  foreground modes, which block until the process exits, need to stay off the
  shared connection's per-request mutex. Background runs reuse the resilient
  client and keep its reconnect/retry behavior.
- **Sessions with no project path get the reconnect grace period.** A dropped
  connection used to reap an acp one-shot / cooked-REPL session's process group
  inline, so a client that reconnected within the grace window had its process
  tree killed out from under it — and the hub's disconnect callback blocked for
  the SIGTERM→SIGKILL escalation. Session-host sessions are never reaped on
  disconnect, which surviving client disconnect is the whole point of.
- **Session-host PTY fd is closed exactly once.** A `SESSION-HOST KILL` racing
  the child's own exit reached both close sites; once the fd number was
  recycled, the second close landed on whatever then owned it.
- **Shutdown breadcrumbs no longer evict startup errors.** The startup-log ring
  is shared across projects and does not outlive the process, so ~36 daemon-wide
  info entries emitted during `Stop` were displacing real project errors for a
  reader that no longer exists. Warnings and errors during shutdown still land.
- **Subprocess accept backoff no longer delays `Stop`** (go-cli-server v0.5.2).

## [0.13.32] - 2026-07-09

### Changed
- **Daemon socket moved to a per-uid subdirectory**: `/tmp/agnt-<uid>/agnt.sock`,
  replacing `/tmp/agnt-<uid>.sock`. The hardened socket bind requires the
  socket's parent directory to be uid-owned and `0700`, and `/tmp` is root-owned.

  **Upgrade note:** a daemon started by a pre-0.13.32 binary keeps listening on
  the old path, where the new client cannot see it — it would linger holding its
  managed processes and their ports. On startup the daemon now finds that legacy
  socket, asks the old daemon to shut down gracefully (stopping the processes it
  owns rather than orphaning them), and removes the stale file. If the old daemon
  cannot be stopped, the reason is recorded in the startup log rather than
  swallowed. Only applies to the default socket path; an explicit `AGNT_SOCKET`
  or `--socket` is left alone.

### Fixed
- **`get_incidents` no longer drops the oldest incident.** The inbox returns the
  oldest unseen page; the hub truncated it to the newest entries and then
  published a cursor above the record it had just discarded, so with a
  forward-only `since` cursor that incident could never be returned again.
- **`AUTOSTART RECONCILE` and `OVERLAY FORWARDING` now dispatch.** Both were
  routable but unregistered as sub-verbs, so the parser left the token in the
  argument list. Reconcile answered "unknown action" — live `.agnt.kdl` reconcile
  never ran — and forwarding silently fell through to `OVERLAY GET`, reporting
  success while pausing nothing. Sub-verbs are now derived from the router that
  dispatches them, so the two lists cannot drift.
- **Editing a script's `run` in `.agnt.kdl` no longer stops it restarting.** The
  script registry rejects a re-register under a changed config; live reconcile
  relies on exactly that re-register, so the script never came back.
- **Scheduler retry backoff** no longer panics on a negative attempt count read
  from a persisted task file, nor overflows into a past deadline (hot retry loop).
- **`DETECT` and `DOCTOR`** reject a malformed payload instead of silently
  falling back to the daemon's own working directory.
- **`snapshot {raw: true}`** reports partial-collection failures. They were only
  appended to the text rendering, so a raw consumer read an incomplete snapshot
  as a clean one.
- **`get_incidents`** rejects an unparseable `since` instead of ignoring it and
  returning the whole inbox.
- **Daemon client leak**: `agnt run` could create a resilient client that nothing
  ever closed, leaving its reconnect loop retrying for the life of the process.

### Internal
- go-cli-server upgraded to v0.5.1 and the vendored tree un-patched. It carried
  local modifications to the hub command registry that were never upstream, so
  `go install github.com/standardbeagle/agnt/cmd/agnt@latest` — which ignores
  `vendor/` — could not build. That API is now released upstream.

### Added
- **`agnt skills` command** — one-shot install of the agnt agent skills +
  agnt MCP registration. Uses Vercel's open skills CLI
  (`npx -y skills add standardbeagle-tools/agnt --all -a claude-code`) then
  registers the MCP server (`claude mcp add agnt -s user -- agnt mcp` for Claude
  Code; prints the MCP config for other agents). `--agent` / `--source`
  override the target agent and skills source. Requires Node.js (`npx`).
- **First-run setup flow** for `agnt run`. When `agnt run claude` is invoked in
  a project with no `.agnt.kdl`, agnt drives a one-time setup run (the agent
  configures the project via the `agnt:setup-project` skill) then relaunches
  the coding agent with autostart enabled, replaying the original arguments.
  - Per-project first-run marker under XDG state; positive outcome is permanent,
    a declined setup re-nudges after a configurable TTL
    (`setup { renudge-ttl-days 7 }`, default 7 days).
  - Per-agent install guidance from a support matrix
    ([docs/agent-support-matrix.md](docs/agent-support-matrix.md)): each agent
    is classified marketplace-install / skill-file / none with the correct
    install text.
- **`agnt init` command** — runs only the setup phase (configure the project,
  write `.agnt.kdl`) without relaunching into a coding session. `agnt init`
  defaults to claude; `agnt init <agent>` uses another agent. A successful init
  records the permanent marker so a later `agnt run` skips the setup nudge.
- **`id` parameter alias** across single-reference MCP tools. `currentpage`,
  `proxylog`, `responsive_audit`, `channel_reply`, `snapshot`, and `proc` now
  accept `id` as an alias for their canonical `proxy_id` / `process_id`
  parameter. Canonical name wins when both are set. Skill docs updated to
  guide toward the preferred form.
- **`snapshot {action:"screenshot"}`** captures the current page of a running
  proxy via `__devtool.screenshot()` in one call. Accepts `proxy_id` (or `id`
  alias), optional `name`, `selector`, and `full_page`. File path is returned
  in the next `proxylog {types:["screenshot"]}` entry. Daemon mode only.
- **Incident pipeline opt-in** (`alerts.incident-pipeline` in `.agnt.kdl`): New
  alert path in `internal/incident/` that normalises signals from 11 sources
  (browser JS, HTTP 5xx/4xx, process crashes, build failures, port conflicts,
  hook stop-failures, etc.) into a deduped, coalesced, priority-ordered inbox
  with four severity bands.
  - `get_incidents` MCP tool: cursor-based pull with `remediation_hint` and
    `next_tools` fields. Supersedes `get_errors` when the pipeline is enabled.
  - `get_errors` is retained as a legacy shim; it continues to work unchanged
    when `alerts.incident-pipeline false` (the default).
  - Feature flag is all-or-nothing per session; daemon restart required to
    toggle. Phase A default is `false` (opt-in only).

---

## [0.8.0] - 2026-01-11

### Added
- **Debug logging infrastructure**: Comprehensive debug logging for proxy and tools
  - Enable with `AGNT_DEBUG=1` environment variable
  - Logs to stderr to avoid interfering with MCP stdio communication
- **Enhanced indicator metadata**: Attachment metadata in panel messages for richer context
- **'run' shorthand for script commands**: Simplified `.agnt.kdl` configuration with `run "command"` syntax
- **SVG wireframe generation**: Generate SVG wireframes from DOM elements via `__devtool` API
- **AI-optimized audit output**: New default output format designed for token efficiency
  - Grouped issues by type with limited examples
  - Use `raw: true` for verbose detailed format
- **Process/proxy restart functionality**: `proc {action: "restart"}` and `proxy {action: "restart"}`
- **forAutomation mode**: AI-powered analysis with `forAutomation: true` flag for audit functions
- **Audit system overhaul**: Action-oriented output with clear remediation steps
- **User interaction recorder**: Script for tracking and replaying user interactions
- **Response stream UI components**: Visual components for streaming responses
- **Shell completion command**: `agnt completion [bash|zsh|fish|powershell]`
- **Feature licensing framework**: Foundation for premium feature licensing
- **Activity monitoring**: Output preview broadcast for real-time activity tracking
- **EADDRINUSE auto-recovery**: Automatic port conflict recovery for script startup
- **Multi-level data store**: MCP and JS API for structured data storage
- **Modern compression support**: Brotli (br) and Zstandard (zstd) decompression in proxy
  - Automatic decompression for HTML injection
  - Pass-through with logging for unsupported compression formats
  - Maintains backward compatibility with gzip and deflate

### Changed
- **Accessibility audit overhaul**: Action-oriented output with clear pass/fail criteria
- **Refactored overlay code**: Reduced cyclomatic complexity in high-risk functions
- **Progressive disclosure in currentpage tool**: `action: "list"` now returns lightweight summaries
  - Returns only counts (interaction_count, mutation_count, error_count, resource_count)
  - Omits detailed arrays to prevent token bloat (was sending 11.7k tokens for 69 interactions)
  - Use `action: "get"` with specific `session_id` for full interaction/mutation details
  - Typical token reduction: ~90% for list views with many interactions

### Fixed
- Code quality improvements eliminating shotgun surgery patterns

---

## [0.5.0] - 2025-12-10

### Added
- **Sketch-driven development**: Fully integrated Excalidraw-like sketch mode for wireframing
  - Automatic page screenshot capture when entering sketch mode
  - Background image with 40% overlay for drawing context
  - Wireframe elements: buttons, input fields, sticky notes, image placeholders
  - Shape tools: rectangle, ellipse, line, arrow, freehand drawing, text
  - JSON export/import for sketch persistence
  - Save & Send integration to send sketches to MCP for AI processing
  - Sketches include full page context so AI can understand component placement
- **New proxylog types documented**: interaction, mutation, panel_message, sketch
  - AI agents can now query `proxylog {types: ["sketch"]}` to retrieve wireframes

### Fixed
- **MCP client CWD resolution**: `detect` and `run` tools now resolve relative paths (like `.`) to absolute paths before sending to daemon, ensuring the daemon uses the MCP client's working directory instead of its own
- **Sketch overlay visibility**: Reduced background opacity and improved grid dot visibility

## [0.15.0] - 2026-08-05

## [0.9.0] - 2025-01-23

### Added
- **Enhanced diagnostics panel with tabbed interface**: Floating indicator now features a comprehensive 7-tab diagnostics dashboard
  - **Overview tab**: Health cards showing framework detection, error counts, failed API calls, DOM update rates, and React-specific metrics (rerender rate, input lag)
  - **Errors tab**: Deduplicated error tracking with console.error/console.warn interception and JS error aggregation
  - **Network tab**: API call history with status codes, timing, and URL sanitization for sensitive params
  - **Performance tab**: DOM mutation rate analysis across multiple time windows (1s, 5s, 30s)
  - **Quality tab**: Placeholder for upcoming quality audits
  - **Interactions tab**: User interaction history tracking
  - **Compose tab**: Original message composition interface
  - Active tab persistence via localStorage
  - Real-time badge updates showing error counts, failed calls, and performance status
  - Auto-refresh every second while panel is expanded
- **Framework detection module** (`framework-detector.js`): Automatic detection of frontend frameworks (React, Vue, Angular, Svelte, etc.) with version extraction
- **API call tracking module** (`api-tracker.js`): Intercepts fetch and XMLHttpRequest to track API calls with sanitization for sensitive parameters (tokens, API keys, passwords)
- **Error buffer API** (`window.__devtool_errors`): In-memory error tracking with deduplication, statistics, and examples
  - `getJSErrors()`, `getConsoleErrors()`, `getConsoleWarnings()`
  - `getDeduplicatedErrors()` returns grouped errors with counts, timestamps, and stack traces
  - `getStats()` returns total counts across all error types
  - `clear()` resets all error buffers
- **Console override**: Enhanced `console.error` and `console.warn` to capture console output for diagnostics

### Changed
- **Automation processor**: Removed deprecated `TimeoutSecs` parameter from claude-go API calls
- **Script module ordering**: Framework detector and API tracker now load before indicator module

### Fixed
- **go.mod formatting**: Added trailing newline for consistency

### Technical Details
- Error buffers: Circular buffer with max 100 entries per type (JS errors, console errors, console warnings)
- Deduplication key: First 100 characters of error message
- Tab content updates: Only active tab refreshes every 1 second to minimize performance impact
- React-specific metrics: Correlate input events with DOM mutations to detect rerender hotspots and input lag
- API sanitization: Automatically truncates sensitive query parameters (token, api_key, key, secret, password, auth)

## [0.8.0] - 2025-01-19

### Added
- **Session-scoped API**: Processes and proxies are now scoped to sessions, preventing interference between multiple AI coding sessions
  - `SESSION FIND`: Locate session by directory ancestry (walks up the directory tree)
  - `SESSION ATTACH`: Attach MCP client to an existing session for shared resource access
  - `DirectoryFilter` extended with `SessionCode` for session-based filtering
  - Auto-attach behavior: MCP clients automatically find and attach to sessions in parent directories
  - `--no-attach` CLI flag to disable auto-attach and operate globally
  - `proc list` and `proxy list` now filter by session code when attached
- **PID tracking for orphan cleanup**: Implemented persistent PID tracking to prevent orphaned processes after daemon crashes
  - Tracks process PIDs to `~/.local/state/devtool-mcp/pids.json` with daemon PID for crash detection
  - Automatic cleanup of orphaned processes on daemon startup
  - Changed Unix process group behavior: children now inherit daemon's PGID for automatic cleanup on daemon termination
  - Comprehensive test suite (7 tests) for PID tracking operations
  - Documentation: `docs/orphan-cleanup.md` with implementation details and scenarios
- **AI channel model configuration**: Claude Code CLI now defaults to `haiku` model for fast, cost-effective summaries
  - Model is configurable via `Config.Model` field
  - Added `--model` flag to Claude Code CLI invocations
- **AI channel error handling**: `SendAndParse` now returns `ErrAgentError` when Claude Code reports an error (`is_error: true`)
  - Errors are reported to users instead of being passed to downstream LLM calls
  - Error includes subtype context (e.g., "agent error (error): message")
- **JSON extraction improvements**: Enhanced response parsing with two distinct extraction strategies
  - `extractClaudeCodeJSON`: For Claude Code CLI wrapped responses (finds `type: "result"` objects)
  - `extractEmbeddedJSON`: For AI-embedded JSON in prose responses
  - Helper functions `BuildEmbeddedJSONPrompt` and `BuildEmbeddedJSONSystemPrompt` for structured data extraction
- **`--no-autostart` flag**: Skip auto-starting scripts and proxies from `.agnt.kdl` when running `agnt run claude`
- **Spinner animation**: Status summary now shows animated spinner while loading
- **Production release build**: New `make release` target with optimized flags (-s -w, -trimpath)
- **Setup project improvements**: Updated `/setup-project` command with better documentation about:
  - Status bar information and CTRL+Y overlay menu
  - OAuth redirect URL configuration for both dev and proxy ports
  - How to skip autostart and restart services

### Fixed
- **Process/proxy filtering after `agnt run` restart**: Fixed issue where processes and proxies started from `agnt run claude` would disappear from `proc list` and `proxy list` after restarting the CLI. Root cause was MCP server using its own working directory instead of the original project directory.
  - Added `AGNT_PROJECT_PATH` environment variable, injected by `agnt run` into child processes
  - MCP tools now use `AGNT_PROJECT_PATH` to filter by the correct project directory
  - Fixed both Unix (`run.go`) and Windows (`run_windows.go`) implementations
- **Windows path case sensitivity**: Fixed path comparison issues on Windows where `C:\Users` and `c:\users` were treated as different directories
  - Added case normalization (lowercase) for Windows paths in both daemon and MCP tools
  - UNC paths (`\\server\share`) handled correctly
- **Version parsing with daemon status**: Fixed `--version` output parsing in upgrade tests where multi-line output (including daemon status) caused test failures

### Added
- Tests for `getProjectPath()` function covering environment variable handling, path edge cases
- Tests for `normalizePath()` function covering Windows case-insensitivity, UNC paths, special characters
- **Session-scoped resource cleanup**: When a client that registered a session disconnects, only resources (processes, proxies) for that session's project path are cleaned up
  - Added `sessionCode` field to Connection to track which session each connection registered
  - Added `StopByProjectPath()` to ProxyManager (matching existing ProcessManager method)
  - Added `CleanupSessionResources()` to Daemon for session-targeted cleanup
  - Comprehensive test `TestSessionBasedCleanup` verifying isolation between sessions
  - Fixes issue where exiting one session would leave orphaned processes, causing port conflicts for new dev servers

### Changed
- **Hash-based default proxy port**: Proxy now auto-assigns a stable port based on FNV-1a hash of target URL (range 10000-60000)
  - Same target URL always gets the same port (consistent across restarts)
  - Different URLs get different ports (avoids conflicts)
  - Avoids well-known ports, registered ports, and ephemeral port ranges
  - Port parameter is now optional - only specify if you need a specific port
  - The `listen_addr` response field always shows the assigned port

### Fixed
- **Screenshot Firefox compatibility**: Switch from `html2canvas@1.4.1` to `html2canvas-pro@1.5.8` to support modern CSS color functions (`lab()`, `oklch()`, `oklab()`, `lch()`) that Firefox and modern browsers use in computed styles

### Added
- **Progressive disclosure for __devtool API documentation**:
  - `proxy {action: "exec", help: true}` - Full API overview with all 60+ functions grouped by category
  - `proxy {action: "exec", describe: "functionName"}` - Detailed documentation for individual functions
  - New `internal/tools/apidocs.go` with comprehensive API documentation
- **New proxy input parameters**: `help` and `describe` for accessing API documentation without executing code
- **Updated proxy tool description** with common __devtool examples for screenshot, logging, interactions, mutations, inspection, and accessibility auditing

## [0.3.0] - 2025-12-07

### Added

#### Daemon Architecture
- **Background daemon** for persistent state across MCP client disconnections
- **Session handoff**: Multiple MCP clients can interact with the same processes/proxies
- **Auto-start**: Daemon starts automatically on first tool call
- **Socket-based IPC**: Text protocol for client-daemon communication
- **New `daemon` MCP tool** with status, info, start, stop, restart actions

#### Publishing Infrastructure
- **npm package**: `@standardbeagle/devtool-mcp` with automatic binary download
- **PyPI package**: `devtool-mcp` for pip/uv installation
- **Bash installer**: One-liner installation via curl
- **GitHub Actions**: Automated release workflow for all platforms

#### Documentation
- Reorganized Frontend API docs into hierarchical categories
- Added daemon tool documentation
- Fixed MDX parsing issues in documentation

### Changed
- Version bumped to 0.3.0
- Makefile uses `install -m 755` instead of `cp` for proper permissions
- CLAUDE.md refocused on development guidance

### Installation Methods

**npm**:
```bash
npm install -g @standardbeagle/devtool-mcp
```

**pip/uv**:
```bash
pip install devtool-mcp
# or
uv pip install devtool-mcp
```

**Bash (one-liner)**:
```bash
curl -fsSL https://raw.githubusercontent.com/standardbeagle/devtool-mcp/main/install.sh | bash
```

**From source**:
```bash
git clone https://github.com/standardbeagle/devtool-mcp.git
cd devtool-mcp
make build
make install-local
```

---

## [0.15.0] - 2026-08-05 - 2025-12-05

### Added - Async JavaScript Execution & Response Logging

#### 1. Async JavaScript Execution with Result Waiting
- **Changed**: `proxy exec` tool now waits for JavaScript execution results instead of fire-and-forget
- **Added**: Result channels for pending executions (`sync.Map` in ProxyServer)
- **Added**: 30-second timeout for execution responses
- **Result**: Users now receive immediate feedback with execution results:
  ```
  JavaScript executed successfully.
  Result: "My Page Title"
  Duration: 2.5ms
  ```

#### 2. Response Logging System
- **Added**: New log type `LogTypeResponse` for tracking MCP client responses
- **Added**: `ExecutionResponse` struct with execution metadata
- **Added**: `LogResponse()` method in TrafficLogger
- **Updated**: `proxylog` tool now supports `types: ["response"]` filter
- **Result**: Full audit trail of JavaScript executions and their responses
- **Query**: `proxylog {proxy_id: "dev", types: ["response"]}`

#### 3. Enhanced Screenshot Capabilities

**Full Page Screenshots**:
- `window.__devtool.screenshot()` - Auto-generated name
- `window.__devtool.screenshot('homepage')` - Custom name

**Element Screenshots**:
- `window.__devtool.screenshot('#selector')` - Capture specific element
- `window.__devtool.screenshot('button', '.my-button')` - Element with custom name
- **Smart parameter detection**: Automatically detects CSS selectors (starting with `.`, `#`, `[`)
- **Error handling**: Returns clear errors for invalid selectors or missing elements
- **Scroll compensation**: Properly handles scroll offsets for accurate captures

**Screenshot Metadata**:
- Added `Selector` field to Screenshot struct
- Logs now include which element was captured (`body` for full page, or CSS selector)
- Query: `proxylog {proxy_id: "dev", types: ["screenshot"]}`

### Technical Details

**Architecture Changes**:
1. `ProxyServer.pendingExecs` - Lock-free `sync.Map` for execution tracking
2. `ExecuteJavaScript()` signature change: Returns `(string, <-chan *ExecutionResult, error)`
3. WebSocket handler notifies waiting channels when results arrive
4. Tool handler blocks until result received or timeout

**JavaScript Enhancements**:
- html2canvas configured for full-page and element capture
- Automatic scroll offset compensation
- Comprehensive error handling for selectors
- Flexible parameter combinations for screenshot API

**Logging Improvements**:
- All MCP responses now logged for audit trail
- Timeout responses logged as failed executions
- Screenshot logs include selector information
- Response logs separate from execution logs for clarity

### Usage Examples

**Execute JavaScript and Get Result**:
```javascript
proxy {action: "exec", id: "dev", code: "document.title"}
// Returns: "JavaScript executed successfully.\nResult: \"My Page\"\nDuration: 1.2ms"
```

**Capture Full Page**:
```javascript
proxy {action: "exec", id: "dev", code: "window.__devtool.screenshot('homepage')"}
```

**Capture Specific Element**:
```javascript
proxy {action: "exec", id: "dev", code: "window.__devtool.screenshot('#header')"}
```

**Query All Responses**:
```javascript
proxylog {proxy_id: "dev", types: ["response"], limit: 50}
```

### Breaking Changes
- None - All changes are backward compatible
- Old logs and execution patterns continue to work
- New features are opt-in through new log types

### Performance Impact
- Minimal: Execution tracking uses lock-free `sync.Map`
- Timeout default: 30 seconds (configurable)
- Channel cleanup automatic on result or timeout
- Screenshot performance depends on html2canvas (typically <1s)

---

## [0.15.0] - 2026-08-05 - 2025-12-05

### Added - Comprehensive Diagnostic Primitives (~50 Functions)

#### Overview
Implemented ~50 primitive, composable JavaScript functions in `window.__devtool` that enable LLMs to perform comprehensive DOM inspection, layout analysis, visual debugging, and interactive diagnostics. All primitives are designed to be small, focused, and composable.

#### Architecture Principles
1. **Primitives over monoliths**: Small, focused functions (~20-30 lines each)
2. **Composability**: Functions return rich data structures that other functions consume
3. **Synchronous by default**: Async only when necessary (screenshots, user interaction)
4. **Error resilient**: Return partial results with error fields, don't throw
5. **Selector flexibility**: Accept CSS selectors, elements, or arrays

#### Core Infrastructure (Phase 1)
- `resolveElement(selector)` - Convert selector/element to element
- `generateSelector(element)` - Create unique CSS selector for element
- `safeGetComputed(element, properties)` - Safe getComputedStyle wrapper
- Overlay management system with SVG-based rendering

#### Element Inspection Primitives (Phase 2) - 9 Functions
- `getElementInfo(selector)` → `{ element, selector, tag, id, classes, attributes }`
- `getPosition(selector)` → `{ rect, viewport, document, scroll }`
- `getComputed(selector, properties)` → `{ property: computedValue }`
- `getBox(selector)` → `{ margin, border, padding, content }`
- `getLayout(selector)` → `{ display, position, flexbox, grid, float }`
- `getContainer(selector)` → `{ type, size, name }` (CSS containment)
- `getStacking(selector)` → `{ context, zIndex, order, parent }`
- `getTransform(selector)` → `{ matrix, translate, rotate, scale }`
- `getOverflow(selector)` → `{ x, y, scrollWidth, scrollHeight }`

#### Tree Walking Primitives (Phase 3) - 3 Functions
- `walkChildren(selector, depth, filter)` → `{ elements, count }`
- `walkParents(selector)` → `{ parents, count }`
- `findAncestor(selector, condition)` → `{ element, selector }`

#### Visual State Primitives (Phase 4) - 3 Functions
- `isVisible(selector)` → `{ visible, reason, area }`
- `isInViewport(selector)` → `{ intersecting, ratio, rect }`
- `checkOverlap(selector1, selector2)` → `{ overlaps, area, percentage }`

#### Layout Diagnostic Primitives (Phase 5) - 3 Functions
- `findOverflows()` → `{ overflows, count }`
- `findStackingContexts()` → `{ contexts, count }`
- `findOffscreen()` → `{ offscreen, count }`

#### Visual Overlay System (Phase 6) - 3 Functions
- `highlight(selector, config)` → `highlightId`
  - `config`: `{ color, borderColor, duration, pulse, label }`
  - Renders visual overlay showing element boundaries
- `removeHighlight(highlightId)` → `void`
- `clearAllOverlays()` → `void`

#### Interactive Primitives (Phase 7) - 4 Functions
- `selectElement()` → `Promise<{ element, selector }>`
  - Full interactive element picker with hover preview
  - Click to select, Escape to cancel
- `measureBetween(sel1, sel2)` → `{ distance: { x, y, diagonal }, direction }`
- `waitForElement(selector, timeout)` → `Promise<element>`
  - Uses MutationObserver to wait for dynamic elements
- `ask(question, options)` → `Promise<answer>`
  - Shows modal dialog for user interaction
  - Returns selected option or cancelled

#### State Capture Primitives (Phase 8) - 4 Functions
- `captureDOM()` → `{ snapshot: HTML, hash, timestamp, url, size }`
- `captureStyles(selector)` → `{ computed, inline, timestamp }`
- `captureState(keys)` → `{ localStorage, sessionStorage, cookies }`
- `captureNetwork()` → `{ resources, count, timestamp }`

#### Accessibility Primitives (Phase 9) - 5 Functions
- `getA11yInfo(selector)` → `{ role, aria, tabindex, focusable, label }`
- `getContrast(selector)` → `{ fg, bg, ratio, passes: { AA, AAA } }`
  - Implements WCAG 2.0 contrast ratio calculation
- `getTabOrder(container)` → `{ elements, count }`
- `getScreenReaderText(selector)` → `string`
- `auditAccessibility()` → `{ errors, warnings, score }`
  - Scans for missing alt text, unlabeled buttons, missing labels
  - Returns score 0-100 based on issues found

#### Composite Convenience Functions (Phase 10) - 3 Functions
Built from primitives - high-value for LLMs:

- `inspect(selector)` - Comprehensive element inspection
  ```javascript
  {
    info: getElementInfo(),
    position: getPosition(),
    box: getBox(),
    layout: getLayout(),
    stacking: getStacking(),
    container: getContainer(),
    visibility: isVisible(),
    viewport: isInViewport()
  }
  ```

- `diagnoseLayout(selector)` - Find layout issues
  ```javascript
  {
    overflows: findOverflows(),
    stackingContexts: findStackingContexts(),
    offscreen: findOffscreen()
  }
  ```

- `showLayout(config)` - Visual debugging overlay
  ```javascript
  // Combines highlight() with smart defaults
  { overlayId, active: { borders, boxes } }
  ```

### Testing Infrastructure
- Created `test-diagnostics.html` comprehensive test page
- Includes test buttons for all primitive categories
- Examples of Flex, Grid, Stacking, Overflow, Transform layouts
- Hidden elements for visibility testing
- Console usage examples

### Technical Details

**Browser API Usage**:
- `getBoundingClientRect()` - Element positioning
- `getComputedStyle()` - CSS property values
- `IntersectionObserver` - Viewport visibility (future)
- `MutationObserver` - Dynamic element detection
- Container Query APIs - CSS containment detection
- WCAG 2.0 formulas - Accessibility contrast ratios

**Error Handling Pattern**:
All primitives follow consistent error handling:
```javascript
function primitive(selector) {
  try {
    var el = resolveElement(selector);
    if (!el) return { error: 'Element not found' };
    // Do work
    return { /* data */ };
  } catch (e) {
    return { error: e.message };
  }
}
```

**ES5 Compatibility**:
- All code uses ES5 syntax for broad browser support
- No arrow functions, template literals, or modern features
- Tested in modern browsers (Chrome, Firefox, Safari)

### Usage Examples

**Comprehensive Element Inspection**:
```javascript
proxy {action: "exec", id: "dev", code: "window.__devtool.inspect('#my-element')"}
// Returns 8+ data structures with complete element analysis
```

**Interactive Element Selection**:
```javascript
proxy {action: "exec", id: "dev", code: "window.__devtool.selectElement()"}
// User clicks element, returns selector and element reference
```

**Accessibility Audit**:
```javascript
proxy {action: "exec", id: "dev", code: "window.__devtool.auditAccessibility()"}
// Returns: { errors: [...], warnings: [...], score: 85 }
```

**Layout Diagnostics**:
```javascript
proxy {action: "exec", id: "dev", code: "window.__devtool.diagnoseLayout()"}
// Finds all overflows, stacking contexts, offscreen elements
```

**Contrast Checking**:
```javascript
proxy {action: "exec", id: "dev", code: "window.__devtool.getContrast('.my-button')"}
// Returns: { ratio: 4.52, passes: { AA: true, AAA: false } }
```

### Benefits

1. **LLM Composability**: LLMs can create unlimited combinations from primitives
2. **Debuggability**: Rich data structures for analysis instead of strings
3. **Interactivity**: Ask questions, select elements, measure distances
4. **Visual Feedback**: Overlays show layout structure before screenshots
5. **Performance**: All primitives O(1) or O(n) where n is small
6. **Maintainability**: Small functions with clear responsibilities
7. **Accessibility**: Built-in WCAG compliance checking

### Breaking Changes
- None - All changes are backward compatible
- Existing screenshot and logging functionality unchanged
- New primitives are purely additive

### Performance Impact
- Code size: +~3500 lines JavaScript (~100KB uncompressed, ~30KB gzipped)
- Runtime: All primitives complete in <10ms on typical pages
- Memory: Minimal - most functions are stateless
- Interactive functions (selectElement, ask) wait for user input
