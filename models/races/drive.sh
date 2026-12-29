#!/bin/bash
# Drives the race models through agnt's real code: builds the race drivers (the daemon and tools
# packages' test binaries with -tags statewalk, the only build that has pause points), generates each model's scenarios
# and runs them. testwalk.kdl's "models-races" tier does the same for the protected models; this script
# is for a look by hand, and for driving the unprotected variants against a build without the fixes.
# A variant is named MODEL:NAME (the `variant "NAME"` node of MODEL.kdl; statewalk 1.4.0 or later).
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
# daemon-replace-race, upgrade-lock-race, scheduled-message-race, proxy-config-race, flow-stop-race, autorestart-prune-race, daemon-stop-race and design-walk-race are checked and model-checked only (models/README.md says why).
if [ ${#models[@]} -eq 0 ]; then for f in "$here"/*.kdl; do m=${f##*/}; m=${m%.kdl}; case $m in daemon-replace-race|upgrade-lock-race|scheduled-message-race|proxy-config-race|flow-stop-race|autorestart-prune-race|daemon-stop-race|design-walk-race) ;; *) models+=("$m") ;; esac; done; fi
bin=$repo/models/out/bin
(cd "$repo" && go test -c -tags statewalk -o "$bin/race-driver" ./internal/daemon && go test -c -tags statewalk -o "$bin/race-driver-tools" ./internal/tools) ||
  { echo "drive: the race drivers did not build" >&2; exit 2; }
status=0
for m in "${models[@]}"; do
  driver=$bin/race-driver; [[ $m == *scenario-save-race* ]] && driver=$bin/race-driver-tools
  file=${m%%:*}; variant=(); [[ $m != *:* ]] || variant=(--variant "${m#*:}")
  name=${m//[\/:]/-}; dir=$out/$name; rm -rf "$dir"; mkdir -p "$dir"
  statewalk gen "$here/$file.kdl" "${variant[@]}" --out "$dir/gen" >/dev/null || { echo "drive: gen $m failed" >&2; status=2; continue; }
  statewalk run "$here/$file.kdl" "${variant[@]}" "$dir/gen" --junit "$dir/junit.xml" \
    --driver "env AGNT_RACE_DRIVER=1 $driver -test.run=^TestStatewalkRaceDriver\$" >"$dir/report.txt" 2>"$dir/driver.log"
  rc=$?
  echo "drive: $m: exit $rc ($(grep -Eo '[0-9]+ passed|[0-9]+ failed|[0-9]+ not checked' "$dir/report.txt" | tr '\n' ' '))"
  [ $rc -gt $status ] && status=$rc
done
exit $status
