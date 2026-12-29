# Configuration Reference

Daemon defaults, port-conflict policy, autostart ordering, alert push channels,
and incident-pipeline keys. CLAUDE.md carries the short constraints list; this is
the detailed reference.

Remote SSH has no shipped `.agnt.kdl` keys. Use the `agnt ssh` and `agnt push` flags in [remote-ssh.md](remote-ssh.md); SSH KDL shown in archived design specs is not implemented configuration.

## Approving a project

Scripts and lifecycle hooks can run shell commands. Review `.agnt.kdl` and the code it invokes before you approve it, especially after cloning a repository.

```sh
agnt allow                   # current directory
agnt allow /path/to/project  # another project
agnt allow --revoke          # remove approval (also accepts a path)
```

Approval is local to your account. It binds the resolved project directory to the SHA-256 of the file, under `$XDG_STATE_HOME/agnt/allow` (default `~/.local/state/agnt/allow`). External edits require another review and `agnt allow`. Built-in config edits preserve an existing, matching approval; they never grant one. One exception: when a project has no `.agnt.kdl` and you run `agnt`, `agnt run` or `agnt init` there, agnt approves exactly the file it generates from your project's own dev command, so the first session starts your dev server. A file that came with a clone, or that an AI wrote during setup, still needs `agnt allow`. Approval is a CLI operation, with no MCP tool.

For a new or changed file, agnt skips autostart and live reconciliation, including proxies, and its `hook-rules` overrides (the built-in hook rules still apply), and reports the command in the startup log and to your AI coding assistant. MCP stays available. Reopen the session after approval to trigger autostart. Revocation does not stop running processes. Approval covers the config file, not changes to the programs it calls.

## Default query scope

Query/list tools are project-scoped unless a project opts into cross-project results:

```kdl
scope {
    default-global true
}
```

The default is `false`. A tool call's explicit `global: true` or `global: false`
always overrides this setting; omitting `global` uses the project setting.

## The two config files

| File | Scope | Read by | Sections |
|---|---|---|---|
| `<project>/.agnt.kdl` | one project | `config.LoadAgntConfig` (the directory itself only; no walk up the tree) | everything in this document except the three blocks below |
| `$XDG_CONFIG_HOME/agnt/config.kdl` (default `~/.config/agnt/config.kdl`) | this user, every project | `config.LoadGlobalConfig`, when the daemon starts and for `agnt publish serve` | `settings`, `feedback`, `public-plane`, and `ai { adapters … }` |

The parser is strict: an unknown node is an error, not something skipped. So
a block written in the wrong file breaks that file. `feedback` or
`public-plane` in `.agnt.kdl` fails the whole project config (no autostart
scripts, no proxies), and `scripts` in the global file stops the daemon from
starting. A malformed global config is fatal to daemon start on purpose: the
limits in it are not allowed to fall back silently.

The daemon reads the global file once, when it starts. Restart it
(`agnt daemon stop`; the next command starts it again) after editing
`settings`, `feedback` or `public-plane`.

A value outside what a key accepts fails the parse with the accepted values in
the message: an unknown `port-conflict`, `alerts.preset`, shim rule `action` or
hook rule `action`, an empty or uncompilable `alerts.patterns` regex, a fractional or out-of-range port, a misspelt `depends-on`
property. A few keys are still
accepted but do nothing (`proxies.<id>.websocket`, `ai.skill`, `ai.env`, `project.type`, `project.name`,
`alerts.auto-forward.debounce`, `alerts.incident-pipeline`; in the
global file, `version` and `languages`); each is reported as a `config_warning`
rather than failing, and none of them is documented below.

## Process manager settings (`settings` in the global `config.kdl`)

```kdl
settings {
    default-timeout 0          // seconds a managed process may run; 0 = no limit (default)
    max-output-buffer 262144   // bytes of output kept per stream (default 256 KiB)
    graceful-timeout 5         // seconds between SIGTERM and SIGKILL on stop (default 5)
}
```

| Key | Default | Notes |
|---|---|---|
| `default-timeout` | `0` | Whole seconds; `0` means no timeout. A fractional or negative value is refused, because truncating `0.5` (or ignoring `-30`) would silently mean "no limit". |
| `max-output-buffer` | `262144` | A non-positive value falls back to the default. |
| `graceful-timeout` | `5` | Whole seconds; a non-positive value falls back to the default. Holds for every stop and restart of a script, for the daemon's own end, for what an agent under `agnt run` left in the background, for a lifecycle hook that runs out of time and for the programs of `agnt acp`. A program that ends sooner is not waited for. `PROC STOP` with force kills at once. On Windows, which has no SIGTERM, only the kill applies. |

The defaults live in `config.DefaultConfig` (`internal/config/config.go`) and are
threaded into the process manager by `newDaemonConfig` (`cmd/agnt/daemon.go`),
which also fixes the health-check period at 10s (not configurable).

## Dev Server URL Tracking (`internal/daemon/urltracker.go`)

- Scans first 8KB of output
- Stores max 5 URLs per process
- Only localhost-like URLs with ports

## Port Conflict Pre-flight

agnt checks expected ports before autostart, manual launches and restarts. It also checks the port reported by a failed bind (`EADDRINUSE`) before retrying. Expected ports can come from `ports`, a linked proxy, command arguments or a `package.json` script.

Each managed launch sets `AGNT_LAUNCHED_BY`. A leftover must have the same daemon socket hash and the same process ID as the script being started. agnt can clear that leftover without asking. It protects the daemon, managed processes and their descendants.

If the marker is missing, different or unreadable, agnt asks before stopping the holder. On Windows agnt cannot read the marker, so it asks by default. Set the policy in the project's approved `.agnt.kdl`.

```kdl
project {
    port-conflict "prompt"
}
```

| Policy | Autostart conflict scan | Manual launch, restart or bind retry |
|--------|-------------------------|--------------------------------------|
| `prompt` (default) | Pause for `AUTOSTART CLEAR-PORTS` or `AUTOSTART CONTINUE`. Non-interactive autostart uses `skip`. | Return `port_held` and leave the holder running. |
| `auto-kill` | Stop blocking processes and start. | Stop blocking processes and start or retry. |
| `skip` | Start without cleanup. | Leave the holder running. Try the launch once. |
| `fail` | Abort autostart. | Return `port_held` and leave the holder running. |

The launch check also returns `port_held` if it cannot load an approved policy for a foreign holder. The startup log names the holders. Ask the user before running `proc {action: "cleanup_port", port: 3000}` with the reported port, then start again. Another option is to choose a different port.

A declined cleanup (`skip` or `AUTOSTART CONTINUE`) also applies to later restarts of that process. The startup log records `port_cleanup_declined` for a held port.

## Script Dependency Timeouts (`scripts.<name>.depends-on`, `internal/config/agnt_deps.go`)

`depends-on` bounds how long autostart waits for a dependency to signal ready:

```
scripts {
    api {
        depends-on "redis" timeout=30      // node-level: 30s for redis
    }
    web {
        depends-on {
            api timeout=1.5                 // per-dep: 1.5s (sub-second granularity)
            cache timeout=0                 // 0 = wait indefinitely (see below)
        }
    }
}
```

- **Granularity is sub-second.** `timeout` is a number of seconds parsed as a
  `time.Duration`, so fractional values are honored exactly: `timeout=0.5` waits
  500ms, `timeout=1.5` waits 1500ms. (Before the fix for this, a fractional
  value was truncated to a whole second and `timeout=0.5` silently became 0.)
- **`timeout=0` means wait indefinitely** — until the dependency's ready signal
  arrives or the autostart context is cancelled. Omitting `timeout` also
  defaults to 0. This is the one sentinel: a positive value (fractional or
  whole) enforces a hard upper bound; 0 removes the bound.
- A non-numeric `timeout` fails the parse loudly rather than falling back to the
  indefinite-wait default. So does a negative one, and so does any other
  property: a misspelt `timout=30` is an error, not a silent wait-forever.
- **A dependency that fails to start is not "ready".** Its dependents are not
  started; each is recorded as failed (`dependency_failed` in the startup log
  and autostart result) and the failure cascades to their own dependents. An
  expired `timeout` is different: the dependent still starts, with a
  `dependency_wait_timeout` warning. The same applies to `proc run` /
  `run_group` `depends_on`, where the pending process reports
  `dependency_failed:<dep>` instead of `dependency_timeout:<dep>`.
- A process still waiting on `depends_on` can be stopped: `proc stop` cancels
  the pending launch (state `cancelled`), and so does the end of the project's
  last session.

## Lifecycle Hooks (`scripts.<name>.hooks`, `internal/daemon/hook_runner.go`)

`on-start`, `on-stop`, `on-crash` and `on-restart` run in the script's own
working directory (the project root, or its `cwd`), so a relative hook command
resolves the same way the script's `run` does. A hook that exits non-zero or
overruns its 5s window never blocks the lifecycle transition, and is reported
as a `lifecycle_hook_failed` warning in the startup log.

## Autostart Cleanup Ordering (`internal/daemon/daemon_autostart.go`)

1. **Duplicate scan** (sync, before autostart) — logs a `duplicate_processes` notice when several copies of the same dev command run in the project and agnt started none of them. It never stops a process, and does not scan when the project path is `/`, your home directory or a parent of it
2. **Stale process cleanup** (sync, before autostart) — stops processes from previous sessions
3. **Starting** — launches autostart scripts in dependency order
4. **Started** — confirms all scripts launched

## Browser Automation Concurrency (`internal/config/agnt.go`, `automation` in `.agnt.kdl`)

Caps the number of concurrent chromedp automation sessions the daemon will run.
Each session is a full headless Chrome process (hundreds of MB RSS plus its own
renderer subprocesses), so the ceiling is deliberately single-digit — an agent
looping the `automation` / `browser` MCP tools, or a retry path that opens a
session per attempt without stopping the previous one, must not be able to spawn
unbounded Chrome instances and OOM the machine.

```kdl
automation {
    max-sessions 4   // default; raise deliberately, memory permitting
}
```

| Key | Default | Effect |
|-----|---------|--------|
| `max-sessions` | `4` (`DefaultAutomationMaxSessions`) | Maximum concurrent chromedp sessions. `Create` refuses at the cap with an actionable error naming the limit and how to free a slot; the check-and-increment is a single atomic step so the count never exceeds the ceiling even under concurrent creates. A non-positive value restores the default. |

