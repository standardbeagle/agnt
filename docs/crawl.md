# Running a model against a web app

Run `agnt crawl run` from the approved project root with the app running under
agnt and its project proxy listening. This uses Pro `whole_site`, Chrome or
Chromium, and statewalk 1.1.0 or later with driver protocol 1. Install with
`dotnet tool install -g Statewalk` or update with `dotnet tool update -g Statewalk`.

```sh
agnt crawl run --model cart --seed 42 --proxy-id shop
```

Repeat `--model` to select several models. With no selection, agnt uses every
`.kdl` file with a matching `.agnt.json` in the configured models directory
(default `models/`). Use `--json` for a machine-readable summary,
`--deadline 300` for the per-request deadline in seconds (300 by default),
and `--no-confirm` to skip confirmation replays.

<!-- When the film is published, add here:
Film: [The order nobody clicked](https://dev.standardbeagle.com/agnt/demos/crawl-cart)
-->

## What happens

1. The CLI checks statewalk's version. The daemon admits one run per project.
   It checks the approved [crawl configuration](configuration.md), loopback
   addresses, project ownership of listeners, credentials, provider URLs and
   sign-in issuer. It probes the listening addresses, pins the upstream
   connections, leases the mocks and checks each provider with a GET canary.
2. A failed check leaves the run **guarded**. The command prints the failed
   checks, marks every model as needing breakable, and ends without starting
   a browser or running scenarios. Use the design library for guarded link
   walks. Even a GET or a same-origin WebSocket can change server state.
3. A **breakable** run starts a fresh browser profile. The guard allows
   the proxy, dev-oidc, project mocks and verified API origins. The browser
   sends the run nonce. The daemon renews the lease every 30 seconds for two
   minutes and watches the receipt every two seconds.
4. For each model, agnt runs `statewalk check`, generates features with
   `statewalk gen`, then runs them with the UI adapter and refusal checks.
   Statewalk starts `agnt crawl driver --run <run_id>`. The driver attaches
   to the daemon and forwards one JSON request at a time. The daemon checks
   bindings against `statewalk contract` at hello.
5. The daemon ends the final scenario, stops Chrome, removes its profile,
   releases the lease and pins, and writes the run record. The CLI prints
   counts, each distinct failure with the steps that reach it, the run ID and
   the seed. Use the same seed to replay mock IDs.

Declaring `breakable true` means the operator considers the environment
disposable and isolated. agnt cannot verify

- server-to-server calls to services that are **not** declared providers;
- credentials the app reads from places other than its env and `.env*` files, such as a secrets manager or a config file;
- a database that is not disposable.

## Bindings

Keep the model and its bindings together in source control. For example,
`models/cart.kdl` could contain the following model.

```kdl
model "cart"
fixture "empty"
actor "buyer" role="customer"
machine "Cart" {
    state "Empty" initial=#true
    state "Full" terminal=#true
    instance "cart"
    action "add" {
        roles "customer"
        move from="Empty" to="Full"
        control "Add" adapter="ui"
    }
}
```

The matching `models/cart.agnt.json` assumes an approved `seed-empty` script
listed in `crawl.seeds`, a declared reset script, and an app that lets an
anonymous buyer add an item.

```json
{
  "version": 1,
  "model": "cart",
  "roles": {"customer": {"persona": "anon"}},
  "fixtures": {"empty": {"seed": "seed-empty", "start": "/cart"}},
  "machines": {
    "Cart": {
      "instances": {"cart": {"scope": "main", "at": "/cart"}},
      "states": {
        "Empty": {"dom": {"route": "/cart", "present": "#empty"}},
        "Full": {"dom": {"present": ".line", "absent": "#empty"}}
      },
      "actions": {
        "add": {"steps": [{"control": "Add", "role": "button"}], "absent_is_refusal": true}
      }
    }
  }
}
```

Every role needs a persona. Bind each machine, state, action and refusal
code or list it in `unbound` with a nonempty reason. Element names take the
forms `Cart`, `Cart.Full`, `Cart.add` and `Cart!sold_out`. Unbound actions
and fixtures return unsupported. Statewalk records an allowed step it
couldn't try as NOT CHECKED. An `exclusions` entry has `item`, `reason`
and an ISO date in `until`. The loader reports problems by JSON path.

### Predicates and values

Each instance can have a CSS `scope`. Without one, selectors use the
document. Multiple scope matches are ambiguous. A state with
`"absent": true` requires a locator and matches when it finds nothing.
States sharing an `observe-as` name share the canonical state's binding.

| Layer | Predicate |
| --- | --- |
| `dom` | All supplied conditions must hold. `route` matches a literal pathname or its normalized template such as `/orders/:id`. `present` and `absent` take one selector or an array. Each must have at least one or zero visible matches respectively. `text` maps selectors to Go regular expressions. At least one visible match per selector must match its expression. |
| `beacon` | A state name for the newest beacon in this document. |
| `redux`, `xstate` | An adapter object with a `path` and one of `eq`, `ne`, `in` (a list) or `exists`. JSON paths use `$` for the root, `@` for the instance, `.name`, `[n]` and `['key']`. Declare adapters in the crawl block. |

Only DOM supplies data in C2. Missing layers never match. The evidence
records why. Each observation reads the page in one snapshot. Zero or
multiple matching states yield `?unmatched` or `?ambiguous`. Statewalk
reports a state mismatch. Check the evidence before drawing a conclusion
about the product.

Machine `fields` and `reports` map names to sources such as
`{"dom":{"text":"#total","parse":"money-minor"}}`. The first visible
match supplies the text. Parsers are `int`, `minutes` (H:MM),
`money-minor` (decimal price in minor units) and `string`. Unparseable
fields are omitted. Reports go in the action's done reply. The contract
omits report declarations, so report bindings get structural validation only.

### Action steps

| Key | Operation | Limit |
| --- | --- | --- |
| `control` | Click by accessible name and optional `role` within the scope. | 10 s for enabled |
| `fill` | Find a field by selector or accessible label, clear it and type `value`. | 10 s |
| `select` | Choose `option` by visible text or value. | 10 s |
| `check`, `uncheck` | Set a checkbox by selector or accessible label. | 10 s |
| `press` | Send a key such as `Enter` to the focused element. | 10 s |
| `navigate` | Load a same-origin path. | 15 s |
| `open_link` | Supply an object with `to`, `subject`, `link` and `as`. | 30 s |
| `wait_idle` | Use `{"wait_idle":true}`. Wait for no fetch or XHR in flight and 500 ms without DOM mutations. | 30 s |

Placeholders resolve just before a step or return navigation. A missing
value is a driver fault. Use `{{test.stripe.card_visa}}` for published
sandbox values, `{{persona.member.email}}` for persona claims,
`{{run.run_id}}` or `{{run.seed}}` for this run and `{{args.quantity}}`
for a declared parameter. For example,
`{{mockcall.stripe.POST /v1/payment_intents.$.metadata.order}}` reads the
newest matching recorded request. Paths may contain `:id` segments. The
body may be JSON or form data with bracket keys like `metadata[order]`.

`open_link` needs an outbox. It takes the newest matching message since
reset, matches the recipient and subject, and requires exactly one link
whose path starts with `link`. A scanner sends HEAD then GET without
cookies. Use `anon` for cleared state or a persona name to sign in first.

### Scenario lifecycle

Before the first scenario the daemon checks the receipt, runs the reset
hook and resets mocks to the run seed. Each reset records the outbox cursor
and mock time, clears browser storage, runs the fixture seed within
`seed-timeout` and loads `start` signed out. Scripts must exit zero. After
loading a page the driver waits, for up to 10 seconds, until no request is in
flight and the page has not changed for 500 ms.

The first actor action and each change of persona clear storage. For a
signed-in role the driver posts the persona and client to dev-oidc, follows
login and clicks `persona-login-click` if needed. With several dev-oidc clients, set the top-level
`client` in the bindings to the app’s client ID.
The browser fetches `persona-check` with credentials. A signed-in persona
needs HTTP 200 and a matching top-level JSON `email`. Anonymous access needs
401 or 403, or 200 with a missing, null or empty email. A `no-sign-in` app
can omit the check for anonymous access. Failed proof faults the action.
The driver returns to `at`, the last observed URL or the fixture start.

Before clicking, the driver must identify exactly one state. A missing or
ambiguous control faults the step. A disabled control or a missing control
with `absent_is_refusal` gives an uncoded refusal. A missing field counts as a
missing control. For an initial probe
with no predicted changes, if the first control is missing or disabled
after lazy sign-in, the driver returns to the signed-out fixture before
statewalk checks for changes. A newly matching machine `refusals` DOM
predicate gives its code. An alert rendered by a new document counts
as new evidence even if the previous document showed the same alert.
The driver polls predicted states for up to 30 seconds.
Empty predictions and self-loops wait for quiet.
A settle timeout returns done so the next observation can show the mismatch.
Each service in `providers` must receive a new call during the action.

Environment actions skip UI preconditions. Bind one `mock` operation
(`event` or `playbook` with `service` and `name`, or `fault` with `service`
and `spec`) or a `clock` with a service and optional default duration.
Clock steps advance only mock time. Use fixed ISO durations such as
`P7D` or `PT36H`. Fractions round up to whole seconds. A named instant
such as `"instants":{"deadline":{"after_reset":"P7D"}}` advances only the
remaining time, never backwards. App timers and cron jobs stay unchanged.

The next reset, bye or END closes the open scenario, even after a failed
step. Confirmation replays count as separate scenarios. The reset hook
gets its own 120 seconds, followed by the mock reset. Only a successful
close publishes staged captures. A changed receipt, live credential hit,
guard stop, lost lease, missing provider call or failed reset stops the run
and prevents further publication. Idle runs end after 600 seconds by default.
Daemon shutdown also closes runs and refuses new ones. All resets then share
30 seconds instead of 120 each. A reset hook that takes longer gets SIGTERM and
the `graceful-timeout` to end. `run.json` then has a failed `reset` check that
says it was cut off, and the app may not be reset. The mock reset still runs.

## Output and exit codes

Under `.agnt/crawl/runs/<run_id>/` look for

- `run.json` with checks, seed, stop reason, numbered scenarios, path steps,
  stages, observations and published captures.
- `features/<model>/` with generated transition, pair and refusal scenarios.
- `<model>.run.json`, `<model>.coverage.json` and `<model>.junit.xml` with
  statewalk results, coverage and JUnit output.
- `captures/captures.json` with keys, machines, states, personas, fixtures,
  routes and PNG filenames. The newest capture per target key wins. A
  screenshot requires agreement with a prediction. The contract omits
  instance initial states, so an observe before the first expect for that
  instance stages nothing.
- `profile/` only while Chrome is running.

The CLI prints each distinct failure once, with the number of scenarios it
failed and the fewest steps any of them took to it. `--json` has the same list
under `models[].failures`.

```text
data-mismatch in 2 scenario(s): the observed data differs from the model
  1. add cart by buyer
  2. undo cart by buyer
  cart.total: expected 1900, observed 1400
```

Statewalk reports passed, failed, error and not-checked scenarios, failure
paths and replay results, plus transition, pair and refusal coverage. The
summary includes transitions without a UI surface. C2 uses these interim
exit codes. C4 will refine the CI rules.

| Exit | Meaning |
| --- | --- |
| 2 | Driver error, invalid input, statewalk setup or invocation error |
| 1 | Scenario failure, check violation or stopped run |
| 3 | Guarded, no bound models, missing transition, or a refusal other than covered or no_route |
| 0 | None of the above |
