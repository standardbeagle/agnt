#!/bin/bash
# The agnt-init demo's scripted AI, installed as `claude` (a canned stand-in,
# not a model). Launched with agnt's setup prompt it writes the prepared
# .agnt.kdl; in a normal session it shows any agnt warning from its own
# incident inbox, and writes the prepared edit when asked for a mail catcher.
#
# `agnt run claude` asks `claude mcp get <name>` whether agnt's MCP server is
# registered; answer yes, so agnt adds nothing to this stand-in's argv.
if [ "$1" = mcp ]; then exit 0; fi
trap 'printf "\n"; kill $(jobs -p) 2>/dev/null; exit 0' INT TERM
dim=$'\e[2m'; bold=$'\e[1m'; cyan=$'\e[36m'; yel=$'\e[33m'; green=$'\e[32m'; off=$'\e[0m'
printf '%s●%s %sClaude%s  in %s\n' "$cyan" "$off" "$bold" "$off" "${PWD##*/}"
: > "$IN_STAGE/ai-saw.txt"; : > "$IN_STAGE/ai-exits.txt"
case "$*" in
*'SETUP MODE'*)
  printf '%s\n' "$*" > "$IN_STAGE/setup-prompt.txt"
  sleep 1.2; printf '\n  Reading api/, worker/, web/ and tools/\n'
  sleep 2.2; cp "$IN_AI/agnt.kdl" .agnt.kdl
  printf '\n  %sWrote .agnt.kdl%s: 3 scripts, 1 proxy, 1 hook\n' "$green" "$off"
  sleep 0.8; printf '\n  %sNothing runs until you approve it:%s agnt allow\n' "$dim" "$off"
  while :; do sleep 1; done ;;
esac
seen=
for i in $(seq 1 14); do
  sleep 0.25
  line=$(agnt incidents list 2>/dev/null | grep -m1 'agnt allow')
  [ -n "$line" ] && { seen=1; break; }
done
if [ -n "$seen" ]; then
  msg=$(printf '%s' "$line" | sed -E 's/.*"summary":"([^"]*)".*/\1/')
  printf '%s\n' "$msg" > "$IN_STAGE/ai-saw.txt"
  printf '\n%s▲ agnt%s  %s\n' "$yel" "$off" "$msg" | fold -s -w 60
fi
# The take checks that agnt's own restart of a script is never reported here as
# a process exit, neither in the incident inbox nor typed into the prompt.
( while sleep 1; do agnt incidents list 2>/dev/null | grep -m1 'process exited' >> "$IN_STAGE/ai-exits.txt"; done ) </dev/null &
while :; do
  printf '\n%s›%s ' "$cyan" "$off"
  IFS= read -r ask || exit 0
  case "$ask" in
  *'process exited'*) printf '%s\n' "$ask" >> "$IN_STAGE/ai-exits.txt" ;;
  *'mail catcher'*)
    sleep 0.9; cp -r "$IN_AI/mail" mail; cp "$IN_AI/agnt-with-mail.kdl" .agnt.kdl
    printf '\n  %sWrote mail/server.mjs, and added it to .agnt.kdl%s\n' "$green" "$off" ;;
  esac
done
