# Walkthrough: replaytest — test a product list in Chrome

## What it is

`replaytest` records a session through the proxy. Start `record`, use the app,
then call `stop` to save the scenario. See [all actions](../replaytest.md#actions).

During replay a Go server intercepts requests through the Chrome DevTools
Protocol (CDP). It serves recorded API responses and documents. Chrome loads
static assets live. If the scenario has no documents, it loads those live too.

## Real-world scenario

You are refactoring a `ProductList` component. The staging backend is down for
maintenance, but you have a previously recorded `product-list` scenario. You
want to check the refactor against the recorded API and see whether the
component handles an empty product array.

## Step by step

> **Prerequisites**: Run from the project with `agnt run` or pass `directory`.
> Actions other than `stop`, `cancel`, `undo`, `list` and `show` require Pro (`advanced_testing`).

### 1. List available scenarios (free, no license)

```
replaytest {action:"list"}
```

Expected output:

```json
{ "scenarios": ["checkout", "product-list"], "success": true }
```

The scenario store is scoped to the caller's session project directory unless
you pass an explicit `directory`.

### 2. Inspect the scenario (free)

```
replaytest {action:"show", name:"product-list"}
```

Expected output: `report` carries the scenario JSON — its `base_url`, ordered
`steps` (navigate / interaction steps), and the auto-captured `assertions` with
their `mask` flags.

### 3. Replay the baseline

```
replaytest {action:"replay", name:"product-list"}
```

Headless Chrome runs the steps and checks assertions. Keep the front end
reachable. To serve the refactored build locally, pass `base_url` on both
replays. It redirects live assets and documents from the app's origin only.

Expected output:

```json
{
  "report": "{\"scenario\":\"product-list\",\"seeds\":[{\"preset\":\"baseline\",\"passed\":true}],\"crashes\":null}",
  "success": true
}
```

`success` mirrors `report.Passed()`.

### 4. Fuzz with the `empty_array` preset

```
replaytest {action:"replay", name:"product-list", preset:"empty_array"}
```

`replay` always runs the baseline **and** the requested preset, so you get both
lanes in one report. The `empty_array` mutation rewrites the recorded
list-endpoint responses to `[]`. If `ProductList` reads `products[0].name`
without checking for an empty list, look for the error in `crashes`.

### 5. Explore — fan out breadth coverage

```
replaytest {action:"explore", name:"product-list", explore_agents:4}
```

`explore` returns seeds based on the scenario's navigation steps. Run each
seed separately. The tool does not start browsers.

```json
{
  "seeds": [
    {"index":0, "route":"/products"},
    {"index":1, "route":"/products/1"},
    {"index":2, "route":"/products"},
    {"index":3, "route":"/products/1"}
  ],
  "success": true,
  "message": "computed 4 exploration seed(s); dispatch one browser-debugger subagent per seed, then feed crashes/new assertions back via refine"
}
```

### 6. Refine — mask volatile assertions with an LLM

```
replaytest {action:"refine", name:"product-list"}
```

`refine` asks an LLM to set `mask:true` on auto-captured assertions whose
expected value is volatile across runs (timestamps, counts, ids, dates) and keep
the stable, high-signal ones. It uses the in-process Anthropic provider, which
reads `ANTHROPIC_API_KEY` or `CLAUDE_KEY` from the MCP server's environment.

With a key present, it rewrites and re-saves the scenario, returning the refined
JSON in `report`.
