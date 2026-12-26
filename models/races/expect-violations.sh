#!/bin/bash
# Each race model in models/races/ has an unprotected variant: the same model with its protection
# removed. It is a `variant "NAME"` node at the end of the model's file, or, where that would be nearly
# as long as the model, a whole model under unprotected/. Some models have further variants, each with
# part of the protection. Every one must break its invariants, under statewalk's own exploration and
# under TLC, or what it leaves out was never what kept the real model safe. This script checks that,
# and writes one JUnit test per check. It fails for a model that has no unprotected variant.
#
#   models/races/expect-violations.sh [REPORT_DIR] [check|tlc ...]   (default: both)
#
# Exit 0 when every variant broke as expected, 1 when one did not or is missing, 2 when statewalk could
# not run. A testwalk tier runs it (testwalk.kdl, tier "models-races-unprotected"); statewalk nodes
# have no --expect-violation of their own. Needs statewalk 1.4.0 or later, and docker for tlc.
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

expect_broken() { # case name, model file, [--variant NAME]
  local name=$1 model=$2 step out json rc n; shift 2
  for step in "${steps[@]}"; do
    out=$reports/$step-$name
    json=$(statewalk "$step" "$model" "$@" --out "$out" --json 2>"$out.stderr" </dev/null)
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
}

shopt -s nullglob
declared=0
for model in "$here"/*.kdl; do
  base=$(basename "$model" .kdl)
  unprotected=
  [ -f "$here/unprotected/$base.kdl" ] && unprotected=yes
  while read -r variant; do
    declared=$((declared+1))
    name=$base-$variant
    if [ "$variant" = unprotected ]; then unprotected=yes; name=$base; fi
    expect_broken "$name" "$model" --variant "$variant"
  done < <(sed -n 's/^variant "\([^"]*\)".*/\1/p' "$model")
  # Broken for the right reason: each variant breaks every rule its `expect` names.
  if [[ " ${steps[*]} " == *" check "* ]] && grep -q '^variant "' "$model"; then
    out=$reports/variants-$base
    if statewalk check "$model" --variants --out "$out" >"$out.stdout" 2>&1 </dev/null; then record "variants of $base break the rules they name" pass
    else record "variants of $base break the rules they name" fail "$(tail -3 "$out.stdout" | tr '\n' ' ')"; fi
  fi
  [ -n "$unprotected" ] ||
    record "unprotected $base exists" fail "no variant \"unprotected\" in $base.kdl and no unprotected/$base.kdl"
done
[ "$declared" -gt 0 ] || record "race model variants exist" fail "no variant found in $here/*.kdl"
for model in "$here"/unprotected/*.kdl; do
  expect_broken "$(basename "$model" .kdl)" "$model"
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
