<!-- Written by models/pages.py from models/mocks.kdl. Change the model, then run models/pages.py mocks. -->
# The states of `mocks`

What the model [`mocks.kdl`](mocks.kdl) says. [README.md](README.md) has its rules and how agnt is checked against it.

## Mock

```mermaid
stateDiagram-v2
    [*] --> Off
    Off --> [*]
```

| State | How it shows | Note |
|---|---|---|
| Off | nothing listens on the mock's port |  |
| Listening | the mock's port answers like the provider (stripe: 401 without a key) |  |

## Project

```mermaid
stateDiagram-v2
    [*] --> Present
    Present --> Deleted : delete
    Deleted --> [*]
```

| State | How it shows | Note |
|---|---|---|
| Present | the project directory exists |  |
| Deleted | the project directory is gone |  |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| delete | developer | M-4: the worktree is removed (rm -rf), with or without a session open |  |  |  |

## Session

```mermaid
stateDiagram-v2
    [*] --> Absent
    Absent --> Open : open
    Open --> Ended : end
    Open --> Ended : endLast
    Ended --> [*]
```

| State | How it shows | Note |
|---|---|---|
| Absent | `agnt session list` does not list it |  |
| Open | `agnt session list` lists it active |  |
| Ended | as Absent |  |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| open | developer | M-1: `agnt run` in the project registers a session; its autostart starts the mocks | dir is Present | m Off -> Listening |  |
| end | developer | M-2: a session that is not the project's last ends; the mocks stay | count(Session, Open) >= 2 or count(Client, Attached) >= 1 |  |  |
| endLast | developer | M-3: the project's last session ends and no client of it is left: the mocks stop | count(Session, Open) == 1 and count(Client, Attached) == 0 | m Listening -> Off |  |

## Client

```mermaid
stateDiagram-v2
    [*] --> Absent
    Absent --> Attached : runScript
    Attached --> Gone : quit
    Attached --> Gone : quitLast
    Gone --> [*]
```

| State | How it shows | Note |
|---|---|---|
| Absent | no MCP client runs in the project |  |
| Attached | the MCP client runs in the project |  |
| Gone | as Absent |  |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| runScript | client | M-5: an MCP client runs a declared script (`run` with its script_name); with no session, this starts the mocks | dir is Present | m Off -> Listening |  |
| quit | client | M-6: the MCP client exits while a session holds the project | count(Session, Open) >= 1 |  |  |
| quitLast | client | M-6: the MCP client exits and nothing else holds the project: its script and mocks stop | count(Session, Open) == 0 | m Listening -> Off |  |

## What always holds

| Rule | Condition |
|---|---|
| a-mock-has-a-holder | `m is Listening => count(Session, Open) + count(Client, Attached) >= 1` |
