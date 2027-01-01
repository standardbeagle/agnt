<!-- Written by models/pages.py from models/proxy.kdl. Change the model, then run models/pages.py proxy. -->
# The states of `proxy`

What the model [`proxy.kdl`](proxy.kdl) says. [README.md](README.md) has its rules and how agnt is checked against it.

## Daemon

```mermaid
stateDiagram-v2
    [*] --> Up
    Up --> Up : restart
    Up --> Up : crash
```

| State | How it shows | Note |
|---|---|---|
| Up | `agnt daemon status` says it is running |  |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| restart | operator | D-4: a graceful stop and a fresh start, as `agnt daemon restart`, `agnt upgrade` and the installer do |  |  |  |
| crash | operator | D-5: the daemon process dies (SIGKILL) and the next command starts a new one |  |  |  |

## Proxy

```mermaid
stateDiagram-v2
    [*] --> Absent
    Absent --> Running : start
    Running --> Running : startAgain
    Stopped --> Running : startAgain
    Running --> Stopped : stop
    Running --> Running : restart
```

| State | How it shows | Note |
|---|---|---|
| Absent | `proxy status` answers not found and nothing listens where it would |  |
| Running | `proxy status` says running and a request to the listen address it was started on reaches the project's app |  |
| Stopped | as Absent | D-2: stop removes the proxy |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| start | client | D-1: `proxy start` with an id and a target URL |  |  |  |
| startAgain | client | D-1: start under an id that is running is idempotent (already_running); after a stop it starts afresh |  |  |  |
| stop | client | D-2: `proxy stop`; a proxy that does not exist is refused not_found |  |  | not_found from Stopped |
| restart | client | D-3: `proxy restart` keeps the proxy; one that does not exist is refused not_found |  |  | not_found from Stopped |
