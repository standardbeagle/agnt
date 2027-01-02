# Mock injected services in other dependency injection frameworks

Status: recommendation, 2026-12-29. Nothing here ships or is scheduled.

The question: the design for .NET's own container
([dotnet-service-mocks](2026-12-29-dotnet-service-mocks.md), cited here as
".NET §") lets agnt answer for an app's injected services while it runs. Which
parts of it work for Autofac and other .NET containers, Spring, NestJS and
Angular, and which should come next?

## 1. Recommendation

**Build none of them now. Finish the .NET package first, and tell users that it
already works under Autofac and several other containers.**

| Order | Framework | Fit | What to do |
|---|---|---|---|
| 1 | Autofac, DryIoc, Lamar, LightInject, Stashbox, used through `IServiceCollection` | Works unchanged | Add them to the .NET package's tests and user guide |
| 2 | Autofac's own `ContainerBuilder` | Very good, small addition | First candidate once the .NET package is in use |
| 3 | NestJS | Good hook; weak types; needs a new way to reach agnt on Windows | Second candidate; a proof first |
| 4 | Spring | Good, with more exceptions; a whole second package in Java | Only if users of the first two ask for it |
| 5 | Angular | Poor: no public hook | Do not build. Use agnt's dev proxy and HTTP mocks |

The order weighs fit and demand together. Demand was researched separately and
is not repeated here. Fit decides the first two places: they reuse the package,
where the others reuse only the design and the daemon's side.

One finding affects the .NET build tasks themselves: with **Castle Windsor and
Grace**, the package as designed stops the app from starting (§ 3).

## 2. What carries over

"Tried" means a throwaway probe ran it on 2026-12-29 (§ 8). The rest is from
documentation or reasoning.

| Part of the .NET design | Autofac's own builder | Spring | NestJS | Angular |
|---|---|---|---|---|
| The held object never changes, its next call does (.NET § 3) | Yes, tried | Yes, tried | Yes, tried | Only for services the app names itself |
| One hook sees every registration | Yes, tried | Yes, tried | Yes, tried | No public one |
| Classes without an interface | No, as in .NET | Yes, except final classes and methods; tried | Yes, tried | – |
| A service whose constructor fails can be mocked (.NET § 4) | Likely | No, tried | No | – |
| The real service is disposed once, by the container | Yes, tried | Yes, tried | Yes, tried | – |
| Answers checked against the declared type (.NET § 5) | Yes | Yes, generic types included | **No**: types are gone at run time | **No** |
| The app dials the daemon's socket (.NET § 8) | Yes | Yes, Java 16 and later | **Not on Windows** | **No**: a page cannot |
| The system says who is at the other end (.NET § 10) | Yes | Linux yes, tried; Windows no | No | – |
| The compiler removes the call from a release build (.NET § 9) | Yes | No such feature | No such feature | Partly |

Three parts carry over everywhere: the rules for what a call does (answer, fault,
or the real service; a call finishes with the answer it began with), the `mocks`
tool's actions, and mocks staying in place when the connection ends. They live
in the daemon or in the message format, so the daemon's side (.NET build tasks 1
and 4) is built once.

## 3. Autofac and other .NET containers

**Through `IServiceCollection`.** Most .NET containers take over a finished
`IServiceCollection`. `UseAgntMocks` has done its work by then, so the container
does not matter, provided it supports keyed services. The .NET proof's code was
run without changes against the current releases:

