# Agnt.AppHelper

Lets [agnt](https://github.com/standardbeagle/agnt) mock the injected services of
your .NET app while it runs in development: answer a member of an interface, delay
it or make it fail, and take it back, without restarting the app.

Call it last, just before the container is built:

```csharp
services.UseAgntMocks();
```

A forwarder stands in front of each service that is registered by an interface.
Code that casts the injected object to its implementation no longer works in a
debug run under agnt; leave such a service out:

```csharp
services.UseAgntMocks(leaveOut: typeof(IOrderService));
```

- In a build that does not define `DEBUG` the compiler removes the call, and the
  package keeps its assembly out of the output. This goes by the project's
  `DefineConstants`: don't write `#define DEBUG` in a source file that makes the call, and don't
  put a library built with `DEBUG` into a release app.
- In a debug build it does nothing unless agnt started the app.
- It opens no port. The app connects to the agnt of the same user on the same machine.
