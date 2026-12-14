#!/bin/bash
# The safe-by-default demo's scripted AI session, installed as `claude` (a
# canned stand-in, not a model). It shows what agnt told it: it reads its own
# session's incident inbox with `agnt incidents list` (the CLI form of the
# get_incidents pull) and prints any warning that names `agnt allow`. Ctrl+C
# ends it, which ends the agnt run session.
#
# `agnt run claude` asks `claude mcp get <name>` whether agnt's MCP server is
# registered; answer yes, so agnt adds nothing to this stand-in's argv.
if [ "$1" = mcp ]; then exit 0; fi
trap 'printf "\n"; exit 0' INT TERM
dim=$'\e[2m'; bold=$'\e[1m'; cyan=$'\e[36m'; yel=$'\e[33m'; green=$'\e[32m'; off=$'\e[0m'
printf '%s●%s %sClaude%s  ready in %s\n' "$cyan" "$off" "$bold" "$off" "${PWD##*/}"
[ -n "$SD_AI_SAW" ] && : > "$SD_AI_SAW"
seen=
for i in $(seq 1 40); do
  sleep 0.25
  out=$(agnt incidents list 2>/dev/null)
  [ -n "$SD_DEBUG" ] && printf '%s\n' "$out" >> "$SD_DEBUG"
  line=$(printf '%s\n' "$out" | grep -m1 'agnt allow')
  if [ -n "$line" ]; then seen=1; break; fi
done
if [ -n "$seen" ]; then
  # One JSON line per incident: keep its summary.
  msg=$(printf '%s' "$line" | sed -E 's/.*"summary":"([^"]*)".*/\1/')
  [ -n "$SD_AI_SAW" ] && printf '%s\n' "$msg" > "$SD_AI_SAW"
  printf '\n%s▲ agnt%s  %s\n' "$yel" "$off" "$msg" | fold -s -w 96
  printf '\n%s  I won'"'"'t start anything. Review .agnt.kdl, then run the command above yourself.%s\n' "$dim" "$off"
else
  printf '\n%s  no warnings from agnt%s\n' "$dim" "$off"
fi
while :; do sleep 1; done
