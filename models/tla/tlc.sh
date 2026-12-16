#!/bin/bash
# Model-check DaemonProtocol.tla with TLC in a container, once per configuration.
#
#   models/tla/tlc.sh [config...]     config: a DaemonProtocol_<config>.cfg (default: all)
#
# Each run writes models/out/tla/<config>.out. Every .cfg names the verdict it
# expects on its second line ("\* Expected: ..."); the exit status is 0 when
# every configuration came out that way (models/tla/README.md says why).
# TLC runs in eclipse-temurin:21-jre with --rm and no network, labelled with the
# tman run; outside a tman run the script re-enters itself through one.
set -euo pipefail
[ -n "${TMAN_RUN_ID:-}" ] || exec tman run -- "$0" "$@"
here=$(cd "$(dirname "$0")" && pwd)
out=$here/../out/tla; mkdir -p "$out"
ver=1.8.0
jar=${TLA_TOOLS_JAR:-$HOME/.cache/statewalk/tla2tools-$ver.jar}
if [ ! -f "$jar" ]; then
  mkdir -p "$(dirname "$jar")"
  curl -fsSL -o "$jar.part" "https://github.com/tlaplus/tlaplus/releases/download/v$ver/tla2tools.jar"
  mv "$jar.part" "$jar"
fi
image=${TLC_IMAGE:-eclipse-temurin:21-jre}
configs=("$@")
if [ ${#configs[@]} -eq 0 ]; then
  for f in "$here"/DaemonProtocol_*.cfg; do c=${f##*/DaemonProtocol_}; configs+=("${c%.cfg}"); done
fi
status=0
for c in "${configs[@]}"; do
  log=$out/$c.out
  docker run --rm --network none --user "$(id -u):$(id -g)" --tmpfs /tmp --label "tman.run=$TMAN_RUN_ID" \
    -v "$here:/spec:ro" -v "$jar:/opt/tla2tools.jar:ro" -w /tmp \
    "$image" java -XX:+UseParallelGC -cp /opt/tla2tools.jar tlc2.TLC \
      -workers 2 -deadlock -cleanup -metadir /tmp/states \
      -config "/spec/DaemonProtocol_$c.cfg" /spec/DaemonProtocol.tla >"$log" 2>&1 || true
  verdict=$(grep -m1 -oE 'Invariant [A-Za-z]+ is violated|Temporal property [A-Za-z]+ was violated|No error has been found' "$log" || echo "TLC did not finish")
  expect=$(sed -n '2s/^.. Expected: //p' "$here/DaemonProtocol_$c.cfg")
  states=$(grep -m1 -oE '[0-9,]+ distinct states found' "$log" || true)
  if [ "$verdict" = "$expect" ]; then mark=as-expected; else mark="UNEXPECTED (expected: $expect)"; status=1; fi
  echo "tlc $c: $verdict, $states [$mark]"
done
exit $status
