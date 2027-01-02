# Glossary

One word for each thing agnt's users and developers talk about. Use these words in screens, tool texts,
docs, commit messages and new names in the code. Where people say several words for one thing, the word
here is the one users see. Rules and behaviour stay in the documents each entry names.

An entry says what the thing is. **Avoid** lists the words not to use for it. Code that still has
another name keeps it until it is renamed as its own change; *In the code* gives that name.

## The session and what runs in it

**AI coding tool**
The program that writes the code and that agnt helps: Claude Code, Codex, opencode, Cursor or any other
MCP client. "Your AI" is the short form in texts for users.
- In the code: `agent` (`internal/agentadapter`, `internal/agentmsg`), also in protocol names such as ACP.
- Avoid: AI agent, coding agent, AI assistant, AI tool

**Daemon**
agnt's background program, one per user. It starts and watches the **processes**, **proxies** and
**tunnels** of every project, and outlives the **sessions** that use it.
- Avoid: hub, server, service

**Session**
One run of an **AI coding tool** that is connected to the **daemon**, in one project. **Incidents**
are delivered per session, and what the session started is cleaned up when the project's last one ends.
- See: `.claude/rules/daemon-architecture.md`
- Avoid: agent session, client, connection

**Detachable session**
A terminal session the **daemon** owns, which goes on when nobody is attached to it. It ends when it
is killed, when its program exits or when the daemon restarts. `agnt ssh` opens one on another machine.
- In the code: `session-host`.
- Avoid: session host, remote session

**Script**
A named command of the project, from `.agnt.kdl` or found by project detection, such as `dev`.
- Avoid: task, job

**Process**
A running **script** or command that agnt started and watches.
- Avoid: managed process, job, child

**Autostart**
The start of the scripts and proxies marked for it in `.agnt.kdl` when a **session** opens.
- Avoid: auto-launch, boot

**Reconcile**
Bringing a running project in line with its changed `.agnt.kdl`, by applying a change live or
restarting the **process** or **proxy** it concerns.
- See: `docs/configuration.md`, "Live reconcile vs. restart required"
- Avoid: hot reload, sync

**Approval**
The user's consent to what one exact version of `.agnt.kdl` runs, given with `agnt allow`. A changed
file needs a new one.
- See: `docs/configuration.md`, "Approving a project"
- Avoid: trust, permission, allowance

**Shim**
A small wrapper in `.agnt/bin` that stands before a command such as `npm` in the shells agnt manages,
and routes it through the **daemon**.
- Avoid: shell wrapper, interceptor

**Orphan**
A process left running after the **session** that started it is gone.
- Avoid: zombie, leftover

**Terminal overlay**
What `agnt run` draws around the **AI coding tool** in the terminal: the status line and the panel view.
- In the code: `internal/overlay`.
- Avoid: PTY overlay, overlay

## The page and who may reach it

**Proxy**
agnt's reverse proxy between the browser and the project's dev server. Opening the app through it is
what lets agnt see the page and add its tools.
- Avoid: dev proxy, reverse proxy, gateway

**Content frame**
The frame in which the **proxy** shows the user's page. agnt's own controls live in the page around
it, the **chrome shell**.
- See: `docs/responsive-canonical-target.md`
- Avoid: inner page, iframe

**Chrome shell**
The outer page the **proxy** serves, which holds agnt's controls and the **content frame**. It has
nothing to do with the browser of that name.
- Avoid: wrapper, outer page

**Page session**
One browser tab as the **proxy** recorded it, with every page visited in it.
- Avoid: browser session, tab session

**Indicator**
agnt's round button on the page. It shows the state of the connection and opens the **panel**.
- Avoid: floating bug, bug icon, widget

**Panel**
agnt's window on the page: messages to the **AI coding tool**, **incidents** and the tools. In texts
for users, "agnt's panel".
- Avoid: browser overlay, indicator panel, devtool panel

**Tunnel**
A connection from another machine to a **proxy**: public (Cloudflare quick tunnel, ngrok), behind
Cloudflare Access (a named tunnel) or within the user's tailnet.
- Avoid: port forward

**Trusted caller**
Someone whose browser may send input to the **AI coding tool** through the **proxy**: the local
browser, an identified tailnet peer or a visitor Cloudflare Access let in. All others are untrusted.
- See: `AGENTS.md`, "Exposure posture"
- Avoid: approved, authenticated user

## What agnt finds

**Incident**
Something that went wrong while the app ran: a script error on the page, a failed request, a crash, a
failed build. Repeats of one fault are one incident with a count.
- See: `docs/mcp-tools.md`, "get_incidents Tool"
- Avoid: alert, error event, notification

**Incident inbox**
The incidents of one **session**, in order of severity, until they are read or cleared.
- Avoid: error queue, alert queue

**Render storm**
A React component that re-renders without end, or far more often than the screen draws, while nobody
touches the page. It is an **incident** of severity warning.
- See: `docs/mcp-tools.md`, "React render tracker"
- Avoid: render loop, re-render loop

**Audit**
A check of a page or an app that agnt runs when asked, for one quality: accessibility, layout,
loading, security. It returns **findings**.
- Avoid: scan, analysis

**Finding**
One defect an **audit** reports, with its element or place, the evidence and the next step. An
incident happens; a finding is looked for.
- Avoid: issue, problem, violation