The quota is per project: a project's sessions count against its own
`max-sessions`, so opening a second project with a different value does not
change the first project's quota. Because every session is a host-memory cost,
there is also a daemon-wide ceiling — the largest `max-sessions` any connected
project declares — so two projects cannot add their quotas together. A project's
quota is applied on session connect and dropped when its last session leaves.
Lowering it below the current active count never evicts a session already in
use — it only refuses new `Create` calls until the count drops. Runtime
enforcement lives in `internal/chromedp/manager.go`
(`SessionManager.SetProjectMaxSessions` / `Start`).

## Proxy Display Address (`proxies.<id>.status-url` in `.agnt.kdl`)

The overlay shows a proxy's loopback URL unless something better is known. When
you reach a proxy over a tailnet or LAN name, `status-url` pins that address so
it appears in the status bar and the proxy detail panel instead.

```kdl
proxies {
    dev {
        url "http://localhost:5173"
        status-url "https://box.tail1234.ts.net"
    }
}
```

**Display order** in the status bar: a live tunnel's URL, then `status-url`,
then the proxy's own URL as the daemon reports it (`url` in `PROXY LIST`,
scheme included, so a tailnet proxy serving the tailnet certificate shows as
`https://<MagicDNS name>:<port>`). The overlay also auto-detects this node's
tailnet name and shows it in the proxy detail panel; that detection is never
promoted into the status bar on its own. A tailnet-bound proxy needs no
`status-url`: its own URL already names the tailnet address.

**`status-url` is not `public-url`.** They look interchangeable and are not:

| Key | Read by | Effect |
|---|---|---|
| `status-url` | the overlay renderer, and nothing else | changes what you are shown |
| `public-url` | `proxy.getProxyHost` / `getProxyScheme`, `checkWSOrigin` | rewrites Location headers and absolute links to that host, and widens the WebSocket origin check |

Pinning a tailnet address in `public-url` would rewrite links to that host for
someone browsing on `127.0.0.1` too. Use `public-url` when the proxy really is
served behind that address (a tunnel), and `status-url` when you only want to
see it.

Edits to `status-url` are applied to running proxies by the reconcile path, so
`:config`, `:tailscale`, or an external edit followed by a reconcile all
take effect without restarting the proxy.

## Proxy Bind Address (`proxies.<id>.bind` in `.agnt.kdl`)

Which interface the proxy listens on. Default `127.0.0.1`: reachable from this
machine and nowhere else.

| Value | Reachable from | Needs `allow-external` |
|---|---|---|
| unset / `127.0.0.1` | this machine | no |
| `"tailscale"` | this tailnet, authenticated and device-scoped | no |
| `"0.0.0.0"`, or any literal non-loopback address | every network this machine is on | yes |

Accepted spellings are exactly: an IP literal (IPv4 or IPv6, brackets optional:
`"::1"` and `"[::1]"` are the same), `"localhost"` (bound as `127.0.0.1`), and
`"tailscale"`. Anything else is refused when the proxy is created: a hostname
(`"my-host.local"`), an address with a port (`"0.0.0.0:80"`), a zoned address
(`"fe80::1%eth0"`), or any value that does not parse as an IP. `"::"` / `"[::]"`
is every interface and needs `allow-external` like `"0.0.0.0"`.

`bind "tailscale"` resolves to this node's tailnet IPv4 (`100.64.0.0/10`) when
the proxy starts. It is written as that word rather than the address itself
because `.agnt.kdl` is shared across machines and each machine has its own
tailnet address; a literal address is treated as any other external bind and
still requires `allow-external`.

It does not require `allow-external` because the gate exists to stop an
accidental `0.0.0.0`, and a tailnet address is the narrower posture: only
devices on your tailnet can reach it. Writing the key is the explicit choice.
The resolved address is re-checked against the tailnet range, so this
exemption cannot be widened by what the lookup returns.

**The proxy stops answering on `127.0.0.1`.** A tailnet bind is a move, not an
addition. Reach the proxy at its tailnet address, which works from this machine
too. `bind` is part of the proxy's reconcile signature, so changing it stops the
old listener and starts the proxy on the new address without a daemon restart.

```kdl
proxies {
    dev {
        url "http://localhost:5173"
        bind "tailscale"
        listen-port 19191
    }
}
```

`:tailscale [proxy]` in the overview palette writes the bind, applies it, and
reports the URL the proxy then serves (with any dev-oidc URLs that no longer
match it). A proxy started through the `proxy` MCP tool has no config node, so
the command refuses it rather than writing keys nothing reads.

### Exposure and the browser panel

Widening who can reach a proxy — `bind`, a quick tunnel, `cloudflare-tunnel` —
does not widen who can drive the agent through it. The injected panel's
control WebSocket classifies each connection once, when it opens:

- **Your own browser on this machine keeps full control** (panel messages,
  sketch and design handoffs, secret entry, voice, the `session`/`store` API)
  on a loopback proxy, on a `0.0.0.0` bind, and while a Cloudflare quick tunnel
  or `tailscale serve` that agnt started (the `tunnel` tool with `proxy_id`) is
  bound to the proxy.
- **A visitor through an unauthenticated public tunnel** (`tunnel cloudflare`,
  `tunnel ngrok`, or `cloudflare-tunnel` with `allow-unauthenticated`) can load
  the app, and its page telemetry is recorded — marked `untrusted`, never
  pushed to the agent, and labelled wherever the agent reads it. They cannot
  send anything to the agent, answer or see a `proxy exec`, inject chaos,
  write captures, secrets or the store, reach sessions, or start voice; the
  panel shows an error toast saying so.
- A visitor through a `cloudflare-tunnel` behind Cloudflare Access, and an
  identified tailnet peer on a `bind "tailscale"` proxy, are trusted as you are.
- While a public URL agnt did not bind through a tunnel of its own (a
  `public-url` you set, whatever its hostname), or an ngrok tunnel on a
  reserved custom domain, is bound, your local browser is refused those
  features too. Cloudflare quick tunnels, `tailscale serve` and ngrok on its
  own domains were captured live; a URL of unknown origin could be anything
  (Tailscale Funnel shares `*.ts.net` with serve). The rule that recognises
  the local browser goes by what started the tunnel, and is not applied on an
  assumption.

The exact rule, the list of gated frame types and its limits are in
`docs/mcp-tools.md` § Who may drive the agent through the control WebSocket.

### HTTPS on the tailnet

When the tailnet issues HTTPS certificates (HTTPS enabled on the DNS page of
the Tailscale admin console) and this user may fetch this node's certificate,
a tailnet-bound proxy serves TLS with it at `https://<MagicDNS name>:<port>`.
Nothing to configure: agnt decides when the proxy is created.

- **Detection.** `tailscale status` must list this node's MagicDNS name in
  `CertDomains`, and `tailscale cert` must hand over the certificate. A non-root
  user needs to be tailscale's operator for that:
  `sudo tailscale set --operator=$USER`. The certificate and key are read from
  the command's stdout and never written to disk.
- **Otherwise plain http, with the reason.** The proxy starts either way. On
  start it logs `tailnet_https` (serving https) or `tailnet_https_unavailable`
  with why not, for example the operator command above. Those diagnostics reach
  the agent and the session log.
- **Renewal.** Within 30 days of expiry the next TLS handshake starts one
  background refetch; tailscaled renews the certificate itself. Handshakes keep
  getting the current certificate meanwhile, and a failed refetch is logged
  (`tailnet_https_renew_failed`) and retried after an hour.
- **What changes for the app.** Requests that arrive over TLS reach the app
  with `X-Forwarded-Proto: https`. The certificate names the MagicDNS host, not
  the `100.x` address, so browse `https://<name>:<port>`; plain `http://` on
  the same port gets a `400`.
- **Every URL follows.** The daemon reports the proxy's `url`
  (`https://<name>:<port>`) in `PROXY START/STATUS/LIST`, and the overlay, the
  MCP tools, `devauth`, browser automation and doctor all use it. The dev-oidc
  issuer default becomes `https://<name>:<port>/__agnt/oidc`.
- **Certificate Transparency.** Issuing the certificate publishes this node's
  MagicDNS name in the public CT logs, as with any Tailscale HTTPS certificate.

## Named Cloudflare Tunnel (`proxies.<id>.cloudflare-tunnel` in `.agnt.kdl`)

Runs a named Cloudflare tunnel in front of one proxy, so the proxy is public at
a stable hostname you own instead of a random `*.trycloudflare.com` name. A
stable hostname is what OAuth redirect URIs and Cloudflare Access policies need.

```kdl
proxies {
    dev {
        url "http://localhost:5173"
        cloudflare-tunnel {
            id "6ff42ae2-765d-4adf-8112-31c55c1551ef"      // tunnel UUID
            hostname "dev.example.com"
            credentials-file "~/.config/cloudflared/dev.json"
            access {
                team-domain "yourteam.cloudflareaccess.com"
                aud "<Access application Audience tag>"
            }
        }
    }
}
```

| Key | Required | Description |
|---|---|---|
| `id` | yes | Tunnel UUID. It is the target of the hostname's CNAME and is not a secret. agnt runs the tunnel by UUID, so no origin cert (`cert.pem`) is needed on the machine. |
| `hostname` | yes | Bare DNS name routed to the tunnel (no scheme, port or path). Becomes the proxy's public URL once the tunnel registers. |
| `credentials-file` | yes | Tunnel credential JSON. `~/` expands to the home directory; a relative path resolves against the project. agnt never reads it, but refuses to start the tunnel when the file is readable by group or others (`chmod 600`). |
| `access { team-domain aud }` | one of these two | The Cloudflare Access application protecting `hostname`. `team-domain` must be `<team>.cloudflareaccess.com`. |
| `allow-unauthenticated true` | one of these two | Serve the tunnel with no Access check. Exists so an unauthenticated public dev proxy is a written decision, not a default. |

**Fail closed.** A block with neither `access` nor `allow-unauthenticated`, or
with both, fails config parsing.

**What agnt enforces.** cloudflared is pointed at a dedicated loopback ingress
listener, not at the proxy port. That listener checks the
`Cf-Access-Jwt-Assertion` header on every request, including WebSocket upgrades:
RS256 only, signed by a key from the team's JWKS
(`https://<team-domain>/cdn-cgi/access/certs`), issuer is the team, audience
includes `aud`, and the token is inside its validity window. Anything else gets a
constant `403`. A missing or misconfigured Access application therefore fails
closed at the origin instead of serving the proxy to anyone who finds the
hostname. Access at Cloudflare's edge is the login layer; the origin check is
defence in depth behind it. Local browsing on the proxy's own loopback port is
not behind Access.

Denials are surfaced as `tunnel` proxy diagnostics, at most once per reason per
minute. JWKS keys are cached, and an unknown key id refetches them at most every
30 seconds, so key rotation is picked up without a restart.

