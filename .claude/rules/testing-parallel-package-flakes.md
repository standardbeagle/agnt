---
paths:
  - "**/*_test.go"
  - "internal/testutil/**"
  - "internal/daemon/test_helpers.go"
  - "Makefile"
---

# Full-suite gate rules

## Full-repo runs serialize packages

Every full-repo gate (CI, fleet-run gates, worktrack templates, ad hoc) runs `go test -p 1 ./...` (via `tman`/`./test`). Go's default parallel `./...` causes cross-package port and socket contention (`bind: address already in use`, `explicit listen-port NNNNN is in use (owner: daemon.test …)`) that reads as a flaky daemon/proxy/chromedp test but is a harness artifact. Worktrack tasks attach through the `slice-go-p1` template, not `slice-go`.

A `cmd/agnt`-only red under the full gate, on a task that never touched `cmd/agnt`, is a known harness class (port 5173 contention, stray `cmd/agnt/AGENTS.md`). Delete the stray file; never fold it into a commit. Diagnosis steps: `flake-triage` skill.

## No pre-commit hook

There is no pre-commit hook (removed 2026-12-17 by the operator: tests run where they are needed). Run focused tests while working; a push runs quick.yml, and the full suite runs once, at the merge. The full gate is **batched before a deploy** (fleet install, release): one runner run over everything since the last deploy, as AGENTS.md § Build and test lists. Do not re-gate per commit or after every rebase.
