---
title: "How to Test on Real Mobile Devices with AI Coding Assistants"
description: "Open your dev server on a real phone through agnt's proxy. Over your tailnet the phone is a trusted debugging target your AI can measure and drive; over a public tunnel its errors are recorded and labelled untrusted."
keywords: [mobile testing, real device testing, tunnel debugging, AI coding agent, MCP server, Tailscale, Cloudflare tunnel, ngrok]
sidebar_label: "Mobile Testing"
---

import DemoVideo from '@site/src/components/DemoVideo';

# How to Test on Real Mobile Devices with AI Coding Assistants

Your AI coding assistant builds a checkout page. It looks right on desktop and in DevTools device emulation. On an iPhone, **Place Order** sits below the fold, because the container is `height: 100vh` and iOS Safari counts the address bar in `100vh`. Emulation runs your desktop engine, so it never shows this. Neither does it show `position: fixed` jumping during scroll momentum, or an API that older Safari lacks.

On the phone you lose the console and the Network tab. USB debugging needs a cable, platform-specific setup and one browser at a time. So you squint, take a screenshot, and describe it to your AI in words.

## The loop with agnt

Start with the width, not the device. Most phone breaks are width breaks, and agnt's [responsive mode](/api/frontend/responsive-mode) finds them on your desktop: a 375px page that is really 1140px wide, each cause named with the pixels it costs, and a re-check after the fix. [Drag until it breaks](/demos/drag-resize) shows that loop end to end.

<DemoVideo src="/video/drag-resize.webm" poster="/img/drag-resize-poster.webp" label="The edge handle pulled from 1440px to 375px: the hatched spill grows past the device edge, a cause's fix is previewed, Send to AI hands the report over, and Recheck retracts the spill to zero." />

For what only real hardware shows, put the proxied dev server on the phone:

1. **Check.** Open the dev server on the phone through agnt's proxy. The proxy injects the same instrumentation into every page, whichever device asks for it.
2. **Evidence.** Errors on the phone become incidents your AI pulls with `get_incidents`. On a trusted connection it can also measure the page as the phone renders it with `proxy exec`.
3. **Fix.** It fixes the cause, for example `height: 100dvh` in place of `100vh`.
4. **Verify.** It reloads and re-runs the same check on the phone's page.

## Pick the connection by trust

Every agnt listener ships loopback-only. Reaching the phone means widening that, and how you widen it decides what your AI can do with the phone's page.

| Connection | Who can reach it | What your AI gets from the phone |
|---|---|---|
| `tunnel` with `provider: "tailscale"` | Devices on your tailnet | Trusted: incidents are pushed, `proxy exec` runs on the phone's page, the indicator can send messages |
| LAN: proxy `bind_address: "0.0.0.0"` with `allow_external: true` | Anyone on your network | The phone is not the local browser, so treat it like a tunnel visitor |
| `tunnel` with `provider: "cloudflare"` or `"ngrok"` | Anyone with the URL (public, unauthenticated) | Raw page telemetry is recorded, labelled `untrusted`, and never pushed; an error reaches your AI only as a separate `browser_js_untrusted` incident whose text is labelled untrusted; `proxy exec` and indicator messages are refused |

An unauthenticated visitor can type into a public page, so agnt does not let that page drive your AI or run code it sends. A public tunnel is fine for "does it load on my phone"; use the tailnet when you want your AI to work on the phone's page.

## Setup

```json
// 1. Start your dev server
run {script_name: "dev"}

// 2. Start the proxy (it stays on loopback)
proxy {action: "start", id: "dev", target_url: "http://localhost:3000"}
// Response includes listen_addr, e.g. "127.0.0.1:45849"

// 3a. Tailnet-private: open the tailnet URL on a phone signed in to your tailnet
tunnel {action: "start", id: "phone", provider: "tailscale", local_port: 45849, proxy_id: "dev"}

// 3b. Or public: a trycloudflare.com URL anyone with the link can open
tunnel {action: "start", id: "phone", provider: "cloudflare", local_port: 45849, proxy_id: "dev"}
```

`proxy_id` binds the tunnel's public URL to the proxy so links and redirects are rewritten. `tunnel {action: "status", id: "phone"}` returns the URL; `tunnel {action: "stop", id: "phone"}` closes it. Provider installation and the full parameter list are in the [tunnel reference](/api/tunnel).

For LAN testing without a tunnel:

```json
proxy {action: "start", id: "dev", target_url: "http://localhost:3000",
       bind_address: "0.0.0.0", allow_external: true}
```

`allow_external` is a typed confirmation that you mean to expose the proxy to your network. Open `http://<your-machine-ip>:<port>` on the phone.

## What your AI can run on a trusted phone

```json
// Viewport size, device pixel ratio and user agent of the real phone
proxy {action: "exec", id: "dev", code: "window.__devtool.captureState()"}

// Layout diagnostics on the page as the phone renders it
proxy {action: "exec", id: "dev", code: "window.__devtool.diagnoseLayoutIssues()"}

// Fixed widths, small touch targets and wide tables
proxy {action: "exec", id: "dev", code: "window.__devtool.checkResponsiveRisk()"}

// Errors from the phone
get_incidents {}
```

When several browsers are connected, `proxy exec` runs in the active content frame (the last one used); pass `frame_id` to pick one.

## Bugs that only real devices show

- **Viewport units.** `100vh` includes the browser chrome on iOS Safari; `100dvh` does not. The address bar showing and hiding also changes `window.innerHeight`.
- **Hover-only UI.** A menu that opens on `mouseenter` with no tap handler never opens on a phone.
- **Missing APIs.** Older Safari lacks some newer APIs. Calls without feature detection throw only on the device, and show up as `browser_js` incidents.
- **Touch targets.** A 24px icon button works with a mouse and fails with a thumb. `checkResponsiveRisk()` flags interactive elements under 44×44px.

## See Also

- [tunnel API Reference](/api/tunnel) -- providers and parameters
- [Responsive Design Testing](/guides/responsive-design-testing-ai) -- width breaks, found on your desktop
- [Debug Browser Errors with AI](/guides/debug-browser-errors-ai) -- the incident loop
- Demos: [Drag until it breaks](/demos/drag-resize), [Every width, measured live](/demos/resize-components)
