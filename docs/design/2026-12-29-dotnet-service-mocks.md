# Mock a .NET app's injected services while it runs

Status: design accepted 2026-12-29. The daemon's side and the package (`dotnet/Agnt.AppHelper`) are
built (tasks 1 and 2 in § 12). Nothing a user can use ships yet: the package is not published, and no
tool sets a mock. The proof they started from is on the
branch `proof/dotnet-service-mocks` (`proofs/dotnet-service-mocks`), which is
not to be merged. § 11 says what it showed and what it did not.

## 1. What it is for

agnt's **mocks** stand in for services an app calls over HTTP. A desktop app
often has no such seam: a WinForms or WPF window gets an `IOrderService` from
.NET's dependency injection, and what is behind it is a database, a COM
component or a file share. To see the window while it loads, with no data, with
500 rows or after a failure, a developer edits the service, rebuilds, and undoes
it afterwards.

A development-only NuGet package, `Agnt.AppHelper`, lets agnt do this in the
running app: list the registered services, answer chosen members of an
interface itself, delay them or make them fail, and take it all back. The
window does not have to be reopened.

The app adds the package and one line, last before the container is built:

```csharp
services.UseAgntMocks();
```

## 2. Words

From `docs/glossary.md`: **mock**, **fault**, **daemon**, **session**, and
"answer" and "responses" as in a project's own mock file. Two things need words:

- **Injected service** (new entry): a service the app gets from .NET's
  dependency injection, known by its interface. "Service" alone stays an
  external service such as Stripe. Avoid: dependency, component.
- **Mock** gets a wider definition: a stand-in for a service the app calls, *or
  for an injected service inside the app*.

The object placed in front of an injected service is a "forwarder" in code and
in this document, because **proxy** always means agnt's reverse proxy. Users do
not meet the word. The entries go into the glossary with the first build task,
when there is something to name.

## 3. How a service that already exists is swapped

It is not swapped. The object the app holds never changes; what it does on the
next call changes.

`UseAgntMocks` goes through the `IServiceCollection` and puts a **forwarder**
in front of every registration it can mock (§ 6). The forwarder implements the
interface, built with .NET's own `DispatchProxy`. The original registration
moves to a private key (keyed services, Microsoft.Extensions.DependencyInjection
8 and later), so the container still creates, injects, scopes and disposes the
real service.

Each registration has one mock object. Every forwarder of that registration,
whenever and in whatever scope it was made, reads that object at each call:

- nothing set: the call goes to the real service, and the very object it returns
  or throws comes back;
- an answer set for the member: the caller gets it;
- a fault set: it acts, on a mocked member or on a real one.

A member without an answer goes to the real service. This differs from the HTTP
mocks, which refuse a call they have no answer for (501), because here the real
service is present. For a service that must not be reached at all, such as a
payment terminal, a mock can say `"unanswered": "refuse"`; such a member then
throws an `InvalidOperationException` whose message names agnt. That holds for
property setters as well, and the real service is not even created. Disposal and
event subscriptions still reach it: a window that cannot subscribe does not open.

**A call finishes with the answer it began with.** A change acts from the next
call on. The exception is waiting: clearing or replacing a delay ends the wait
of the calls it holds. "Keep the window loading until I have looked" is
therefore a long delay, then a clear, and needs no idea of its own.

Rejected:

- *Rebuilding the container.* Windows already hold the old objects.
- *Patching methods at run time.* It works on classes too, but it relies on the
  runtime's internals, breaks under a debugger and is hard to undo.
- *Wrapping `IServiceProvider`.* It does not see what the container injects into
  constructors, which is nearly everything.

## 4. Lifetimes, creation and disposal

| Registration | What happens |
|---|---|
| Singleton, scoped, transient | The forwarder has the same lifetime, so there is one per real service. A change reaches all of them. Scope validation still catches a scoped service asked of the root |
| `AddSingleton(instance)` | The forwarder is registered as an instance too. The container disposes neither, as before |
| Factory (`sp => ...`) | The factory moves to the private key and runs as before |
| Several registrations of one interface | Each is mocked by itself: `Shop.IPayment#1`, `Shop.IPayment#2`, in registration order |
| Keyed services | Mocked by key when registered with a factory or an instance: `Shop.IPayment[card]`. The factory is still given the app's key. Registered by type, it is listed with the reason: its constructor may take `[ServiceKey]` and would be given agnt's. So is one registered for `KeyedService.AnyKey` |

