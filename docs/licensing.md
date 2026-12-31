# agnt Pro licensing

A license is checked on the machine, offline. agnt contacts the license service only when a person runs `agnt license redeem` or `agnt license refresh`.

Code: `internal/license/` and `cmd/agnt/license.go`. Service design: `docs/design/2026-12-09-license-service.md`.

## Using a license

```bash
agnt license redeem <code>       # a team seat or a trial, with the code from the claim link
agnt activate <key | file | ->   # a license you were given, such as a seat's file for an air-gapped machine
agnt license refresh [id]        # fetch a seat's next license after a renewal
agnt license status              # what is in use, what else is saved, and what to do next
agnt license use <id>            # switch to a saved license
agnt license deactivate [--all]  # remove the license in use; --all removes the saved ones too
```

**One license is in use, and none is lost.** A better license stays in use when another one is activated or redeemed. Better means that it still works, and works longer or includes something the new one does not. A paid license that still works always wins over a trial. The license not in use is saved, and the command says how to switch. `agnt activate --replace` uses the new one whatever is installed.

**A refresh follows the team's plan.** When the new license of a seat includes less, agnt uses it, says what is missing, and keeps the old one. It never installs one that ends sooner, except a paid license in place of a trial.

**`redeem` works once per code.** agnt checks that it can save before it sends the code, and saves the seat before it installs the license. If anything goes wrong after that, `agnt license refresh <seat>` finishes the job without a new code.

## States

| State | When | Pro works |
|---|---|---|
| `missing` | nothing is installed | no |
| `invalid` | the license does not verify here; the message says why | no |
| `valid` | before the expiry | yes |
| `grace` | after the expiry, within the license's grace | yes, with a notice on every call |
| `expired` | after that | no |

The license states its own grace in `grace_days`, a whole number from 0 to 14. Without the field it is 14 days, or none for a trial.

Seat licenses give notice in their last 10 days, and trials in their last 3, at most once a day per agnt process.

A refusal names the cause and the next step. The sentences are in `internal/license/problem.go`:

| Cause | What it says to do |
|---|---|
| the clock is more than a day behind the license's issue date | set the clock; nothing is wrong with the license |
| signed in a way this version does not know | upgrade agnt |
| the signing key was withdrawn | `agnt license refresh <seat>`, or a new file from the team's admin |
| made for a release that had the old root key, on one with a new root key | get a new license; nothing was deleted |
| damaged text | copy it again in one piece |
| the file cannot be read | make it readable |

The clock of the machine is trusted. Turning it back makes an ended license work again; agnt does not guard against that, because it asks nobody.

## What needs a license

| Capability | Pro | Always free |
|---|---|---|
| `advanced_testing` | `replaytest` record, replay, compare, refine, explore, edit; `mocks` run and fault, and its events `redeliver`, `webhooks_hold`, `webhooks_release` and `advance_time`; the Pro mock services; `agnt ci run` | `replaytest` list, show, stop, cancel, undo; the other `mocks` actions; the basic Stripe, email and SMS mocks; your own mocks |
| `whole_site` | `flow` start and status; `crawl` verify; `design_library` crawl of a whole site and record of the pages a person walks (both need `component_extract` too) | `flow` stop, list, report, compare; `crawl` check |
| `component_extract` | the design library | one component with its states and fonts; stop, list and compare; summary and export of a saved library. Without a license `status` says only that a recording runs, and on which proxy |
| `analysis_report` | nothing asks for it yet | |

Ending a recording or a crawl never needs a license, and what a license made stays readable after it ends. Nothing on disk is deleted because a license ended.

Work is not lost by ending it. A crawl that brings no new state results keeps the last ones and says that they are from an earlier crawl; a whole crawl that finds no component with states drops them. `replaytest` stop keeps the recording it replaces, and `undo` restores it. A flow recording that could not be saved waits for the next `stop`.

Tools ask `license.Manager.Check(capability)` through `proGate` in `internal/tools/pro_gate.go`, so every refusal reads the same. The daemon checks again on its socket.

## Team CI key

A team CI key lets a build job run `agnt ci run` ([ci.md](ci.md)) without a seat. It is an ordinary signed license with the one capability `ci_run`, no seat, and the usual expiry and grace.

- `agnt ci run` reads it from `AGNT_CI_LICENSE` and takes it as `advanced_testing` for that run (`CheckCI` in `internal/license/ci.go`). Every other check refuses it, also when it lists more capabilities. Older versions of agnt do not know `ci_run` and grant nothing for it.
- `agnt activate` refuses it. Neither the key nor whom it is for is printed.
- It cannot be withdrawn by itself, only with the key that signed it, so give it a short term.

`agnt license issue --caps ci_run` signs one by hand.

## The license file

A license is an [`lk`](https://github.com/hyperboloide/lk) blob: a gob of JSON data and an ECDSA P-384 signature over its SHA-256, in base32. Its text is at most 32768 characters.

| Field | Meaning |
|---|---|
| `email`, `customer_id`, `plan` | who it is for; `plan` `trial` is a free trial |
| `issued_at`, `expiry`, `grace_days` | its term |
| `capabilities` | what it grants |
| `team_id`, `seat_id` | the seat, for licenses from the service |
| `key_id`, `key_cert` | the key that signed it, and the root's certificate for that key |
| `revocations`, `keep` | news about withdrawn keys, and the hashes of this seat's older licenses that keep working |

Older versions of agnt ignore fields they do not know. A new rule that restricts a license therefore needs a new certificate version.

Files, under `$XDG_STATE_HOME/agnt` (default `~/.local/state/agnt`), readable only by the user:

| File | Holds |
|---|---|
| `license.lk` | the license in use |
| `licenses/<id>.lk` | saved licenses |
| `licenses/seat-<hash>.json` | the token that refreshes a redeemed seat |
| `license.device` | the same from older versions, which kept one record; read, never written |
| `revocations.json` | what this machine knows of withdrawn keys; `deactivate` leaves it |
| `license.lock` | held while a command changes the files above |

## Keys

- **Root keys** sign offline. Their public halves are in `internal/license/pubkey.b32`, one per line, with an optional name. Several can be accepted at once. Removing a line stops every license that key signed.
- **The service's key** signs day to day. agnt does not contain it. Each license carries a certificate for it, signed by a root key, which limits how late its licenses may end and how long they may run. A new service key needs no agnt release. There is one certificate per key, never a second for the same public key.
- **The dev key** is trusted only by dev builds (`scripts/dev-license.sh`).

**Withdrawing a service key.** The root signs a numbered notice of the withdrawn serials. It reaches a machine in a release (`internal/license/revoked/`) or inside a new license, never by a call of agnt's own. Licenses the key really sold keep working when a list on the machine holds their hash. A release that withdraws a key without the list of its licenses does not start.

Formats are described in `internal/license/keycert.go` and `revocation.go`, and pinned by the test vectors in `internal/license/testdata/`.

## Selling

`internal/license/sales.go` has two settings:

- `SalesOpen` is off. While it is off, no message links to the trial or pricing pages.
- `SupportAddress` is empty. Messages name it once it is set.

The tests fail when `SalesOpen` is on while the old root key is still in `pubkey.b32` or `SupportAddress` is empty.

## For the operator

```bash
agnt license keygen              # a key pair, for tests and setup
agnt license issue --key-file <file> --email a@example.com --days 365 [--grace-days 0] [--plan team]
```

`issue` signs by hand with a root key. The private key stays offline and is never committed.

## Tests

```bash
go test ./internal/license
go test -tags agntdev ./internal/license
```

They make their own keys and use a temporary state directory.