**Investigation**
What one **session** has found so far and not yet resolved. `verify_change` rechecks only that.
- Avoid: case, history

**Snapshot**
Screenshots of chosen pages, kept to compare a later version with.
- See: `docs/visual-regression-usage.md`
- Avoid: visual test, capture

## Designing on the page

**Inspect**
The tool that picks elements on the live page and changes their styles there.
- In the code: `style-editor`.
- Avoid: style editor, inspector

**Sketch**
A drawing over the live page that tells the **AI coding tool** what to build. Sketch mode is the tool.
- Avoid: annotation, drawing

**Design mode**
The tool in which the **AI coding tool** offers alternatives for one element and the user picks.
- Avoid: variant mode, design iteration

**Board**
A design made of real page elements and saved in `.agnt/designs`, either a wireframe or hi-fi.
- See: `site/docs/api/frontend/boards.md`
- Avoid: canvas, mockup

**Redesign**
A **board** that starts from a static copy of an element of the live page.
- Avoid: clone, component snapshot

**Design library**
The fonts, colors, text styles, spacing and components agnt read from the running app, with their states. It is read by a **crawl**, or from the pages a person walks (a "recording"). The one a crawl keeps is the current library; a "saved library" has a name and never changes, so two can be compared.
- See: `docs/mcp-tools.md`, "design_library Tool"
- Avoid: component library, design system, UI inventory, style audit

**Responsive mode**
The tool that shows the page at a chosen width and names what breaks there.
- Avoid: device mode, mobile preview

## Testing the hard cases

**Chaos rule**
A failure or delay the **proxy** puts into the app's own requests.
- Avoid: network fault, failure injection

**Mock**
agnt's stand-in for a service the app calls, such as Stripe or an email provider, on the user's machine,
or for an **injected service** inside the app.
- See: `site/docs/features/mocks.md`
- Avoid: fake, stub, simulator

**Injected service**
A service a .NET app gets from its own service container, such as its `IOrderService`. agnt can put a
**mock** in its place while the app runs.
- See: `docs/design/2026-12-29-dotnet-service-mocks.md`
- Avoid: dependency, component

**Fault**
A failure put into one **mock**, on until it is cleared or has acted as often as asked.
- Avoid: chaos, error mode

**Playbook**
One failure story played through the running app and its **mocks** from start to end, with checks of
what the app did.
- Avoid: failure scenario, test script

**Outbox**
The email and other messages the app sent while developing, caught by agnt so that nobody receives them.
- Avoid: mail catcher, inbox

**Replay test**
A recorded run through the app that agnt plays again in a browser, with the recorded answers instead
of the backend. Its file is a **scenario**.
- See: `docs/replaytest.md`
- Avoid: mock test, session replay

**Scenario**
The saved file of one **replay test**: pages, answers and steps.
- Avoid: recording file, cassette

**CI run**
The **playbooks** and **replay tests** the project names for its build, played by `agnt ci run`.
- See: `docs/ci.md`
- Avoid: suite, pipeline

**Flow recording**
The requests of several pages, recorded by the **proxy** to find wasted calls.
- See: `docs/mcp-tools.md`, "flow Tool"
- Avoid: trace, user journey

**Persona**
A test user the project declares, whom agnt's own sign-in service can sign in.
- See: `docs/configuration.md`, "Dev OIDC"
- Avoid: test account, role

**Handoff**
Another **persona**'s step in a flow, done for the developer without signing out.
- Avoid: delegation, impersonation

**Crawl**
A walk agnt makes through an app by itself. A link walk follows links to read pages; a model run
follows a statewalk model and uses the app.
- See: `docs/crawl.md`
- Avoid: spider, scan

## Showing and selling it

**Walkthrough**
A guided tour over the running app, step by step.
- Avoid: guided demo, tour

**Share**
A **walkthrough** or **board** published at a secret address, for people without agnt.
- See: `docs/public-walkthroughs.md`
- Avoid: published walkthrough, public link

**Demo**
A narrated film of agnt, made in this repository.
- Avoid: walkthrough video, screencast

**Pro**
The paid part of agnt. A **license** turns it on, one **capability** at a time.
- See: `docs/licensing.md`
- Avoid: premium, paid tier

**License**
The signed key that turns on **Pro**. It is checked without a network.
- Avoid: licence, subscription, entitlement

**Team CI key**
A **license** without a seat that lets a build job start a **CI run**, and does nothing else.
- See: `docs/licensing.md`
- Avoid: CI licence, CI token

**Capability**
One named part of **Pro** that a **license** grants, such as `whole_site`.
- Avoid: feature flag, permission

## Words with two meanings

- "Alert" is not an incident. The `alerts` block of `.agnt.kdl` sets which lines of a process's output
  count and how **incidents** are pushed; what reaches the AI coding tool is an incident.
- "Baseline" is the older **snapshot** in a comparison. In the design library it is the look a
  component has in its normal state. Say which.
- "Coverage" is what a **mock** answers of its provider's API. The coverage of an app by a crawl is
  the "app coverage map".
- "Overlay" alone can be the **terminal overlay**, something agnt draws on the page, or an element of
  the user's own app that lies over others. Never use it alone.
- "Scenario" also names the steps of a stateful route in a project's own **mock**, as WireMock does.
  There, say "route scenario".
- "Session" alone is always the **session** above. A browser agnt drives is an "automation session".
