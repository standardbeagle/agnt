<!-- Written by models/pages.py from models/service-mocks.kdl. Change the model, then run models/pages.py service-mocks. -->
# The states of `service-mocks`

What the model [`service-mocks.kdl`](service-mocks.kdl) says. [README.md](README.md) has its rules and how agnt is checked against it.

## Project

```mermaid
stateDiagram-v2
    [*] --> Open
    Open --> Ended : end
    Ended --> [*]
```

| State | How it shows | Note |
|---|---|---|
| Open | `agnt session list` lists the session active |  |
| Ended | it lists none |  |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| end | developer | S-4: the project's last session ends, and its mocks with it: the app's connection closes without a word, so the app keeps the mocks it has |  | every other Connection in Ready -> Closed |  |

## Connection

```mermaid
stateDiagram-v2
    [*] --> Away
    Away --> Greeted : dial
    Away --> Refused : dialLate
    Greeted --> Ready : list
    Greeted --> Refused : listLate
    Ready --> Closed : leave
    Closed --> [*]
    Refused --> [*]
```

| State | How it shows | Note |
|---|---|---|
| Away | not dialed |  |
| Greeted | the daemon sent the token the app was started with; the app has not listed its services |  |
| Ready | the daemon said ready, and the connection is open |  |
| Closed | the connection ended, with no message |  |
| Refused | the daemon said why it has no mocks for the app, and the connection ended |  |

| Step | Who | What happens | Only when | Also changes | Refused |
|---|---|---|---|---|---|
| dial | app | S-1: the app says hello with its launch and is answered with its token | p is Open |  |  |
| dialLate | app | S-5: the launch ended with the project's last session; no token is sent | p is Ended |  |  |
| list | app | S-2: the app lists its services and is sent the mocks, then ready. S-3: an older connection of the app closes | p is Open | every other Connection in Ready -> Closed |  |
| listLate | app | S-5: the mocks ended after the hello; the app is not attached to them | p is Ended |  |  |
| leave | app | the app exits |  |  |  |

## What always holds

| Rule | Condition |
|---|---|
| no-app-on-ended-mocks | `p is Ended => count(Connection, Ready) == 0` |
| one-connection-per-app | `count(Connection, Ready) <= 1` |
