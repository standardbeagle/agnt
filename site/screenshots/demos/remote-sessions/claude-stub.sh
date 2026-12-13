#!/bin/bash
# The remote-sessions demo's scripted AI session, installed on devbox as
# `claude` (a canned stand-in, not a model). It migrates a fixed list of test
# files on a clock, one line each with the time, and records its progress in
# $RS_PROGRESS so the take can check what ran while nobody was attached. The
# last file waits for $RS_FINISH, so the finish lands after the reattach.
#
# `agnt run claude` asks `claude mcp get <name>` whether agnt's MCP server is
# registered; answer yes, so agnt adds nothing to this stand-in's argv.
if [ "$1" = mcp ]; then exit 0; fi

files=(cart-total coupon-codes gift-cards shipping-rates tax-regions saved-carts
  guest-checkout address-book payment-retry order-summary refunds receipts)
total=${#files[@]}
dim=$'\e[2m'; green=$'\e[32m'; bold=$'\e[1m'; cyan=$'\e[36m'; off=$'\e[0m'
progress() { printf '{"done":%d,"total":%d,"finished":%s}\n' "$1" "$total" "$2" > "$RS_PROGRESS.tmp" && mv "$RS_PROGRESS.tmp" "$RS_PROGRESS"; }

printf '%s●%s %sClaude%s  migrating checkout tests to the new cart API\n' "$cyan" "$off" "$bold" "$off"
printf '%s  %d test files · harbor-shop/tests/checkout%s\n\n' "$dim" "$total" "$off"
progress 0 false
sleep 1.2
n=0
for f in "${files[@]}"; do
  n=$((n + 1))
  if [ "$n" -eq "$total" ]; then
    while [ ! -e "$RS_FINISH" ]; do sleep 0.2; done
  else
    sleep 2.3
  fi
  printf '%s%s%s  %s✓%s %-22s %smigrated · passing%s  %s%2d/%d%s\n' \
    "$dim" "$(date +%H:%M:%S)" "$off" "$green" "$off" "$f.spec.ts" "$dim" "$off" "$bold" "$n" "$total" "$off"
  progress "$n" false
done
printf '\n%s●%s all %d checkout test files migrated · %s68 passing%s\n' "$cyan" "$off" "$total" "$green" "$off"
progress "$n" true
sleep 600
