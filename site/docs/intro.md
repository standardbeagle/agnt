---
sidebar_position: 1
slug: /
title: Your AI sees the live browser
sidebar_label: Introduction
description: agnt wraps your AI coding tools, and gives them an augmented view of the browser and your build output. It finds the defects that only show up in a real browser, and verifies the fix on the real page.
---

import HomeVideo from '@site/src/components/HomeVideo';
import Link from '@docusaurus/Link';
import {PastePrompt, InstallPrompt, RunPrompt} from '@site/src/components/AskYourAI';

# agnt

**agnt wraps your AI coding tools, and gives them an augmented view of the browser and your build output.**

Your AI coding assistant writes code it cannot see run. It says "Fixed" when
the button still ignores clicks. It ships a dashboard that spills sideways on a
phone, a form that answers a blank optional field with "Something went wrong",
a status badge that says LIVE while every request fails. None of that shows up
in a diff or a passing unit test. It shows up in the browser, usually yours,
after you have already moved on.

agnt sits between your dev server and your browser, and between your terminal
and your AI. It watches the live page and the build output, finds those
defects with named checks, hands your AI the evidence, and checks the fix on
the real page.

<HomeVideo
  loop="/video/hero-pulse-ops-loop.webm"
  loopPoster="/img/hero-pulse-ops-loop-poster.webp"
  src="/video/hero-pulse-ops.webm"
  length="2:53"
  label="Demo: an ops console looks finished; agnt's layout diagnostics find a trapped drawer, an overlay that eats clicks and tiles that spill under the event feed; chaos simulates an overloaded network and agnt catches the page hiding the failure; responsive mode finds a sideways spill at 390px; the design audit grades the look a C and, after the restyle, an A. Every fix is verified on the live page." />

*[From admin template to command centre](/demos/hero-pulse-ops): one take, four
defects, every fix verified live. 2:53, narrated.*

<div style={{display: 'flex', gap: '0.75rem', flexWrap: 'wrap', margin: '1.5rem 0'}}>
  <Link className="button button--primary button--lg" to="/getting-started">Get started</Link>
  <Link className="button button--secondary button--lg" to="/scenarios">What agnt catches</Link>
</div>

## Ask your AI if agnt would help

Find out before you install anything. Paste this into the AI coding tool you
already have open:

<PastePrompt />

Or ask from a terminal, in your project directory:

<RunPrompt />

