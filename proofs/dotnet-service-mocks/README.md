# Proof: mock a .NET app's injected services while it runs

Not for merging and not published. The design is
`docs/design/2026-12-29-dotnet-service-mocks.md`.

- `src/Agnt.ServiceMocks`: the package. An app calls `services.UseAgntMocks()` last.
- `samples/WinFormsOrders`: .NET 8, a service collection of its own, a singleton service.
- `samples/WpfOrders`: .NET 10, the generic host, a scoped service.
- `tests/Core.Tests`: what a mock does, and who may set one. Runs anywhere.
- `tests/Apps.Tests`: starts both apps and drives their open windows into each state. Windows only; leaves screenshots in `artifacts/`.
- `tests/Shared/AgntStandIn.cs`: agnt's end of the socket. The daemon does not speak this yet.

`./run-tests.sh core Debug`, and the same with `Release` or `windows`.
`.github/workflows/proof-dotnet-service-mocks.yml` runs all of it.
