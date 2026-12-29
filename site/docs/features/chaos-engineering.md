---
sidebar_position: 6
---

import DemoVideo from '@site/src/components/DemoVideo';
import LiveDemo from '@site/src/components/LiveDemo';

# Chaos Engineering

agnt includes a built-in chaos engineering system for testing how your frontend handles network failures, slow connections, and unreliable APIs. Test the unhappy paths without changing your code.

<DemoVideo src="/video/chaos-testing.webm" poster="/img/chaos-testing-poster.webp" label="A chaos rule fails every telemetry call while the ops console still says LIVE; agnt catches the swallowed error, the AI fixes it, and under the same chaos the page says RECONNECTING, then recovers." />

<LiveDemo demo="chaos-testing" title="Try this one yourself">

The same control room, running in your browser with agnt attached. Nothing to install.

</LiveDemo>

*Full story: [It said LIVE.](/demos/chaos-testing).*

## Why Chaos Testing for Frontend?

Most frontend bugs happen under conditions developers never test:
- **Slow networks** - 3G connections, hotel WiFi, subway tunnels
- **Flaky APIs** - 500 errors, timeouts, rate limits
- **Overloaded backends** - every call to one endpoint failing at the worst moment
- **Race conditions** - Responses arriving out of order
- **Stale tabs** - Browser tabs open for hours with expired tokens

agnt lets you simulate all of these with a single command.

## Overloaded and flaky networks

Two edge cases the demos use, and how to set them up:

- **An overloaded network in the middle of an emergency.** Every request to
  one endpoint fails. Add an `http_error` rule with `probability: 1.0`:

  ```json
  proxy {action: "chaos", id: "app", chaos_operation: "add_rule",
         chaos_rule: {id: "fail-telemetry", type: "http_error", enabled: true,
                      url_pattern: "/api/telemetry", error_codes: [500], probability: 1.0}}
  proxy {action: "chaos", id: "app", chaos_operation: "enable"}
  ```

  In [It said LIVE.](/demos/chaos-testing) and
  [From admin template to command centre](/demos/hero-pulse-ops), the charts
  freeze while the badge keeps saying LIVE. After the fix, the same rule makes
  the page say RECONNECTING.
- **A flaky network.** Some requests fail, some are slow. Use the `flaky-api`
  preset, or `service-degradation` for slow responses with intermittent 503s.
  In [You saved $0](/demos/hero-tidepool), one failed call made a finance
  dashboard show $0.00 instead of an error.

### Catching a page that hides the failure

With the Chaos tab's *Detect swallowed errors* switch on, an injected failure
that draws no error from the page within 2 seconds (a console error, or
error feedback the page shows: an alert, status or live region, or new text that
reads as an error) is filed in the
[incident inbox](/api/get_incidents) as `chaos_swallowed_error`, and an
in-page [card](/api/frontend/agent-loop) says what failed. Your AI pulls it
with `get_incidents`. After the fix, run the same chaos again: when the page
reports the injected failure, the same card turns to *Failure now reported by
the page* and no new swallowed error is filed. That is how the demos verify a
resilience fix.

## Quick Start

```bash
# Start proxy, then apply a chaos preset
proxy {action: "start", id: "app", target_url: "http://localhost:3000"}
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "flaky-api"}
```

Your app now experiences random 500 errors, timeouts, and variable latency. Watch what breaks.

All chaos commands route through `proxy {action: "chaos"}` with a `chaos_operation` field that selects what to do. Valid operations: `enable`, `disable`, `status`, `set`, `preset`, `add_rule`, `remove_rule`, `list_rules`, `stats`, `clear`.

| Operation | Required field | Purpose |
|-----------|----------------|---------|
| `preset` | `chaos_preset` | Apply a named bundle of rules |
| `set` | `chaos_config` | Replace the full rule set (with optional seed) |
| `add_rule` | `chaos_rule` | Add a single rule |
| `remove_rule` | `chaos_rule_id` | Remove one rule by id |
| `enable` / `disable` | — | Toggle chaos on/off without losing rules |
| `status` / `stats` | — | Inspect current state and injection counts |
| `list_rules` | — | List active rules |
| `clear` | — | Remove all rules |

## Built-in Presets

| Preset | What It Simulates | Use For |
|--------|-------------------|---------|
| `mobile-3g` | 200-2000ms latency, 2% packet loss | Mobile network testing |
| `mobile-4g` | 50-500ms latency, 0.5% packet loss | LTE network testing |
| `flaky-api` | Random 500s, timeouts, variable latency | API resilience testing |
| `race-condition` | Out-of-order responses, high variance delays | Race condition bugs |
| `stale-tab` | 3-hour delays | Token expiry, stale state |
| `slow-connection` | 5KB/s bandwidth throttling | Slow network handling |
| `connection-drops` | 10% mid-response disconnects | Retry logic testing |
| `data-corruption` | 5% truncated responses | Partial data handling |
| `rate-limited` | 20% 429 errors | Rate limit UI testing |
| `auth-failures` | 10% 401/403 errors | Auth error handling |
| `service-degradation` | Mixed latency + errors + truncation | Graceful degradation |
| `pressure-test` | Everything at once | Stress testing |

