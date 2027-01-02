#!/bin/bash
# Drives the race models through agnt's real code: builds the race drivers (the daemon, daemonclient, tools,
# proxy and cmd/agnt packages' test binaries with -tags statewalk, the only build that has pause points), generates each model's scenarios
# and runs them. testwalk.kdl's "models-races" tier does the same for the protected models; this script
# is for a look by hand, and for driving the unprotected variants against a build without the fixes.
# A variant is named MODEL:NAME (the `variant "NAME"` node of MODEL.kdl; statewalk 1.9.0 or later).
#
#   models/races/drive.sh                        every protected model
#   models/races/drive.sh proc-restart-race:unprotected proc-restart-race
#
# Writes models/out/races/<model>[-<variant>]/ (scenarios, report, junit, driver log). Exit: statewalk's (0 pass,
# 1 a scenario failed, 2/3 a model or the driver could not run).
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd)
out=$repo/models/out/races; mkdir -p "$out" "$repo/models/out/bin"
models=("$@")
if [ ${#models[@]} -eq 0 ]; then
  for f in "$here"/*.kdl; do
    m=${f##*/}; models+=("${m%.kdl}")
  done
fi
bin=$repo/models/out/bin
(cd "$repo" && go test -c -tags statewalk -o "$bin/race-driver" ./internal/daemon &&
  go test -c -tags statewalk -o "$bin/race-driver-tools" ./internal/tools &&
  go test -c -tags statewalk -o "$bin/race-driver-client" ./internal/daemonclient &&
  go test -c -tags statewalk -o "$bin/race-driver-proxy" ./internal/proxy &&
  go test -c -tags statewalk -o "$bin/race-driver-agnt" ./cmd/agnt &&
  go build -o "$bin/replace/agnt" ./cmd/agnt) ||
  { echo "drive: the race drivers did not build" >&2; exit 2; }
status=0
for m in "${models[@]}"; do
  case ${m%%:*} in
    scenario-save-race) driver=$bin/race-driver-tools ;;
    upgrade-lock-race) driver=$bin/race-driver-client ;;
    flow-stop-race|design-walk-race) driver=$bin/race-driver-proxy ;;
    daemon-replace-race) driver=$bin/race-driver-agnt ;;
    *) driver=$bin/race-driver ;;
  esac
  file=${m%%:*}; variant=(); [[ $m != *:* ]] || variant=(--variant "${m#*:}")
  name=${m//[\/:]/-}; dir=$out/$name; rm -rf "$dir"; mkdir -p "$dir"
  statewalk gen "$here/$file.kdl" "${variant[@]}" --out "$dir/gen" >/dev/null || { echo "drive: gen $m failed" >&2; status=2; continue; }
  statewalk run "$here/$file.kdl" "${variant[@]}" "$dir/gen" --junit "$dir/junit.xml" \
    --driver "env AGNT_RACE_DRIVER=1 AGNT_BIN=$bin/replace/agnt $driver -test.run=^TestStatewalkRaceDriver\$" >"$dir/report.txt" 2>"$dir/driver.log"
  rc=$?
  echo "drive: $m: exit $rc ($(grep -Eo '[0-9]+ passed|[0-9]+ failed|[0-9]+ not checked' "$dir/report.txt" | tr '\n' ' '))"
  [ $rc -gt $status ] && status=$rc
done
exit $status
