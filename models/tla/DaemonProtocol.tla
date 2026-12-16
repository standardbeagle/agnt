--------------------------- MODULE DaemonProtocol ---------------------------
(***************************************************************************)
(* The daemon <-> MCP clients <-> proxies protocol of agnt.                *)
(*                                                                         *)
(* Several clients (agnt run sessions, each with its MCP server) share one *)
(* daemon. A proxy belongs to a project; the project's sessions hold it.   *)
(* The daemon can be stopped gracefully (what `agnt upgrade` and the       *)
(* installer do), crash, and be started again (a restart, or a new binary  *)
(* replacing the old one). Clients reconnect to the new daemon.            *)
(*                                                                         *)
(* Three switches name the design choices the module compares:            *)
(*   KeepStateOnStop   a graceful stop keeps the persisted proxy list, so  *)
(*                     the next daemon restores the proxies;               *)
(*   TellOnReconnect   a client that reconnects is told which of the       *)
(*                     proxies it relied on are gone;                      *)
(*   TellOthersOnStop  a client that stops a proxy other connected        *)
(*                     clients of the project rely on tells them;          *)
(*   ReapUnclaimed     the new daemon stops a restored proxy that no       *)
(*                     session of its project has claimed.                 *)
(* models/tla/README.md says which configuration is the code on main and   *)
(* what TLC reports for each.                                              *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS KeepStateOnStop, TellOnReconnect, TellOthersOnStop, ReapUnclaimed, MaxGen

Clients  == {"c1", "c2", "c3"}
Projects == {"A", "B"}
Proxies  == {"pA", "pB"}
ProjOf   == [c \in Clients |-> IF c = "c3" THEN "B" ELSE "A"]
PProj    == [p \in Proxies |-> IF p = "pA" THEN "A" ELSE "B"]

VARIABLES
    up,         \* the daemon process is running
    gen,        \* the daemon's incarnation (1 = the first)
    alive,      \* [Clients -> BOOLEAN]: the client process is running
    conn,       \* [Clients -> 0..MaxGen]: the incarnation it is connected to, 0 = none
    sess,       \* the clients the running daemon has registered as sessions
    listening,  \* [Proxies -> BOOLEAN]: the proxy's listener is open (in the daemon)
    persisted,  \* the proxies in the daemon's state file
    view,       \* [Clients -> SUBSET Proxies]: the proxies the client started and relies on
    told        \* [Clients -> SUBSET Proxies]: the proxies the client was told it lost

vars == <<up, gen, alive, conn, sess, listening, persisted, view, told>>

TypeOK ==
    /\ up \in BOOLEAN
    /\ gen \in 1..MaxGen
    /\ alive \in [Clients -> BOOLEAN]
    /\ conn \in [Clients -> 0..MaxGen]
    /\ sess \subseteq Clients
    /\ listening \in [Proxies -> BOOLEAN]
    /\ persisted \subseteq Proxies
    /\ view \in [Clients -> SUBSET Proxies]
    /\ told \in [Clients -> SUBSET Proxies]

Init ==
    /\ up = TRUE
    /\ gen = 1
    /\ alive = [c \in Clients |-> TRUE]
    /\ conn = [c \in Clients |-> 0]
    /\ sess = {}
    /\ listening = [p \in Proxies |-> FALSE]
    /\ persisted = {}
    /\ view = [c \in Clients |-> {}]
    /\ told = [c \in Clients |-> {}]

Connected(c) == up /\ alive[c] /\ conn[c] = gen
ProjectProxies(j) == {p \in Proxies : PProj[p] = j}
Open == {p \in Proxies : listening[p]}
\* The project's last registered session is leaving: its proxies stop and leave the state file.
StopProject(j) ==
    /\ listening' = [p \in Proxies |-> IF PProj[p] = j THEN FALSE ELSE listening[p]]
    /\ persisted' = persisted \ ProjectProxies(j)
OtherSessionOf(c, s) == \E o \in s \ {c} : ProjOf[o] = ProjOf[c]

(* A client connects (or reconnects) to the running daemon and registers   *)
(* its session. With TellOnReconnect it learns which proxies it relied on  *)
(* are gone and stops relying on them.                                     *)
Connect(c) ==
    /\ up /\ alive[c] /\ conn[c] # gen
    /\ conn' = [conn EXCEPT ![c] = gen]
    /\ sess' = sess \cup {c}
    /\ IF TellOnReconnect
         THEN /\ told' = [told EXCEPT ![c] = @ \cup (view[c] \ Open)]
              /\ view' = [view EXCEPT ![c] = @ \cap Open]
         ELSE UNCHANGED <<told, view>>
    /\ UNCHANGED <<up, gen, alive, listening, persisted>>

(* The client starts its project's proxy (MCP `proxy start`). A start of  *)
(* one already running is idempotent: the client relies on it too.        *)
StartProxy(c, p) ==
    /\ Connected(c) /\ c \in sess
    /\ PProj[p] = ProjOf[c] /\ p \notin view[c]
    /\ listening' = [listening EXCEPT ![p] = TRUE]
    /\ persisted' = persisted \cup {p}
    /\ view' = [view EXCEPT ![c] = @ \cup {p}]
    /\ UNCHANGED <<up, gen, alive, conn, sess, told>>

(* The client stops a proxy it relies on (MCP `proxy stop`). Proxies are  *)
(* the project's, so another client of the project may rely on it too;    *)
(* with TellOthersOnStop the connected ones are told.                     *)
StopProxy(c, p) ==
    /\ Connected(c) /\ p \in view[c] /\ listening[p]
    /\ listening' = [listening EXCEPT ![p] = FALSE]
    /\ persisted' = persisted \ {p}
    /\ LET others == {o \in Clients \ {c} : TellOthersOnStop /\ Connected(o) /\ p \in view[o]}
       IN /\ view' = [o \in Clients |-> IF o = c \/ o \in others THEN view[o] \ {p} ELSE view[o]]
          /\ told' = [o \in Clients |-> IF o \in others THEN told[o] \cup {p} ELSE told[o]]
    /\ UNCHANGED <<up, gen, alive, conn, sess>>

(* The client exits for good. Connected, it unregisters, and when it is    *)
(* the project's last session the project's proxies stop. Disconnected     *)
(* (the daemon is down or replaced), the daemon cannot hear it.           *)
Leave(c) ==
    /\ alive[c]
    /\ alive' = [alive EXCEPT ![c] = FALSE]
    /\ conn' = [conn EXCEPT ![c] = 0]
    /\ view' = [view EXCEPT ![c] = {}]
    /\ IF Connected(c) /\ c \in sess
         THEN /\ sess' = sess \ {c}
              /\ IF OtherSessionOf(c, sess) THEN UNCHANGED <<listening, persisted>>
                                            ELSE StopProject(ProjOf[c])
         ELSE UNCHANGED <<sess, listening, persisted>>
    /\ UNCHANGED <<up, gen, told>>

(* The daemon sees a registered session's control connection closed      *)
(* without an unregister (the client was killed) and cleans it up.        *)
DropDead(c) ==
    /\ up /\ c \in sess /\ ~alive[c]
    /\ sess' = sess \ {c}
    /\ IF OtherSessionOf(c, sess) THEN UNCHANGED <<listening, persisted>>
                                  ELSE StopProject(ProjOf[c])
    /\ UNCHANGED <<up, gen, alive, conn, view, told>>

(* A graceful stop: `agnt daemon stop`, `agnt upgrade`, the installer.     *)
(* Every listener closes with the daemon; every connection drops.         *)
DaemonStop ==
    /\ up /\ gen < MaxGen
    /\ up' = FALSE
    /\ listening' = [p \in Proxies |-> FALSE]
    /\ persisted' = IF KeepStateOnStop THEN persisted ELSE {}
    /\ sess' = {}
    /\ conn' = [c \in Clients |-> 0]
    /\ UNCHANGED <<gen, alive, view, told>>

(* A crash: the same, but nothing gets to edit the state file.            *)
DaemonCrash ==
    /\ up /\ gen < MaxGen
    /\ up' = FALSE
    /\ listening' = [p \in Proxies |-> FALSE]
    /\ sess' = {}
    /\ conn' = [c \in Clients |-> 0]
    /\ UNCHANGED <<gen, alive, persisted, view, told>>

(* The next daemon starts (auto-start on a client's next command, or a    *)
(* new binary) and restores the proxies in its state file.               *)
DaemonStart ==
    /\ ~up
    /\ up' = TRUE
    /\ gen' = gen + 1
    /\ listening' = [p \in Proxies |-> p \in persisted]
    /\ UNCHANGED <<alive, conn, sess, persisted, view, told>>

(* A restored proxy that no session of its project holds is stopped.       *)
(* It cannot wait for a client that may never come back, so it may fire   *)
(* before a live client has reconnected.                                  *)
Reap(p) ==
    /\ ReapUnclaimed /\ up /\ listening[p]
    /\ ~\E c \in sess : ProjOf[c] = PProj[p]
    /\ listening' = [listening EXCEPT ![p] = FALSE]
    /\ persisted' = persisted \ {p}
    /\ UNCHANGED <<up, gen, alive, conn, sess, view, told>>

Next ==
    \/ \E c \in Clients : Connect(c) \/ Leave(c) \/ DropDead(c)
    \/ \E c \in Clients, p \in Proxies : StartProxy(c, p) \/ StopProxy(c, p)
    \/ DaemonStop \/ DaemonCrash \/ DaemonStart
    \/ \E p \in Proxies : Reap(p)

Fairness ==
    /\ WF_vars(DaemonStart)
    /\ \A c \in Clients : WF_vars(Connect(c)) /\ WF_vars(DropDead(c))
    /\ \A p \in Proxies : WF_vars(Reap(p))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Safety *)

\* No proxy is lost silently for a live client: a connected client relies only on open proxies.
NoSilentLoss == \A c \in Clients : Connected(c) => view[c] \subseteq Open

\* A listener exists only inside a running daemon.
ListenerNeedsDaemon == \A p \in Proxies : listening[p] => up

\* Every open proxy is in the state file, so a crash cannot lose it.
OpenIsPersisted == Open \subseteq persisted

-----------------------------------------------------------------------------
(* Liveness *)

NoLiveClient(j) == ~\E c \in Clients : alive[c] /\ ProjOf[c] = j

\* No orphaned listener: once every client of its project is gone, a proxy stops listening.
NoOrphanListener == \A p \in Proxies : (listening[p] /\ NoLiveClient(PProj[p])) ~> ~listening[p]

\* A live client that relies on a lost proxy eventually learns it (or the proxy comes back).
LossIsTold == \A c \in Clients, p \in Proxies :
    (alive[c] /\ p \in view[c] /\ ~up) ~> (~alive[c] \/ p \notin view[c] \/ (up /\ listening[p]))

\* The daemon always comes back.
DaemonReturns == []<>up
=============================================================================
