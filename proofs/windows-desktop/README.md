# Proof: Windows desktop apps

A proof for the design `docs/design/2026-12-29-windows-desktop-apps.md`. It is
not part of agnt and is not meant to be merged.

It drives one WinForms app (.NET 8) and one WPF app (.NET 10) in two ways:

- **From outside**, with Microsoft's `winapp` 0.9.0: finding, inspecting,
  clicking, typing and screenshots. Nothing here rebuilds those.
- **From inside**, with a helper that .NET loads before `Main`
  (`DOTNET_STARTUP_HOOKS`): errors, and the steps a person takes. The two
  projects have no reference to it.

| Folder | What it is |
|---|---|
| `src/Agnt.AppHelper` | The helper. It dials agnt and never listens |
| `src/OutsideRecorder` | The same recording tried with UI Automation events alone |
| `samples/` | The two apps |
| `driver/` | A stand-in for agnt's Windows side (`relay.go`), replay through `winapp` (`flow.go`), and the tests |
| `tests/` | Guards taken out one at a time, `dotnet watch`, and a look at `winapp run --debug-output` |

`PeerCheck.cs` is linked from `proofs/dotnet-service-mocks`: one check for both.
The two proofs do not share a connection yet.

It runs on GitHub's `windows-latest` with every push to `proof/windows-desktop`
(`.github/workflows/proof-windows-desktop.yml`). Transcripts, screenshots and
recorded steps are the `seen-*` artifacts of a run.
