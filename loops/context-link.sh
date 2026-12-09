#!/bin/sh
# A session's hook through the release `risa` links to now (RISA-1315). The settings
# files (context-settings.json, inbox-settings.json) run every context hook and usage
# command through here: `sh <release>/loops/context-link.sh <file> <args...>`, FILE the
# hook RISA_CONTEXT_HOOK named at session start (or usage.mjs beside it).
#
# RISA_CONTEXT_LINK is the `risa` on PATH when the session started, set only when it
# resolved to the release the session runs from (session.sh, headless.mjs contextLink).
# When it now resolves to <release>/bin/risa and <release>/loops has a file of FILE's
# name, that file runs instead: relinking `risa` to a new release moves every running
# session's hook (and so its limits) with it. No link (a dev checkout, a pin, no
# `risa` on PATH), a link that resolves nowhere, or a release without the file: FILE
# itself runs. Never fails: exit 0 whatever the file does.
#
# A hook (ARGS start `hook`) that writes nothing to stdout but leaves a failure on
# stderr (context.mjs's kill guard that couldn't run, RISA-2928, or a hook that wouldn't
# load) prints its line (`context: …`, else an `Error` line) as the hook's systemMessage,
# once per call, so the session sees why; the call still goes ahead. Other stderr is dropped.
#
#   sh context-link.sh <file> <args...>   node <file or the linked one> <args...>
h=${1:-}
[ -n "$h" ] || exit 0
shift
if [ -n "${RISA_CONTEXT_LINK:-}" ]; then
  t=$(readlink -f "$RISA_CONTEXT_LINK" 2> /dev/null) || t=
  case $t in
    */bin/risa)
      c=${t%/bin/risa}/loops/${h##*/}
      [ -f "$c" ] && h=$c
      ;;
  esac
fi
if [ "${1:-}" != hook ]; then
  node "$h" "$@" 2> /dev/null || true
  exit 0
fi
e=$(mktemp "${TMPDIR:-/tmp}/risa-hook.XXXXXX" 2> /dev/null) || e=/dev/null
out=$(node "$h" "$@" 2> "$e") || true
if [ -n "$out" ]; then
  printf '%s\n' "$out"
elif [ -s "$e" ]; then
  # The `context:` line, else the error's own line; a warning alone says nothing.
  node -e '
const l = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n");
const line = l.find((x) => /^context:/.test(x)) ?? l.find((x) => /\bError\b/.test(x));
if (line) process.stdout.write(JSON.stringify({ systemMessage: `risa: the context hook failed open: ${line}` }) + "\n");
' "$e" 2> /dev/null || true
fi
[ "$e" = /dev/null ] || rm -f "$e"
exit 0
