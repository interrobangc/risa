#!/bin/sh
# A session's hook through the release `risa` links to now (RISA-1315). The settings
# files (context-settings.json, inbox-settings.json) run every context hook and usage
# command through here: `sh <release>/loops/sessions/context-link.sh <file> <args...>`, FILE the
# hook RISA_CONTEXT_HOOK named at session start (or usage.mjs beside it).
#
# RISA_CONTEXT_LINK is the `risa` on PATH when the session started, set only when it
# resolved to the release the session runs from (session.sh, headless.mjs contextLink).
# When it now resolves to <release>/bin/risa and <release>/loops has a file at FILE's
# path after its last `/loops/` (`context.mjs`, `sessions/slice-context.ts`), that file
# runs instead (a FILE with no `/loops/` runs as named): relinking `risa` to a new release moves every running
# session's hook (and so its limits) with it. No link (a dev checkout, a pin, no
# `risa` on PATH), a link that resolves nowhere, or a release without the file: FILE
# itself runs. Never fails: exit 0 whatever the file does.
#
# A hook (ARGS start `hook`) that leaves a failure on stderr (context.mjs's kill guard
# that couldn't run, RISA-2928, or a hook that wouldn't load) shows its line (`context: …`,
# else an `Error` line) as the hook's systemMessage, once per call, so the session sees
# why; the call still goes ahead. Claude Code reads the hook's stdout as one JSON object,
# so beside output (the size step's reminder) the line joins that object's systemMessage
# (RISA-2956). A capture file mktemp couldn't make says so the same way. Output that
# isn't a JSON object (not JSON, RISA-2976, or an array, number, string or null,
# RISA-2982) can't take the line: the line goes out alone as a systemMessage, and this
# script's stderr names the hook. Other stderr is dropped.
#
#   sh context-link.sh <file> <args...>   node <file or the linked one> <args...>
h=${1:-}
[ -n "$h" ] || exit 0
shift
if [ -n "${RISA_CONTEXT_LINK:-}" ]; then
  t=$(readlink -f "$RISA_CONTEXT_LINK" 2> /dev/null) || t=
  case $t in
    */bin/risa)
      c=${t%/bin/risa}/loops/${h##*/loops/}
      [ -f "$c" ] && h=$c
      ;;
  esac
fi
if [ "${1:-}" != hook ]; then
  node "$h" "$@" 2> /dev/null || true
  exit 0
fi
lost=
e=$(mktemp "${TMPDIR:-/tmp}/risa-hook.XXXXXX" 2> /dev/null) || {
  e=/dev/null
  lost=1
}
out=$(node "$h" "$@" 2> "$e") || true
if [ -z "$lost" ] && [ ! -s "$e" ]; then
  [ -z "$out" ] || printf '%s\n' "$out"
else
  # The `context:` line, else the error's own line; a warning alone says nothing.
  m=$(printf '%s' "$out" | node -e '
const fs = require("fs");
const [file, lost, hook] = process.argv.slice(1);
const out = fs.readFileSync(0, "utf8").trim();
let note = "";
if (lost) note = "risa: the context hook ran with its stderr uncaptured (no temp file under TMPDIR), so a failure would go unseen";
else {
  const l = fs.readFileSync(file, "utf8").trim().split("\n");
  const line = l.find((x) => /^context:/.test(x)) ?? l.find((x) => /\bError\b/.test(x));
  if (line) note = `risa: the context hook ${/dialog is refused/.test(line) ? "refused a call" : "failed open"}: ${line}`;
}
let obj = {};
let bad = "";
try {
  if (out) obj = JSON.parse(out);
} catch (err) {
  bad = `is not JSON (${err.message})`;
}
if (!bad && (obj === null || typeof obj !== "object" || Array.isArray(obj))) bad = "is JSON but not a JSON object";
if (bad) {
  process.stderr.write(`risa: context-link: the output of ${hook} ${bad}${note ? "; the failure note goes out alone" : ""}\n`);
  obj = note ? {} : null;
}
if (note && obj) {
  obj.systemMessage = obj.systemMessage ? `${obj.systemMessage}\n${note}` : note;
  process.stdout.write(JSON.stringify(obj) + "\n");
} else if (out) process.stdout.write(out + "\n");
' "$e" "$lost" "$h") || m=
  if [ -n "$m" ]; then
    printf '%s\n' "$m"
  elif [ -n "$out" ]; then
    printf '%s\n' "$out"
  fi
fi
[ "$e" = /dev/null ] || rm -f "$e"
exit 0
