#!/usr/bin/env bash
# A service's program: what its launchd plist or systemd unit runs (service.mjs
# unitFor), so every start (a restart, a crash, a login) checks its needs first.
#
#   bash service-run.sh <main> <name> [--need <cmd>]... -- <command>
#
# 1. Under <main>/.loops/.services/ it moves <name>.log to <name>.log.1 when the log
#    is over 5 MB, then sends its own output to <name>.log.
# 2. It runs each --need command (bash -c, in this folder) with a 10 s bound. On the
#    first failure it writes <name>.json as { "waitingOn": <cmd>, "at": <ISO> } and
#    exits 1: the host starts it again after its throttle (10 s).
# 3. Otherwise it writes { "startedAt": <ISO>, "sha": <main's HEAD> } and execs
#    `bash -c <command>`, so the host owns the command's process (there is no pidfile).
#
# PORT and RISA_SERVICE come from the unit's environment.
set -u

if [ $# -lt 2 ]; then
  echo "usage: service-run.sh <main> <name> [--need <cmd>]... -- <command>" >&2
  exit 2
fi
main=$1
name=$2
shift 2
needs=()
while [ $# -gt 0 ]; do
  case $1 in
    --need)
      [ $# -ge 2 ] || { echo "service-run: --need takes a command" >&2; exit 2; }
      needs+=("$2")
      shift 2
      ;;
    --)
      shift
      break
      ;;
    *)
      echo "service-run: unknown argument $1" >&2
      exit 2
      ;;
  esac
done
if [ $# -ne 1 ]; then
  echo "service-run: one command after --" >&2
  exit 2
fi
command=$1

dir=$main/.loops/.services
mkdir -p "$dir" || exit 1
log=$dir/$name.log
state=$dir/$name.json
if [ -f "$log" ] && [ "$(wc -c < "$log" | tr -d ' ')" -gt 5242880 ]; then
  mv -f "$log" "$log.1"
fi
exec >> "$log" 2>&1

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# A JSON string: S quoted, with \, ", and control characters escaped.
json() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  printf '"%s"' "$s"
}

# STATE's text, written whole (a reader never sees half of it).
put() {
  printf '%s\n' "$1" > "$state.tmp" && mv -f "$state.tmp" "$state"
}

# CMD under bash, killed after 10 s; its exit (124 when it ran out of time).
bounded() {
  bash -c "$1" < /dev/null &
  local p=$! i
  for ((i = 0; i < 100; i++)); do
    kill -0 "$p" 2> /dev/null || break
    sleep 0.1
  done
  if kill -0 "$p" 2> /dev/null; then
    kill -KILL "$p" 2> /dev/null
    wait "$p" 2> /dev/null
    return 124
  fi
  wait "$p"
}

for need in ${needs[@]+"${needs[@]}"}; do
  if ! bounded "$need"; then
    echo "service-run: $name waits on: $need ($(now))"
    put "{ \"waitingOn\": $(json "$need"), \"at\": $(json "$(now)") }"
    exit 1
  fi
done

sha=$(git -C "$main" rev-parse HEAD 2> /dev/null) || sha=
at=$(now)
put "{ \"startedAt\": $(json "$at"), \"sha\": $(json "$sha") }"
echo "service-run: $name starts at ${sha:-no commit} ($at)"
exec bash -c "$command"
