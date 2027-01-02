#!/bin/bash
# Every check of the lifecycle models without testwalk: check each statewalk model and its page of states,
# model-check it and the hand-written TLA+ module with TLC, generate its scenarios and drive agnt through
# them. models/README.md explains each step.
#
#   models/run.sh [step...]     step: check, tlc, tla, run (default: all four, in that order)
#
#   MODELS=proxy,chaos          the models to use (default: every models/*.kdl)
#   FEATURES=transitions,refusals   the scenario files to run (default: transitions,pairs,refusals)
#   AGNT_BIN=/path/to/agnt      the agnt under test (default: built here into models/out/bin)
#
# Needs: statewalk 1.9+ and python3 on PATH, docker (tlc, tla), go (to build agnt and the driver).
# Writes everything under models/out/. Exit status: 0 when every step passed, 1 when a model,
# TLC or a scenario failed, 2 on a usage or tool error. Outside a tman run it re-enters one, so the
# TLC containers and the agnt daemons belong to a run.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/.." && pwd)
[ -n "${TMAN_RUN_ID:-}" ] || exec tman run -- "$0" "$@"
out=$here/out; mkdir -p "$out"
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(check tlc tla run)
if [ -n "${MODELS:-}" ]; then IFS=, read -ra models <<<"$MODELS"; else
  models=(); for f in "$here"/*.kdl; do m=${f##*/}; models+=("${m%.kdl}"); done; fi
IFS=, read -ra features <<<"${FEATURES:-transitions,pairs,refusals}"
command -v statewalk >/dev/null || { echo "models: statewalk is not on PATH (see models/README.md)" >&2; exit 2; }

status=0
note() { echo "models: $*"; }
fail() { note "$*"; status=1; }

build() {
  [ -n "${built:-}" ] && return 0
  mkdir -p "$out/bin"
  if [ -z "${AGNT_BIN:-}" ]; then
    (cd "$repo" && go build -o "$out/bin/agnt" ./cmd/agnt) || { note "agnt did not build"; exit 2; }
    rm -f "$out/bin/agnt-daemon" && cp "$out/bin/agnt" "$out/bin/agnt-daemon"
    export AGNT_BIN=$out/bin/agnt
  fi
  (cd "$repo" && go build -o "$out/bin/statewalk-driver" ./models/driver) || { note "the driver did not build"; exit 2; }
  built=1
}

for step in "${steps[@]}"; do
  case $step in
    check)
      for m in "${models[@]}"; do
        statewalk check "$here/$m.kdl" --out "$out/check/$m" --json >"$out/check-$m.json" 2>"$out/check-$m.txt"
        rc=$?; [ $rc -eq 0 ] && note "check $m: sound" || fail "check $m: exit $rc (models/out/check-$m.txt)"
      done
      "$here/pages.py" --check "${models[@]}" || fail "check: a page of states is behind its model, or could not be made" ;;
    tlc)
      for m in "${models[@]}"; do
        statewalk tlc "$here/$m.kdl" --out "$out/tlc/$m" --json >"$out/tlc-$m.json" 2>"$out/tlc-$m.txt"
        rc=$?
        distinct=$(sed -n 's/.*"distinctStates": *\([0-9]*\).*/\1/p' "$out/tlc-$m.json" | head -1)
        [ $rc -eq 0 ] && note "tlc $m: no error, $distinct distinct states" || fail "tlc $m: exit $rc (models/out/tlc/$m/tlc.out)"
      done ;;
    tla)
      "$here/tla/tlc.sh" || fail "tla: a configuration did not come out as expected (models/out/tla/)" ;;
    run)
      build
      for m in "${models[@]}"; do
        gen=$out/gen/$m; rm -rf "$gen"
        statewalk gen "$here/$m.kdl" --out "$gen" >/dev/null || { fail "gen $m failed"; continue; }
        files=(); for f in "${features[@]}"; do [ -f "$gen/$f.feature" ] && files+=("$gen/$f.feature"); done
        statewalk run "$here/$m.kdl" "${files[@]}" --driver "$out/bin/statewalk-driver" --refusals \
          --junit "$out/run-$m.junit.xml" --coverage "$out/run-$m.coverage.json" \
          >"$out/run-$m.txt" 2>"$out/run-$m.driver.log"
        rc=$?
        summary=$(grep -E '^[0-9]+ scenarios:' "$out/run-$m.txt" | tail -1)
        cov=$(grep -E '^coverage:' "$out/run-$m.txt" | tail -1)
        case $rc in
          0) note "run $m: $summary; $cov" ;;
          1) fail "run $m: $summary; $cov (models/out/run-$m.txt)" ;;
          *) note "run $m: exit $rc, the driver or statewalk could not run (models/out/run-$m.txt)"; [ $status -eq 0 ] && status=2 ;;
        esac
      done ;;
    *) echo "models: unknown step $step (check, tlc, tla, run)" >&2; exit 2 ;;
  esac
done
exit $status