### Preset Examples

**Test mobile network conditions:**
```bash
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "mobile-3g"}
# Your app now has 200-2000ms latency and 2% packet loss
```

**Expose race conditions:**
```bash
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "race-condition"}
# API responses arrive out of order - does your state get corrupted?
```

**Test stale browser tabs:**
```bash
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "stale-tab"}
# Simulates a tab that's been open for hours - test token refresh
```

## Custom Chaos Rules

For fine-grained control, use `chaos_operation: "set"` with a `chaos_config` that
holds the full rule set. `set` replaces all existing rules:

```bash
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "set",
  chaos_config: {
    "enabled": true,
    "rules": [
      {
        "id": "api-latency",
        "name": "Slow API calls",
        "type": "latency",
        "enabled": true,
        "url_pattern": "/api/.*",
        "min_latency_ms": 500,
        "max_latency_ms": 3000,
        "probability": 0.5
      },
      {
        "id": "checkout-errors",
        "name": "Checkout failures",
        "type": "http_error",
        "enabled": true,
        "url_pattern": "/api/checkout",
        "error_codes": [500, 503],
        "probability": 0.1
      }
    ]
  }
}
```

## Chaos Types

### Network Chaos

| Type | Description | Configuration |
|------|-------------|---------------|
| `latency` | Add delays to responses | `min_latency_ms`, `max_latency_ms`, `jitter_ms` |
| `bandwidth` | Limit data transfer rate | (use `slow_drip` instead) |
| `packet_loss` | Drop random requests entirely | `probability` |
| `disconnect` | Drop connection mid-response | `drop_after_percent`, `drop_after_bytes` |
| `slow_drip` | Trickle bytes slowly | `bytes_per_ms`, `chunk_size` |
| `timeout` | Never respond (simulate timeout) | `probability` |
| `lost_response` | The server handles the request; its answer never arrives: the client connection is closed with no response (a network error in the browser, not a 502) | `max_hits` |

### Response Timing

| Type | Description | Configuration |
|------|-------------|---------------|
| `out_of_order` | Deliver responses in random order | `reorder_min_requests`, `reorder_max_wait_ms` |
| `stale` | Very long delays (hours) | `stale_delay_ms` |

### HTTP Errors

| Type | Description | Configuration |
|------|-------------|---------------|
| `http_error` | Inject HTTP error codes | `error_codes[]`, `error_message` |
| `rate_limit` | Simulate 429 rate limiting | (use `http_error` with code 429) |

### Data Corruption

| Type | Description | Configuration |
|------|-------------|---------------|
| `truncate` | Cut off response body | `truncate_percent` (0.0-1.0, portion to keep) |
| `bit_flip` | Random byte changes | (advanced) |
| `corrupt_json` | Malform JSON responses | (advanced) |

## Rule Configuration

### Matching Criteria

```javascript
{
  "url_pattern": "/api/users.*",  // Regex pattern for URLs
  "methods": ["POST", "PUT"],      // HTTP methods (empty = all)
  "probability": 0.3,              // 0.0-1.0, chance of applying
  "max_hits": 1,                   // Stop after this many requests (0 = no limit)
  "body_pattern": "\"kind\":\\s*\"invoice\"",  // Regex on the request body
  "graphql_operation": "CreateEntry"  // One GraphQL operation on a shared endpoint
}
```

`body_pattern` and `graphql_operation` read the request body, up to 256 KB; a
larger, chunked or empty body never matches them. `graphql_operation` takes the
body's `operationName`, else the operation named in its `query` (any entry of a
batch), or a GET's `operationName` parameter, so one mutation on a shared
`POST /graphql` can be faulted without touching the others. A `set` replaces the
rules and starts the stats from zero.

### Latency Configuration

```javascript
{
  "type": "latency",
  "min_latency_ms": 100,    // Minimum delay
  "max_latency_ms": 2000,   // Maximum delay
  "jitter_ms": 500          // Random +/- jitter
}
```

### Slow-Drip (Bandwidth Throttling)

```javascript
{
  "type": "slow_drip",
  "bytes_per_ms": 5,    // 5 bytes/ms = 5KB/s
  "chunk_size": 10      // Write 10 bytes at a time
}
```

### Connection Drops

```javascript
{
  "type": "disconnect",
  "drop_after_percent": 0.5,  // Drop after 50% of body sent
  // OR
  "drop_after_bytes": 1024    // Drop after 1KB sent
}
```

### Response Reordering

```javascript
{
  "type": "out_of_order",
  "reorder_min_requests": 3,    // Batch this many before shuffling
  "reorder_max_wait_ms": 500    // Max time to wait for batch
}
```

## Managing Chaos

### Check Status

```bash
proxy {action: "chaos", id: "app", chaos_operation: "status"}
```

