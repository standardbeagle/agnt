<!-- Written by models/pages.py from models/chaos.kdl. Change the model, then run models/pages.py chaos. -->
# The states of `chaos`

What the model [`chaos.kdl`](chaos.kdl) says. [README.md](README.md) has its rules and how agnt is checked against it.

## Engine

```mermaid
stateDiagram-v2
    [*] --> Off
    Off --> On : enable
    On --> On : enable
    On --> Off : disable
    Off --> Off : disable
```

| State | How it shows | Note |
|---|---|---|
| Off | `chaos status` reports chaos_enabled false |  |
| On | `chaos status` reports chaos_enabled true |  |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| enable | client | C-1: chaos_operation enable turns the master switch on |  |  |  |
| disable | client | C-1: chaos_operation disable turns it off; rules stay |  |  |  |

## Rule

```mermaid
stateDiagram-v2
    [*] --> Absent
    Absent --> Armed : set
    Armed --> Armed : setAgain
    Spent --> Armed : setAgain
    Cleared --> Armed : setAgain
    Armed --> Cleared : clear
    Spent --> Cleared : clear
    Cleared --> Cleared : clear
```

| State | How it shows | Note |
|---|---|---|
| Absent | `chaos list_rules` does not list r1 |  |
| Armed | listed, enabled; times_applied below max_hits | hits left |
| Spent | listed; times_applied equals max_hits | C-4: max_hits reached |
| Cleared | as Absent | C-3 |

| Data | How it shows |
|---|---|
| hits | the rule's times_applied in `chaos list_rules` |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| set | client | C-2: chaos_operation set with enabled and the one rule {r1, lost_response, max_hits 1} replaces the rules and turns chaos on |  | e Off -> On; set hits 0 |  |
| setAgain | client | C-2: the same set on an existing rule set: a fresh rule, no hits yet |  | e Off -> On; set hits 0 |  |
| clear | client | C-3: chaos_operation clear drops every rule, resets the stats and turns chaos off |  | e On -> Off |  |

## Request

```mermaid
stateDiagram-v2
    [*] --> Unsent
    Unsent --> Lost : sendHit
    Unsent --> Answered : send
```

| State | How it shows | Note |
|---|---|---|
| Unsent | not sent yet |  |
| Answered | the client got the app's own answer (HTTP 200, the app's body) |  |
| Lost | the client got no HTTP response at all: the connection was reset or closed, as when an answer is lost on the network |  |

| Data | How it shows |
|---|---|
| served | 1 when the app received the request (the app's own request log) |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| sendHit | browser | C-5: a request the armed rule matches: the app does the work and the answer is lost; C-4: it spends the rule | e is On and r1 is Armed | r1 Armed -> Spent; set served 1; add r1.hits 1 (cap 3) |  |
| send | browser | C-6: with chaos off, no rule, or the rule spent, the request goes through untouched | not (e is On and r1 is Armed) | set served 1 |  |

## What always holds

| Rule | Condition |
|---|---|
| a-spent-rule-was-hit | `r1 is Spent => r1.hits == 1` |