**Lifecycle.** The tunnel starts with the proxy and stops with it. Proxy restart,
`RESTART-ALL` and config reconcile carry the block to the replacement proxy, and
editing any key restarts the proxy. A tunnel that fails to start or exits is
reported as a `named_tunnel_failed` diagnostic; the proxy keeps serving locally.
While the tunnel is connected, the proxy rewrites Location headers and absolute
links to `https://<hostname>`. This is the same `public-url` behaviour a quick
tunnel has, and it applies to local browsing too.

Requests that come through the tunnel reach the app with
`X-Forwarded-Proto: https` and `X-Forwarded-Host: <hostname>`, so an app that
builds its OAuth `redirect_uri` from forwarded headers produces the `https://`
URI it registered. Requests on the proxy's own port get `http`. The scheme is
set by the listener the request arrived on; a client-sent `X-Forwarded-Proto`
is always overwritten.

**Provisioning stays outside agnt.** Creating the tunnel, its DNS route and its
credential file needs the Cloudflare account API token, which agnt never holds.
Do it once from a workstation, either with `cloudflared tunnel create <name>` and
`cloudflared tunnel route dns <name> <hostname>`, or through the API. Then create
a self-hosted Access application for `hostname` in Zero Trust and copy its
Audience (AUD) tag into `aud`.

Scope: `.agnt.kdl` only. A proxy started through the `proxy` MCP tool has no
config node and cannot declare one. Quick tunnels started with the `tunnel` tool
(`cloudflare`, `ngrok`, `tailscale`) are unchanged and have no Access check.

## Dev OIDC (`dev-oidc` in `.agnt.kdl`)

A dev-only OIDC issuer that agnt serves on every proxy of the project, so you
can sign the app under development in as a *standard* user one minute and an
*admin* the next, without real IdP accounts. Personas (users and their claims)
live in the file; you switch between them from the browser indicator, the
overlay palette (`:as <persona>`), or the `devauth` MCP tool.

```kdl
dev-oidc {
    // Optional. Default: http://localhost:<proxy port>/__agnt/oidc
    issuer "https://dev.example.com/__agnt/oidc"
    clients {
        story-web {
            redirect-uri "http://localhost:*/auth/callback" "https://dev.example.com/auth/callback"
            secret "dev-only"
            audience "story-api"
            login-path "/auth/login"
            session-cookies "story.sid"
        }
    }
    personas {
        standard {
            email "andy+std@example.com"
            name "Standard Andy"
            roles "user"
        }
        admin {
            email "andy+admin@example.com"
            roles "admin" "user"
            claims {
                tenant "acme"
            }
        }
    }
    default-persona "standard"
    allow {
        "andy@example.com" "standard" "admin"
    }
}
```

Write nested blocks one node per line: the KDL parser rejects `} }` on one
line.

| Key | Description |
|---|---|
| `issuer` | The `iss` of every token and the authority your app is configured with. Default: the proxy's own origin + `/__agnt/oidc`: `http://localhost:<port>` on loopback; with `bind "tailscale"`, `https://<MagicDNS name>:<port>` when the proxy serves the tailnet certificate (see *HTTPS on the tailnet*), else `http://<MagicDNS name>:<port>`. Set it explicitly to the tunnel hostname when the browser reaches the app through a `cloudflare-tunnel`. |
| `clients.<id>.redirect-uri` | Registered redirect URIs. Exact match, except a whole-port `*` on `localhost`/`127.0.0.1`/`[::1]` (the proxy port is not known in advance). No other wildcards. |
| `clients.<id>.secret` | Makes the client confidential. A dev-only literal: it protects nothing outside this issuer, so it may live in the checked-in file. Omit it for a public client, which must then use PKCE (S256). |
| `clients.<id>.audience` | The access token's `aud`. Default: the client id. |
| `clients.<id>.login-path` | Where a persona switch sends the app to log in again. Default `/`. |
| `clients.<id>.session-cookies` | App cookies expired on a switch (at `Path=/`), so the app forgets the previous persona's session. |
| `personas.<name>` | `email` (required), `name` (display), `roles` (the `roles` claim), `claims { key "value" }` (extra string claims; the standard ones such as `sub` and `email` are reserved). |
| `default-persona` | Used without asking for local logins that have not picked one, so automated and agent logins never stop at the picker. |
| `allow` | Who may assume which personas remotely, keyed by verified identity: a Cloudflare Access email through a named tunnel, or a Tailscale login (`tailscale whois` shows it; usually an email) on a tailnet-bound proxy. No entry, no persona. |

Endpoints live under `/__agnt/oidc/` on each proxy: discovery at
`/.well-known/openid-configuration`, then `authorize`, `token`
(`authorization_code` and `refresh_token`), `userinfo`, `jwks`, `logout`.
Tokens are RS256. `sub` is `agnt-dev|<persona>`, and tokens carry `email`,
`name`, `preferred_username`, `roles` and the persona's `claims`. Access tokens
last an hour; refresh tokens are single use and last a day. The signing key is
generated per project when the daemon starts and is never written to disk, so a
daemon restart means signing in again. Without a `dev-oidc` block the prefix is
proxied to your app as before.

**Who may use it.** The issuer lets anyone who reaches it become a persona, so
where it answers is the security boundary, decided by the listener a request
arrived on:

- **The proxy's own port**: every persona, but only when all of these hold: the
  proxy is bound to loopback (not `0.0.0.0`, a LAN address, or
  `bind "tailscale"`); the `Host` is `localhost`, `127.0.0.1` or `[::1]`; no
  quick tunnel or static `public-url` is bound to the proxy; and the request
  carries no reverse-proxy header (`Cf-Ray`, `Cf-Connecting-IP`,
  `X-Forwarded-For`, `Forwarded`, `Tailscale-User-Login`, `ngrok-*`). The
  headers are only ever used to refuse, so sending them cannot grant access; they
  catch a tunnel agnt did not start.
- **A proxy bound to its tailnet address** (`bind "tailscale"`): only the
  personas `allow` grants to the Tailscale login of the device's owner, as
  `tailscale whois` reports it for the connection's peer address. The peer
  must be a tailnet address, the `Host` must be one of this node's own tailnet
  names (MagicDNS name or tailscale IP), no quick tunnel or static
  `public-url` may be bound, and no reverse-proxy header may be present.
  Tagged devices have no person behind them and get none. `default-persona`
  does not apply here: the first sign-in shows the picker.
- **A `cloudflare-tunnel` with `access`**: only the personas `allow` grants to
  the verified Access email, taken from the Access token the ingress already
  checked, never from a header. An Access token without an email (a service
  token) gets none.
- **Anything else**, including a tunnel with `allow-unauthenticated true`: `403`
  on every route.

The picker and the switch refuse cross-origin posts.

**Pointing an app at it.** Set the app's OIDC authority to the issuer and its
client id, secret and redirect URI to a declared client. Through a tunnel, the
browser uses the public issuer, but the app's *backend* cannot reach the tunnel
hostname: Cloudflare Access refuses server-side calls that carry no login. So
point the backend's discovery at the proxy's local URL
(`http://localhost:<port>/__agnt/oidc/.well-known/openid-configuration`; for
example .NET `MetadataAddress`, or openid-client `Issuer.discover(localUrl)`).
A discovery request that arrives locally is answered with local back-channel
endpoints (`token`, `jwks`, `userinfo`), and `iss` stays the configured issuer.
Libraries that insist the discovery URL equals the issuer are not supported yet
through a tunnel; locally they work with the default issuer.

**Over the tailnet** (for example, working on a remote box over SSH and
browsing from your own machine), bind the proxy with `bind "tailscale"`, leave
`issuer` unset or set it to the proxy's URL + `/__agnt/oidc`, and list your
Tailscale login in `allow`. The browser and the app's backend then use the same
issuer URL: the backend's calls reach the proxy from this node's own tailnet
address, which `tailscale whois` maps to the node's owner, so the node owner
must be in `allow` too (it usually is: it is you). Use the proxy's scheme
everywhere: `https://` when it serves the tailnet certificate, and the app's
own base URL (`NEXTAUTH_URL` and the like) too. `:tailscale` warns when the
block still pins a loopback issuer, has an empty `allow`, or names the proxy's
host with the other scheme; the daemon logs the last case as
`dev_oidc_scheme_mismatch` whenever it applies the block, with the corrected
URLs.

```kdl
proxies {
    dev {
        script "dev"
        bind "tailscale"
        listen-port 31536
    }
}
dev-oidc {
    clients {
        my-app {
            redirect-uri "https://build1.example.ts.net:31536/api/auth/callback/dev-oidc"
            secret "dev-only"
        }
    }
    personas {
        standard {
            email "std@example.com"
        }
        admin {
            email "admin@example.com"
            roles "admin"
        }
    }
    allow {
        "you@example.com" "standard" "admin"
    }
}
```

**Switching.** The indicator's tab bar shows `as: <persona>`; pick another and
the page is sent through the app's `login-path` and signs in again. `:as admin`
in the overlay palette and `devauth {action:"as"}` do the same. Switching sets
a `__agnt_persona` cookie scoped to `/__agnt/oidc`, expires the declared
`session-cookies`, and redirects to the login path. The cookie is a preference,
re-checked against the caller's allowed personas on every use.

Editing the block applies to running proxies on the next config reconcile; no
restart needed.

**Persona handoffs.** In a multi-user flow, the other people's steps (the
manager's approval, IT's fulfilment) can run as their personas while you stay
signed in as yourself: put one JSON file per step in `.agnt/handoffs/` and the
chip lists them under **Other people**. agnt signs the persona in through the
app's own `login-path`, so the client's login must go through this proxy's
issuer. Local developer only. Format and limits: `docs/mcp-tools.md` §
devauth, Persona handoffs.

## Alert Push Channels (`internal/config/agnt.go`, `alerts.push` in `.agnt.kdl`)

Controls which incident-pinger channels push alerts to the AI client. The
incident inbox is always populated; disabling a channel suppresses only that
interrupt path, not `get_incidents` pull results.

```kdl
alerts {
    push {
        mcp-notifications true   // project-scoped incident digest stream
        pty-injection false      // PTY stdin injection
    }
    // Or use a preset:
    preset "claude-code"   // MCP only, no PTY injection
}
```

| Preset | MCP Notifications | PTY Injection |
|--------|------------------|---------------|
| `claude-code` | enabled | disabled |
| `universal` | enabled | enabled |
| (none) | enabled | enabled |