Both follow [review.md](https://github.com/standardbeagle/agnt/blob/main/review.md),
which tells your AI to read your code and change nothing. If you like the
answer, have it set agnt up from
[install.md](https://github.com/standardbeagle/agnt/blob/main/install.md):

<InstallPrompt />

## Start it yourself

In your project directory:

```bash
npx @standardbeagle/agnt
```

agnt finds the AI coding tools on your PATH (Claude Code, Codex,
opencode, Cursor Agent, Aider and others), asks which one to use if there are several,
and starts it inside agnt's wrapper. When it recognises your project it writes
a starter `.agnt.kdl` and starts your dev server and the proxy; otherwise it
walks you through setup. Open your app through the proxy, and your AI sees
what you see. [Getting started](/getting-started) covers installing
it permanently and registering the MCP server by hand.

## The loop

Every agnt session, and every [demo](/demos), runs the same five steps:

1. **It looks done.** Your AI coding assistant builds a page or a feature.
2. **The defect hides.** It shows only in a live browser, or only under a hard
   edge case: an overloaded or flaky network in the middle of an emergency, a
   phone width, a swallowed error, an invisible overlay, a layout shift too
   quick to see, an off-palette redesign.
3. **agnt finds it.** Through its proxy, agnt observes the live page and the
   build output, and a named check finds the defect:
   [layout diagnostics](/api/frontend/layout-diagnostics),
   the [design audit](/api/frontend/quality-auditing#auditdesign),
   [chaos](/features/chaos-engineering), the
   [incident inbox](/api/get_incidents),
   [responsive mode](/api/frontend/responsive-mode),
   [sketch mode](/api/frontend/sketch-mode),
   [design mode](/api/frontend/design-mode), the
   [performance audit](/api/frontend/quality-auditing#auditperformance).
4. **Your AI fixes it from evidence.** It gets the selector or the file and
   line, the cause and a suggested fix. Nobody pastes a log or describes a
   screenshot.
5. **agnt verifies the fix.** The same check runs again on the real page: zero
   findings, 201 instead of 500, a design grade from C to A.

The demos are real recordings through the real agnt daemon and proxy. The
numbers on screen are live measurements, and a take fails if a claimed proof
does not hold. [What agnt catches](/scenarios) lists every scenario, the check
that finds it and how the fix is verified.

## Everything agnt Does

One MCP server, one reverse proxy, one daemon. Behind them sits a full development toolkit:

### See

- **[Browser debugging](/features/frontend-diagnostics)** - screenshots, JavaScript errors with stack traces, DOM inspection, network traffic, and console output, all queryable by your AI.
- **[Interaction & mutation tracking](/api/proxylog)** - every click, input, and DOM change is logged so the AI knows what you did and what the page did in response.
- **[Incident inbox](/api/get_incidents)** - errors from every source (browser, HTTP, processes, errors a page swallows under chaos) deduplicated into one priority-ordered queue with remediation hints. New incidents are pushed to your AI, and the in-page card follows the fix from *Sent* to *Verified fixed*. [Demo](/demos/incident-inbox).
- **[Floating indicator messaging](/api/frontend/indicator)** - click the in-page indicator to send messages, select elements, and capture context straight to your AI.
- **Voice input** - speak annotations and commands instead of typing them; transcription streams through the proxy (Deepgram) with a Web Speech API fallback.

### Diagnose

- **[Layout diagnostics](/api/frontend/layout-diagnostics)** - `diagnoseLayoutIssues()` maps cause to symptom with five checks: containing-block traps, ineffective z-index, click interception, clipped descendants and content spill. Each finding names the offending element and the fix. [Demo](/demos/vhs-spiral).
- **[Responsive audit](/api/responsive_audit)** + **[responsive mode](/api/frontend/responsive-mode)** - automated layout/overflow/a11y checks across viewport sizes, plus a live resizable preview that names each root cause of sideways scroll. [Demo](/demos/drag-resize).
- **[Accessibility audit](/api/frontend/accessibility)** - full axe-core audits plus contrast, tab order, and screen-reader-text primitives.
- **[API efficiency audit](/api/api_audit)** - detects N+1 patterns, request waterfalls, duplicate calls, and chatty page loads from the fetch/XHR buffer.
- **[Loading UX audit](/api/loading_audit)** - spinner cascades and fragmented concurrent loading, scored from the actual spinner timeline.
- **[Design audit](/api/frontend/quality-auditing#auditdesign)** - `auditDesign()` grades the rendered page A–F for the design tells AI-generated frontends share (gradient text, purple gradients, low contrast, grey on colour), each finding pinned to its element. [Demo: F → A](/demos/design-audit).
- **[Quality audit suite](/api/frontend/quality-auditing)** - `auditAll()` aggregates 8 scored audits: DOM, CSS, performance (Core Web Vitals: LCP/CLS/INP), security, SEO, accessibility, API efficiency, and loading UX.

### Test

- **[Visual regression](/api/snapshot)** - baseline and compare screenshots with the `snapshot` tool.
- **[Replay testing](/features/replay-testing)** - record live API traffic, then replay it against worker-served mocks, with fuzz presets to probe error handling (Pro; recording is alpha).
- **[Chaos engineering](/features/chaos-engineering)** - simulate an overloaded or flaky network, slow connections, 500s, timeouts, rate limits and out-of-order responses at the proxy, with no code changes. agnt flags a page that swallows the failure. [Demo](/demos/chaos-testing).

### Show

- **[Sketch mode](/api/frontend/sketch-mode)** - draw wireframes and annotations directly on your live UI; the AI receives the drawing with element context, and agnt measures the build against your sketch. [Demo](/demos/sketch-build).
- **[Design mode](/api/frontend/design-mode)** - the AI proposes design alternatives you preview live in the real slot. agnt refuses options that leave the page's palette and flags ones that do not fit. [Demo](/demos/design-defaults).
- **[Walkthrough mode](/features/walkthroughs)** - the AI runs a live guided demo of what it just built: step cards, element highlighting, gesture affordances, auto or click-to-advance.
- **[Public walkthrough sharing](/features/walkthroughs#publishing-a-walkthrough)** - publish that demo behind a one-time share token as a self-contained public page, with anonymous feedback, instant revoke, and no public port bound unless you opt in.

### Run

- **[Process management](/features/process-management)** - start, monitor, and stop dev servers with bounded output capture and graceful shutdown; state survives client disconnects.
- **[Reverse proxy](/features/reverse-proxy)** - transparent HTTP interception, traffic logging, and JS instrumentation in front of any dev server.
- **[Tunnels](/api/tunnel)** - expose your dev server to real phones via Cloudflare, ngrok, or Tailscale, with full instrumentation intact.
- **[Project detection](/features/project-detection)** - Go/Node/Python projects and their scripts detected with zero configuration.
- **[Detachable & remote sessions](/features/remote-sessions)** - the daemon owns the PTY, so your AI session survives a dropped terminal; `agnt ssh` drives a remote host's agnt with forwarded proxy ports, automatic reconnect, and `agnt push` for file delivery.

## Replaces 12+ Tools in Your Dev Loop

agnt doesn't replace your production monitoring stack. It replaces the pile of separate tools you juggle *while developing* - and makes each one queryable by your AI instead of only by your eyeballs.

| You're using | agnt equivalent | Docs |
|--------------|-----------------|------|
| Chrome DevTools (manual inspection) | DOM/layout/console inspection via MCP - the AI inspects instead of you | [Frontend Diagnostics](/features/frontend-diagnostics) |
| Lighthouse | Scored quality audits with Core Web Vitals (LCP/CLS/INP) | [Quality Auditing](/api/frontend/quality-auditing) |
| axe DevTools | Full axe-core accessibility audits, on demand | [Accessibility](/api/frontend/accessibility) |
| Percy / Chromatic (local runs) | Baseline/compare screenshot regression | [snapshot](/api/snapshot) |
| Responsively App | Live responsive preview + automated viewport audits | [Responsive Mode](/api/frontend/responsive-mode) |
| Toxiproxy / DevTools throttling | Chaos presets: latency, errors, timeouts, reordering | [Chaos Engineering](/features/chaos-engineering) |
| Manual tunnel setup | Managed Cloudflare/ngrok/Tailscale tunnels for device testing | [tunnel](/api/tunnel) |
| LogRocket-style session replay (dev-time) | Interaction + mutation tracking per page session | [proxylog](/api/proxylog) / [currentpage](/api/currentpage) |
| Sentry (dev-time error tracking) | Automatic error capture + deduplicated incident inbox | [get_incidents](/api/get_incidents) |
| Excalidraw + screenshot annotation | Sketch mode - draw on the live UI itself | [Sketch Mode](/api/frontend/sketch-mode) |
| PM2 / nodemon / foreman (dev servers) | Daemon-backed process management with output capture | [Process Management](/features/process-management) |
| Postman (inspecting your own app's API) | Traffic log queries + API efficiency audits | [proxylog](/api/proxylog) / [api_audit](/api/api_audit) |
| MSW / hand-written API mocks | Record real traffic, replay it against a worker mock (Pro; recording is alpha) | [Replay Testing](/features/replay-testing) |
| Loom / screen-recorded demos | Live guided walkthrough on the real app, publishable as a token-gated page | [Walkthroughs](/features/walkthroughs) |
| tmux / screen for long AI sessions | Daemon-owned sessions that survive disconnects, locally or over SSH | [Remote Sessions](/features/remote-sessions) |

Each row is scoped to the development workflow: agnt won't monitor production for you, but during a coding session, your AI can do everything above without you switching apps.

## agnt vs Browser Automation Tools

agnt is not a test-automation framework. It instruments the browser session you are already using, so your AI sees the same page you do, and you can point at things, sketch on them or send a message from the page. Your AI can still drive that page through the proxy: navigate with `proxy {action: "navigate"}` and run page JavaScript with `proxy exec`, as in [The defect is two pages in](/demos/navigate-defect).

| | agnt | Playwright/Puppeteer MCP |
|---|------|--------------------------|
| **Who controls the browser?** | You, with your AI driving it through the proxy when needed | The AI |
| **Purpose** | Finding and verifying defects while you build | E2E testing, automation |
| **Error capture** | Automatic | Manual |
| **Two-way communication** | Yes (floating indicator) | No |
| **Sketch/wireframe** | Yes | No |
| **Scripted click/type flows** | No (navigate and `proxy exec` only) | Yes |

**Use both together**: agnt while you build, Playwright for the regression tests. In [From bug report to e2e coverage](/demos/debug-to-e2e), the fix agnt verified becomes two plain Playwright tests.

```json
{
  "mcpServers": {
    "agnt": { "command": "agnt", "args": ["mcp"] },
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] }
  }
}
```

---

## Use Cases

### Hard-to-Debug Issues

- **Layout bugs** - "It looks weird" → AI inspects stacking contexts, overflows, computed styles
- **Race conditions** - Chaos testing exposes timing bugs
- **Mobile issues** - Tunnel to real devices with full instrumentation

### Development Workflow

- **Error tracking** - Errors captured before you notice them
- **Performance** - Load times, CLS, resource timing
- **Accessibility** - Built-in a11y audits

### Communication

- **Sketch ideas** - Draw on your UI to show what you want
- **Design iteration** - AI generates alternatives, you preview live
- **Documentation** - Annotated screenshots for PRs and docs

See the [Use Cases Overview](/use-cases) for detailed workflows.

---

## Architecture

agnt runs as a daemon with persistent state:

- Processes and proxies survive client disconnections
- Lock-free design for maximum concurrency
- Bounded memory with ring buffers
- Zero-dependency frontend JavaScript

The proxy injects 50+ diagnostic functions into every page, accessible via `window.__devtool`.

---

## MCP Tools

| Tool | Purpose |
|------|---------|
| `detect` | Auto-detect project type and scripts |
| `run` | Execute scripts and commands |
| `proc` | Process management and output |
| `proxy` | Reverse proxy with instrumentation |
| `proxylog` | Query traffic, errors, screenshots |
| `currentpage` | View active page sessions |
| `get_incidents` | Authoritative pull from the always-active incident inbox |
| `responsive_audit` | Responsive audit across viewport sizes |
| `api_audit` | API-efficiency audit (waterfall, N+1, duplicate, chatty-load) |
| `loading_audit` | Loading-UX audit (spinner cascade + fragmentation) |
| `snapshot` | Visual regression: baseline/compare screenshots |
| `replaytest` | Record → worker-mock → replay frontend testing (Pro; recording is alpha) |
| `walkthrough` | Live guided demo in the browser overlay: step list, highlights, gestures |
| `publish` | Public walkthrough shares: create/status/list/rotate/revoke + feedback read |
| `session` | `agnt run` session management and scheduled messages to your AI |
| `store` | Persistent key-value storage with scoped namespaces |
| `tunnel` | Mobile testing via Cloudflare/ngrok/Tailscale |
| `daemon` | Daemon management |
| `watch` | Stream daemon events via `agnt monitor` |
| `channel_reply` | Reply to the browser overlay (channel mode) |

---

## Next Steps

- [Getting Started](/getting-started) - Installation and setup
- [What agnt catches](/scenarios) - Every scenario the demos prove
- [Demos](/demos) - Narrated recordings of the loop
- [Use Cases](/use-cases) - Detailed workflows
- [Chaos Engineering](/features/chaos-engineering) - Test the unhappy paths
- [Walkthroughs & Public Sharing](/features/walkthroughs) - Demo what the AI built, then share it
- [API Reference](/api/proxy) - Full tool documentation
- [Roadmap](/roadmap) - What's shipping next
