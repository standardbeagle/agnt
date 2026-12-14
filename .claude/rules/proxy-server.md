---
paths:
  - "internal/proxy/**"
  - "internal/daemon/hub_stream.go"
  - "internal/daemon/hub_proxy*.go"
---

# Reverse proxy

`ProxyServer` (`internal/proxy/server.go`) wraps `httputil.ReverseProxy`. It forwards and logs traffic, injects JS into `text/html` responses only, serves the frontend WebSocket at `/__devtool_metrics`, and runs `proxy exec` browser control.

- The default port is hash-derived from the project, so it is stable (10000–60000). Check `listen_addr` in the response for the port actually bound.
- `/__devtool_metrics` is reserved and shadows any backend route with the same path.
- Auto-restart is capped at 5 per minute.
- JS injection fails silently on malformed HTML.
- `Create()` on an existing id returns `ErrProxyExists`.
- `TrafficLogger` (`logger.go`) is a 1000-entry circular buffer with 16 log types. It caps request and response bodies at 10KB, reports overflow in the stats `dropped` count, and feeds the StreamEvents hub through `onLogEntry`.
  - Its `ErrorsOnly` filter also drops diagnostic warnings; use an explicit `Types` filter instead.
- A `replay_capture` entry (`LogTypeReplayCapture`) is a cross-origin response the page reported while a `replaytest` recording had capture on. It carries up to 32 KB of body, is accepted only from a trusted connection, and never reaches the channel or the incident pipeline. `HTTPLogEntry.ResponseBodyIncomplete` marks a body the 10KB cap cut or a binary body that was skipped.
- A flow recording (`flow_recorder.go`, the Pro `flow` tool) is a separate per-proxy store beside the traffic log. It is off by default, holds one recording at a time, and has its own counted caps: 3000 calls, 512 KB per body, 8 MB of bodies in all. It is never fed from the 10KB-capped log.
- A replay recording (`replay_recorder.go`, `replaytest record`/`stop`, IPC `REPLAY-START`/`REPLAY-STOP`) is another separate per-proxy store. It keeps the upstream's response before `modifyResponse` changes it, decoded, for documents and API/data calls only (`ClassifyReplayCall`), never agnt's chrome shell; caps 3000 calls, 2 MB per body, 8 MB in all. While it runs, conditional request headers are stripped so the upstream answers with a body.
- A UI inventory recording (`inventory_recorder.go`, the Pro `inventory` tool and the panel's Tools menu) is a fourth per-proxy store: opaque page measurements from trusted connections, caps 500 captures, 256 KB each, 8 MB in all. Both surfaces stop it through `ProxyServer.StopInventory`; the licence gate for the panel path is `InventoryBackend.Authorize`.
- The StreamEvents hub (`internal/daemon/hub_stream.go`) registers `StreamSink`s with type/proxy/process/severity/grep filters and a 30s keepalive.
- Browser toasts are not the agent queue. A `LogCustom` warn never reaches the agent (use `LogDiagnostic`), and toasts are never auto-mirrored to the agent, which would loop `channel_reply` and hook echoes.
- The upstream request is built by `ReverseProxy.Rewrite`, never the deprecated `Director` (a client can strip `Director`-set headers by naming them in `Connection`). Header rewrites (`Origin`, `Referer`, `Host`) apply only to the value the proxy itself introduced; see `publish-security-review-lessons.md` §15.
