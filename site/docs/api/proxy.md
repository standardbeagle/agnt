---
sidebar_position: 4
---

import DemoVideo from '@site/src/components/DemoVideo';

# proxy

Manage reverse proxies with traffic logging and frontend instrumentation. The proxy sits between the browser and your dev server so the agent can capture frontend errors, inspect the live DOM, run JavaScript in the page, and inject chaos — without touching application code.

<DemoVideo src="/video/navigate-defect.webm" poster="/img/navigate-defect-poster.webp" label="Your AI navigates the app two pages deep through the proxy, measures an invoice total against its line items, and verifies the fix." />

*Navigation in action: [The defect is two pages in](/demos/navigate-defect).*

## Synopsis

```json
proxy {action: "<action>", ...params}
```

## Actions

| Action | Description |
|--------|-------------|
| `start` | Create and start a reverse proxy |
| `stop` | Stop a running proxy |
| `restart` | Restart a running proxy (preserves config) |
| `status` | Get proxy status and statistics |
| `list` | List all running proxies (accepts `global: true` for all directories) |
| `exec` | Execute JavaScript in connected browsers |
| `chaos` | Configure chaos engineering (network failures, latency) |
| `toast` | Display toast notifications in the browser |

## start

Create and start a reverse proxy.

```json
proxy {
  action: "start",
  id: "app",
  target_url: "http://localhost:3000"
}
```