**When the real service is created.** Without an answer in place, at the moment
it would be without agnt, so that a failing constructor fails where it used to.
With an answer in place, on the first call that is forwarded. A mocked service
whose database is missing can thus be created, which is often why somebody
wants the mock. If the constructor then fails, it is tried again on the next
call. One difference remains: a scoped service first needed after its scope has
ended cannot be created any more, and the call fails with .NET's own message.

**Circular dependencies.** The container finds them by following constructors,
and a forwarder hides the constructor behind it. The package looks for them
itself and fails with the chain of names; without that the app would recurse
without end.

**Disposal.** `Dispose`, property setters and event subscriptions reach
the real service and are never mocked (but see `refuse` in § 3 for setters). If the interface itself is
`IDisposable`, the container disposes the forwarder and the real service, so
the real one gets `Dispose` twice; .NET requires that to be harmless.

**What an app can notice.** The injected object is not the implementation's
type, so `(OrderService)orderService` and `orderService is IOther` stop working
in a debug run under agnt. The cast fails with .NET's own message, which names
`Forwarder`; the `is` test is quietly false, and agnt cannot see either. The fix
is to leave the service out:

```csharp
services.UseAgntMocks(leaveOut: typeof(IOrderService));
```

`typeof(IRepository<>)` leaves out its closed registrations too. A type that is
not registered is named on stderr, because it leaves nothing out. Another
difference: `GetKeyedServices` with `KeyedService.AnyKey` also gives the real
services under agnt's private keys.

## 5. Async and generic members

| Returns | Answer | Delay and failure |
|---|---|---|
| a value | the value, as JSON | blocks the caller, as a slow real service would. On the UI thread the window freezes, and that is the finding |
| `Task`, `ValueTask` | none to give | the task ends later, or ends failed. The call itself does not throw |
| `Task<T>`, `ValueTask<T>` | a `T` | the same |
| `IAsyncEnumerable<T>` | a list of `T` | acts when the stream is read. A lost response gives every item, then fails |
| `out`, `ref` parameters | not mockable; forwarded, and can have a fault | |
| generic method, `Task<T> Read<T>()` | read as the `T` of each call, so a wrong value is found at the call | |

An answer is JSON read as the member's declared return type, anew for each call.
It is checked when it is set: a value that does not fit, or a misspelled
property, is refused with the reason, and the app is unaffected. `null` is an answer ("not found"); leaving the value out is not.
A `null` where the app's nullable annotations allow none, at the top or inside
the value, is refused with its place (`value[0].customer`), and so is a value
for a property nobody can set. A property left out gets its type's default. Where the type is a
bare `T`, was compiled without annotations, or belongs to a project that is
published trimmed, every `null` is taken. A type JSON
cannot build (a `Stream`, an `IQueryable`, a type with no usable constructor) is
refused the same way.

A delayed call that was given a `CancellationToken` ends when it is cancelled.

**Generic interfaces.** `IRepository<Order>` registered closed is an ordinary
interface. Registered open (`typeof(IRepository<>)`), the container accepts only
a type, not a factory, so the package builds a small class
`Forwarder<T> : IRepository<T>` with `System.Reflection.Emit`. Each closing has
its own mock, `Shop.IRepository<Shop.Order>`, because each has its own types to
answer with. Where the app also registers that closing by itself, the container
injects the app's own, so that one has the name and the other is
`Shop.IRepository<Shop.Order> (open)`. It can be named once the app has used it.
Not built: that the daemon sends an answer set earlier when the closing appears.
The package refuses it until then and says so; task 4 has to settle how the
daemon learns of a closing.

## 6. What cannot be mocked

Everything is listed. What cannot be mocked carries the reason, and trying to
mock it returns that reason. Nothing is skipped silently.

