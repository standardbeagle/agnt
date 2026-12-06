---
sidebar_position: 1
---

# Architecture

agnt follows a five-layer architecture designed for performance, reliability, and extensibility.

## How agnt fits the loop

Every agnt workflow is the same loop: your AI coding assistant builds something that looks done, a defect shows only in a live browser or under a hard edge case, agnt finds it with a named check, your AI fixes it from structured evidence, and agnt re-runs the same check to verify the fix on the real page. The layers below map onto that loop:

| Step | What does it | Where |
|---|---|---|
| Observe the live page and build output | The reverse proxy (traffic, injected `__devtool` runtime) and the process manager (dev-server output) | `internal/proxy/`, `go-cli-server/process` |
| Find the defect with a named check | Layout diagnostics, design and performance audits, chaos, responsive mode, design and sketch mode, run in the page or the proxy | `internal/proxy/scripts/` |
| Hand the evidence to your AI | The incident inbox (pull with `get_incidents`, pushed as one digest), MCP tools, and `agnt run`'s terminal injection | `internal/incident/`, `internal/tools/`, `internal/overlay/` |
| Verify the fix | The same check re-run after a reload; incident cards that turn "Verified fixed" only after a reload or code change | `internal/proxy/scripts/`, `internal/daemon/` |

The [demos](/demos) show this loop end to end, recorded through the real daemon and proxy.

## System Overview

```
┌─────────────────────────────────────────────────────────────┐
│                     AI Assistant                             │
│                   (Claude, Cursor)                           │
└─────────────────────────────────────────────────────────────┘
                              │
                         MCP Protocol
                           (stdio)
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                      agnt                                    │
│  ┌─────────────────────────────────────────────────────────┐│
│  │                    MCP Tools Layer                       ││
│  │ run │ proc │ proxy │ proxylog │ get_incidents │ ...      ││
│  └─────────────────────────────────────────────────────────┘│
│  ┌─────────────────────────────────────────────────────────┐│
│  │                       Daemon Layer                       ││
│  │   background service │ persistent state │ socket IPC     ││
│  └─────────────────────────────────────────────────────────┘│
│  ┌─────────────────────────────────────────────────────────┐│
│  │                      Protocol Layer                      ││
│  │            text-based IPC commands/responses             ││
│  └─────────────────────────────────────────────────────────┘│
│  ┌─────────────────────────────────────────────────────────┐│
│  │                  Business Logic Layer                    ││
│  │ ProjectDetector │ ProcessMgr │ ProxyManager │ Incidents  ││
│  └─────────────────────────────────────────────────────────┘│
│  ┌─────────────────────────────────────────────────────────┐│
│  │                   Infrastructure Layer                   ││
│  │          RingBuffer │ TrafficLogger │ PageTracker        ││
│  └─────────────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────┘
                              │
              ┌───────────────┼───────────────┐
              │               │               │
              ▼               ▼               ▼
         OS Processes    HTTP Traffic    Dev Server
```

The daemon is a long-running background service that outlives any single
client session — processes and proxies survive client disconnects. Clients
(the MCP server, `agnt run`) talk to it over a text-based socket protocol.

## Layer Responsibilities

### MCP Tools Layer

Location: `internal/tools/`

Handles:
- MCP protocol communication
- JSON schema validation
- Input/output serialization
- Error formatting for MCP clients

Each tool is a thin wrapper that:
1. Validates input against JSON schema
2. Delegates to business logic
3. Formats response for MCP protocol

```go
// Example: detect tool handler
func handleDetect(input DetectInput) (*mcp.CallToolResult, DetectOutput, error) {
    // Delegate to ProjectDetector
    info, err := detector.Detect(input.Path)

    // Return MCP-formatted result
    return formatResult(info, err)
}
```

### Daemon Layer

Location: `internal/daemon/`

A persistent background service that outlives client sessions. It owns process
and proxy lifecycles, caches state, runs the event/alert system, and serves
clients over socket IPC. Its in-memory state is a cache — the OS is always the
source of truth, reconciled on session connect and periodically.

### Protocol Layer

Location: `internal/protocol/`

A text-based IPC protocol of commands and responses. Because `agnt run` and
`agnt mcp` are separate processes, they communicate with the daemon through
this protocol rather than in-process calls.

### Business Logic Layer

Location: `internal/project/`, `internal/proxy/`, `internal/incident/`, and the vendored `github.com/standardbeagle/go-cli-server/process` module (there is no `internal/process`)

Contains the core functionality:

| Package | Responsibility |
|---------|---------------|
| `project` | Project type detection, command mapping |
| `go-cli-server/process` | Process lifecycle, output capture, graceful shutdown |
| `proxy` | HTTP proxying, traffic logging, JS injection, chaos |
| `incident` | Normalizes browser errors, HTTP failures, crashes and chaos findings into one deduplicated, per-session inbox: the only path by which alerts reach your AI |

This layer is independent of MCP - it can be used programmatically.

### Infrastructure Layer

Location: `go-cli-server/process/ringbuf.go`, `internal/proxy/logger.go`

Provides low-level utilities:

- **RingBuffer** - Thread-safe circular buffer for output capture
- **TrafficLogger** - Circular buffer for HTTP traffic
- **PageTracker** - Groups requests by page session

## Key Design Decisions

### Lock-Free Concurrency

agnt uses lock-free data structures wherever possible:

```go
// ProcessManager uses sync.Map and atomics
type ProcessManager struct {
    processes    sync.Map           // Lock-free process registry
    activeCount  atomic.Int64       // Atomic counter
    shuttingDown atomic.Bool        // Atomic shutdown flag
}
```

Benefits:
- No mutex contention under load
- Excellent concurrent read performance
- Simple reasoning about correctness

See [Lock-Free Design](/concepts/lock-free-design) for details.

### Bounded Memory

All buffers have fixed sizes:

| Buffer | Default Size | Purpose |
|--------|-------------|---------|
| Process output | 256KB per stream | Prevent memory exhaustion |
| Traffic log | 1000 entries | Bound log storage |
| Page sessions | 100 sessions | Limit active tracking |

When buffers fill, oldest data is discarded. This ensures predictable memory usage regardless of process output or traffic volume.

### Graceful Degradation

The system handles failures gracefully:

- **Process crashes**: Detected by monitor goroutine, state updated
- **Proxy crashes**: Auto-restart (max 5/minute)
- **WebSocket disconnect**: Frontend auto-reconnects with backoff
- **JS injection failure**: Page loads normally without instrumentation

### Stdio Transport

MCP communication uses stdio (stdin/stdout):

```
AI Assistant ←──stdin/stdout──→ agnt
                                     │
                                     └──→ stderr (logs)
```

This is the MCP standard for local tools. All logging goes to stderr to avoid corrupting the MCP protocol stream.

## Component Interactions

### Process Lifecycle

```
run {script_name: "dev"}
         │
         ▼
    ProcessManager
         │
    ┌────┴────┐
    │ Register │ (sync.Map)
    └────┬────┘
         │
    ┌────┴────┐
    │  Start  │ (exec.Command)
    └────┬────┘
         │
    ┌────┴────┐
    │ Monitor │ (goroutine)
    └────┬────┘
         │
         ▼
    State: Running
         │
         ▼
    (process completes)
         │
         ▼
    State: Stopped
```

### Proxy Traffic Flow

```
Browser Request
      │
      ▼
┌──────────────┐
│   Proxy      │─────────────────────┐
│ (hash port,  │                     │
│  10000-60000)│                     │
└─────┬────────┘                      │
      │                              ▼
      │ (forward)             TrafficLogger
      │                       (capture req/res)
      ▼
┌─────────────┐
│ Dev Server  │
│ (port 3000) │
└─────┬───────┘
      │
      │ (response)
      ▼
┌─────────────┐
│  Injector   │ (add JS to HTML)
└─────┬───────┘
      │
      ▼
    Browser
      │
      │ (WebSocket)
      ▼
┌─────────────┐
│ Metrics WS  │ (errors, perf)
└─────────────┘
```

### Page Session Tracking

```
HTML Request ───────────────────────► Create Session
                                            │
Resource Request (JS, CSS, img) ────────────┤
                                            │
WebSocket: Error ───────────────────────────┤
                                            │
WebSocket: Performance ─────────────────────┤
                                            │
                                            ▼
                                      Page Session
                                    (grouped view)
```

## Extension Points

### Adding New Project Types

1. Add detection logic to `internal/project/detector.go`
2. Add default commands to `internal/project/commands.go`
3. Update `detect` tool to handle new type

### Adding New MCP Tools

1. Create handler in `internal/tools/`
2. Define input/output structs with JSON schema tags
3. Register in `RegisterDaemonTools` (`internal/tools/daemon_tools.go`)

### Adding New Diagnostics

1. Add the function to an injected script under `internal/proxy/scripts/` and expose it on `window.__devtool` in `api.js` (`internal/proxy/injector.go` assembles the bundle)
2. Implement in frontend API style (return `{error: ...}` on failure)
3. Document in frontend API reference

## Configuration

Daemon-level process manager settings are wired in `cmd/agnt/daemon.go`:

```go
ManagerConfig{
    DefaultTimeout:    settings.DefaultTimeout,
    MaxOutputBuffer:   settings.MaxOutputBuffer,  // per-stream output ring
    GracefulTimeout:   settings.GracefulTimeout,  // SIGTERM grace before SIGKILL
    HealthCheckPeriod: 10 * time.Second,          // zombie detection
}
```

Per-project behavior — scripts, proxies, hooks, alerts — is configured through
the `.agnt.kdl` file in your project root. See the
[.agnt.kdl Configuration](/agnt-kdl) reference for the full schema.

## Error Handling

MCP tools return errors in the response, not as Go errors:

```go
// Bad: returns Go error
return nil, output, fmt.Errorf("process not found")

// Good: returns MCP error result
return &mcp.CallToolResult{IsError: true}, output, nil
```

This lets your AI read the error and act on it.

## Next Steps

- Learn about [Lock-Free Design](/concepts/lock-free-design)
- Understand [Graceful Shutdown](/concepts/graceful-shutdown)