Returns:
```javascript
{
  "enabled": true,
  "preset": "flaky-api",
  "stats": {
    "total_requests": 142,
    "affected_count": 38,
    "latency_injected_ms": 45000,
    "errors_injected": 7,
    "drops_injected": 2
  }
}
```

For the injection counters on their own, use `chaos_operation: "stats"`.

### Enable / Disable Chaos

Toggle chaos off without discarding your configured rules, then back on later:

```bash
proxy {action: "chaos", id: "app", chaos_operation: "disable"}
proxy {action: "chaos", id: "app", chaos_operation: "enable"}
```

### Clear All Rules

```bash
proxy {action: "chaos", id: "app", chaos_operation: "clear"}
```

### Add or Remove Individual Rules

Add one rule with `add_rule` (the rest of the configuration stays intact):

```bash
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "add_rule",
  chaos_rule: {
    "id": "api-latency",
    "type": "latency",
    "enabled": true,
    "url_pattern": "/api/.*",
    "min_latency_ms": 500,
    "max_latency_ms": 3000,
    "probability": 0.5
  }
}
```

Remove one rule by its id:

```bash
proxy {action: "chaos", id: "app", chaos_operation: "remove_rule", chaos_rule_id: "api-latency"}
```

## Real-World Testing Scenarios

### Testing Loading States

```bash
# Add 2-5 second delay to all API calls
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "set",
  chaos_config: {
    "enabled": true,
    "rules": [{
      "id": "slow-everything",
      "type": "latency",
      "enabled": true,
      "min_latency_ms": 2000,
      "max_latency_ms": 5000,
      "probability": 1.0
    }]
  }
}
```
Now verify: Do your loading spinners appear? Is the UI responsive during loads?

### Testing Error Handling

```bash
# 50% of API calls fail with server errors
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "set",
  chaos_config: {
    "enabled": true,
    "rules": [{
      "id": "server-errors",
      "type": "http_error",
      "enabled": true,
      "error_codes": [500, 502, 503],
      "probability": 0.5
    }]
  }
}
```
Now verify: Do error messages appear? Can users retry? Does state stay consistent?

### Testing Race Conditions

```bash
# Responses arrive in random order
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "race-condition"}
```
Now verify: If user types in search and gets responses out of order, does the UI show stale results?

### Testing Offline Behavior

```bash
# Drop 100% of requests
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "set",
  chaos_config: {
    "enabled": true,
    "rules": [{
      "id": "offline",
      "type": "packet_loss",
      "enabled": true,
      "probability": 1.0
    }]
  }
}
```
Now verify: Does offline detection trigger? Are there helpful error messages?

### Testing Token Expiry

```bash
# Return 401 for all API calls
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "set",
  chaos_config: {
    "enabled": true,
    "rules": [{
      "id": "expire-tokens",
      "type": "http_error",
      "enabled": true,
      "url_pattern": "/api/.*",
      "error_codes": [401],
      "probability": 1.0
    }]
  }
}
```
Now verify: Does the app redirect to login? Is state preserved for after re-auth?

## Reproducible Chaos

For consistent test runs, set a random seed inside `chaos_config`:

```bash
proxy {
  action: "chaos",
  id: "app",
  chaos_operation: "set",
  chaos_config: {
    "enabled": true,
    "seed": 12345,
    "rules": [ /* ... */ ]
  }
}
```

Same seed = same sequence of chaos decisions.

## Integration with Testing

### Manual Exploratory Testing

1. Start your dev server and proxy
2. Apply a chaos preset
3. Click through your app
4. Watch for broken states, missing loaders, poor error messages

### Automated E2E Tests

Apply chaos through the agnt MCP tool before driving your E2E suite, then assert
that your error and retry UI behaves:

```bash
# Before the test run, enable a flaky-API preset on the proxy
proxy {action: "chaos", id: "app", chaos_operation: "preset", chaos_preset: "flaky-api"}
```

```javascript
// In Playwright/Cypress, point the browser at the proxy URL and assert resilience
test('handles API errors gracefully', async ({ page }) => {
  await page.goto('/dashboard');
  // Error states should be visible due to injected chaos
  await expect(page.locator('.error-message')).toBeVisible();
  await expect(page.locator('.retry-button')).toBeEnabled();
});
```

When the run finishes, clear chaos with `proxy {action: "chaos", id: "app", chaos_operation: "clear"}`.

## Best Practices

1. **Start with presets** - They cover common scenarios well
2. **Test one thing at a time** - Don't combine too many chaos types
3. **Document expected behavior** - What SHOULD happen under chaos?
4. **Add chaos to CI** - Run a subset of E2E tests with chaos enabled
5. **Use probability < 1.0** - Intermittent failures are harder to handle than consistent ones

## See Also

- [What agnt catches](/scenarios) - The scenarios the demos prove, chaos included
- [Incident inbox](/api/get_incidents) - Where swallowed and reported chaos failures land

- [Reverse Proxy](/features/reverse-proxy) - Proxy setup and configuration
- [Mobile Testing](/use-cases/mobile-testing) - Testing on real devices
- [Automated Testing](/use-cases/automated-testing) - CI/CD integration
