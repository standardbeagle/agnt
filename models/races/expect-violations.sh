#!/bin/bash
# Each race model in models/races/ has an unprotected variant under unprotected/: the same model with its
# protection removed. Every variant must break its invariants, under statewalk's own exploration and
# under TLC, or the protection it leaves out was never what kept the real model safe. This script checks
# that, and writes one JUnit test per check.
#
#   models/races/expect-violations.sh [REPORT_DIR] [check|tlc ...]   (default: both)
#
# Exit 0 when every variant broke as expected, 1 when one did not, 2 when statewalk could not run.
# A testwalk tier runs it (testwalk.kdl, tier "models-races"); statewalk nodes have no
# --expect-violation of their own.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
reports=${1:-$here/../out/races-unprotected}; shift || true
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(check tlc)
mkdir -p "$reports"
command -v statewalk >/dev/null || { echo "expect-violations: statewalk is not on PATH" >&2; exit 2; }

cases=(); failures=0; errors=0
record() { # name, verdict (pass|fail|error), message
  local raw=${3-}
  local msg=${raw//&/&amp;}; msg=${msg//</&lt;}; msg=${msg//>/&gt;}; msg=${msg//\"/&quot;}
  case $2 in
    pass) cases+=("<testcase classname=\"models-races\" name=\"$1\"/>") ;;
    fail) cases+=("<testcase classname=\"models-races\" name=\"$1\"><failure message=\"$msg\"/></testcase>"); failures=$((failures+1)) ;;
    *) cases+=("<testcase classname=\"models-races\" name=\"$1\"><error message=\"$msg\"/></testcase>"); errors=$((errors+1)) ;;
  esac
  echo "expect-violations: $1: $2${raw:+ ($raw)}"
}

for model in "$here"/unprotected/*.kdl; do
  name=$(basename "$model" .kdl)
  for step in "${steps[@]}"; do
    out=$reports/$step-$name
    json=$(statewalk "$step" "$model" --out "$out" --json 2>"$out.stderr")
    rc=$?
    # TLC's container leaves its states/ directory owned by root, which the caller (testwalk's
    # teardown, a later rm) cannot remove. Remove it the same way it was made.
    if [ "$step" = tlc ] && [ -d "$out/states" ] && ! rm -rf "$out/states" 2>/dev/null; then
      docker run --rm --network none --label "tman.run=${TMAN_RUN_ID:-expect-violations}" \
        -v "$out":/o eclipse-temurin:21-jre rm -rf /o/states >/dev/null 2>&1 || true
    fi
    case "$step:$rc" in
      check:1)
        n=$(grep -o '"kind": *"invariant"' <<<"$json" | wc -l)
        if [ "$n" -gt 0 ]; then record "unprotected $name breaks under check" pass
        else record "unprotected $name breaks under check" fail "exit 1 without an invariant violation"; fi ;;
      check:0) record "unprotected $name breaks under check" fail "no violation: the protection this variant removes is not what keeps $name safe" ;;
      tlc:1) record "unprotected $name breaks under tlc" pass ;;
      tlc:0) record "unprotected $name breaks under tlc" fail "TLC found no violation" ;;
      *) record "unprotected $name breaks under $step" error "statewalk $step exited $rc: $(tail -3 "$out.stderr" | tr '\n' ' ')" ;;
    esac
  done
done

{
  echo '<?xml version="1.0" encoding="UTF-8"?>'
  echo "<testsuite name=\"models-races-unprotected\" tests=\"${#cases[@]}\" failures=\"$failures\" errors=\"$errors\">"
  printf '%s\n' "${cases[@]}"
  echo '</testsuite>'
} >"$reports/races-unprotected.xml"

[ "$errors" -gt 0 ] && [ "$failures" -eq 0 ] && exit 2
[ "$failures" -gt 0 ] && exit 1
exit 0
