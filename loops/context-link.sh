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
# itself runs. Never fails: any error is swallowed, exit 0.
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
node "$h" "$@" 2> /dev/null || true
exit 0
