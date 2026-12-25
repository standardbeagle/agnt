#!/usr/bin/env bash
# Print a `go test -run` pattern for the Chrome tests of one package, read from
# its files with the chromee2e build tag. A new test is therefore always in a
# shard; it cannot be left out by its name.
#
# Usage: scripts/chrome-test-names.sh <package dir> [<shard> <shards>]
set -euo pipefail
dir=$1 shard=${2:-1} shards=${3:-1}
files=$(grep -lE '^//go:build .*chromee2e' "$dir"/*_test.go)
# TestMain is a hook, and `make test-chrome-e2e` runs the RealChrome tests.
# shellcheck disable=SC2086 # one word per file
names=$(sed -nE 's/^func (Test[A-Za-z0-9_]+)\(.*/\1/p' $files |
  grep -vxE 'TestMain|.*RealChrome.*' | sort -u |
  awk -v s="$shard" -v n="$shards" '(NR - 1) % n == s - 1' | paste -sd'|')
[ -n "$names" ] || { echo "no Chrome tests for shard $shard of $shards in $dir" >&2; exit 1; }
echo "^($names)\$"