Senders never choose how a message reaches the agent. The pinger emits one
`agent_message` digest, and the daemon stamps it with the session's connector,
fixed by how the agent was started: `stdin` when `agnt run` owns the PTY, `mcp`
otherwise (MCP-only, channel, or a mod's session). The overlay types only
`stdin` messages and the MCP process notifies only for `mcp` ones, so one event
is one delivery to the agent whichever preset is set. `mcp-notifications false`
or `pty-injection false` still switches that connector off. Observers
(`agnt incidents watch`, `agnt monitor`, a Claude mod's pane) see every digest.
Pulling is never gated: `get_incidents` returns the inbox history, read and
unread, whatever the connector, pause or `alerts.push`. The
legacy `incident-pipeline` key is accepted for compatibility but ignored because
the incident pipeline is always active; declaring it produces a no-effect config
warning.

The top-level `channel { ... }` block configures MCP event forwarding; it is not
an incident-pinger sink. `alerts.push` therefore has no `channel` key, and the
daemon registers no incident `ChannelNotifyFn` callback. This avoids advertising
a parsed-but-inert channel toggle or delivering the same digest twice.

## Error Retention (`alerts.retention` in `.agnt.kdl`)

Controls when the daemon retires stale errors from the agent-facing stores
(alert ring + incident inboxes) so `get_incidents` reflects the
code that is actually running. All triggers default to **enabled**. The
settings apply to this project's processes only. Incidents
the agent pinned (`get_incidents {action:"pin"}`) survive every trigger until
explicitly unpinned; the alert ring has no pin concept of its own, so its
entries are always retired.

```kdl
alerts {
    retention {
        on-build-success true   // clean rebuild retires the process's earlier errors
        on-proc-stop true       // explicit PROC STOP/RESTART starts a fresh slate
        on-session-end true     // last session disconnect clears the project's ring
    }
}
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `on-build-success` | bool | `true` | `rebuild-build-success` classify pattern ("Build succeeded", "compiled successfully", "✓ built in", …) clears the process's errors stamped at or before the success line. Errors emitted after it survive. Build-start signals ("recompiling…") never clear. `vite build --watch`'s bare "built in 9ms." counts. The Vite dev server prints no success line: there a build failure is retired when every source it named is served without an error (2xx/3xx GET) through a proxy of the same project. A retired build failure turns its in-page card *Verified*; a stopped process only clears it. |
| `on-proc-stop` | bool | `true` | Explicit stop/restart clears that process's errors. Crash restarts do **not** clear — crash evidence is preserved for diagnosis. |
| `on-session-end` | bool | `true` | When a project's last session disconnects, its alert-ring entries are cleared alongside the startup log (incident inboxes are per-session and torn down anyway). |

## Recording Password Fields (`proxies.<id>.record-passwords` in `.agnt.kdl`)

The script agnt injects into proxied pages records form input. **The contents
of every non-password field are recorded**: the value of an `input` event (up
to 100 characters) and every change to an element's `value` attribute. They
land in the traffic log (`proxylog`), `currentpage` and the interaction and
mutation history in the page. Keystrokes are never recorded as characters in
any field (see `docs/mcp-tools.md`).

A password field is the exception: its `input` events carry an empty value and
nothing about a key pressed in it is kept. That holds for an input that is, or
in this page has been, `type="password"` (a "show password" button switches it
to `text`), one whose `autocomplete` is `current-password` or `new-password`,
and a web component whose `type` is `password`. For development
flows with **test accounts**, the operator can turn recording on for one proxy:

```kdl
proxies {
    dev {
        script "dev"
        record-passwords true
    }
}
```

**Use it with test accounts only.** The typed text is kept as is in the traffic
log and `currentpage`, where the agent reads it.

- **Typed values only.** The option covers the value of recorded `input`
  events. In page markup, captures and the mutation log a password field's
  value stays `[redacted]`, the page's own history does not hold it, and
  `replaytest` leaves it out of a scenario's typed steps (use `fields` /
  `field_env`). HTTP request bodies are not covered by this option in either
  direction: the traffic log keeps the login request as the page sent it.
- **Per proxy, operator only.** Only a proxy declared in `.agnt.kdl` can have
  it; a proxy an agent starts with `proxy start` never does. The value must be
  a bare `true` or `false`.
- **Visible.** Each time the daemon starts or restarts a proxy with it on, the
  project's startup log gets a `record_passwords_on` warning.
- **Trusted callers only.** The page is told to record only when it is served
  to a trusted caller (the local browser, an identified tailnet peer or a
  Cloudflare Access-verified caller; see *Exposure and the browser panel*).
  Every event on a password field carries `password: true`, and the proxy
  redacts its value and key when it comes from any other connection.
- **Off while exposed.** While a public URL is bound to the proxy (a tunnel,
  its named tunnel, or `public-url`) the page is not told to record, and the
  proxy redacts what a page opened earlier still sends. A tunnel started
  without a `proxy_id`, or by another program, binds no URL to the proxy: its
  visitors are not trusted and not recorded, but your own browser still is.
- Changing the key restarts the proxy, like its other keys.

## Auth Breakout (internal/config/agnt.go, auth-breakout in .agnt.kdl; runtime: internal/proxy/authbreakout.go)

The proxy's always-wrap model renders every page inside a content `<iframe>`.
Identity providers (Microsoft Entra/MSAL, Figma OAuth, Google, GitHub, Okta,
Auth0) refuse to render framed, so OAuth flows dead-end. The top-level
`auth-breakout` block hijacks those flows: a content-frame navigation (or
server 3xx) to a matching URL is carried out in a top-level window, and after
the IdP redirects back to the app origin the callback URL — hash fragment and
query intact — is replayed into the content iframe. Same tab, so
sessionStorage auth state (MSAL request nonce etc.) survives and
`handleRedirectPromise`-style callback handling works unchanged.

```kdl
auth-breakout {
    enabled true          // optional; declaring the block is the opt-in
    mode "popup"          // "popup" (default) or "top"
    patterns "login.microsoftonline.com" "figma.com/oauth"
}
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | bool | `true` when block present | `enabled false` keeps the block but turns it off |
| `mode` | string | `"popup"` | `popup`: auth runs in a named popup, app iframe stays alive (falls back to `top` when the popup is blocked). `top`: whole shell navigates to the IdP; the return redirect re-enters the proxy and is wrapped again |
| `patterns` | strings | common IdP set (`DefaultAuthBreakoutPatterns`) | Case-insensitive wildcard fragments matched against the full navigation URL. `*` matches any run; plain text matches as substring. Only navigations leaving the proxy origin are candidates |

Scope: project-wide — applies to every proxy of the project, on every daemon
creation path (autostart, URL detection, fallback port, explicit `proxy
start`, restart, restore).

MSAL apps additionally need `system: { allowRedirectInIframe: true }` in their
dev config, or the breakout never sees the navigation.

Interception routes, browser coverage, the MSAL caveat, and security notes:
**[auth-breakout.md](auth-breakout.md)**.

## Public Walkthrough Feedback (`internal/config/feedback.go`, `feedback` in the global `config.kdl`)

This block lives in the per-user `~/.config/agnt/config.kdl`, **not** in a
project's `.agnt.kdl` (where it is a parse error; see *The two config files*).

The `feedback` block bounds the public-plane anonymous feedback sink used by
published walkthroughs — the rate limit, per-post size cap, and retention ring.
The values encode the security spec §5
(`docs/design/2026-07-13-public-walkthrough-publish-security.md`).
See the operator guide: **[public-walkthroughs.md](public-walkthroughs.md)**.

```kdl
// ~/.config/agnt/config.kdl
feedback {
    rate-per-minute 10       // sustained feedback POST budget per (share, client)
    burst 5                  // token-bucket burst allowance per (share, client)
    max-body-bytes 4096      // max size of a single feedback POST body
    max-rows-per-share 500   // retention ring depth per share (oldest evicted)
    retention-days 90        // evict rows older than this many days
}
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `rate-per-minute` | int | `10` | Sustained feedback POST budget per (share, client). Excess ⇒ `429`, charged before the body is read. |
| `burst` | int | `5` | Token-bucket burst allowance per (share, client). |
| `max-body-bytes` | int | `4096` | Per-POST body cap. Over-cap ⇒ `413` (never truncated). |
| `max-rows-per-share` | int | `500` | Retention ring depth per share; oldest row evicted. |
| `retention-days` | int | `90` | Rows older than this are evicted. Retention is **500 rows OR 90 days, whichever first**. |

Every key is optional. An omitted or non-positive value falls back to its spec
default via `FeedbackConfig.Normalize` — a misconfigured value can never *disable*
a guard (a `0` rate would mean "never allow"; a `0` cap would mean "reject
everything"), so it is always replaced with the safe default rather than left
unbounded.

Behind the per-(share, client) bucket sits a **per-share aggregate** bucket at 6×
the configured rate and burst (60/min, burst 30 at the defaults). The per-client
bucket is charged first, so one client cannot drain a share alone, and a flood
spread over many addresses is bounded per share. *Client* is defined under
*Who a client is* below.

The `feedback` block is defined in `internal/config` (`KDLFeedback` →
`config.FeedbackConfig`), parses from the global `config.kdl`, and is honored by the live
limiter: `runDaemonStart` (`cmd/agnt/daemon.go`) loads the config and threads
`Feedback` into `DaemonConfig.FeedbackLimits`, and `buildPublicPlane` normalizes
only the *unset* fields to the spec §5 defaults above. A non-default value you set
(rate, burst, body cap, retention) takes effect on the running public feedback
route; a malformed config fails startup loud rather than falling back silently.

## Public Walkthrough Listener (`AGNT_PUBLIC_ADDR` environment variable)

The anonymous-viewer **public plane** for published walkthroughs is **opt-in**.
The token-gated public handler (`GET /s/{token}`, `/variants.json`,
`/walkthrough.json`, `POST /s/{token}/feedback`) is always *built* inside the
daemon so owner-scoped `publish feedback` reads work, but a dedicated public HTTP
listener is stood up **only** when `AGNT_PUBLIC_ADDR` is set — the daemon never
auto-binds a public port.

```sh
export AGNT_PUBLIC_ADDR="127.0.0.1:8899"   # bind the public plane on loopback:8899; unset = no public port
```

This is an environment variable, **not** a KDL key (`cmd/agnt/daemon.go`). A
bind failure is surfaced loud but is non-fatal: the control plane and dev proxy
stay up, only the public plane is unavailable. Unsetting it and restarting the
daemon removes the public surface entirely.

**Interface semantics — the value you choose is the exposure.** Setting
`AGNT_PUBLIC_ADDR` is the opt-in, but the *address* decides the interface, and a
bare `:8899` (equivalently `0.0.0.0:8899` / `[::]:8899`) binds **all**
interfaces — LAN-reachable without a tunnel. Per the operator posture
([AGNT.md § Exposure Posture](../AGENTS.md)) the shipped default is loopback and
any widening is a deliberate operator decision. Prefer `127.0.0.1:8899` plus a
tunnel unless you intend direct LAN/public reach; a non-loopback bind logs a
loud `public_listener_external` startup advisory (it is surfaced, never
rejected). The same applies to `agnt publish serve --addr`, whose default is
`127.0.0.1:8899`; a bare `:port` or `0.0.0.0` there binds every interface and
prints a warning.

**Bounds an operator sees without reading source.** Whatever interface it binds,
the public listener is hardened to public standard *unconditionally* (the same
caps hold whether or not you later point a tunnel at it):

- **Transport caps** (`internal/httpcaps`): `ReadHeaderTimeout 10s`,
  `ReadTimeout 30s`, `WriteTimeout 60s`, `IdleTimeout 120s`,
  `MaxHeaderBytes 1 MiB`, and a **max 256 concurrent connections**
  (`netutil.LimitListener`). These close slowloris, slow-read/write, idle
  keep-alive hoarding, and aggregate header-memory.
- **Body cap**: feedback POST bodies over `max-body-bytes` ⇒ `413`.
- **Request-rate caps** — see the `public-plane` block below.

### `public-plane` block (request-rate limits)

Like `feedback`, this block lives in the global `~/.config/agnt/config.kdl`.

```kdl
// ~/.config/agnt/config.kdl
public-plane {
    artifact-rate-per-minute 240   // sustained share GET budget per (share, client)
    artifact-burst 128             // token-bucket burst for share GETs per (share, client)
    outbound-rate-per-minute 120   // sustained guarded upstream-fetch budget per ORIGIN
    outbound-burst 96              // token-bucket burst per upstream origin
}
```

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `artifact-rate-per-minute` | int | `240` | Sustained `GET` budget per (share, client), shared by the document, its subresources, `variants.json`, and `walkthrough.json`. Excess ⇒ `429` (constant body, no share id/token). |
| `artifact-burst` | int | `128` | Burst allowance per (share, client). One page load is the document, both JSON snapshots, and up to 64 rewritten subresources (more for references inside stylesheets), so the burst must exceed that fan-out. |
| `outbound-rate-per-minute` | int | `120` | Guarded upstream-fetch budget **per upstream origin, across all shares**. Every redirect hop is charged to the origin it lands on. Over-budget ⇒ `503` before any outbound socket opens. |
| `outbound-burst` | int | `96` | Burst allowance per upstream origin. Must cover one document plus its rewritten subresources (up to 64) when they share the document's origin. |

The **outbound** cap is the amplification bound: with live-upstream publishing,
each artifact request to an upstream-bearing share triggers one guarded outbound
fetch to a third-party origin, so an unbounded inbound rate would become
unbounded outbound traffic at someone else's server. The origin allowlist
(`INV-13`) bounds *which* origins may be fetched; this cap bounds *how often*.
Its default is deliberately tighter than the inbound cap because it protects a
third party, not the daemon. An unset or non-positive key falls back to the
default (a guard is never disabled by omission).

**Who a client is.** Every per-client limit above, and the feedback limit, keys
on one resolved address (`PublicHandler.remoteAddr`, reduced by
`clientRateKey`):

- IPv4 (including IPv4-mapped IPv6) is keyed by the address; IPv6 by its **/64**,
  so rotating through a delegated prefix does not earn fresh buckets.
- The address is the **socket peer**, with one exception: `agnt publish serve
  --tunnel <provider>` takes it from the tunnel it started — only once that
  tunnel is up, and only for requests whose socket peer is loopback (the local
  tunnel agent). `cloudflare`: `CF-Connecting-IP`. `ngrok` and `tailscale`: the
  **rightmost** entry of `X-Forwarded-For`, which is the one the local agent
  appended; entries to its left are whatever the viewer sent and are never
  read. A missing header, or a value that is not an IP address, falls back to
  the socket peer. The `cloudflare` and `tailscale` rules were checked against
  live tunnels; the `ngrok` rule was **not** (it follows that agent's generally
  known behaviour); the per-share aggregate bucket below bounds a share either
  way.
- The daemon's `AGNT_PUBLIC_ADDR` listener **always** uses the socket peer. It
  starts no tunnel of its own, so there is no hop whose header it can trust,
  and there is no trusted-proxy setting. Behind a tunnel or reverse proxy you
  run yourself, all viewers share one per-client bucket and the per-share
  aggregate is the effective bound.

Limits that are not configurable (`internal/proxy/public_routes.go`):

- **Per-share aggregate** — every share `GET` also draws on a per-share bucket at
  8× the artifact rate and burst (1920/min, burst 1024 at the defaults; it scales
  with `artifact-rate-per-minute` / `artifact-burst`). The per-client bucket is
  charged first. Excess ⇒ `429`.
- **Pre-token per-client cap** — 2400 requests/min, burst 4096, per client, charged
  before the token is verified. It is the only cap on the token-less paths
  (`404`/`403`, the bundle asset, token guessing). Excess ⇒ `429`.
- **Concurrent upstream fetches** — at most 32 guarded upstream fetches in flight
  across the whole plane. A request waits up to 5s for a slot, then gets `503`
  with no fetch made.

The **dev proxy is intentionally not rate-capped**: it forwards to your own
backend, so the third-party amplification argument does not apply; its
public-entry risk is bounded by the transport + connection caps above.

See **[public-walkthroughs.md](public-walkthroughs.md)**.

## Shell Shims (`shims` in `.agnt.kdl`; runtime: `internal/shims/`, `internal/daemon/hub_shim.go`)

Per-project wrapper scripts in `<project>/.agnt/bin/`, prepended to `PATH` for
agnt-managed shells only (`agnt run`, session-hosts, ACP terminals). Shimmed
commands — `npm pnpm yarn bun vite next go cargo make kill killall pkill lsof
fuser` — route through the daemon and print feedback naming the MCP tool the
agent could have used directly. User shells are never touched.

```kdl
shims {
    enabled true              # default true when .agnt.kdl exists
    watch-script "dev"        # default: first of dev/watch/start/serve
    rules {
        build-restart {
            match "npm run build"     # glob over the full command line; * = any substring
            action "restart-watch"    # run, then restart the watch script
        }
        out-of-tree {
            match "go build*"
            action "reroute"
            dir "./.agnt-build"       # build away from the running watch
        }
        make-quiesce {
            match "make"
            action "quiesce"          # stop watch, run, restart watch
        }
    }
}
```

Actions: `route` (default for dev-server/build/test/kill/port classes — run
through the managed-process pipeline), `restart-watch`, `reroute`, `quiesce`,
`ignore`, `block`, `pass`; any other value fails the config load. Rule precedence is most-literal-wins (count of
non-`*` characters, then fewest `*`), not insertion order. Unmatched commands in known
classes route by default; unknown commands (e.g. `npm install`, `go mod tidy`)
pass through unless a rule says otherwise — an explicit `route` rule on such a
command runs it as a managed one-shot.

## Replay Test Redaction (`replaytest.redact` in `.agnt.kdl`; runtime: `internal/replaytest/redact.go`)

`replaytest stop` and `replaytest edit` redact a scenario before writing it to
`.agnt/replaytests/`. Built-in rules, on by default: secret response headers
(`Authorization`, `Cookie`, `Set-Cookie`, `Proxy-Authorization`, `X-Api-Key`
and other `*-api-key`, `*-token`, `*secret*` names), credential query values
in the navigation URL (`access_token`, `code`, `client_secret`, `sig`, ...),
JWTs anywhere, `Bearer`/`Basic` credentials in text, JSON and form fields with
secret names (`password`, `secret`, `token`, `access_token`, `refresh_token`,
`api_key`, `client_secret`, `authorization`, `session`, and any name ending in
`password`, `secret`, `token` or `apikey`), and typed values in password-,
token- or card-like inputs, and long random tokens in any URL query parameter
(32+ base64 or hex characters, not asset versions such as `ver`). A JWT becomes a placeholder JWT with the same
three-part shape; other values become `[redacted:<kind>]`. What replay
matches on (method, origin, templated path, query-key names, request-body
hash) is unchanged, and a JWT path segment is templated to `:jwt` on both
sides. `stop` and `edit` report counts by kind, never values.

The block adds rules; it cannot narrow the built-in ones short of turning them
all off:

```kdl
replaytest {
    redact {
        fields "email" "full_name"      // extra field names, case-insensitive, _ and - ignored
        keep-query "build" "page_id"    // query parameters whose long tokens are left (not credential names)
        patterns {
            email "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"   // each match -> [redacted:email]
        }
        defaults "off"                  // "on" (default) or "off"
    }
}
```

`defaults "off"` disables the built-in rules; every `stop` and `edit` then
says so in a WARNING line. A pattern that does not compile or matches the
empty string, an empty field name, or any other `defaults` value fails the
config load. The block is read on each `stop` and `edit`, so a change needs no
restart. If `.agnt.kdl` cannot be read at that moment, the built-in rules
still run and the message says the project rules were skipped.

## Design library (`design-library` in `.agnt.kdl`)

Use one `exclusive` line per group of class names that cannot apply together.

```kdl
design-library {
    render-states true
    exclusive "btn--ghost" "btn--danger" "btn--link"
    exclusive "btn--sm" "btn--lg"
}
```

State rendering is off by default. Review the file and run `agnt allow`
after editing it. The `states` argument overrides `render-states` for one
crawl. CSS discovery runs either way.

See the [state glossary](mcp-tools.md#state-glossary),
[budgets, timeouts and `no_shots`](mcp-tools.md#budgets-timeouts-and-no_shots)
and [Kiln timing example](mcp-tools.md#kiln-timing-and-coverage).

Libraries recorded by walking the app are in `.agnt/design-library/saved/`.
They hold no page text, titles or screenshots.

The project’s `.agnt/design-library/` stores observations, short button
and link labels, matched CSS and source locations, measurements, check
outcomes, findings and PNG previews. See
[budgets, timeouts and `no_shots`](mcp-tools.md#budgets-timeouts-and-no_shots)
for preview retention and `no_shots` semantics. Use
`design_library {action: "clear"}` to forget the library. See the
[state rendering quickstart](mcp-tools.md#quickstart).

Each group needs at least two distinct names. A name in two groups is a
configuration error. Matrix and the `exclusive_suggestions` field of
`design_library {action: "states"}` suggest groups from BEM names.
Only declare a group after confirming its modifiers cannot coexist.
Declaring the two sizes above excludes synthetic states with both sizes
while still allowing a small ghost button. See [possible states](mcp-tools.md#why-so-many-possible-states).

## Crawl safety (`crawl` in `.agnt.kdl`)

**Use `breakable true` only for a disposable, isolated environment.** By
approving this setting with `agnt allow`, the operator attests that the
environment is safe to reset. agnt checks the environment and mock wiring.
Breakable writes and script execution are unavailable until a later phase.

```kdl
scripts {
    seed-cart {
        run "npm run seed-cart"
    }
    reset-db {
        run "npm run reset-test-db"
    }
}
mocks {
    services {
        stripe
        postmark
    }
}
crawl {
    breakable true
    providers "stripe" "postmark"
    issuer-env "OIDC_ISSUER"
    persona-check "/api/me"
    persona-login-click "Sign in"
    models "models"
    statewalk "statewalk"
    adapters "redux" "xstate"
    seeds "seed-cart"
    seed-timeout 60
    max-dom-only 0.5
    tlc
    env-files ".env" ".env.local" ".env.development" ".env.development.local"
    env-precedence "file"
    canary-timeout 30
    api-origins "http://127.0.0.1:4000"
    credentials {
        stripe "STRIPE_SECRET_KEY" "STRIPE_API_KEY"
    }
    base-url-env {
        stripe "STRIPE_API_BASE"
    }
    canaries {
        stripe "/api/products"
        postmark "/api/mail/templates"
    }
    reset "reset-db"
}
```

- Use `no-sign-in true` instead of `issuer-env` for an app without sign-in.
  Otherwise the named variable must match the project's dev-oidc issuer.
- List additional HTTP(S) backends in `api-origins`, without paths. Each
  backend, including the proxy target, must resolve only to loopback and
  belong to a managed process of this project or a descendant.
- List mock services under `providers`. Optional `credentials` and
  `base-url-env` entries name the variables the app reads. The generic
  `AGNT_MOCK_<SERVICE>_URL` remains checked. Supply documented test credentials
  or a configured mock token for every declared credential assignment in
  launch records and project `.env*` files (except examples and samples).
- Stripe has no default base-URL variable. In the `base-url-env` block,
  set `stripe "<VAR>"` to the variable your app passes to the Stripe
  client's host option. Stripe SDKs have no documented environment
  variable for this setting.
- B4 rejects a known live key shape under **any** variable name, even for
  undeclared providers, overridden assignments, `*.example`, `*.sample`,
  `.envrc` and files outside `env-files`. It reports the variable, source and
  public prefix. Discovery follows directory links inside the project and
  counts each real directory once toward the 5,000-directory limit.
- B5 and B6 check the effective mock URLs and dev-oidc issuer per backend.
  List the files the dev server loads in `env-files`, lowest precedence first.
  The example shows the default order. Use distinct project-relative paths
  with a filename starting with `.env`. Later assignments win. With
  `env-precedence "file"` (default), files override launch values. With
  `"process"`, files only fill missing launch variables. Other files have
  no effect on URL or issuer selection. The report names the winning source.
- Declare one read-only GET path per provider in `canaries`. The app should
  forward `X-Agnt-Crawl-Run` to the corresponding mock for attribution.
  Only the registered nonce selects the run's private, loopback-pinned
  upstream connections. `canary-timeout` sets a deadline for each GET in
  whole seconds (1 through 600, default 30).
  `reset` must name a declared script. Verification resets only the mocks.
- After editing the config, approve it again and restart managed backends
  so their launch records reflect the approved variables and tokens.
- `static-assets "on"` (default) or `"off"`. In the guarded link walk (the
  design library crawl), stylesheets, fonts and images that the page loads
  from other `https` origins, such as a CDN, are fetched by agnt's guarded
  fetcher and handed to the browser, so their CSS is read. That fetcher:
  - fetches only URLs the page itself requested;
  - refuses private, loopback, link-local and metadata addresses on every
    redirect hop;
  - sends no cookies or credentials;
  - caps size and count.

  Chrome follows redirects so relative CSS references use the final
  stylesheet URL. The crawl report lists fetches and refusals. `"off"`
  disables external asset fetching. In either setting, the browser loads
  static GETs to the app's backend through the dev proxy. Requests already
  addressed to the proxy pass through unchanged.

agnt cannot verify

- server-to-server calls to services that are **not** declared providers;
- credentials the app reads from places other than its env and `.env*` files, such as a secrets manager or a config file;
- a database that is not disposable.

**Models and bindings.** Keep the statewalk model in `models/<name>.kdl`
and its bindings in `models/<name>.agnt.json`. The bindings map roles to
personas, fixtures to seeds, and model actions and states to operations and
observations. They cannot define commands. The approved `models` directory
defaults to `models` and must stay inside the project. The `statewalk`
executable defaults to `statewalk` on PATH. List declared scripts in
`seeds`. Each must exit successfully within `seed-timeout` (1–600 seconds,
default 60).

- `persona-check` is required for breakable runs unless `no-sign-in true`.
  The driver design calls for a same-origin GET from the page using
  `fetch(path, {credentials: "include"})`. For a signed-in persona, HTTP 200
  must return a JSON object whose top-level `email` equals the persona's
  email claim. For `anon`, accept 401 or 403, or 200 with a JSON object
  whose `email` is absent, null or empty. Anything else is a driver fault
  (`setup_failed: signed in as <got>, expected <persona>`). Set the optional
  `persona-login-click` to the accessible name of the login button when
  sign-in requires a click.
- `adapters` opts into `redux` or `xstate` bindings. Framework observations
  are planned for C3. The optional CI settings are validated now for C4.
  `max-dom-only` limits the fraction of observed states identified from the
  DOM alone (0–1), and a bare `tlc` enables statewalk model checking with Docker.

See the [crawl tool](mcp-tools.md#crawl-tool) for checks and receipts.

## Mocks (`mocks` in `.agnt.kdl`; runtime: `internal/mocks/`, `internal/daemon/mocks.go`)

Runs stand-ins for external services on loopback. User guide:
`site/docs/features/mocks.md`; design: `docs/design/2026-12-15-mock-services.md`.
Playbooks read `.agnt/mocks/app.json`: how to drive the app (checkout, order
readings, and `links`, the flows that finish from an emailed link). Its fields
are documented in `site/docs/features/mocks.md` § Playbooks.

```kdl
mocks {
    app "http://localhost:3000"
    services {
        stripe {
            webhook "http://localhost:3000/api/webhooks/stripe"
            // port 12111         // default: any free one
        }
        resend
        inventory {
            file ".agnt/mocks/inventory.json"
        }
    }
}
```

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | `false` keeps the block and turns the mocks off. |
| `app` | none | The dev app's address. Playbooks send requests there. Loopback only. |
| `services.<name>` | | `stripe`, `paypal`, `sendgrid`, `resend`, `postmark`, `mailgun`, `ses`, `twilio`, or your own name with a `file`. An unknown name is an error in the startup log (`mock_problem`); the other services run. |
| `services.<name>.port` | `0` (any free port) | The mock's port on `127.0.0.1`. If it is taken, a free one is used and the log says so. |
| `services.<name>.webhook` | none | Where the service's events are sent. Loopback only. Without it events are logged as not sent. It may carry basic-auth credentials (`http://hooks:secret@localhost:3000/hooks/postmark`): they are sent as the `Authorization` header, and the password is shown as `xxxxx` in the status and the delivery log. |
| `services.<name>.events` | all | The event types the webhook subscribes to, compared without case, such as `events "Bounce" "SpamComplaint"` for Postmark. Others are not sent, and the log records them as `not_subscribed`. |
| `services.<name>.token` | none | Postmark only: the server token the app sends. With it, any other token is refused (401, ErrorCode 10), a GUID-shaped one included; `POSTMARK_API_TEST` still works. Without it the mock cannot know which token is right, so it accepts any GUID-shaped token. Use the same made-up GUID here and in the app's dev settings, not a live token. Set on another service, it is reported in the startup log (`mock_problem`) and ignored. |
| `services.<name>.senders` | none | Postmark only: the confirmed sender signatures, as addresses or `"@domain"` for a whole domain, such as `senders "@example.com"`. With them, a send from any other From is refused as Postmark refuses an unconfirmed sender (422, ErrorCode 400). Without them any From is accepted. |
| `services.<name>.streams` | none | Postmark only: message streams the app sends on besides `outbound` and `broadcast`, such as `streams "receipts"`. A send to a stream that is not listed is refused (422, ErrorCode 1235), as Postmark refuses one that does not exist. |
| `services.<name>.file` | none | A mock you describe, relative to the project: routes with `when` conditions (exact values, `regex`, `present`, `absent`), stateful `scenario`s, ordered `responses`, templates and per-route `fault`s (Pro), and collections (`site/docs/features/mocks.md` § Write your own). The `mocks` tool's `from_recording` writes one from a replay or flow recording. The JSON file is data and is not bound to `agnt allow`; naming it here is. |

**What scripts are given.** `AGNT_MOCK_<SERVICE>_URL` for every service, plus:
`STRIPE_WEBHOOK_SECRET` and `AGNT_MOCK_STRIPE_WEBHOOK_SECRET`;
`AGNT_MOCK_PAYPAL_WEBHOOK_ID`; `AGNT_MOCK_SENDGRID_WEBHOOK_PUBLIC_KEY`;
`RESEND_BASE_URL`, `RESEND_API_URL` and `AGNT_MOCK_RESEND_WEBHOOK_SECRET`;
`AGNT_MOCK_MAILGUN_WEBHOOK_SECRET`; `AWS_ENDPOINT_URL_SESV2`; and
`AGNT_MOCK_<NAME>_WEBHOOK_SECRET` for your own. A variable the script's `env`
block or a stored secret sets is left alone and logged (`mocks_env_overridden`).

**agnt in WSL, the script on Windows.** Under WSL agnt names the variables of
the mocks and the outbox in `WSLENV`, so a Windows program the script starts
gets them. Entries you have in `WSLENV` stay as they are. The script's own `env`
and stored secrets do not cross by themselves; name them in the block:
`env { WSLENV "API_KEY/w" }`.
The mocks listen on `127.0.0.1` in WSL, which Windows reaches through WSL's
forwarding of localhost, on by default. When a script names a Windows program
(`.exe`, `.cmd`, `.bat`), agnt asks the mocks from Windows once. If they do not
answer, the startup log has the warning `mocks_unreachable_from_windows`: the
app's calls are not mocked. Check that `%UserProfile%\.wslconfig` does not set
`localhostForwarding=false`, or run agnt on Windows. The outbox is not checked.

**Lifetime.** State is in memory until a reset, an edit to the block, the end
of the project's last session, or the deletion of the project directory (the
mocks and the outbox stop and their ports close; the log says `mocks_stopped`).
A plain `agnt mcp` (no `channel` block, not under `agnt run`) counts as a
session: it registers one for its project, so mocks its autostart started stop
when it exits, or when it is killed and its connection drops.
A block approved with `agnt allow` while a session is open starts at the next
`mocks` or `outbox` call. A script already running needs a restart to get new
addresses. When the outbox is on, email and texts sent to a mock are in it.

## Build checks (`ci` in `.agnt.kdl`)

What `agnt ci run` plays in a build job, and how the app is started for it. How to
use it: [ci.md](ci.md).

```kdl
ci {
    scripts "app"
    app "http://127.0.0.1:4310"
    ready "/healthz"
    ready-timeout 60
    playbooks {
        webhook-late seed=1
        payment-ok-email-down seed=1 service="stripe"
    }
    replays "checkout"
}
```

| Key | Default | What it does |
|---|---|---|
| `scripts` | none | Scripts of this file to start, in this order. They get the mocks' addresses. agnt does not wait for one to finish before it starts the next, so build the app in a step of the job before. Without it the job must start the app itself. |
| `app` | the `mocks` block's `app` | The app's address, loopback only. With playbooks it must be the same as the `mocks` block's. |
| `ready` | `/` | The path that answers below 500 once the app is up. |
| `ready-timeout` | `60` | Seconds to wait for that, 1 to 600. |
| `playbooks` | none | One line for each playbook, by its id. `seed` (default 1) fixes its story; `service` names the mock when several fit. |
| `replays` | none | Names of the scenarios in `.agnt/replaytests/`. |

The block is read strictly: a key it does not know, a name given twice or a script
that is not declared is an error, so that a typing mistake never leaves a test out.

## Outbox (`outbox` in `.agnt.kdl`; runtime: `internal/outbox/`, `internal/daemon/outbox.go`)

Catches the email and notifications the project's app sends and shows them in
the panel's **Outbox** tab. Nothing is delivered. The block turns it on:

```kdl
outbox {
    // smtp-port 1025       // pin the mail port; default: any free one
    // notifications false  // leave the page's Notification API alone
    // enabled false        // keep the block, turn it off
    // production-url "https://app.example.com"  // the checks: see below
    // check-external-links true
    // spamc "/usr/bin/spamc"
    // spamd "127.0.0.1:783"
}
```

| Key | Default | What it does |
|---|---|---|
| `enabled` | `true` | `false` keeps the block and turns the outbox off. |
| `production-url` | none | The origin the project's mail links to in production (http or https with a host, checked when the file is read). The `check` action then reports any link to a development address as an error, and checks links to this origin against the app through the dev proxy. |
| `check-external-links` | `false` | Lets the `check` action request links to other sites (`HEAD` only, no cookies). Without it the check reaches only the project's app and mocks. A link that resolves to a private, loopback, link-local or CGNAT address is refused either way. |
| `spamc` | `spamc` on PATH | The SpamAssassin client the spam check runs; `"off"` turns the check off. agnt starts it as the user, from the approved file. |
| `spamd` | spamc's default | spamd's `host:port`; must be loopback (checked when the file is read). |
| `smtp-port` | `0` (any free port) | The mail catcher's port on `127.0.0.1`. Pin it for an app that reads its mail server from a file. If it is taken, a free port is used and the startup log says so (`outbox_port_taken`). |
| `notifications` | `true` | Record the page's and its service worker's notifications. They are still shown. |

**What scripts are given.** Every script agnt starts for the project gets
`SMTP_HOST`/`SMTP_PORT`, `MAIL_HOST`/`MAIL_PORT`, `EMAIL_HOST`/`EMAIL_PORT`,
`SMTP_URL`, `MAILER_DSN` and `AGNT_OUTBOX_URL`. They override the daemon's own
environment. A script's `env` block or a stored secret overrides them, a pair at
a time: if either sets `SMTP_HOST`, agnt leaves `SMTP_PORT` alone too, and logs
`outbox_env_overridden`, because mail sent there is **not** caught. An app that
loads a `.env` file over its environment, or that mails through a provider's
HTTP API, is not caught either.

**Email.** The catcher never relays. It accepts any AUTH PLAIN or LOGIN and
discards the credentials; it offers no STARTTLS. Limits: 10 MiB a message, 100
recipients, 20 connections, 600 messages a minute. What it refuses is answered
with an SMTP error the app sees, and counted in the panel and the `outbox` tool.

**SMS, push and chat.** Point the code that would call the provider at
`AGNT_OUTBOX_URL` and POST JSON:

```bash
curl -H 'Content-Type: application/json' "$AGNT_OUTBOX_URL" \
  -d '{"kind":"sms","to":"+15550100","text":"Your code is 123456"}'
```

Fields: `kind` (`email`, `notification`, `sms`, `push`, `chat`), `from`, `to`,
`title` or `subject`, `body` or `text`, `html`, `url`, `icon`. The URL carries a
random token that changes when the outbox starts; a request from a browser page
is refused.

**Lifetime.** Messages are kept in memory only: the newest 200, at most 64 MiB,
until you clear them, the project's last session ends, or the daemon stops.
Editing the block applies at once and keeps the messages. A script that is
already running keeps the address it was started with; the reconcile result names
the ones to restart.

**Who can read it.** Caught mail holds reset links and personal data. The
panel's list, the rendered message and the notification route answer only a
trusted caller (`controlCallerTrusted` for the WebSocket, `httpCallerTrusted`
for the routes): the local browser, an identified tailnet peer, or a Cloudflare
Access-verified caller. A public tunnel visitor is refused. Two things the trust
check does not separate: any process on this machine can reach the loopback
proxy, and scripts of the app itself run on the proxy's origin.

**Rendering.** A message is untrusted content. Scripts, frames, forms and link
targets are removed, and the document is served with `default-src 'none'` and
`sandbox` into a frame without `allow-scripts`. Images load only when they are
in the message or on the app's own origin; *Load remote images* allows the rest
for that message.

**Before and after.** Two messages count as the same template when kind, sender,
recipients and subject match, ignoring subject words that contain a digit or an
address. It is a guess from the outside: a subject that carries a name, or the
same email to somebody else, is not matched.

## WinForms and WPF apps (`internal/project/dotnet.go`, `internal/winapp/`)

Project detection recognises a project file with `OutputType` `WinExe` and
`UseWindowsForms` or `UseWPF`, at the root or inside a solution. Only the project
file is read, not `Directory.Build.props`. There is no key for it: the app is a
script like any other, and the generated `.agnt.kdl` for a root project holds

```kdl
scripts {
    dev {
        run "dotnet.exe run"
        autostart true
    }
}
```

- It has no proxy, because the app has no address.
- `dotnet.exe` is the Windows SDK, also from WSL, where `dotnet` is the Linux one
  and cannot start the app.
- Autostart is left off when a solution holds several desktop apps, and when agnt
  runs on Linux or macOS, where none can start.

In such a project the AI coding tool is told, in its system prompt and by
`detect`, to use Microsoft's [`winapp`](https://github.com/microsoft/winappCli)
to inspect, click, type and take screenshots. agnt looks for `winapp` on the
`PATH` (`winapp.exe` from WSL), checks its version against 0.9.0, the one it was
tested with, and says when it is missing or another version. agnt's own calls set
`WINAPP_CLI_TELEMETRY_OPTOUT=1`. The AI coding tool's calls do not: set the
variable yourself to turn `winapp`'s usage data off there too.

## Remaining `.agnt.kdl` keys

Keys documented in `internal/config/agnt.go`'s struct tags but not called out
above:

| Key | Notes |
|-----|-------|
| `alerts.enabled` | Master on/off for process-output alert monitoring. Default: `true`. |
| `alerts.patterns.<id> { pattern; severity }` | Custom alert regex, keyed by id. `severity`: `error`, `warning`, or `info`. |
| `alerts.disable "<id>" ...` | Disables built-in pattern ids by name. |
| `alerts.batch-window` | Seconds to batch alerts before delivery. Default: `3`. |
| `alerts.dedupe-window` | Seconds within which a duplicate alert is suppressed. Default: `60`. |
| `alerts.auto-forward { enabled; sources; severity }` | Which browser and proxy errors are typed to the agent. See the `alerts` table below. |
| `alerts.outage-hold { enabled; window-ms; transport-err-threshold; transport-err-window-ms; recovery-debounce-ms; js-cascade-patterns }` | Suppresses transport-cascade noise (dev-server restarts) that the process-state classifier can't see. Default: enabled, 3s window. See `OutageHoldConfig` doc comment in `agnt.go`. |
| `scripts.<name>.hooks { on-start; on-stop; on-crash; on-restart }` | Shell commands run at process lifecycle transitions; 5s timeout each, `AGNT_EVENT`/`AGNT_SCRIPT_ID`/`AGNT_EXIT_CODE` injected. |
| `scripts.<name>.auto-restart` | Restart the process automatically on exit. Default: `false` (manual restart from the overlay). |
| `scripts.<name>.shell` / `.shell-args` | Override the shell used for `run` (default: platform shell). See `ScriptConfig.ResolveShell`. |
| `scripts.<name>.ports` | Ports this script uses, for pre-flight orphan cleanup and `EADDRINUSE` recovery. |
| `scripts.<name>.depends-on` | Scripts that must be ready before this one starts. See "Script Dependency Timeouts" above. |
| `proxies.<id>.wait-for` | Script ids that must be ready before the proxy forwards requests (503 with `agnt_proxy_not_ready` until then). Every entry must be a declared script in the same `scripts {}` block. |
| `proxies.<id>.skip-tls-verify` | Disables upstream TLS cert verification (self-signed dev certs). Default: `false`. Listen side unaffected. |
| `proxies.<id>.url-pattern` | Regex filtering which detected URL triggers this proxy, for scripts that print multiple URLs. |
| `proxies.<id>.fallback-port` | Port used when script URL detection fails. |
| `proxies.<id>.max-log-size` | Max traffic-log entries retained. |
| `proxies.<id>.host` / `.port` / `.target` | Target host/port, or full backend URL (`target` is deprecated in favor of `url`). |
| `session.orphan-pgid-scan` | Daemon-startup crash-recovery scan for orphaned process groups. Default: `true`. |
| `setup.renudge-ttl-days` | Days to suppress the first-run setup nudge after a decline. Default: `7`. |
| `ai.persist-context` | Writes the agnt steering block into the agent's always-loaded context file (`AGENTS.md`, `QWEN.md`, …) for non-Claude agents. Default: `true`. |
| `ai.context` | Short project description injected at the top of the system prompt (ports, URLs, what the project is). |

## Live reconcile vs. restart required

The daemon reconciles a running project's `.agnt.kdl` against its live state
(`Daemon.ReconcileProjectConfig`, `internal/daemon/reconcile.go`) whenever the
file changes. Three tiers:

1. **Applied live, no restart** — `proxies.<id>.status-url` (display-only
   address) and the `dev-oidc {}` block are pushed onto the running
   proxy/issuer directly (`reconcile_apply.go`'s `applyStatusURLProject` /
   `applyDevOIDCProject`). The `outbox {}` block too (`applyOutbox`), but a
   running script keeps the mail address it was started with.
2. **Detected as changed → automatic restart** — any field folded into a
   script's or proxy's *signature* (`reconcile.go`'s `scriptSignature` /
   `proxySignature`): for scripts, `run`/`command`/`args`/`shell`/
   `shell-args`/`cwd`/`env`; for proxies, the effective target
   (`url`/`target`), `host`, `port`, `listen-port`, `bind`, `script`,
   `url-pattern`, `fallback-port`, `max-log-size`, `skip-tls-verify`,
   `record-passwords`,
   `allow-external`, `public-url`, `wait-for`, and `cloudflare-tunnel`. The
   daemon stops and restarts the process/proxy with the new config on the
   next reconcile pass — no full daemon restart needed, but the child
   process does restart.
3. **Next (re)start only** — everything else (`autostart`, `url-matchers`,
   `hooks`, `auto-restart`, `ports`, `depends-on`, `alerts.*`, `session.*`,
   `setup.*`, `ai.*`, `shims.*`) is read fresh each time a script/proxy is
   (re)started, but editing it alone does not trigger a signature change, so
   it takes effect on the next manual restart or session start, not
   immediately.

Routing semantics by class: dev servers start-or-reuse a managed process
(configured scripts go through the script registry); one-shot builds/tests run
managed, block until exit, and return exit code + output tail; `kill` is only
intercepted when every target resolves to a daemon-managed process of the same
project, validated before any stop is issued (otherwise real `kill` runs); `lsof`/`fuser` answer with the managed-process table plus the
`proc cleanup_port` hint.

Fail-open everywhere: unreachable daemon, missing session, or disabled config
makes the shim `exec` the real binary — a stale `.agnt/bin` is a no-op, never
a breakage. Cleanup is three-layered: `Daemon.Stop()` removes all registered
bin dirs, last-session teardown removes the project's bin dir, and a detached
`agnt shim watch` process (spawned by the daemon, own session) removes every
manifest entry if the daemon stays dead past a 30s grace window (daemon
auto-restart wins the race). Install bookkeeping lives in
`$XDG_STATE_HOME/agnt/shims/manifest.json`.

## Key index for the remaining `.agnt.kdl` blocks

Every key the parser accepts that has no section of its own above. The struct
definitions in `internal/config/agnt.go` carry the full comments.

### `project`

| Key | Notes |
|---|---|
| `type`, `name` | Informational only; nothing reads them. |
| `port-conflict` | See *Port Conflict Pre-flight*. |

### `scripts.<name>`

| Key | Notes |
|---|---|
| `run` | Shell command line. Run with `sh -c`, or `cmd.exe /c` on Windows and for a Windows-path `cwd`/command under WSL. |
| `command`, `args` | Executable and arguments, as the alternative to `run` (no shell). |
| `shell`, `shell-args` | Override the shell `run` uses. Without `shell-args` the flag is inferred from the shell's name (`/c`, `-Command`, `-c`). PowerShell (`powershell`, `pwsh`) runs with `-NoLogo -NoProfile`, so your profile is not loaded; set `shell-args` to load it. |
| `cwd` | Working directory, relative to the project root. |
| `env { NAME "value" }` | Extra environment for the script. |
| `autostart` | Start when a session opens. |
| `auto-restart` | Restart when the process exits. Default `false`. |
| `ports` | Ports the script listens on (1–65535), used by port pre-flight and EADDRINUSE recovery. |
| `url-matchers` | Patterns such as `"Listening on {url}"` that narrow URL detection in the script's output. |
| `depends-on` | See *Script Dependency Timeouts*. |
| `hooks { on-start on-stop on-crash on-restart }` | See *Lifecycle Hooks*. |

### `proxies.<id>`

| Key | Notes |
|---|---|
| `url` | Target URL, e.g. `"http://localhost:3000"`. |
| `port`, `host` | Shorthand for `http://<host>:<port>`; `host` defaults to `localhost`. |
| `target` | Older spelling of `url`; still accepted. |
| `script` | Link to a script: the proxy is created when a URL is detected in that script's output. |
| `url-pattern` | Regex choosing among several detected URLs (e.g. `":34115"`). |
| `fallback-port` | With `script`: the port to proxy if no URL is detected within 30s. A URL detected later replaces the fallback target on the same proxy port (open pages reconnect). |
| `autostart` | Start with the session. A proxy with an explicit target and no `script` autostarts anyway. |
| `listen-port` | Fixed port for the proxy itself (1–65535). The proxy binds exactly this port or fails; unset picks a stable hash-derived port. |
| `bind`, `allow-external` | See *Proxy Bind Address*. |
| `public-url`, `status-url` | See *Proxy Display Address*. |
| `cloudflare-tunnel { … }` | See *Named Cloudflare Tunnel*. |
| `skip-tls-verify` | Do not verify the target's TLS certificate. Default `false`. Without it, a certificate-verification failure is bypassed automatically (with a warning diagnostic) only when the target is `localhost` or every address it resolves to is loopback, private, link-local or a tailnet peer. Any other HTTPS target with a bad certificate fails with the certificate error and an error diagnostic until `skip-tls-verify` is set. |
| `record-passwords` | Record what is typed into password fields of this proxy's pages, for test accounts. Default `false`. See *Recording Password Fields*. |
| `wait-for` | Script names that must be running before the proxy forwards; until then requests get `503`. Every name must be a declared script. |
| `max-log-size` | Traffic-log entries kept. Default `1000`. |

### `ai`

| Key | Notes |
|---|---|
| `context` | Short project description placed at the top of the system prompt. |
| `append-system-prompt` | Text appended to the default system prompt. |
| `system-prompt` | Replaces the default system prompt entirely. |
| `helpers-cheat-sheet` | `false` omits the `__devtool.*` cheat sheet. Default `true`. |
| `persist-context` | `false` stops `agnt run` writing its steering block into the agent's context file. Default `true`. |
| `adapters { <agent> { disabled flag-name stdin-delay-ms aliases } }` | Per-agent injection overrides; see [agent-adapters.md](agent-adapters.md). Also read from the global `config.kdl`. |

### `alerts` (keys not covered by *Alert Push Channels* and *Error Retention*)

| Key | Default | Notes |
|---|---|---|
| `enabled` | `true` | Process-output alert monitoring. |
| `batch-window` | `3` | Seconds alerts are batched before delivery. |
| `dedupe-window` | `60` | Seconds a duplicate alert is suppressed. |
| `patterns { <id> { pattern severity } }` | none | Custom patterns: a regex and `error` (default), `warning` (alias `warn`) or `info`. Any other severity fails the config load. |
| `disable` | none | Built-in pattern ids to turn off. |
| `auto-forward { enabled sources severity }` | on, `"browser" "http"`, `"warning"` | Which browser and proxy errors are typed into the input of an agent agnt started. Each is typed once, with its cause and count; everything stays in `get_incidents` whatever this says. `sources` accepts only `browser` and `http`; `severity` only `error` (5xx only) or `warning` (4xx too). Any other value fails the config load. Missing static files (404) and dev-server reconnect noise (`outage-hold js-cascade-patterns`) are never typed. |
| `auto-forward { debounce }` | — | Deprecated, no effect: nothing reads it (repeats are merged by the incident pipeline). Accepted so existing files load; declaring it adds a config warning to the startup log. |
| `outage-hold { enabled window-ms transport-err-threshold transport-err-window-ms recovery-debounce-ms js-cascade-patterns }` | on, `3000`, `1`, `1000`, `500`, built-in list | Holds transport-cascade errors while a dev server restarts. Applies to this project's proxies only; another project connected to the same daemon keeps its own settings. |
| `incident-pipeline` | — | Deprecated, no effect; see *Alert Push Channels*. Declaring it adds a config warning to the startup log. |

### `channel`

MCP event forwarding; see [channel-mode.md](channel-mode.md).

| Key | Default | Notes |
|---|---|---|
| `enabled` | `false` | |
| `events` | all | Any of `error`, `diagnostic`, `interaction`, `http`, `custom`, `panel_message`, `responsive_request`. |
| `severity` | `"warning"` | Minimum severity: `trace`, `debug`, `info`, `warning`, `error`. |
| `dedupe-window` | `2000` | Milliseconds; `0` disables deduplication. |
| `reply-tool` | `true` | Register the channel-reply tool. |

### `beagleterm`

`agnt run` inside a BeagleTerm terminal; see [beagleterm.md](beagleterm.md).

| Key | Default | Notes |
|---|---|---|
| `enabled` | auto | Omitted: on when `BEAGLE_PROCESS_ID` is set and `beaglectl` is found. `true`: warn when unavailable. `false`: off. |
| `browser-panel` | `true` | Open autostarted proxies in a BeagleTerm browser panel. |
| `activity` | `true` | Mirror agent working/idle to the BeagleTerm dock. Set `false` when BeagleTerm's own agent hooks report activity. |
| `notify` | `true` | BeagleTerm notification per alert batch delivered to the agent. |
| `mailbox` | none | BeagleTerm address (`%N`, processId, `@N`, name) that also receives each delivered batch. |
| `process-panes` | `false` | Open a pane per autostarted process following its output. |

### `session`

| Key | Default | Notes |
|---|---|---|
| `orphan-pgid-scan` | `true` | At daemon start, reap process groups whose session leader died (Linux, macOS). |
| `detach-key` | `"ctrl-\ ctrl-\"` | The `agnt attach` detach chord: two space-separated `ctrl-<char>` tokens. |

### `setup`

| Key | Default | Notes |
|---|---|---|
| `renudge-ttl-days` | `7` | Days the first-run setup prompt stays quiet after being declined. |

### `hook-rules`

`bypass-env`, `bash-patterns { <name> { pattern action replacement reason } }`
and `prompt-patterns { <name> { pattern reminder } }`; see
[hook-rules.md](hook-rules.md).
