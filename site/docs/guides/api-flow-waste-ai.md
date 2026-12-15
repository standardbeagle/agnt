---
title: "Finding Duplicate, N+1 and Computable API Calls Across a Whole Flow"
description: "Record a multi-page flow through the agnt proxy and find duplicate calls, N+1 fetches, calls the page could have computed, and React render storms, with evidence and a before/after proof."
keywords: [n+1 api calls, duplicate api requests, redundant fetch, react re-render storm, api waste, frontend performance AI, MCP server]
sidebar_label: "API Waste Across a Flow"
---

# Finding duplicate, N+1 and computable API calls across a whole flow

Some API waste only shows up across a whole flow. Two examples:

- The header fetches `/api/me` on every page.
- The order list loads the list and then fetches every order again, one at a time.

A cart badge may ask the server for a count that is the sum of a list the page already holds. A table row can re-render forty times a second. None of these is a bug any one page reports, and each one gets past code review.

agnt's `flow` tool (Pro) records the whole flow through the dev proxy: every navigation and every fetch/XHR, with response bodies and the page that made each call. Then it names the waste, with evidence the AI can act on and a second recording to prove the fix.

## Record a flow

```text
flow {action: "start", proxy_id: "dev", name: "checkout-before"}
```

Walk the flow in the browser, or drive it, then:

```text
flow {action: "stop", proxy_id: "dev"}
```

The recording is saved to `.agnt/flows/checkout-before.json`, and the report comes back at once:

```text
Flow "checkout-before": 4 page view(s), 31 API call(s), 48210 bytes, 2140 ms summed request time
4 finding(s):

1. [warning] N+1: 8 per-item calls after GET /api/orders
   avoidable: 8 call(s), 610 ms, 3904 bytes
   - GET /api/orders returned 8 ids in orders[]
   - then 8 × GET /api/orders/{id}/status, each with an id from that list
   - 7 of them started only after the previous one finished (serial)
   fix: Return the fields the page needs inside GET /api/orders …
```

## What it finds

| Finding | Rule |
|---|---|
| **Duplicate call** | The same `GET` answered with a byte-identical body more than once. On one page it is a warning (two components fetch the same thing); across pages it is info (cache it). |
| **N+1** | A list response, then three or more calls on the same page whose ids all came from that list. |
| **Computable call** | A response the page already had: an object found inside an earlier response, or a number equal to an earlier array's length or the sum of one of its fields. |
| **React render storm** | A component rendering 20 or more times in one second. Counted by the free React render tracker. |

The rules are conservative on purpose. A finding is raised only when the evidence can be quoted back:

- A changed body is not a duplicate.
- Detail pages opened one at a time are not an N+1.
- A count of `1` is never attributed to an array.

When the recording hits a size limit, the report shows it as a `LIMIT:` line. The report never analyses less than the flow contained without saying so.

## Prove the fix

After the AI fixes the app, record the same flow again under a new name and compare:

```text
flow {action: "compare", before: "checkout-before", after: "checkout-after"}
```

```text
Flow "checkout-before" → "checkout-after"
  API calls: 31 → 14
  response bytes: 48210 → 30112
  summed request time: 2140 ms → 790 ms
  findings: 4 → 0
  [fixed] N+1: 8 per-item calls after GET /api/orders: 8 → 0
```

## React render storms are free

The render tracker ships in every agnt proxy, licensed or not. Before the app loads, it installs React's DevTools global hook, or wraps the one the React DevTools extension installed. It counts component renders, and it notes renders where nothing changed: props shallow-equal and state the same. It also names the props that changed identity but not value, such as a new arrow function on each render, so the fix (`React.memo` plus `useCallback`) is specific.

```text
proxy {action: "exec", id: "dev", target: "inner", code: "__devtool.react.renders()"}
```

A page without React says `react: "absent"` and why; it never returns an empty success. See also [React re-renders](./react-rerender-debugging-ai.md).

The same observed endpoints feed the [security audit](/features/security-audit), which probes them for common security problems.
