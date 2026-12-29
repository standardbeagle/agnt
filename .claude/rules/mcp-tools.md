---
paths:
  - "internal/tools/**"
---

# MCP tools

Per-tool parameters and output formats: `docs/mcp-tools.md`. Session scoping of each verb: `daemon-architecture.md` § Tool session-scoping.

## Handler contract

- Input/Output structs carry JSON schema tags; handlers return `(*mcp.CallToolResult, OutputStruct, error)`.
- Report failures as `CallToolResult{IsError: true}`, never as a Go error.
- Tool names match `^[a-zA-Z0-9_-]{1,128}$`. Transport is stdio only, so log to stderr (or `debug.Log`) and never to stdout.
- A `jsonschema` tag is the whole description. Its first token must not contain `=`, or `AddTool` panics and takes down the MCP server at startup.
- Tools use IPC (`DaemonTools`) for daemon operations. There is no in-process fallback for those operations.
- Query and list tools default to the caller's project. Gated tools expose the same optional `global *bool` (pinned by `TestGatedMCPTools_ExposeGlobalFlagUniformly`).
- When the daemon already knows the valid values (sessions, ids), return them as candidates instead of an error that sends the caller off to find them.

## Tool inventory

Use the [tool catalog](../../docs/mcp-tools.md#tool-catalog). `TestMCPToolInventory` checks it and the MCP `Instructions` against `tools/list` from `cmd/agnt/serve.go` (`newMCPServer`, including `RegisterDaemonTools`). Update both when adding a tool.

`get_incidents` is the only incident pull surface. `channel_reply` requires channel mode and its reply tool. `replaytest`, `flow` and `design_library` register even without a Pro license; gating happens at call time.

`replaytest` uses daemon IPC for proxy capture (`record`, `stop`, `cancel`). The MCP server owns the local scenario store: `stop` saves there, `list`, `show`, `edit`, `undo`, `explore` and `refine` use it, and `replay` and `compare` drive headless Chrome from it.
