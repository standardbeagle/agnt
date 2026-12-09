# Public Walkthrough Publishing

Operator guide for publishing a walkthrough as an anonymous, token-gated public
webapp. Covers `agnt publish serve`, secure defaults, live-upstream proxying, the
publish lifecycle (create / rotate / revoke), anonymous feedback, and incident
response.

- **Security spec (normative):** [`design/2026-07-13-public-walkthrough-publish-security.md`](design/2026-07-13-public-walkthrough-publish-security.md)
  — the threat model, security invariants (INV-1..INV-15; INV-6 retired), the
  concrete limits table, and the endpoint matrix. This guide summarizes what
  **ships today** and points at the spec for the full contract; it does not
  restate it.
- **MCP tool surface:** [`mcp-tools.md` → `publish` Tool](mcp-tools.md#publish-tool)
- **Config surface:** [`configuration.md` → Public Walkthrough Feedback](configuration.md#public-walkthrough-feedback-internalconfigfeedbackgo-feedback-in-the-global-configkdl)

**Four things that will bite you — read these before you hand out a link:**

1. A share that proxies a live upstream serves its document, CSS, images, and
   fonts — but **never its JavaScript**, by design and permanently. A
   client-rendered site will therefore still look empty (§9).
2. **One malformed `*.json` aborts the whole `agnt publish serve` run** — valid
   siblings are not published (§2).
3. **Restarting `serve` rotates every token by default**, so links from the
   previous run go dead. Control this with `--rotate-on-resume=yes|no|fail` (§2).
4. Shares created by `serve` live in a **separate store from the daemon's**, but
   they are no longer invisible: `publish list` surfaces the serve store and its
   location, and `agnt publish feedback` reads its viewer feedback (§2).

---

## 1. Two planes, secure by default

Publishing splits into two disjoint planes that never overlap:

| Plane | Who | How reached | What it can do |
|-------|-----|-------------|----------------|
| **Control plane** | trusted publisher (you) | local dev session, the `publish` MCP tool, project-scoped | create / status / list / revoke / rotate / read feedback |
| **Public plane** | anonymous viewer | share token in a URL path (`/s/{token}`) | read the artifact, read variants/walkthrough JSON, POST one feedback row |

**Secure defaults — nothing is exposed until you opt in:**

- **No public port is auto-bound.** The token-gated public handler is always
  *built* inside the daemon (so `publish feedback` reads work), but a dedicated
  public HTTP listener is stood up **only** when you set the `AGNT_PUBLIC_ADDR`
  environment variable. Without it, there is no public network surface.
  (`cmd/agnt/daemon.go`, `internal/daemon/publish_public.go:startPublicListener`.)
- **Token is 256-bit CSPRNG, returned once, hashed at rest.** `create`/`rotate`
  return the plaintext token exactly once; the store persists only `sha256(token)`
  and verifies with a constant-time compare. Plaintext never touches disk, logs,
  or events.
- **Deny-by-default routes.** The public handler serves *only* the routes in the
  endpoint matrix below; every other path — including the entire dev
  `/__devtool/*` control surface — is `403`/`404`. The dev control surface is not
  registered on the public handler at all, so it is structurally unreachable, not
  merely guarded (INV-1 / INV-2, `internal/proxy/public_routes.go`).
- **Redacted logs.** Only a token hash prefix (`hash[:8]`) ever appears in status
  output, arrival events, or logs.

---

## 2. Quick start: `agnt publish serve`

Serve a folder of walkthrough JSON files behind public share URLs, re-publishing
on edit. This is the path to reach for when you want a link to hand someone; the
`publish` MCP tool is the programmatic control plane (§6).

```sh
agnt publish serve --dir ./walkthroughs
agnt publish serve --dir ./walkthroughs --addr 127.0.0.1:9000
agnt publish serve --dir ./walkthroughs --tunnel cloudflare
```

| Flag | Default | Meaning |
|------|---------|---------|
| `--dir` | *(required)* | directory of `*.json` walkthroughs to publish |
| `--addr` | `127.0.0.1:8899` | local listen address for the public plane. Loopback by default; reach it from elsewhere with `--tunnel`. An address with no host (`:9000`) or `0.0.0.0` binds **every** interface — LAN-reachable with no tunnel — and prints a warning |
| `--tunnel` | *(none)* | expose it: `cloudflare` \| `ngrok` \| `tailscale` |
| `--store` | per-folder dir under the user cache | share-store directory |
| `--rotate-on-resume` | `yes` | on resume, when a prior run's token is unrecoverable: `yes` (rotate + reprint, old links die) \| `no` (keep old links working, don't reprint) \| `fail` (refuse to start) |

A bad `--tunnel` or `--rotate-on-resume` value is rejected **before** anything
binds or publishes, so a typo fails immediately rather than after the folder is
already live.

### What you will see

`serve` prints the **full public URL** of every share — origin included, not the
bare `/s/{token}` path the MCP control plane returns:

```
publish serve: watching /home/you/walkthroughs, listening on http://127.0.0.1:8899
publish serve: share store /home/you/.cache/agnt/publish-serve/<hash>/shares
publish serve: feedback store /home/you/.cache/agnt/publish-serve/<hash>/feedback (read it with: agnt publish feedback --dir /home/you/walkthroughs)
publish serve: 2 share(s) at http://127.0.0.1:8899
  cart.json  "Checkout tour"  http://127.0.0.1:8899/s/<token>
  login.json  "Login tour"  http://127.0.0.1:8899/s/<token>
```

The store paths are printed on boot so they are discoverable without reading
source — `serve` keeps its own store, so these lines are the pointer to where
shares and viewer feedback actually live.

A wildcard bind is reported as `127.0.0.1` — `http://:8899` is not a URL anyone
can open. With `--tunnel`, the whole list is **reprinted against the tunnel
origin** the moment the tunnel comes up, so you copy the externally reachable URL
rather than assembling it yourself. Editing a file reprints the list too.

**The URL is the credential.** There is no second gate; treat the printed line
like a password.

### What will bite you

- **One `serve` per folder.** A running `serve` holds an OS lock
  (`serve.lock`) on its store; a second `serve` on the same `--dir` (or
  `--store`) refuses to start and names the store. Each run keeps its own
  in-memory copy of authoritative on-disk records, so two of them would
  overwrite each other's feedback and rotate tokens out from under each other.
  The lock is released by the OS when the process exits, so a crash leaves
  nothing to clean up. Reading with `agnt publish feedback` while `serve` runs
  is fine — that command opens the store read-only and writes nothing.
- **Rate limits and tunnels.** Limits are per client address (§8, §11). Behind
  a tunnel every viewer's TCP peer is the tunnel agent on loopback, so they
  would all share one bucket. With `--tunnel`, `serve` instead keys on the
  address its own tunnel reports — only once that tunnel is up, and only for
  requests whose peer is loopback (the local tunnel agent). Anything else,
  including a request that reaches a wide `--addr` bind directly, is keyed on
  the TCP peer whatever headers it carries.

  | `--tunnel` | Client address taken from |
  |---|---|
  | `cloudflare` | `CF-Connecting-IP`, which Cloudflare's edge sets and overwrites |
  | `ngrok`, `tailscale` | the **rightmost** entry of `X-Forwarded-For` — the one the tunnel set. Both overwrite a viewer-sent `X-Forwarded-For`; an agent that appended instead would put the viewer's value to the *left*, where it is never read |

  If the header is missing, or the value does not parse as an IP address, the
  TCP peer is used; a malformed rightmost entry is not skipped in favour of the
  entry before it.

  **What was checked against live tunnels (2026-10-13).** Cloudflare quick
  tunnel: `CF-Connecting-IP` is the true client, and a viewer-sent
  `CF-Connecting-IP` is refused at Cloudflare's edge before it reaches the
  origin. `tailscale serve`: `X-Forwarded-For` is the true tailnet client and a
  viewer-sent value is overwritten, so the rightmost entry is the true client.
  `ngrok http` (3.39, free domain): the same — `X-Forwarded-For` is the true
  client and a viewer-sent value is overwritten. (ngrok passes a viewer-sent
  `X-Real-Ip` and `X-Forwarded-Host` through; neither is read.)

  **Stated residual: the daemon's `AGNT_PUBLIC_ADDR` listener always keys on the
  TCP peer.** It starts no tunnel of its own, so it has no hop whose header it
  can trust, and there is deliberately no "trusted proxy" setting. Behind a
  tunnel or reverse proxy you run yourself, every viewer is that proxy's
  address: they share one per-client bucket, and the per-share aggregate bucket
  is the effective bound.
- **One invalid `*.json` aborts the entire run and names the file.** Valid siblings
  are *not* published. This is deliberate and load-bearing, not strictness for its
  own sake: a publish pass ends by reconciling deletions, which **revokes** every
  file-backed share whose file is absent from the set it is handed — so a partial
  set is indistinguishable from "those files were deleted". Refusing to ever
  produce a partial set is what stops a transient read error from mass-revoking
  live shares. An unreadable directory is likewise an error, never an empty folder.
  While the run is up, a failing re-publish keeps the **previous** published state
  serving and retries on the next change.
- **A directory that goes empty is confirmed across two polls before anything is
  revoked.** `os.ReadDir` on a transiently-unmounted `/mnt` mount succeeds with
  zero entries — indistinguishable from "the operator deleted every file", which
  would mass-revoke every live share irreversibly. So an `N>0 → 0` transition is
  **held** for one poll and only revoked if the *second* consecutive read is also
  empty. A genuine delete-everything still converges one poll later; a transient
  empty read (a mount blipping) costs nothing. Deleting a single file among others
  still revokes it promptly — only the transition to *zero* files waits. The
  "second consecutive empty read" is counted **per drop**: a `/mnt` mount that
  drops and remounts heals to a byte-identical listing (the files' name, size, and
  mtime are untouched), which the change detector sees as *unchanged* and any
  non-empty read — including that unchanged fast path — resets the empty-hold
  counter. So a mount that flaps twice is two independent single-empty reads, each
  held; it never accumulates into a false "second consecutive empty". An empty
  `--dir` **at startup refuses to serve** rather than publish nothing, so a
  mis-pointed or transiently-unmounted directory cannot mass-revoke a prior run's
  shares on the way up.
- **Restarting `serve` rotates the previous run's tokens by default.** The store
  keeps only `sha256(token)`, so a resumed run cannot reprint the old URLs.
  `--rotate-on-resume` controls what happens, and the notice is a loud, distinct
  block with a count and explicit "viewers now get a 404" wording:

  ```
  publish serve: RESUME — rotated 2 share(s) recovered from an earlier run.
    The earlier run's plaintext tokens are unrecoverable (only sha256 is stored),
    so any URL you shared from that run now returns 404 to its viewers.
    Fresh URLs for these files are listed below:
      cart.json
      login.json
  ```

  - `yes` *(default)* — rotate and reprint fresh URLs; the old links die.
  - `no` — keep the old tokens. The store still verifies them, so links you
    already shared **keep working**; this run just cannot reprint them (rotate to
    mint a fresh printable one). The least-destructive option.
  - `fail` — refuse to start, so a scripted/CI invocation cannot silently
    invalidate live links (the consent-flag principle from remote bootstrap).
- **`serve` uses its own store, not the daemon's.** It lives under
  `<user cache>/agnt/publish-serve/<hash-of-dir>/{shares,feedback}` — deliberately
  outside the served folder, where a record would be picked up as a walkthrough on
  the next pass. Two writers on authoritative on-disk records is the failure this
  avoids, so the daemon never writes into a serve store. It is **read** from,
  though: the `publish` MCP tool's `list` action enumerates serve stores under the
  cache and reports each one's location and served folder, and viewer feedback a
  serve run captured is readable with `agnt publish feedback --dir <folder>` (or
  `--store <dir>`). The store paths are also printed on boot. Nothing about a
  serve store is invisible; it is simply owned by `serve`, not the daemon.
- **The watcher polls as well as watching.** `fsnotify` is the promptness path; a
  metadata poll (3s locally, 500ms for a `/mnt/<drive>` DrvFS path under WSL) is
  the correctness path, because WSL DrvFS/9P notifications are unreliable.

---

## 3. The served folder: one JSON file per walkthrough

Every `*.json` file directly in `--dir` is loaded as **one** walkthrough,
strict-decoded and fully validated. Subdirectories and non-`.json` files are
ignored. Publish and print order is filename-sorted, so it is stable across runs.

Each file is a `PublishedWalkthrough`:

```json
{
  "version": "v1",
  "id": "checkout",
  "title": "Checkout tour",
  "upstream": { "url": "https://shop.example.com/cart" },
  "steps": [ { "…": "…" } ],
  "variantSet": { "…": "…" }
}
```

- `upstream` is **optional**. Present → that live origin is proxied (§9). Absent →
  a self-contained artifact.
- `variantSet` is optional, and its ops may carry raw CSS/HTML from your authored
  revision (INV-6 is retired). **`addScript` is refused**, both a `code` body and
  a `src` URL, at publish and when a stored share is loaded: a published
  walkthrough carries the mandatory disclosure indicator, and an authored script
  running in the badge's own realm can defeat it (INV-14; see §9a). Raw CSS/HTML
  is unaffected — it cannot hide the indicator (CSP + closed shadow root, §9b).
- Validation failures name the file. See the spec's limits table (§5) for the size
  and selector-grammar bounds. Bounds the spec table does not carry: at most
  **256 ops per variant**, a whole artifact of at most **1 MiB** (canonical
  JSON), `setAttribute` names under `aria-*`/`data-*` limited to 128 bytes of
  `[A-Za-z0-9_.-]` (a name padded with whitespace is refused), and a share's
  revision history kept to its newest 100 entries. A `wait` step on
  `element-present` / `element-visible` must name a selector.

---

## 4. Token-per-file stability (INV-15)

Two different keys are at work here, and keeping them apart is the whole feature:
a share is **identified** by **(owner, filename)**, while a content digest
**identifies one revision inside** that share. So the filename owns the URL and
the digest owns the version:

| You do this | What happens to the URL |
|---|---|
| **First publish** of a filename | mints a share; the token is printed |
| **Edit** the file | new immutable revision under the **same token** — the link you already sent keeps working and now shows the update. The revision's `script-src` hash set is recomputed; the token is *not* rotated as a side effect |
| **Save with no change** | no-op; no new revision |
| **Delete** the file | that share is **revoked** immediately and irreversibly. Every other share is untouched |
| **Rename** the file | delete plus add: the old name is revoked, the new name mints a **fresh** share with a fresh token |
| **Restore a deleted filename** | a fresh share with a fresh token. A revoked token is never resurrected (INV-4) |
| **Restart `serve`** | tokens rotate by default (`--rotate-on-resume=yes`); `no` keeps the old links working, `fail` refuses to start — see §2 |

A token is never valid for a file it was not minted for, and the store survives
daemon/`serve` restart (INV-8).

That split is load-bearing, because collapsing it was a real defect once: a share
must be **resolved** by (owner, filename), never by content digest. A digest is a
fine dedup/versioning key, but it is not an *identity* — keying a read by it made
two projects publishing byte-identical content collide, leaking one project's
viewer feedback into the other's read
(`.claude/rules/publish-security-review-lessons.md` §2).

---

## 5. Public plane vs. the dev tunnel / proxy

The public publish plane is a **different `http.Handler`** from the dev reverse
proxy — not the dev proxy with auth bolted on. Concretely:

| | Dev proxy / tunnel | Public publish plane |
|---|---|---|
| Handler | `internal/proxy/server.go` mux | `internal/proxy/public_routes.go` (`PublicHandler`) |
| Injected bundle | full dev instrumentation (`__devtool` API, WS, exec, audits) | **stripped `RolePublic` bundle** — the mandatory demo indicator (§9b) + player + variant cycler + feedback widget + boot glue, nothing else |
| Control surface | present (metrics WS, proxy exec, `__devtool/*`) | **absent** — never registered, `403`/`404` |
| Session scope | resolves a project scope | resolves **no** scope; a token maps to an immutable revision, never a project (INV-1) |
| Listener | dev proxy port(s) | separate, **opt-in** listener (`AGNT_PUBLIC_ADDR`, or `agnt publish serve`) |
| Upstream | live reverse-proxies a dev-server origin, **subresources and all** | live-proxies the document **plus its CSS/images/fonts** — each through the INV-13 origin guard, each bound to that share by an HMAC, JS excluded by design — for a share that names an upstream; see §9 |

---

## 6. Publish lifecycle

All lifecycle actions go through the `publish` MCP tool (control plane). Full
per-action reference: [`mcp-tools.md`](mcp-tools.md#publish-tool).

```
publish {action: "create", walkthrough: {...}}   // -> id + token (SHOWN ONCE) + /s/{token}
publish {action: "create", walkthrough: {...}, upstream: "https://shop.example.com/cart"}
publish {action: "list"}                          // this project's shares (no tokens; not serve's — §2)
publish {action: "status", id: "<share-id>"}      // state + hash prefix; never the token
publish {action: "rotate", id: "<share-id>"}      // new token SHOWN ONCE; old token dies now
publish {action: "revoke", id: "<share-id>"}      // kills every route immediately
```

### create → share

`create` validates the walkthrough JSON, mints a share, and returns:

```
Share <share-id>
  token (SHOWN ONCE — save it now): <43-char base64url token>
  url: /s/<token>
  digest: <content digest>
```

- The **token is shown exactly once.** It is never stored plaintext, never
  re-derivable, and never returned by `status`/`list`. Save it now — a lost token
  cannot be recovered, only `rotate`d.
- Share it as the full public URL: `https://<your-public-host>/s/<token>`.
  (The `url` field is the relative path; prepend your public origin. `agnt publish
  serve` prints the full URL for you — §2.)

### token handling

| Concern | Rule |
|---------|------|
| Where the token appears | `create` / `rotate` output **only**. Never in `status`, `list`, `feedback`, logs, or events. |
| Correlation | `status`/`list` show `token_hash_prefix` (≤8 hex) — use it to match a share to a log line. |
| Lost token | You cannot recover it. `rotate` to mint a fresh one; the old one dies immediately. |
| Rotation | `rotate` issues a new token and invalidates the old hash in the same write. In-flight requests bearing the old token `404` at once. |

### revoke / rotate

- **`revoke`** tombstones the share, killing the subresource route with it —
  the token check runs before any of them. `GET /s/{token}`, `/variants.json`,
  `/walkthrough.json`, and `POST /s/{token}/feedback` **all `404` atomically** —
  no grace window, no cache that outlives revoke (INV-4). The share stays visible
  in `list` marked `revoked` for audit.
- **`rotate`** keeps the share alive but swaps the token. Use it when a token may
  have leaked but you still want the share up.

---

## 7. Public endpoint matrix (what a viewer can reach)

Served only when the daemon has `AGNT_PUBLIC_ADDR` set, or while `agnt publish
serve` is running (same `PublicHandler`). Token is in the **path segment**
(never a query string — query strings leak via `Referer` and proxy logs).

| Route | Methods | Serves |
|-------|---------|--------|
| `GET /s/{token}` | GET, HEAD | Artifact HTML shell; loads only the `RolePublic` bundle |
| `GET /s/{token}/variants.json` | GET, HEAD | Immutable published variant-set snapshot |
| `GET /s/{token}/sub?u=…&d=…&sig=…` | GET, HEAD | One CSS/image/font subresource of a proxied upstream, fetched through the INV-13 guard. Serves **only** references the daemon minted for this share **at its current revision** (HMAC-bound to share, revision, URL and depth); anything else — including a reference from before the share was edited — 404s without opening a socket |
| `GET /s/{token}/walkthrough.json` | GET, HEAD | Immutable published walkthrough script |
| `POST /s/{token}/feedback` | POST | Appends one anonymous feedback row (`application/json` only) |
| `GET /__devtool/inject.<hash>.js` | GET | The content-addressed `RolePublic` bundle (the only permitted `/__devtool` path) |
| **everything else** | any | `403` (known dev-control path) / `404` (unknown) |

- An invalid, revoked, or unknown token returns `404` for **every** sub-route —
  no existence oracle, no timing leak beyond the constant-time compare.
- Wrong method on a valid route returns `405` with an `Allow` header (only after a
  valid token, so it is not an enumeration oracle).
- Feedback content-type must be `application/json` (`415` otherwise); over-cap
  body is `413`; rate-limited is `429`; otherwise-invalid is `422`; no feedback
  store is `503`. The store check, a declared `Content-Length` over the cap, and
  the rate limit are all decided **before** the body is read.
- **`HEAD` on a proxied share makes no upstream request.** `HEAD /s/{token}`
  returns the policy headers and `Content-Type`; `HEAD /s/{token}/sub?…`
  returns the policy headers once the reference verifies. Neither carries
  `Content-Length`, which is only knowable by fetching.
- **Every request is rate-limited per client before the token is checked**
  (2400/min, burst 4096 — a flood bound, far above any per-share budget), so
  the `403`/`404` paths, the bundle asset, and token guessing are capped too.
  Over it: `429`.

### Response headers (public plane, `writeHeaders`)

| Header | Value |
|--------|-------|
| `Content-Security-Policy` | `default-src 'self'; script-src 'sha256-<bundle>'; style-src 'self' ['nonce-<n>' \| 'unsafe-inline']; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `no-referrer` (token path never leaks to third-party subresource hosts) |
| `X-Content-Type-Options` | `nosniff` |
| `Cache-Control` (artifact/JSON) | `public, max-age=0, must-revalidate` (so revoke takes effect immediately) |
| `Cache-Control` (feedback) | `no-store` |
| `Set-Cookie` / `Access-Control-Allow-Origin` | **never** (deleted wholesale) |

No `unsafe-eval` anywhere, and no `unsafe-inline` in `script-src` on any
response (INV-11 / INV-12). `style-src` carries at most **one** source beyond
`'self'`, and which one depends on the response: the self-contained shell's
per-response `'nonce-<n>'`, or `'unsafe-inline'` on the proxied live-upstream
document alone (INV-18, 2026-08-19) so the upstream's own inline styles apply.
Every other response — JSON, feedback, refusals, subresources — is bare `'self'`.
The fetch-governing directives never vary. Three details bite in practice:

- **`script-src` is exactly one hash source — the bundle's — on every response.
  `'self'` is deliberately absent.** Source expressions are a union, so `'self'`
  would authorise every same-origin script URL and make the bundle pin inert.
  The bundle is authorised by its hash plus a matching `integrity=` attribute on
  its `<script src>`. Do not "restore" `'self'`.
- **No revision widens `script-src`.** It used to gain one `'sha256-…'` per
  authored `addScript` body in the served revision. That term is gone: authored
  script is refused at publish and at load (INV-14, §9a), so there is nothing a
  revision could be entitled to run, and the header code has no per-revision
  input at all.
- **The `style-src` nonce exists only on the self-contained path.** The proxied-
  upstream response emits no inline `<style>` of ours and therefore passes an
  empty nonce, so that response authorises **no** inline style at all — see §9.

---

## 8. Feedback: limits, retention, storage, restart

Anonymous feedback is **data, never a command** (INV-7): a viewer's `POST` appends
one inert, size-capped row to a write-only sink. It cannot mutate the walkthrough,
the variant set, or the token, and it cannot read anything back.

### What a visitor sees

Every share whose walkthrough loads shows a **Feedback** button (top right) on
both artifact paths. It opens a small form — a message, an optional 1–5 rating —
and posts `{message, rating?, stepId?, at}` to `POST /s/{token}/feedback`; the
step the visitor is on rides along as `stepId`. The widget offers 1–5; the
**server accepts an integer rating 0–5** (the range the bundle's `submit` API
validates), and refuses a submission that carries neither a non-blank message
nor a rating (`422`). The form reports sending,
success, and failure in place: a `429`, `413`, `503`, a revoked link (`404`), or
a network error each tell the visitor what happened and keep their text for a
retry.

There is **no per-share switch**: the route exists for every live token, so the
widget does too. It is absent only where the walkthrough itself did not load
(revoked or unknown link, failed fetch, no steps). While the walkthrough card is
open it traps keyboard focus, so a keyboard user reaches the button after closing
the card with `Escape`.

### Limits (spec §5 defaults)

| Limit | Default | KDL key |
|-------|---------|---------|
| Feedback rate | 10 req/min per **(share, client)** | `rate-per-minute` |
| Burst | 5 | `burst` |
| Per-share aggregate | 6× the two rows above (60 req/min, burst 30), across all clients | *(derived; no key)* |
| Max feedback body | 4096 bytes | `max-body-bytes` |
| Retention (rows) | 500 rows per share, oldest evicted | `max-rows-per-share` |
| Retention (age) | 90 days | `retention-days` |

Retention is **500 rows OR 90 days, whichever comes first**, applied on load and
on every read as well as on submission — so lowering either limit takes effect
without waiting for new feedback. These limits are configurable and honored by
the live limiter — see [`configuration.md`](configuration.md#public-walkthrough-feedback-internalconfigfeedbackgo-feedback-in-the-global-configkdl).

**What "client" means.** IPv4: the address. IPv6: the **/64** — one subscriber
is routinely delegated a whole /64, so keying on the full address would give
every rotated source address a fresh bucket. The address is the TCP peer unless
`serve --tunnel` is resolving it from its own tunnel's header (§2). The per-client bucket is
charged first, then the per-share aggregate: one client can draw only its own
rate from the aggregate, so it takes more than six clients to exhaust a share.

**Paging.** `publish feedback` pages by cursor. A cursor whose row has since
been evicted is an **error** (restart from the first page), not a silent restart
that would hand back rows you already have.

### Storage & restart

- Feedback persists in a **durable on-disk store** —
  `~/.local/state/devtool-mcp/feedback` (or `$XDG_STATE_HOME/devtool-mcp/feedback`).
  Published shares persist in the sibling `.../devtool-mcp/publish` store. Both are
  **authoritative on-disk records, not caches** — a deliberate departure from the
  daemon's usual in-memory-is-cache model (spec Deviations #1).
- Published shares and feedback **survive daemon restart** (INV-8). Restart the
  daemon and an un-revoked share still serves; its feedback is intact.
- **Publish-store corruption fails loud and closed.** If the publish store fails
  to load, the daemon emits `publish_store_load_failed`, does not build the public
  handler, and therefore skips the public listener. Publish control operations
  are unavailable; no share is served as an empty or partial artifact.
- **Feedback-store corruption fails loud but leaves publishing active.** If the
  feedback store fails to load, the daemon emits `feedback_store_load_failed`
  but still builds the public handler and starts the configured listener. Existing
  shares remain available. Feedback POSTs are **refused with `503 feedback
  unavailable`** — no sink is attached, and the route does not acknowledge a
  submission it cannot store; the widget tells the visitor and keeps their text.
  Control-plane feedback reads return an empty result (`rows: []`, empty cursor,
  zero totals) until the store is repaired and the daemon restarted.
- **Owner-scoped read.** Read feedback only via the control plane:
  `publish {action: "feedback", id: "<share-id>"}`. Ownership is enforced
  daemon-side (a share from another project reports not-found — no cross-project
  leak). Row bodies are **raw and inert** — escape before rendering as HTML.

### Arrival events

On a successful feedback append, the daemon emits a **counts-only, project-scoped**
arrival event to the owning project's dev/agent surface — carrying `share_id`,
`revision_id`, `total`, `dropped`, and a static remediation hint, and **never** the
token or the body. Subscribers on other projects never receive it.

In [channel mode](channel-mode.md) the agent is told as it happens: the arrival is
forwarded whatever the channel's `severity`, with the `share_id` to read the rows by
(`publish {action: "feedback", id}`).

---

## 9. Live upstream proxying — and the limitation that will bite you first

A published walkthrough may name a **live third-party origin** it is a demo of.
`serveArtifact` (`internal/proxy/public_routes.go`) branches on it:

| Revision | `/s/{token}` serves |
|---|---|
| `upstream.url` set | that origin's **document**, fetched through the INV-13 guard (§9a), with the `RolePublic` bundle spliced in |
| no upstream | the **self-contained shell** — steps + variant set from the immutable revision, no outbound fetch at all |

Name one either way (they must agree, or `create` refuses):

```
publish {action: "create", walkthrough: {...}, upstream: "https://shop.example.com/cart"}
publish {action: "create", walkthrough: {..., "upstream": {"url": "https://shop.example.com/cart"}}}
```

### READ THIS FIRST: a proxied demo renders styled, but its scripts never run

Both halves of the old "renders unstyled" gap closed on 2026-08-19; what remains
excluded is deliberate and permanent. Concretely:

1. **CSS, images, and fonts load, through a guarded subresource route.** The
   daemon rewrites the references it finds in the fetched document (and in
   fetched stylesheets) to `/s/{token}/sub?…`, and serves each one from `'self'`
   after fetching it through the **same** origin guard as the document. Only
   references the daemon itself minted are servable — each carries an HMAC bound
   to that share and that nesting depth — so the route cannot be pointed at a URL
   of a viewer's choosing.
2. **The upstream's inline styles are authorised.** The proxied artifact document
   is the one response whose `style-src` is `'self' 'unsafe-inline'`, so its own
   `<style>` blocks and `style=` attributes apply.

**Upstream JavaScript still does not run, and that will not change.** `script-src`
is hash-sources-only, so proxied script would be bytes nothing can execute;
`<script src>` references are deliberately left pointing at the upstream rather
than rewritten. A demo of a site whose content is client-rendered will therefore
still look empty — for those, publish a self-contained artifact.

Four further limits, stated rather than discovered:

- **SVG is refused** along with HTML and JS. It is a document format that can
  carry script and style, not an image for this purpose.
- **`srcset` and `<picture>` references are not rewritten**; they fail under CSP
  as before. `<link rel=stylesheet|icon>`, `<img src>`, and `url()`/`@import`
  (in inline `<style>` and in fetched CSS) are.
- **Bounds:** 2 MiB per subresource (refused, never truncated), 64 distinct
  references per document or stylesheet (the excess is left exactly as the
  upstream wrote it), and a nesting depth of 2 — document → CSS → font/image. A
  stylesheet reached at that depth still serves; only the chain stops.
- **A daemon restart invalidates outstanding subresource URLs, and so does
  editing the share.** Each reference is bound to the revision it was minted
  for, so after an edit — in particular one that points the share at a different
  upstream — the old revision's references 404. Either way the artifact
  revalidates on its next load and the fresh document carries freshly signed
  references — a repaint, not an error you need to act on.
- **References are decoded the way a browser decodes them.** An attribute value
  is read with the HTML attribute rule, so `?w=100&timestamp=5` stays exactly
  that (the text rule would turn `&times` into `×`); a URL inside CSS is taken
  verbatim. Only an attribute named exactly `src` / `href` is rewritten —
  `data-src` is not.
- **Any upstream `<meta http-equiv="Content-Security-Policy">` is removed.** The
  response header policy replaces the upstream's policy wholesale (below); a
  meta policy is the same policy by another transport.

### What else the proxied path does

- **No viewer data reaches the upstream.** The outbound request is built from
  nothing but the published URL — no `Cookie`, no `Referer` (which would carry the
  share token, INV-9), no `X-Forwarded-*`, no session scope (INV-1).
- **Not one upstream response header is copied.** Every header is composed
  wholesale by `writeHeaders`, so a hostile origin's cookies, CORS grants, and CSP
  cannot reach a viewer.
- **CSP is a wholesale replace, now load-bearing rather than defensive.** INV-11 /
  INV-12 activated with this epic: `Header.Del` the upstream
  `Content-Security-Policy` **and** `Content-Security-Policy-Report-Only`, then
  `Header.Set` ours. A merge would preserve a hostile upstream's `script-src
  'unsafe-inline'` — which is exactly what the dev proxy's `stripFrameDenyHeaders`
  strip-merge does, and why that path must never be reused here.
- **A refusal is a loud `502 upstream unavailable`, never a fallback.** A share
  that names an upstream is a demo *of* that upstream; quietly serving the
  self-contained shell in its place would be a silent failure, not degradation.
  The guard's verdict goes to the debug log, never to the viewer.
- **Revoke still beats the fetch.** The token is verified before either branch, so
  a revoked share `404`s before any outbound request is made (INV-4).

Fetch bounds — each one **refuses**, never truncates or serves a partial:

| Bound | Value |
|---|---|
| Scheme | `https:` only |
| Document size | 4 MiB (tighter than the dev plane's 16 MiB — this path is driven by anonymous requests) |
| Redirect hops | 5, then fail closed |
| Whole fetch (chain included) | 15s; 5s per TCP connect; up to 3 of the host's guard-validated addresses tried per hop |
| Concurrent upstream fetches, whole plane | 32; a request waits up to 5s for a slot, then `503` |
| Upstream status | must be `200` |
| Upstream content type | must be HTML — anything else is refused rather than relayed |

### The self-contained path (unchanged)

The shell carries **no inline script** (the CSP forbids one) and inlines neither
the token nor the walkthrough. Startup is owned by `public-boot.js`: it reads the
share token from `window.location`, fetches `/s/{token}/walkthrough.json`
same-origin, calls `__walkthroughViewer.create(...).start()`, and then mounts
the feedback widget (§8). It is
double-gated — on the `RolePublic`-only version marker and on the `/s/{token}`
route shape — so it ships inert in every dev bundle. A revoked/unknown token, a
network failure, or a step-less artifact renders a plain text notice rather than
leaving the visitor on a blank page; revoked and unknown are deliberately
indistinguishable in that message (no existence oracle).

---

## 9a. Upstream origin allowlist (SSRF / open-relay hygiene, INV-13)

Proxying a publisher-named origin makes the daemon fetch an arbitrary URL and hand
back the bytes. Unconstrained, that is a relay into whatever network the daemon can
see — your LAN, a CI runner's VPC, a cloud instance's metadata service. That fetch
is therefore guarded (`internal/publish/ssrf.go`, spec §4a). The public plane
makes exactly two kinds of outbound fetch — the upstream document and the
subresources that document names (`/s/{token}/sub`, §9) — and both go through
the one guarded walk. See the scope note below before assuming it covers
anything else.

**Refused, loudly, before any socket opens:** loopback, RFC1918 (`10/8`,
`172.16/12`, `192.168/16`), carrier-grade NAT (`100.64/10`), link-local
(`169.254/16` — including `169.254.169.254`), multicast, reserved/broadcast,
`0.0.0.0/8`; IPv6 unspecified/loopback, unique-local `fc00::/7` (including
`fd00:ec2::254`), link-local `fe80::/10`, the deprecated site-local
`fec0::/10`, multicast; the IPv4-embedding prefixes 6to4,
Teredo, and both NAT64 prefixes; and `100.100.100.200` (Alibaba metadata).

Three properties that make it hold rather than merely look right:

1. **Every ambiguity denies.** A missing resolver, a resolver error, an empty
   answer, a numeric-looking host that does not decode, an interface-scoped zone
   (`fe80::1%eth0`) — all refusals. Alternate IPv4 spellings (`2130706433`,
   `0177.0.0.1`, `0x7f000001`, `127.1`) are decoded *before* the check, so they
   cannot be laundered past it. **Every** resolved address must pass; one public
   answer among private ones does not make a host safe.
2. **Pin-and-dial.** The connection goes to the exact address the guard validated,
   never to a re-resolution of the hostname — that re-resolution is the
   DNS-rebinding hole. TLS still verifies against the URL's hostname, so pinning
   does not weaken certificate validation. No connection pooling, and `Proxy` is
   explicitly nil so `HTTPS_PROXY` cannot route the fetch to an unvalidated
   address.
3. **Every redirect hop is re-checked.** A chain whose last hop lands on
   `169.254.169.254` is refused at that hop; exceeding the hop cap fails closed.

**Scope of the guard — read this before relying on it.** The guard covers the
**upstream document fetch, the subresource fetch, and the redirect walk of
each — and nothing else.** `publish.CheckUpstreamOrigin` has exactly one
production call site, inside `guardedUpstreamFetcher.walk`
(`internal/proxy/public_routes.go`); `fetchDocument` (the `serveArtifact`
upstream branch) and `fetchSubresource` (`serveSubresource`) are the two things
that reach it, and each hop of either re-runs it. Nothing else on this plane
fetches a URL: in particular there is no publish-time fetch of an `addScript src`
— that op is refused outright (below), so there is no such URL to guard.

**No authored script, anywhere (INV-14).** Since the operator decision of
2026-08-18 (task `01M09KYHZ0CFAX2NVGMAQJ1WFW`, option (a)) a walkthrough may not
carry an `addScript` op in either form, `code` or `src`. There is one refusal,
with one message, and it is applied in three places:

| Where | What happens |
|---|---|
| **Publish** — `Op.Validate` (`internal/publish/op.go`), reached from `Store.Create` / `Store.PublishFile` through `PublishedWalkthrough.Validate` | The artifact is refused, naming that an authored script can defeat the disclosure and to remove the op. Under `serve` this is the invalid-file policy of §2: one such file aborts the whole run, valid siblings included, because an aborted load is what keeps a partial set from reaching the mass-revoking reconcile |
| **Load** — `Store.load` (`internal/publish/share_store.go`) | A **live** stored share that carries the op is **quarantined** with the same reason: loaded, reported, and not served. Every other share loads normally. This is the case of a share stored before the gate |
| **Render** — `validateOp` in the public bundle's variant engine | The op is refused by name and nothing is rendered for it. The engine has no script primitive at all: it never creates a script element |

**A share stored before 2026-08-18 that carries `addScript` is quarantined.**
Until this was closed, publish refused the op but `Store.load` checked only a
record's checksum, so such a share kept loading and kept being served with its
script — pinned in `script-src` and run by the bundle. That was a live way round
INV-14 for exactly the shares that predate it. Now, at load:

- **It is not served.** The share is indexed for neither its token nor its
  file, so its link returns the same `404` an unknown token gets — a viewer
  cannot tell a quarantined share from one that never existed. It is neither
  served with its script nor quietly served without it.
- **Nothing else is affected.** The store loads and every other share serves.
  One stale record does not take the plane down. (Only this one reason
  quarantines: a record that fails to decode or fails its checksum is
  corruption and still fails the whole load, loudly, as before.)
- **It is reported.** The daemon reports each quarantined share at startup;
  `publish {action: "list"}` and `status` show it as `QUARANTINED — not served`
  with the reason and the stored record's path, never as `live`; `agnt publish
  serve` prints a `QUARANTINED` block per share on boot. `rotate` is refused for
  it — a fresh token would put it back in front of viewers.
- **How to clear it.** On the daemon: `publish {action: "revoke", id: "<id>"}`.
  Revoke works on a quarantined share exactly as on any other and leaves an
  ordinary tombstone; then publish the walkthrough again without the op for a
  fresh link. Under `serve` (which has no revoke of its own) the **file** clears
  it: fix the file and it is republished under a **new** share and link while
  the quarantined one is retired; delete the file and the ordinary reconcile
  revokes it. If the file still carries the op, `serve` refuses to start for
  the usual invalid-file reason (§2) — after printing the quarantine block.
- **The record file is never modified by the quarantine itself.** It changes
  only when you clear it. A record that was already **revoked** when it was
  stored needs no quarantine: it is never served and is simply ignored.

The machinery that used to serve an admitted body is removed rather than left
dormant: the per-revision script budget, the per-revision `script-src` hash, the
`src`-specific "publish-time fetch is not implemented" refusal (it described a
feature no input could reach), and the engine's `addScript` handler. The op name
and its two fields are still *decoded*, for one reason: so an artifact carrying
the op is refused by the INV-14 message rather than by a JSON "unknown field"
error that says nothing about why.

**Why refuse rather than harden the badge.** An authored `addScript` body runs in
the **same realm** as the indicator, and three real-Chrome defeats were confirmed
against a hardened module (task `01KYQFAZRH`): id squatting (an empty div carrying
the host id permanently silences the re-assert loop), re-assert-budget exhaustion,
and a `Node.prototype.appendChild` monkeypatch that hides the badge from first
paint. Same-realm script beats same-realm script; the module cannot be hardened
against it, so the disclosure's integrity is preserved by not admitting authored
script onto a badge-mandatory share at all. The refusal is on the op itself, so
there is no permissive validator left for some other path to pick up.

**What this is not:** an anti-phishing control. A publisher dressing up a
legitimate public site is explicitly out of the threat model — the publisher holds
the dev session and is trusted by construction, and an allowlist could not work
here anyway, since attackers use public origins, which are exactly what this
permits. The honest mitigation for deception is disclosure — §9b.

---

## 9b. The demo indicator (INV-14) — always on, no off switch

Every public artifact response, proxied **and** self-contained, renders a
disclosure badge reading:

> **agnt** Demo walkthrough — not the live site.

The wording is deliberately **path-neutral**: it ships on both artifact paths off
the same bundle bytes, and on the self-contained path nothing is proxied — there is
no upstream at all — so wording that claimed a proxied site would be false on
exactly one of the two paths. Every clause above (an agnt demo, a walkthrough, not
the live site) is true on both. It also asserts nothing that would require reading
per-path or per-share input, which INV-14 forbids.

It is a **mandatory** member of the `RolePublic` bundle
(`internal/proxy/scripts/demo-indicator.js`), not an opt-in module. There is **no
config key, no op, no query parameter, no feedback field, and no close
affordance** — the module reads no input at all beyond the marker that tells it it
is on the public plane. A disclosure that can be switched off protects exactly the
viewers who need it least.

**On a proxied share the bundle is the first thing in the document's head.** The
daemon reads the upstream document with an HTML tokenizer and splices the bundle
tag in immediately after `<head>` (or, when the head is implied, after `<html>`
or the doctype — never before a doctype), and removes any upstream
`<meta http-equiv="Content-Security-Policy">`. Both matter for the badge: a
bundle inserted at the *end* of the head, where the dev proxy puts its own, is
refused by an upstream meta CSP with a strict `script-src`, and is swallowed by
a `</head>` inside a comment or `<template>` — either of which left the page
rendering with no badge and no walkthrough. Being first means the bundle is
already running when the parser reaches anything the upstream wrote.

It mounts in a **closed shadow root** (page script holds no handle on it), pins
itself to the top of the stacking order, and declares its `:host` geometry
`!important` so an important declaration from the page cannot reposition or
collapse it. Styling is CSSOM-only (a constructed `CSSStyleSheet` adopted into the
shadow root) — CSSOM rules are not subject to `style-src`, which is what lets it
work on the proxied path where **no** inline style is authorised. Never introduce a
style element or attribute into that module; the proxied response would refuse it.

**It survives benign DOM replacement.** An ordinary SPA doing
`document.body.innerHTML = …` on route change removes the host, so a one-shot mount
would lose the disclosure permanently after the first client-side navigation — and
demoing a real SPA is the headline use case for live-upstream publishing. A
`MutationObserver` on `documentElement` (`childList`, `subtree`) therefore
re-mounts the badge whenever the host goes missing. It costs one id lookup per
mutation batch, never walks the records, re-mounts only when the host is absent (so
its own insertion cannot loop), uses no timer or poll, and carries a finite
re-assert budget after which it disconnects and warns — a page that removes the
badge in a loop must not be able to hang the tab. On exhaustion it mounts the
badge **once more before disconnecting**, so the last state the module controls
still carries the disclosure: the budget bounds the loop, not the disclosure, and
walking away from a state with no badge at all is the one end state INV-14
cannot accept.

**Be clear about its limits.** It resists ordinary page CSS and benign removal.
The *weaponized* attacks against it all needed authored script: the three
real-Chrome defeats (id squatting, re-assert-budget exhaustion, an
`appendChild` monkeypatch; task `01KYQFAZRH`) each required an `addScript` body
running in the badge's own realm. Since the INV-14 operator decision of
2026-08-18 (task `01M09KYHZ0CFAX2NVGMAQJ1WFW`) a published walkthrough carrying
any `addScript` op is refused at publish (§9a), so a publisher can no longer put
same-realm script on a badge-mandatory share to exhaust the budget or hide the
host. What remains is the re-assert budget's original job — bounding re-mounts
against a **benign** SPA that thrashes the DOM, so a runaway re-mount loop cannot
hang the tab. That bound is a deliberate trade for the benign case (a bounded
disclosure loss on a pathological page beats a hung tab for every viewer); it is
no longer a door a hostile publisher can drive an authored script through. The
indicator is still **not** a control against a hostile *host document* — a live
upstream the publisher does not control could in principle run its own script —
but that origin is fetched under §9a's guard and is outside the authored-op
threat model this refusal closes.

**Where the platform has no constructable stylesheets** (`CSSStyleSheet` /
`adoptedStyleSheets` unavailable) styling is skipped and the badge renders as an
**unstyled** run of text. Constructable stylesheets are Baseline Widely Available
(Chrome 73+, Edge 79+, Firefox 101+, Safari 16.4+ / March 2023), so essentially all
traffic gets the styled badge; the residual is older Safari and Firefox, which
support `attachShadow` (the badge mounts) but not constructable sheets (it cannot
be styled). On those engines the disclosure wording still appears, with none of the
pinned geometry or contrast above, and is easier for page CSS to bury. Two
mitigations apply there, both costing zero CSP: the host is inserted as the **first
child** of `body` so it sits at the top of the document flow rather than below all
of the page's content, and the brand renders as `<strong>` so it is bold with no
stylesheet at all. The first-child placement applies to **this path only** — where
the sheet was adopted the host is `position:fixed`, so document order buys the
viewer nothing, while being body's first child is a position frameworks
manipulate more readily and every such insert/remove spends re-assert budget
whose exhaustion costs the disclosure. The styled path therefore appends. The degradation itself is deliberate and the alternatives were
rejected explicitly: there is no other styling mechanism (an inline `<style>` or
`style=` is precisely what the proxied path's empty nonce refuses, and widening
`style-src` is forbidden), and refusing to show the badge because it cannot be
styled would delete the disclosure INV-14 mandates — unstyled text a viewer might
miss still dominates no text. An unstyled render also `console.warn`s.

The end-to-end "a variant's raw CSS/HTML cannot hide it"
adversarial gate is likewise its own slice (spec §11 → P10). Treat the badge as
honest disclosure to a cooperating page, not as a control that survives a
determined publisher.

---

## 10. Incident response

On a suspected token leak or abuse:

1. **Contain.** `publish {action: "rotate", id: "<share-id>"}` if you want the
   share to stay up under a new token, or `publish {action: "revoke", id}` to kill
   it outright. Revoke takes effect immediately across every route (INV-4); the
   `max-age=0, must-revalidate` cache policy means no browser serves a cached copy
   past revoke.
2. **Observe abuse.** `publish {action: "feedback", id, ...}` returns `total`
   (stored rows) and `dropped` (cumulative rate-limit-shed count). A climbing
   `dropped` is the signal that the per-(share, client) limiter — or the
   per-share aggregate behind it — is throttling a
   flood — the abuse is being shed, not crashing anything (excess is `429`).
3. **Correlate via hash prefix.** Logs and `status` output carry only
   `token_hash_prefix` (`hash[:8]`) — never the token. Match a log line to a share
   by that prefix.
4. **Distinguish the failed store.** Publish-store corruption emits
   `publish_store_load_failed` and prevents the public handler/listener from
   starting. Feedback-store corruption emits `feedback_store_load_failed` but
   leaves existing shares and the configured listener active: feedback POSTs are
   refused with `503` (nothing is silently dropped — the visitor is told), and
   control reads are empty. Repair the feedback store and restart the daemon to
   restore feedback.
5. **Kill the public surface entirely** by unsetting `AGNT_PUBLIC_ADDR` and
   restarting the daemon — the public listener is not stood up without it, while
   the control plane and dev proxy stay up. For a `serve` run, stop the process;
   its listener and store are its own (§2), so a leaked `serve` link cannot be
   rotated or revoked through the daemon's `publish` tool. Stopping and restarting
   `serve` rotates every token in that folder, which is the blunt containment
   lever there.

---

## 11. Config example

A KDL `feedback` block that parses against `internal/config` (all keys optional;
omitted/invalid values fall back to the spec defaults shown). **This is a
global setting** — it lives in `~/.config/agnt/config.kdl`, the same file
`agnt publish serve` and the daemon both load at startup, never in a
project's `.agnt.kdl` (which has no `feedback` field and fails to parse if
you write this block there):

```kdl
// ~/.config/agnt/config.kdl
feedback {
    rate-per-minute 10
    burst 5
    max-body-bytes 4096
    max-rows-per-share 500
    retention-days 90
}
```

The same block is honored by `agnt publish serve`, which loads it rather than
hardcoding defaults — a parsed key that never reaches the live limiter would be a
bug.

Opt-in the **daemon's** public listener via the environment (there is no KDL key
for it):

```sh
export AGNT_PUBLIC_ADDR="127.0.0.1:8899"   # loopback:8899; unset = no public port
```

The *value* is the exposure: a bare `:8899` (or `0.0.0.0:8899` / `[::]:8899`)
binds **all** interfaces (LAN-reachable without a tunnel) and logs a loud
`public_listener_external` startup advisory. Prefer `127.0.0.1:8899` plus a
tunnel unless you intend direct LAN/public reach — the shipped posture is
loopback, and widening is a deliberate operator decision
([AGNT.md § Exposure Posture](../AGENTS.md)).

Whatever it binds, the listener is hardened unconditionally: transport +
connection caps (`ReadHeaderTimeout 10s`, `ReadTimeout 30s`, `WriteTimeout 60s`,
`IdleTimeout 120s`, `MaxHeaderBytes 1 MiB`, max **256** concurrent connections),
the feedback body cap, and the `public-plane` request-rate caps (artifact `GET`
per (share, client) ⇒ `429`; per-origin outbound fetch ⇒ `503`). Values and the
amplification rationale: [`configuration.md`](configuration.md#public-plane-block-request-rate-limits).

Four further bounds are fixed in code (no KDL key):

- **Per-share aggregate artifact bucket:** 8× the per-client artifact rate and
  burst, across all clients of one share. Charged after the per-client bucket.
- **Pre-token per-client cap:** 2400/min, burst 4096, on every request (§7).
- **Concurrent upstream fetches:** 32 across the whole plane (§9).
- **Outbound origin key:** scheme and host lower-cased, a trailing dot and the
  scheme's default port dropped — `example.com`, `EXAMPLE.com.` and
  `example.com:443` are one origin with one budget.

**Not bounded:** there is no cache. Every `GET` of a live-upstream share is a
fresh guarded fetch of the document (up to 4 MiB), and every subresource `GET`
a fresh fetch of that subresource (up to 2 MiB). The caps above bound how often
and how many at once; they do not make a repeat view cheap.

`agnt publish serve` needs none of the env var: it binds `--addr` itself (§2),
under the same transport/connection caps.

Full config reference:
[`configuration.md`](configuration.md#public-walkthrough-feedback-internalconfigfeedbackgo-feedback-in-the-global-configkdl).

---

## 12. Published boards

A board drawn in agnt's board editor (`.agnt/designs/<slug>.html`) publishes on
this plane as a read-only page with the feedback widget:
`publish {action: "create", board: "<slug>"}`, or the board's **Share** button,
which puts that request in the agnt panel. The MCP tool splits the board's
export into its stylesheet and body markup and sends them as the optional
`board` section of a published walkthrough (`publish.Board`,
`internal/publish/board.go`). A walkthrough given alongside supplies a title
and steps that point into the board; on its own a board needs no steps.

What the plane does with it, in order:

1. **Decode** (`DecodePublishedWalkthrough`, both the daemon's `create` and
   `agnt publish serve`) sanitizes the markup with `SanitizeBoardHTML`: an
   allowlist rebuild with the HTML tokenizer. No script, style, link, meta, base,
   iframe, object, form (renamed to `div`), template or noscript; no event
   handler, inline `style`, or `id` other than a page anchor (`page-` plus a
   lowercase slug, which prototype links target with CSS `:target`); `href` only http(s), mailto, `#` and
   same-origin paths; `src` only https and raster `data:image`.
2. **Validate** (`Board.Validate`, inside `PublishedWalkthrough.Validate`)
   refuses a board whose markup is not already in sanitized form (the
   sanitizer's output is a fixed point), CSS containing `<`, a backslash escape,
   `@import`, or a `url()` other than `data:image`, markup over 512 KiB, CSS over
   192 KiB, and a board with an `upstream` or a `variantSet` (not implemented).
3. **Serve** (`serveSelfContainedArtifact`) sanitizes the markup again at the
   sink and re-checks the CSS; a record that fails renders "This board could not
   be shown." instead of the board. The CSS goes in the shell's one nonced
   `<style>`; the CSP is the self-contained shape, unchanged — `script-src` is
   the bundle hash alone and `style-src` is `'self'` plus that nonce.

Images uploaded to the board are inlined by the MCP tool as `data:image` URLs
(a missing file is an error), so they count against the 512 KiB markup cap.

Limits a viewer will notice: inline `style` inside an HTML block is dropped (the
shell authorises no inline style); `https` images inside an HTML block are
blocked by `img-src 'self' data:`; the wireframe hand font is not shipped, so
wireframe lettering uses the system fallbacks. The disclosure badge mounts as on
every share. A board's CSS is authored like a variant's `addStyle`, so the same
residual applies: the badge resists ordinary page CSS, but treat it as honest
disclosure to a cooperating page, not a control against a determined publisher
(§9b).