| Container | Result |
|---|---|
| Autofac 12.0.0, DryIoc 8.0.0, Lamar 17.0.0, LightInject 4.1.2, Stashbox 6.0.1 (their integration packages) | All pass: singleton, scoped, transient, open generic, several registrations, a service that cannot be constructed, disposal |
| Castle Windsor 6.0.0, Grace 7.1.0 | **Fail while the container is built.** They fail the same way on any keyed service, without agnt |
| Simple Injector | Not covered. It [runs beside Microsoft's container](https://docs.simpleinjector.org/en/latest/aspnetintegration.html) and keeps the app's own services to itself |
| Ninject, Unity | Not tried |

Autofac's integration package builds against the keyed-service abstractions from
version 9.0.0; 8.0.0 still uses version 6 of them. An app on an older one needs
an upgrade first.

The failure in Castle Windsor and Grace comes after `UseAgntMocks` has returned,
so its "mocks are off, the real services answer" cannot catch it, and the app
does not start. The package should therefore recognise a container
without keyed services, leave the collection alone and say why. How to
recognise one is open, and .NET build task 2 did not settle it: the collection
does not know who will read it.

**Registered directly in Autofac.** `ContainerBuilder` and module registrations
are not in the `IServiceCollection` (.NET § 6). Autofac has a public hook for
them: a service middleware source, asked for every service. Tried: it puts a
forwarder in front of scoped, keyed, open generic and several registrations, of
`Func<T>` and `Lazy<T>`, and of a registration added later in a child scope. The
real service is disposed once. It covers more than the
`IServiceCollection` way does, keyed services among them.

This would be a small package, `Agnt.AppHelper.Autofac`, with
`containerBuilder.UseAgntMocks()` *in place of* the call on the collection: the
hook also sees what came from the collection, and two calls would wrap those
services twice. `[Conditional("DEBUG")]`, the socket, the peer check and reading
answers are the existing code. Still to settle: creating the real service only
when a call is forwarded (the probe showed that Autofac accepts a forwarder
without it, not the creation later), and the app's own Autofac decorators.

## 4. Spring

**Hook.** A `BeanPostProcessor` sees each bean after it is created and may return
another object in its place. Spring's own transactions use the same extension
point. Tried on Spring Boot 4.2.1 with Java 21: beans injected by interface and
by class, prototype beans and what a `FactoryBean` makes were all answered, and
the real constructor did not run a second time.

**Where it differs from .NET.**

- *Classes can be mocked*, through a generated subclass, which suits Spring,
  where many services have no interface. Final classes cannot, and go in the list
  with the reason. A **final method runs on the forwarder, not on the real
  service**, and a field read directly on the forwarder is `null`. Spring's own
  class proxies have the same limits.
- *A service that fails to start cannot be mocked.* The bean exists before the
  hook sees it, and ordinary singletons are created at start-up. Replacing bean
  definitions earlier might solve this; it was not tried.
- *Checked exceptions.* A fault that throws one the method does not declare
  reaches the caller as `UndeclaredThrowableException`. Such a fault should be
  refused when it is set.
- *Return types.* `CompletableFuture`, `Mono` and `Flux` need the treatment that
  `Task` and `IAsyncEnumerable` get in .NET § 5.
- *Order.* The forwarder should be outside Spring's transaction, so that
  `lost_response` fails after the commit. Not tried.

**Connection.** Java dials a Unix domain socket itself from version 16. Java
offers `SO_PEERCRED` on Linux, but its Windows version does not implement it.
There, only the token of .NET § 10 would prove that agnt is at the other end.

**Release builds.** Java has no `[Conditional]`. The guard would be the absence
of the package: Spring Boot's developer tools are
[left out of a packaged app by default](https://docs.spring.io/spring-boot/reference/using/devtools.html),
and Gradle's `developmentOnly` does that for other packages. Maven needs its own
check. The package can start itself through auto-configuration, so the app would
need no line of code, and nothing to forget in a release.

**Cost.** Nothing of the .NET package's code can be reused, and it needs its own
publishing identity, tests and supported versions.

## 5. NestJS

**Hook.** Since version 11.1.4, `NestFactory.create` takes
`instrument: { instanceDecorator }`, a function that is given each instance and
returns what Nest injects. Tried on 12.8.0: class, `useClass`, `useFactory` and
`useValue` providers, string and symbol tokens, transient and request-scoped
providers were all answered after they had been injected. The forwarder is a
JavaScript `Proxy` object: private `#fields` and `instanceof` keep working, and
`onModuleDestroy` ran once.

**Where it differs from .NET.**

- *No types at run time.* TypeScript's types are erased, so agnt can neither
  check an answer nor turn it into the right class: a `Date` arrives as text, an
  entity without its methods. Often it cannot tell whether a member returns a
  promise either, so the answer has to say so. This loses the promise in
  .NET § 5 that a wrong answer is refused when it is set.
- *No names.* The function gets the instance, not its token or module. Names
  have to be looked up in Nest's module list afterwards.
- *One slot.* `instrument` takes a single object, and Nest's own
  [observability package](https://docs.nestjs.com/observability/sdk) uses it too. Ours would have to
  pass calls on to another.
- *A service that fails to start cannot be mocked*, because the hook is given
  finished instances.
- *Values that are not objects*, such as a function or a string, are listed and
  not mocked.

**Connection.** This is the main obstacle. Node's `net` uses
[named pipes on Windows](https://nodejs.org/api/net.html#identifying-paths-for-ipc-connections), and
the daemon's socket there is a Unix domain socket, so the two cannot meet. Node
also has no public call that says who is at the other end. A named-pipe listener in the
daemon would widen its boundary. The better first idea is that the app starts
the `agnt` binary as a relay and talks to it over standard input and output.
Either needs a `security-boundary-review`.

**Release builds.** Nothing removes the call. A development dependency imported
at the top of `main.ts` breaks a production install, so the import would have to
be conditional on `AGNT_SERVICE_MOCKS`. The guarantee is weaker than .NET § 9.

**What agnt does already.** For a Nest app that calls Stripe or an email
provider, agnt's HTTP mocks work today with no package. Injected services would
add the database and in-process services.

## 6. Angular

**No public hook.** Angular 22 has an internal injector profiler for its own
developer tools, which reports created instances. It is not public, and it
reports instances without offering to replace them. A supported version could
only wrap services that the app names one by one in its providers, which is an
edit to the app, the very thing service mocks are meant to avoid.

**Most of the rest does not carry over either.** A page cannot open the daemon's
socket. Types are gone at run time, as in NestJS. Many services return
observables or hold signals, which are read as state and not called for an
answer.

**agnt is already in a better place.** What an Angular service hides is usually
an HTTP call. That call goes through agnt's dev proxy when the API is served from
the app's own address, and there it can be delayed or made to fail
(`proxy {action: "chaos"}`); an external API can be a project's own mock. Both work
the same for React, Vue and every other framework.

If a real need appears, start from the missing piece at the proxy, not from
Angular's injector.

## 7. If one is approved

1. **With the approved .NET tasks, when they start:** run the package's tests against the
   five containers that work, and handle Castle Windsor and Grace (§ 3). No new
   task is needed.
2. **Autofac's own builder**, after the .NET package is published and used.
   Decide on the evidence of its users asking for `ContainerBuilder` services.
3. **NestJS**, as a proof limited to the two open questions: the connection on
   Windows, and whether answers without type checks are good enough to trust.
4. **Spring and Angular:** nothing.

Do not generalise the daemon's side in advance. The messages carry service,
member and JSON, which every framework here can use; a second package will show
what else is needed. The glossary's planned entry **injected service** names
.NET, and would be widened with the first package outside it.

Free and Pro would follow the split in .NET § 12.

## 8. What was tried, and what was not

The probes were small programs written for this document, run on Linux and not
kept: .NET 10 with the proof's code from `proof/dotnet-service-mocks`; Spring
Boot 4.2.1 on Java 21 in a container; NestJS 12.8.0 on Node 26. Angular was read,
not run: version 22.3.4 of `@angular/core`.

Not tried:

- Anything on Windows or macOS. That Java cannot identify the peer on Windows is
  from the JDK's source; that Node cannot dial the socket is from its
  documentation.
- A real app in any of the frameworks, or older versions of them.
- agnt's connection from Java or Node. Only the .NET probe spoke to a stand-in
  for the daemon; the others switched their mocks on inside the program.
- Delays, faults and async returns outside .NET, apart from the undeclared
  exception in Spring.
