# replaytest

`replaytest` records a browser session through the daemon's proxy. The proxy
recorder keeps decoded documents and API responses. The traffic log supplies
interactions and cross-origin captures. If the recorder is unavailable or lost,
`stop` warns and uses the log alone. Its HTTP entries keep up to 10 KB per body
and supply no documents.

On replay, a Go replay server intercepts headless Chrome requests through the
Chrome DevTools Protocol (CDP) Fetch domain. It answers data requests from the
recording. If the scenario contains any documents, it matches document requests
too. A missing match never falls back to the network.

Static assets load live, as do documents when the scenario has none. Set
`base_url` to fetch those files from another server for the app's origin.
Files from other origins still load from their original URLs.

To replay scenarios in a build job, use `agnt ci run` ([ci.md](ci.md)).

`stop`, `cancel`, `undo`, `list` and `show` are free: what a license started
can always be ended and saved. Other actions require Pro (`advanced_testing`).

## Actions

| Action | License | Status | Description |
|--------|---------|--------|-------------|
| `list` | free | works | List scenarios in `.agnt/replaytests/`. |
| `show` | free | works | Return the scenario JSON in `report` and its recording keys in `keys`. |
| `record` | advanced_testing | works | Start recording `name` on a running `proxy_id`. |
| `stop` | free | works | Finalize the recording into `.agnt/replaytests/<name>.json`. A scenario it replaces is kept for `undo`. |
| `cancel` | free | works | Discard an open recording without saving. |
| `edit` | advanced_testing | works | Apply operations to a scenario or save a named variant. |
| `undo` | free | works | Swap the current and previous versions. Repeat to redo. |
| `refine` | advanced_testing | works (needs key) | LLM-assisted scenario cleanup. Requires `ANTHROPIC_API_KEY` or `CLAUDE_KEY` at runtime. |
| `replay` | advanced_testing | works | Run the steps in headless Chrome and check the DOM. Optionally run a fuzz preset too. |
| `compare` | advanced_testing | works | Compare timings and failures across repeated live and replay runs. |
| `explore` | advanced_testing | works | Return exploration seeds from the recorded navigations. |

## Scenario files

Scenarios and reports live under the project:

- `.agnt/replaytests/<name>.json` — the scenario (recorded requests/responses + assertions).
- `.agnt/replaytests/<name>.report.json` — the most recent run report.
- `.agnt/replaytests/<name>.compare.json` — the latest saved comparison.
- `.agnt/replaytests/<name>.prev.json` — one version for `undo`, replaced on the next edit, stop or undo.

If a scenario is recorded again, edited, refined, undone or removed while `replay`, `compare` or
`refine` runs on it, that action saves nothing over it, fails and says so: run it again. A change to
nothing but the DOM baselines does not fail a `replay` or `compare`: two replays of a new scenario at
once both report their result, and the baseline of the first one to finish is kept. Two agnt MCP
servers working in the same directory check for each other's changes too, but do not lock each other
out while saving.

## Fuzz presets

`replay` can apply a fuzz preset to mutate recorded responses before serving
them:

| Preset | Effect |
|--------|--------|
| `empty_array` | Replace array payloads with `[]`. |
| `http_error` | Return an HTTP error status instead of the recorded 2xx. |
| `truncated_json` | Cut the JSON body short. |
| `null_fields` | Null out object fields. |
| `reordered` | Reverse a top-level array. |
| `type_flip` | Flip value types (string↔number, etc.). |
