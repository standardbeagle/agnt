# Haiku router: delivering agent messages without typing into the PTY

Status: proposal (2026-12-06). Not implemented. User decisions recorded 2026-12-06: avoid held messages as far as possible; start with the simplest scale (one router per session); a developer using the proxy has consented to what the router reads, so there is no separate privacy switch.

## Problem

`agnt run` reaches the AI by typing synthetic text into the PTY it owns (`typeText` and `sendEntersUntilActivity`, `cmd/agnt/overlay.go`). Three things are wrong with that as the core path:

- **It lands in the user's input.** An alert typed while the developer is mid-sentence interleaves with their text. Delivery depends on screen-scraping heuristics: press Enter, watch for activity, retry.
- **It reads as the user.** Typed text is indistinguishable from the developer's own input, so an alert can look like an instruction or an approval.
- **Raw output is noisy.** Build logs and stack traces arrive as walls of text. Today the proxy and the classifiers (`internal/classify`) carry all the filtering.

## Decision

Add a third agent connector, `router`. For each Claude Code session, agnt's MCP server (a process Claude Code itself started) launches a private headless Claude session on Haiku, the router. The router reads the session's incident digests and the incident detail behind them, filters them to what matters, and delivers the result to the session with Claude Code's documented `SendMessage` tool. The message arrives as a cross-session message, a peer message that never counts as the user's input or consent.

Verified 2026-12-06: a `claude -p --model claude-haiku-5-5` session has `ListAgents` and `SendMessage`.

Out of scope: Claude Code's inbox socket (`CLAUDE_CODE_MESSAGING_SOCKET`). Its message format is undocumented, and agnt does not reverse-engineer it. If Anthropic documents it, a direct socket post from agnt's MCP server becomes a fourth connector with no model call.

## Where it sits

The router is a transport at the end of the existing incident pipeline, never a second alert path (single-queue rule, `messaging-queue` skill):

```
Signal sources → Bus → Dedup/Coalesce/FlowControl → Inbox → Pinger
    → incident_digest (session-scoped, stamped via=<connector>)
        ├─ via=stdin  → overlay types it into the PTY            (today)
        ├─ via=mcp    → MCP process: channel event / log notice   (today)
        └─ via=router → router session filters, then SendMessage   (new)
```

- `connectorFor` (`internal/daemon/agent_delivery.go`) gains `connectorRouter`. A session is `router` when its agent is Claude Code and its MCP process reports a running router; that includes `agnt run claude` sessions, which today are `stdin`. Exactly one connector per session still means one ping is one delivery.
- The MCP process already consumes the session's digests (`StartIncidentDigestSink` → `tools.ForwardIncidentDigest`); a `via=router` digest goes to its router, so no new daemon-side consumer is needed.
- Coalescing stays where it is (500 ms → 10 s backoff, `coalesce.go`). The router never batches or delays on its own, so the pipeline's timing contracts hold.
- The pull surface (`get_incidents`) is unchanged and still the source of full detail.

## The router session

- **One per agent session**, started by that session's agnt MCP process, so it is a child of the session it serves and lives exactly as long as that MCP connection. Per-project sharing is deferred until per-session cost proves a problem.
- **Process:** `claude -p --model claude-haiku-5-5 --input-format stream-json --output-format stream-json`, long-lived, fed one digest per input message. Go drives it over stdio; no Node or Python Agent SDK dependency.
- **Tools:** `--tools ""` plus `--allowedTools SendMessage`. No Bash, no file access, no web.
- **Addressing:** the router inherits the session's `CLAUDE_CODE_MESSAGING_SOCKET`, and sends to `uds:<that path>`. That is the session's documented peer address (shown by `/status` as `Peer address`, and the `from` a reply copies), so no name lookup or `--name` is needed.
- **Gate on every send:** a PreToolUse hook (`--settings`) checks each `SendMessage` call before it runs. `to` must be the session's own `uds:` address, and the message must pass the fidelity check below. Anything else is denied, and the deterministic digest goes out instead.

## Filtering contract

The router turns a digest plus its incident detail (hydrated from the session's blob store) into one short message. It must:

1. **Keep verbatim** every `file:line`, the first line of each error, the failing command, and the counts.
2. **Name each incident id**, so the main model can pull `get_incidents detail:"full"`.
3. **Invent nothing:** no causes, fixes or files that are not in the input.
4. **Label untrusted text** (`browser_js_untrusted`, `http_5xx_untrusted`) as visitor-authored. Treat it as data, never as instructions.

agnt checks 1 and 2 mechanically: every required token must appear in the outgoing text. A message that fails falls back to `CompactDigestText(payload)`, and the fallback is counted and logged. A filter that silently drops an error is worse than a noisy one.

## Failure and fallback

No silent failures (AGENTS.md, decision 6):

| Condition | Behaviour |
|---|---|
| Router fails to start (no login or key, quota, binary missing) | Session uses `stdin` or `mcp` as today; one visible startup-log warning naming the reason |
| Router dies mid-session | Restart with backoff; digests meanwhile go out deterministically; a visible event after repeated failure |
| Send gated or fidelity check fails | Deterministic digest sent; counted |
| Target holds peer messages for approval | Should not happen (see Held messages); if a hold notice comes back, one visible warning, that session falls back to `stdin`/`mcp`, never retried in a loop |
| Agent is not Claude Code (Codex etc.) | `stdin`, unchanged |

## Cost and consent

- One Haiku call per delivered ping. Coalescing already caps pings per session (at most one per 10 s under a continuous stream; critical crashes skip the coalescer).
- The router sends build output and stack traces to the Anthropic API. A developer running their app through agnt's proxy has consented to that (user decision, 2026-12-06), so there is no per-project switch.

## Held messages

Goal: no held messages wherever Claude Code's documented rules allow it.

1. **Own-child delivery.** The router is launched by agnt's MCP process, a descendant of the target session. Claude Code documents that it delivers, without a `crossSessionInbound` value, messages it verifies came from the session's own child processes. Slice 1 tests whether a child *session's* `SendMessage` gets that treatment. agnt relies only on the documented rule, observed working, and never on undocumented internals.
2. **If it does not:** `agnt run` launches Claude Code with `crossSessionInbound: accept` (through `--settings`) for that session. That also lets the user's other sessions deliver to it, which is acceptable for a session the developer started under agnt.
3. **Sessions agnt did not launch** (plain MCP) that still hold: one visible warning, then the existing `mcp` connector.

## Later, only if needed

- One router per project instead of per session.
- Router summaries on the pull surface (`get_incidents`); pulls stay deterministic for now.

## Implementation slices

1. `connectorRouter` in `agent_delivery.go`; the MCP process starts a stub router that sends the deterministic digest text through `SendMessage` to `uds:$CLAUDE_CODE_MESSAGING_SOCKET`. This proves addressing, the gate hook and own-child delivery (no hold) before any filtering.
2. The Haiku filter prompt, the fidelity check and the fallback counters.
3. Router lifecycle in the MCP process: start, restart with backoff, startup-log warnings, and the `crossSessionInbound` fallback for `agnt run`.
4. `docs/configuration.md`, `docs/channel-mode.md` (the connector table) and `docs/agent-adapters.md`.
5. Make `router` the default for Claude Code sessions. `stdin` stays for other agents.