Parameters:
| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `id` | string | Yes | - | Unique proxy identifier |
| `target_url` | string | Yes | - | Backend server URL |
| `port` | integer | No | hash-based | Listen port. Only specify if you need a specific port. |
| `max_log_size` | integer | No | 1000 | Maximum log entries |
| `bind_address` | string | No | `127.0.0.1` | Bind address: `127.0.0.1` (localhost only), `tailscale` (this node's tailnet address, reachable only from your tailnet), or `0.0.0.0` (all interfaces for tunnel/mobile testing). Anything but loopback or `tailscale` also needs `allow_external` |
| `allow_external` | boolean | No | false | Required to bind to a non-localhost address (`0.0.0.0` or `::`). Acknowledges network exposure risk. |
| `skip_tls_verify` | boolean | No | false | Skip TLS certificate verification (for self-signed/expired certs in dev). |
| `public_url` | string | No | - | Public URL for tunnel services (e.g., `https://abc123.trycloudflare.com`). Used for URL rewriting. |
| `tunnel` | string | No | - | Tunnel provider to launch alongside the proxy: `ngrok`, `cloudflared`, `tailscale`, or `custom`. |
| `tunnel_args` | string[] | No | - | Additional arguments for the tunnel command. |
| `tunnel_token` | string | No | - | Authentication token for the tunnel (e.g., ngrok authtoken). |
| `tunnel_region` | string | No | - | Tunnel region. |
| `tunnel_command` | string | No | - | Custom tunnel command (when `tunnel: "custom"`). Use `{{PORT}}` as placeholder. |

Response:
```json
{
  "id": "app",
  "status": "running",
  "target_url": "http://localhost:3000",
  "listen_addr": "127.0.0.1:45849",
  "message": "Proxy started"
}
```

### Port Selection

By default, the proxy assigns a **stable port based on a hash of the target URL**. This ensures:
- The same target URL always gets the same port (consistent across restarts)
- Different URLs get different ports (avoids conflicts)
- Ports are in the range 10000-60000 (avoids well-known and ephemeral ports)

**Recommended**: Let the proxy choose the port automatically. Only specify `port` if you need a specific port number.

Request a specific port:
```json
proxy {action: "start", id: "app", target_url: "http://localhost:3000", port: 9000}
→ {listen_addr: ":9000"}
```

If the requested port is busy, the proxy finds an available one:
```json
proxy {action: "start", id: "app", target_url: "http://localhost:3000", port: 9000}
→ {
    "listen_addr": ":45123",
    "message": "Port 9000 was busy, using 45123"
  }
```

## stop

Stop a running proxy.

```json
proxy {action: "stop", id: "app"}
```

Response:
```json
{
  "id": "app",
  "message": "Proxy stopped"
}
```

## restart

Restart a running proxy, preserving its configuration (target URL, port, bind address, tunnel).

```json
proxy {action: "restart", id: "app"}
```

Response:
```json
{
  "id": "app",
  "success": true,
  "message": "Proxy restarted"
}
```

## status

Get proxy status and statistics.

```json
proxy {action: "status", id: "app"}
```

Response:
```json
{
  "id": "app",
  "status": "running",
  "target_url": "http://localhost:3000",
  "listen_addr": ":8080",
  "uptime": "15m32s",
  "total_requests": 1542,
  "log_stats": {
    "http_entries": 1000,
    "error_entries": 3,
    "performance_entries": 45,
    "dropped": 542
  },
  "restart_count": 0,
  "last_error": null
}
```

## list

List all running proxies.

```json
proxy {action: "list"}
```

Response:
```json
{
  "proxies": [
    {
      "id": "frontend",
      "status": "running",
      "target_url": "http://localhost:3000",
      "listen_addr": ":8080"
    },
    {
      "id": "api",
      "status": "running",
      "target_url": "http://localhost:4000",
      "listen_addr": ":8081"
    }
  ],
  "active_count": 2
}
```

## exec

Execute JavaScript in connected browser clients.

```json
proxy {action: "exec", id: "app", code: "document.title"}
```

Parameters:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string | Yes | Proxy ID |
| `code` | string | Yes | JavaScript code to execute |

Response:
```json
{
  "result": "My App - Dashboard",
  "clients": 1
}
```

### Examples

```json
// Get page title
proxy {action: "exec", id: "app", code: "document.title"}

// Get current URL
proxy {action: "exec", id: "app", code: "window.location.href"}

// Access __devtool API
proxy {action: "exec", id: "app", code: "window.__devtool.inspect('#header')"}

// Take screenshot
proxy {action: "exec", id: "app", code: "window.__devtool.screenshot('debug')"}

// Highlight element
proxy {action: "exec", id: "app", code: "window.__devtool.highlight('.button')"}
```

### Timeout

Execution has a 30-second timeout. For async operations:

```json
// Interactive element selection (waits for user click)
proxy {action: "exec", id: "app", code: "window.__devtool.selectElement()"}

// Ask user a question
proxy {action: "exec", id: "app", code: "window.__devtool.ask('OK?', ['Yes', 'No'])"}
```

## chaos

Configure chaos engineering to simulate network failures, latency, and API errors.

```json
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "flaky-api"}
```

Parameters:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string | Yes | Proxy ID |
| `chaos_operation` | string | Yes | One of `enable`, `disable`, `status`, `set`, `preset`, `add_rule`, `remove_rule`, `list_rules`, `stats`, `clear` |
| `chaos_preset` | string | For `preset` | Built-in preset name (see below) |
| `chaos_rules` | array | - | For `set`: the rule set, as an alternative to `chaos_config.rules` (giving both is an error; `chaos_config` is still required) |
| `chaos_rule` | object | For `add_rule` | A single rule to add |
| `chaos_rule_id` | string | For `remove_rule` | ID of the rule to remove |
| `chaos_config` | object | For `set` | Full chaos configuration (`enabled`, `rules`, `global_odds`, `seed`, `logging_mode`) |

### Operations

| `chaos_operation` | Effect |
|-------------------|--------|
| `enable` / `disable` | Turn chaos on or off for the proxy |
| `preset` | Apply a built-in preset (`chaos_preset`) |
| `set` | Replace the full rule set — pass rules inside `chaos_config` |
| `add_rule` | Add a single rule (`chaos_rule`). It **stages** the rule: injection runs only while chaos is enabled. The reply says which state the rule landed in — `firing` when chaos is already on, otherwise "NOT firing: chaos is off (rule armed)" with the `enable` call to make — and the page's chaos HUD shows the same armed/firing state |
| `remove_rule` | Remove a rule by id (`chaos_rule_id`) |
| `list_rules` | List the active rules |
| `status` | Get current chaos state |
| `stats` | Get injection statistics |
| `clear` | Remove all rules |

### On the page

While a proxy has chaos rules, a chaos HUD shows the engine's live state, from the same `chaos_state` pushes the indicator's Chaos tab reads. It sits bottom-centre by default and moves to the top centre or top right if that spot would cover the host page's nav or controls (drag it to any of six edge slots; the choice is kept for the tab). See [Agent Loop Cards and Chaos HUD](./frontend/agent-loop.md#chaos-hud).

- **Ready · not injecting** (dashed outline) — rules are staged, injection is off. **Start injection** enables it.
- **Injecting · 500 on /api/report · 3 requests** — a 2px chaos line runs across the top of the page; the count is the engine's affected-request counter, refreshed at most every 250ms. **Pause** disables injection and keeps the rules.
- **Paused · rules kept** — injection is off after the rules ran. **Resume** turns it back on.
- **N without error feedback** — swallowed-error incidents (`chaos_swallowed_error`) filed for this proxy, when the Chaos tab's *Detect swallowed errors* switch is on.

Clicking the rule opens a popover with every rule (on/off switch, hits, remove), presets, and the hit log: the last requests a rule affected (`chaos_state.recent`). An app error raised within 2s of an injected failure is filed as `chaos_reported_error` (info): the page reporting the injected failure, not a new defect.

### Built-in Presets

| Preset | Description |
|--------|-------------|
| `mobile-3g` | 200-2000ms latency, 2% packet loss |
| `mobile-4g` | 50-500ms latency, 0.5% packet loss |
| `flaky-api` | Random 500s, timeouts, variable latency |
| `race-condition` | Out-of-order responses, high variance delays |
| `stale-tab` | 3-hour delays (test token expiry) |
| `slow-connection` | 5KB/s bandwidth throttling |
| `connection-drops` | 10% mid-response disconnects |
| `rate-limited` | 20% 429 errors |
| `auth-failures` | 10% 401/403 errors |
| `data-corruption` | 5% of responses truncated to 80% |
| `service-degradation` | Latency, 503s and truncation on 30% of requests |
| `pressure-test` | Several fault types at once on 50% of requests |

### Rule types

`http_error` (`error_codes`, `error_message`), `latency` (`min_latency_ms`, `max_latency_ms`, `jitter_ms`), `out_of_order` (`reorder_min_requests`), `slow_drip` (`bytes_per_ms`, `chunk_size`), `disconnect` (`drop_after_percent`, `drop_after_bytes`), `truncate` (`truncate_percent`). `lost_response` lets the server handle the request, then closes the client connection with no answer. Every rule takes `id`, `type`, `enabled`, and optional `url_pattern` (regex on path and query), `methods`, `probability` (default 1.0), `max_hits`, `body_pattern` (regex on the request body, read up to 256 KB) and `graphql_operation` (an operation name, from the body's `operationName` or its query document).

Seen in demo: [It said LIVE.](/demos/chaos-testing) adds one `http_error` rule on `/api/telemetry` and catches the page that kept saying LIVE.

### Examples

```json
// Apply preset
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "mobile-3g"}

// Custom rules (set replaces the full rule set; rules go inside chaos_config)
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "set",
  chaos_config: {
    "enabled": true,
    "rules": [
      {
        "id": "api-latency",
        "type": "latency",
        "enabled": true,
        "url_pattern": "/api/.*",
        "min_latency_ms": 500,
        "max_latency_ms": 2000,
        "probability": 0.3
      }
    ]
  }
}

// Check status
proxy {action: "chaos", id: "app", chaos_operation: "status"}
→ {chaos_enabled: true, chaos_stats: {total_requests: 120, affected_count: 38, errors_injected: 7, ...}, chaos_rules: [...]}

// Disable chaos
proxy {action: "chaos", id: "app", chaos_operation: "disable"}

// Clear all rules
proxy {action: "chaos", id: "app", chaos_operation: "clear"}
```

See [Chaos Engineering](/features/chaos-engineering) for complete documentation.

## toast

Display toast notifications in connected browsers.

```json
proxy {action: "toast", id: "app", toast_message: "Build complete!"}
```

Parameters:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `id` | string | Yes | Proxy ID |
| `toast_message` | string | Yes | Notification message |
| `toast_type` | string | No | `success`, `error`, `warning`, `info` (default: `info`) |
| `toast_title` | string | No | Optional title |
| `toast_duration` | integer | No | Duration in milliseconds (default: 5000) |

A toast with the same title as one already on screen (other than the default `Error` / `Warning`) updates that toast instead of stacking a second one, and an exact repeat shows a `×N` count. Toasts follow the page's light or dark scheme. See [Theming and Toasts](./frontend/theming-and-toasts.md).

### Examples

```json
// Simple notification
proxy {action: "toast", id: "app", toast_message: "Saved!"}

// Success with title
proxy {action: "toast", id: "app", toast_message: "All tests passed", toast_type: "success", toast_title: "Tests"}

// Error that stays longer
proxy {action: "toast", id: "app", toast_message: "Build failed", toast_type: "error", toast_duration: 10000}

// Warning
proxy {action: "toast", id: "app", toast_message: "Slow response detected", toast_type: "warning"}
```

## Features

### What the Proxy Does

1. **Forwards HTTP Traffic** - Transparent to the application
2. **Logs Requests/Responses** - Captured in circular buffer
3. **Injects JavaScript** - Adds `window.__devtool` to HTML pages
   - **Rewrites the app's origin to the proxy's** in URL attributes and inside inline `<script>` text, plain (`http://localhost:3000/api`) and `\/`-escaped (`http:\/\/localhost:3000\/wp-json\/`, as WordPress's `wp_localize_script` writes it), so a page that hands its scripts the URLs to call keeps calling through the proxy. A bare host, external scripts and `application/ld+json` are left alone. A Content-Security-Policy with script hash sources (`'sha256-…'`, header or `<meta>`) allows an inline script only with its exact text, so such a page's scripts are not rewritten and the proxy logs one `inline_script_urls_not_rewritten` diagnostic saying the page still calls the app directly. Nonce-based policies are unaffected.
   - **Rewrites the app's origin in JSON responses** (`application/json` and `+json` types, not `application/ld+json`) the same way, plain and `\/`-escaped, at a URL boundary, so an API that hands the page absolute URLs on the app's origin (a REST index's links, a next-page URL) keeps the page on the proxy. Other origins and a bare host are left alone. Bodies over 2 MB after decoding pass through unrewritten. A compressed body is decoded and sent decoded, with its `Content-Length`; an uncompressed body that names no app URL is sent as it came. A streamed `application/json` response that never ends is held until it does; use `application/x-ndjson` or `text/event-stream` for streams.
4. **Captures Errors** - Frontend JavaScript errors with stack traces
5. **Collects Metrics** - Page load timing, paint metrics
6. **Tracks Pages** - Groups requests by page session

### WebSocket Support

WebSocket connections (e.g., HMR) are proxied transparently:

```
Browser ←→ Proxy (:8080) ←→ Dev Server (:3000)
              │
              ├── /__devtool_metrics (reserved for metrics WebSocket)
              └── /__devtool_beacon  (reserved: interactions sent as the page unloads)
```

A click on a link or a submit button, a form submit, and `pagehide` send the page's queued interactions at once with `navigator.sendBeacon` (or a `keepalive` fetch) to `/__devtool_beacon`, so the step that leaves a page is recorded. The route takes interaction batches only (POST, at most 256 KB, cross-site refused) and applies the same trust rule as the page's other requests.

### Auto-Restart

Proxies auto-restart on crash (max 5 restarts per minute):

```json
proxy {action: "status", id: "app"}
→ {
    "restart_count": 2,
    "last_error": "bind: address already in use"
  }
```

## Error Responses

### Proxy Not Found

```json
{
  "error": "proxy not found",
  "id": "nonexistent"
}
```

### ID Already Exists

```json
{
  "error": "proxy already exists",
  "id": "app"
}
```

### Invalid Target URL

```json
{
  "error": "invalid target URL",
  "target_url": "not-a-url"
}
```

### No Connected Clients

```json
{
  "error": "no connected clients",
  "id": "app"
}
```

## Real-World Patterns

### Development Setup

```json
// Start dev server
run {script_name: "dev"}

// Wait for it to be ready
proc {action: "output", process_id: "dev", grep: "ready", tail: 5}

// Start proxy (port auto-assigned based on target URL)
proxy {action: "start", id: "app", target_url: "http://localhost:3000"}

// Check the listen_addr in the response, then browse to that address
```

### Multiple Environments

```json
// Local dev (each gets a unique port based on URL hash)
proxy {action: "start", id: "local", target_url: "http://localhost:3000"}

// Staging
proxy {action: "start", id: "staging", target_url: "https://staging.example.com"}

// Compare traffic
proxylog {proxy_id: "local", types: ["http"], url_pattern: "/api"}
proxylog {proxy_id: "staging", types: ["http"], url_pattern: "/api"}
```

### Debugging Session

```json
// Start proxy
proxy {action: "start", id: "debug", target_url: "http://localhost:3000"}

// User navigates to problem page...

// Check for errors
proxylog {proxy_id: "debug", types: ["error"]}

// Inspect problem element
proxy {action: "exec", id: "debug", code: "window.__devtool.inspect('.broken-component')"}

// Take screenshot
proxy {action: "exec", id: "debug", code: "window.__devtool.screenshot('bug')"}
```

## Mobile Testing with Tunnels

For testing on real mobile devices, you need to expose your proxy publicly. agnt supports this via the `bind_address` and `public_url` options, combined with the [tunnel](/api/tunnel) tool.

### Quick Setup

```json
// 1. Start the proxy (it stays on loopback; the tunnel connects to it locally)
proxy {
  action: "start",
  id: "app",
  target_url: "http://localhost:3000"
}

// 2. Start a Cloudflare tunnel pointing to the proxy
tunnel {
  action: "start",
  id: "app",
  provider: "cloudflare",
  local_port: 45849,
  proxy_id: "app"
}
```

The tunnel automatically configures the proxy's `public_url`, enabling proper URL rewriting for HTTPS.

### Manual Configuration

If you're using an external tunnel service:

```json
proxy {
  action: "start",
  id: "app",
  target_url: "http://localhost:3000",
  public_url: "https://your-tunnel-url.trycloudflare.com"
}
```

### Security Note

By default, proxies bind to `127.0.0.1` (localhost only). A tunnel does not need more than that. Bind to `"tailscale"` for tailnet-only access, or to `0.0.0.0` with `allow_external: true` for LAN testing. Visitors through a public tunnel or the LAN are untrusted: their page telemetry is labelled, and `proxy exec` and indicator messages are refused for them.

## See Also

- [Chaos Engineering](/features/chaos-engineering) - Complete chaos testing documentation
- [tunnel](/api/tunnel) - Manage Cloudflare/ngrok tunnels
- [proxylog](/api/proxylog) - Query proxy traffic logs
- [currentpage](/api/currentpage) - View page sessions
- [Mobile Testing Guide](/use-cases/mobile-testing) - Complete mobile testing workflow
- [Reverse Proxy Feature](/features/reverse-proxy)
- [Frontend Diagnostics](/features/frontend-diagnostics)
