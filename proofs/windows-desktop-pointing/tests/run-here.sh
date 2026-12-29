#!/usr/bin/env bash
# The tests that need no Windows, on the recorded window of driver/testdata, in parallel.
set -uo pipefail
bin=$1 out=$2; mkdir -p "$out"; cd "$(dirname "$0")/../driver"
pids=()
for part in 'TestPointing' 'TestMarksLineUpInTheBrowser' 'TestAVisitorHearsNothing|TestOnly|TestText|TestAnUnknown|TestMarksLineUp$'; do
  PROOF_ARTIFACTS=$out timeout 85 "$bin" -test.v -test.run "$part" > "$out/$(tr -dc A-Za-z <<<"$part" | cut -c1-20).log" 2>&1 & pids+=($!)
done
bad=0; for p in "${pids[@]}"; do wait "$p" || bad=1; done
grep -hE '^\s*(--- FAIL|--- PASS|proof_test|panic)' "$out"/*.log; exit $bad