| Registered | Why not | What agnt says to do |
|---|---|---|
| A class with no interface | Its callers are bound to the class. A subclass could override only virtual members, and would run the real constructor | Register an interface it implements and inject that; or mock what the class calls |
| Services of .NET and `Microsoft.Extensions` | Replacing a logger or the host's own services can stop the app | Nothing: these are rarely what a window's state depends on |
| An interface with a `ref struct` parameter (`Span<T>`), a `ref` return or a static abstract or virtual member | It cannot be forwarded through `DispatchProxy` | Mock a service above it |
| Left out by the app (§ 4) | The app asked for it | Take it out of `leaveOut` |
| An implementation whose constructor takes `[ServiceKey]` | It would be given agnt's key | Register it with a factory |
| Registered after `UseAgntMocks` | It was not there to be wrapped | Call `UseAgntMocks` last |
| Made with `new`, or registered directly in another container (Autofac's `ContainerBuilder`) | It is not in the `IServiceCollection` | Register it there |

View models and windows are classes too. That is right: they are what is being
tested.

## 7. Apps without the generic host

`UseAgntMocks` extends `IServiceCollection` and needs nothing else, so there is
one way to use it. It works once in a process, because agnt knows an app by its
process: a second call, for a second container, says so on stderr and leaves that
collection alone.

- generic host: `builder.Services.UseAgntMocks()` before `Build()`;
- a collection of its own, as in many WinForms apps:
  `services.UseAgntMocks()` before `BuildServiceProvider()`;
- no container: nothing to list. HTTP mocks are what agnt offers there.

.NET versions. The package targets `net8.0`. Support for .NET 8 and .NET 9
ended on 10 November 2026 ([policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)),
but apps on them will be around for years; .NET 10 is supported until November
2028. The proof runs on 8 and 10. **.NET Framework 4.8**, where much WinForms
and WPF code still lives, is not covered: `DispatchProxy` and keyed services
exist there as packages, but the internal-interface access used in § 5 is a
feature of the modern runtime. It is its own investigation (build task 8).

## 8. How agnt drives it

```
AI coding tool ── mocks tool ── daemon ◄── dials ── app (UseAgntMocks)
                                  existing socket
```

**The app dials the daemon; it never listens.** The daemon already has a
socket that only the user's programs use, and it is a Unix domain socket on
Windows as well (`go-cli-server/socket/socket_windows.go`). agnt gives its path
to the scripts it starts, in `AGNT_SERVICE_MOCKS`, as it gives them the mocks'
addresses today (`mocksEnv`). The connection opens with a new IPC verb and then
carries one JSON object per line. agnt sends the mocks the project has, then
`ready`, and `UseAgntMocks` returns, so mocks are in place before the first
service exists. It waits at most 5 seconds, and says so if they run out. An agnt
that is not there, or has no mocks for the app, is dialled again later; the
forwarders are in place by then, and the real services answer.

**The protocol**, as the daemon speaks it (`internal/mocks/app_conn.go`).
`AGNT_SERVICE_MOCKS` is `<launch>:<token>:<socket path>`; only the path can hold
a colon. The launch names the process agnt started and is no secret. The token is.

```
app     SERVICE-MOCKS;;{"op":"hello","launch":"…","pid":4242,"app":"Shop"}
daemon  {"id":1,"op":"hello","token":"…"}
app     {"id":1,"services":[{"service":"…","mockable":true,"members":["…"],…}]}
daemon  {"id":2,"op":"answer","service":"…","member":"…","responses":[{"value":…,"delay_ms":…}]}
daemon  {"id":3,"op":"fault","service":"…","fault_id":"fault-1","fault":{"type":"…",…}}
daemon  {"id":4,"op":"ready"}
app     {"id":2,"ok":true}      or {"id":2,"error":"why nothing changed"}
```

The package also takes these, which the daemon does not send yet (task 4):

```
daemon  {"id":5,"op":"answer","service":"…","unanswered":"refuse"}     or "real"; also beside member and responses
daemon  {"id":6,"op":"clear","service":"…","fault_id":"fault-1"}       without fault_id all of the service, without service everything
daemon  {"id":7,"op":"list"}        app  {"id":7,"ok":true,"services":[…]}
daemon  {"id":8,"op":"log"}         app  {"id":8,"ok":true,"calls":[{"service":"…","member":"…","answered_by":"mock","outcome":"ok","ms":3}]}
```

After `ready` the daemon sends a request whenever a mock changes. To an app it
has no mocks for it says `{"id":0,"op":"refused","message":"…"}` and hangs up. A
line that breaks the protocol ends the connection. A request with a field or an
op the package does not know gets an `error` with its id, so that an older
package says what it is missing. What the package does:

- Compare the token before it sends its list or takes a request.
- Treat a `fault_id` it already has as in place, and an `answer` as taking the
  place of the one before: after a break everything is sent again. Before `ready`,
  an answer that is the same as the one in place stays, with its turn and the
  calls that wait on it; otherwise a short break would let go of a window that is
  being held.
- Dial again more and more slowly: after 1 s, doubling to 5 minutes, and not
  before 30 s after `refused`. A connection that held for 5 minutes starts this over.
- Take a line that is not JSON as the end: a daemon that is stopping can answer
  the verb itself with an IPC error line. A connection reset is an end as well.

A named pipe in the app was the first idea. It would be a new listener in every
debugged app, and .NET's own pipe server does not set
`PIPE_REJECT_REMOTE_CLIENTS`, so keeping remote callers out would rest on the
access list alone.

**The `mocks` tool** gains injected services; there is no new tool:

| Action | For an injected service |
|---|---|
| `status` | the connected apps and their injected services, mockable or why not |
| `answer` (new) | `service`, `member`, `responses: [{value, delay_ms}]`, given in turn, the last repeating |
| `fault` | `type`: `exception`, `latency` or `lost_response`; `member` in place of `path` and `methods`; `max_hits`, `probability`, `message`, `latency_ms` as today |
| `log` | which member was called, who answered (`mock`, `real`, or `fault` or `refused` when nothing did the work), the fault, the time and the outcome. For a real `ValueTask` or stream the outcome is `handed over`: only the app may read those, so how they end is not seen |
| `reset` | everything back to the real services |

`exception` is to an injected service what `http_error` is to an HTTP one: it
names an exception type and the work is not done. `lost_response` does the work
and then fails, as today; it is the fault that finds a double save. The order in
which faults act is the one in `Server.answer`. The limits are those of
`internal/mocks`: 120 s for a delay, 20 faults, 2 MB a message.

Answers can be kept in a file named in `.agnt.kdl`, data like the other mock
files, and are sent again whenever the app starts:

```kdl
mocks {
    dotnet {
        file ".agnt/mocks/dotnet.json"
    }
}
```

The block is also what makes agnt hand out `AGNT_SERVICE_MOCKS`, so without it a
project's apps are never touched.

**When the connection ends**, with the project's last session or by a break,
the mocks **stay as they are** until the app restarts or somebody asks for a
`reset`. The app says so on stderr and dials again. An HTTP mock that stops
refuses its callers; an injected service has the real one behind it, so ending
the mocks by themselves would send the payment they were holding back, in an app
the user still has open.

**An app started from Visual Studio** does not get the variable from agnt.
agnt shows the two lines for `launchSettings.json` with a **Copy** action and
does not edit the file.

**The daemon in WSL and the app on Windows** do not meet: a Unix socket in WSL 2
cannot be reached by a Windows program. The app needs the Windows agnt. This is
from general knowledge and was not tried; build task 3 checks it and gives the
case its own message.

## 9. Nothing in a release build

1. **The call is not in the program.** This is the guard. `UseAgntMocks` is
   marked `[Conditional("DEBUG")]`: the compiler drops calls to it wherever
   `DEBUG` is not defined, and decides that where the call is compiled, in the
   app. An `#if DEBUG` inside the package would not do, because a published
   package is itself a release build.
2. **Only an app agnt started.** Where the call is compiled in, it returns at
   once unless `AGNT_SERVICE_MOCKS` is set.

There is no listener in any build, so even a debug build left on a server
exposes nothing to the network.

The assembly does not ship either. NuGet restores once for all configurations,
so a condition on the `PackageReference` is not dependable in Visual Studio. The
package's own build file (`build/Agnt.AppHelper.targets`) therefore takes the
assembly out of every build that does not define `DEBUG`, also where the package
comes through a library. Tested from the packed `.nupkg`, for .NET 8 and .NET 10
with the .NET 10 SDK: no file, no entry in `deps.json`, no reference, in the build
output and when published. An SDK older than 10 leaves the package's name in
`deps.json`, and probably in the published one too where the package comes
through a library. That is harmless, and not tried.

A project that defines `DEBUG` in its release configuration has a debug build as
far as this package goes, and keeps only the second point. The build file reads
the project's `DefineConstants`. A `#define DEBUG` inside a source file it cannot
see: there the call stays, the assembly does not, and the app fails at the call.
The same happens to a release app with a library that was built with `DEBUG`.

## 10. Security review

Done with the `security-boundary-review` skill on this design and the proof.
The boundary: who can make a running app answer something else, throw, or wait.

| Attack | Answer | Evidence |
|---|---|---|
| A caller on another machine | There is no listener. The path must be a full local path; `\\server\...`, the same with any mix of slashes, and `tcp://` are refused before anything is dialled. A mapped network drive passes this check; the next one still applies | test `An_address_off_this_machine_is_refused` |
| A program in agnt's place that did not start the app | The app says hello, which holds no secret, and lists its services or takes a request only after the other end has sent the token agnt put into the app's environment. Compared in constant time, never written to a message. On every connection, not only the first | tests `Nothing_but_the_hello_is_sent_before_the_token`, `A_request_in_place_of_the_token_is_not_taken`, `An_agnt_that_is_not_there_yet_is_found_later` |
| Another user puts a socket where the daemon's should be. The daemon's comment on Windows says its file mode protects nothing there and only `%TEMP%` being per-user does | After connecting and before a byte is sent or read, the app asks the system who is at the other end: on Windows the peer's process, its user and whether it is elevated; on Linux `SO_PEERCRED`; on macOS `getpeereid`. Another user, a different elevation, or no answer is refused, and the app runs with its real services | test `A_socket_of_another_user_is_refused`, with a real second user on all three systems |
| A program of the same user | Not defended against, as for the daemon's socket: it could attach a debugger to the app instead | none needed |
| An ordinary program drives an elevated app | Refused by the elevation check | in the code; **not tested**, the CI user is always elevated |
| A mock runs code | Requests are data. A field that is not known is refused. An answer becomes only the declared return type, or a derived type the app itself lists with `[JsonDerivedType]`. An exception type must already be loaded, derive from `Exception` and take a message; a name that could load an assembly through a type argument is refused before it is looked up | tests `A_fault_can_only_make_exceptions_the_app_has_loaded`, `A_request_that_is_too_long_or_not_known_changes_nothing` |
| Remaining: constructors and setters | Building an answer runs the constructors, setters and JSON converters of the app's own type, and a fault runs a constructor of a loaded exception type. Accepted: only the same user can ask for it | |
| Secrets reach the AI through the log | The log holds no arguments, no values and no exception messages, only names, times and exception types | test `The_log_says_who_answered_and_holds_no_values` |
| Text from the app steers the AI | Service names and refusal messages come from the app's assemblies. The tool labels them as data from the app, as it does request bodies | build task 4 |
| A flood | One connection, lines of 2 MB at most, 20 faults a service, the last 200 calls | the line limit is tested |
| A mocked app is taken for the real one | The app says on stderr when mocks are off or agnt is gone. `mocks status` says which members answer from a mock. **The window itself does not show it**, by the user's decision (§ 13) | |

`AGENTS.md` needs no new row in its table of listeners. The row "Daemon control
socket" gains a sentence: apps with the package connect to it.

On the daemon's side (task 1), a hello is answered only for a launch agnt gave
out, and the launch decides the project, never what the app says of itself.
Any program of the same user can read a launch and its token, as in the row above.
Processes the script starts inherit the variable and are apps of the same launch.
At most 16 apps of a project are connected at once, and 48 in all. Tests:
`internal/daemon/hub_service_mocks_test.go`.

**Gaps found in the design, both closed with task 2.**

- *The Windows check goes by process id.* A socket can be handed from one
  process to another. A hostile user could listen, pass the socket on, end the
  listening process and wait until Windows gives its id to one of the victim's
  programs. This is reasoned, not tried. Closed by the token, for which the
  process check stays in front.
- *macOS.* Nothing identified the peer in the proof. Closed: `getpeereid`.

**How the controls were tested.** Four guards were taken out in turn on a CI
machine: the peer check, the address check, `[Conditional]` and the exception
type check. Each time the test that names it failed, because the refusal was
missing or, for the release build, because the app dialled
(`tests/without-guard.sh`). The elevation check, the 2 MB limit and the refusal
of unknown fields were not put through this.

That was the proof. For the package the same was done again on 2 January 2027, with
the token, `null`, `refuse`, `leaveOut`, the second call, what is kept after a
break and the build file as well, and the peer check on all three systems
([run 53262897233](https://github.com/standardbeagle/agnt/actions/runs/53262897233)).
The elevation check is still not tested.

A second reviewer, given the design and the code, found twelve faults. The ones
in the proof are fixed there with tests, except the token. Two had changed what
this document promised: a session's end used to go back to the real services,
and this section claimed more for the release build and the tests than was so.

## 11. The proof

Of the proof, before the package was built from it.

Run on GitHub's `windows-latest` and `ubuntu-latest`, 2026-12-29
([run 52476909107](https://github.com/standardbeagle/agnt/actions/runs/52476909107)):
all jobs passed.

| What | Where |
|---|---|
| A WinForms app (.NET 8, its own service collection, a singleton) and a WPF app (.NET 10, generic host, a scoped service). Each window is opened once, then driven through real data, loading held open, no data, a failure, 500 rows and back to real, with its text read through UI Automation from another process and a screenshot of each | `tests/Apps.Tests`, debug |
| The same apps built for release and started with `AGNT_SERVICE_MOCKS` set: nothing dials agnt, no file, dependency entry or assembly reference is left, the real service answers | `tests/Apps.Tests`, release |
| Swapping singleton, scoped and transient services already created; disposal and scope validation; every return kind in § 5; open generics with an inherited interface, constraints, `in` and `ref`; several registrations; `null`; circular dependencies; the refusals in § 6; delays, clearing and cancelling; faults; the boundary in § 10 | `tests/Core.Tests`, .NET 8 and 10, Windows and Linux |

What it does not show:

- agnt's side. A stand-in in the tests speaks for the daemon.
- A real NuGet package: the samples reference the project directly.
- Visual Studio, `dotnet watch` with hot reload, a debugger, or other containers.
- The cost of a forwarded call. It goes through reflection, and nobody has
  measured it. It matters only in debug runs under agnt.
- A real app. Both samples are small and were written for this.

## 12. Build tasks

Tasks 1 to 4 are approved. Tasks 1 and 2 are built. Tasks 5 to 9 are not approved.

In order. Each can be built and tested by itself; 1 to 4 make the first usable
version.

1. **Daemon side.** The IPC verb, the hello, one connection per app, project
   scoping by the process agnt started, handing out `AGNT_SERVICE_MOCKS` and the
   token of § 10. Go, with a stand-in app in the tests. Adds the
   glossary entries. Built: nobody can set a mock from outside yet, that is task 4.
2. **The package.** The proof's code brought up to the product's standard:
   leave-out option, `unanswered: "refuse"`, `probability`, keyed services with
   a factory or an instance, dialling again after a break, the token of § 10,
   macOS peer check,
   null refused where the type forbids it, build files that keep the assembly
   out of release output, tested from a packed `.nupkg` in an empty app. Built in
   `dotnet/`; its tests run by `dotnet/test.sh`, not in CI until task 5. The
   WinForms and WPF samples stayed on the proof branch.
3. **Starting apps.** Detection of WinForms and WPF projects, the
   `launchSettings.json` lines, the message for a daemon in WSL.
4. **The `mocks` tool.** `answer`, `exception` faults, status, log and reset for
   injected services; the file of the `dotnet` block (the block itself came with
   task 1 and refuses `file` until then); `docs/mcp-tools.md` and
   `docs/configuration.md`.
5. **CI.** The package's tests and both sample apps on a Windows runner,
   when the package changes.
6. **Publishing.** The NuGet account, package signing, the version from
   `scripts/release.sh`, the license text. Needs the user: agnt has no NuGet
   identity today.
7. **The panel.** Injected services beside the other mocks, so that a person can
   change an answer without the AI. A desktop app has no page, so this needs a
   design of its own first.
8. **.NET Framework 4.8.** Find out what works, before promising anything.
9. **User guide** in `site/docs/features/`, with a WinForms and a WPF example.

Free and **Pro** (decided 29 December 2026): listing an app's services and
swapping one for fixed answers is free. Delays, failures and changing answers
are Pro. The check sits in the daemon, where `mocks fault` has its own today, so
tasks 1 and 4 carry it and the package knows nothing of it.

## 13. Decided by the user, 29 December 2026

1. A window does not show that some of its services are mocked: a mark would
   change the very window being looked at. The terminal and `mocks status` say it.
2. The package was to be named `Agnt.ServiceMocks`. Replaced the same day by
   `Agnt.AppHelper`, because the assembly will do more than mocks
   ([Windows desktop apps](2026-12-29-windows-desktop-apps.md) § 13).
3. Tasks 1 to 4 of § 12 are approved.
