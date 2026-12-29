# Proof: pointing at a control of a desktop app

For [the design](https://github.com/standardbeagle/agnt/blob/main/docs/design/2026-12-29-windows-desktop-pointing.md).
Not to be merged, and nothing here ships.

| | |
|---|---|
| `driver/window.go`, `origin.go`, `page.html` | A window's screenshot and controls, by `winapp`, as a page. It is put where the mocks sit in agnt's proxy, so the refusals tested are agnt's own |
| `driver/proof_test.go` | Marks, refresh, what the AI receives, who is refused |
| `native/`, `driver/native_test.go` | The other way: a see-through window over the live app |
| `samples/` | A WinForms app on .NET 8 and a WPF app on .NET 10 |
| `tests/scaled-desktop.ps1` | A desktop at 125% or 150% on a CI machine, by Remote Desktop to itself. CI only: it adds a user |
| `tests/without-guard.sh` | Takes one guard out. CI only: it breaks the code on purpose |
| `tests/run-here.sh` | What needs no Windows, on the recorded window in `driver/testdata` |

`driver/testdata` is a sample app's window, recorded on a CI machine.
