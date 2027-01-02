# Agnt.AppHelper

The part of agnt that runs inside a .NET app under development. It mocks the app's
injected services; the design, with the protocol and the security review, is
[`docs/design/2026-12-29-dotnet-service-mocks.md`](../docs/design/2026-12-29-dotnet-service-mocks.md).
The daemon's end is `internal/mocks/app_conn.go` and `internal/mocks/injected.go`.

Not published yet, and not part of `make test` or CI (tasks 5 and 6 there).

```bash
./test.sh Debug      # everything; PackageTests packs the .nupkg and builds empty apps from it
./test.sh Release    # the public call is gone, the rest is the same
```

It needs the .NET 10 SDK and the .NET 8 and 10 runtimes. One test needs a socket that
a second user listens on and is skipped without one:
`Agnt.AppHelper.Tests/listen-as-other-user.sh` and `.ps1` start it, on a GitHub runner only.

| Where to start | |
|---|---|
| `AgntMocksServiceCollectionExtensions.cs` | the one public call, `UseAgntMocks` |
| `ServiceMockSet.cs` | puts a forwarder in front of each registration |
| `ServiceMock.cs`, `Forwarder.cs` | what a call does: answer, fault, refuse or the real service |
| `AgntConnection.cs`, `AgntLine.cs`, `PeerCheck.cs` | dialling agnt, making sure it is agnt, its requests |
| `build/Agnt.AppHelper.targets` | keeps the assembly out of release output |
