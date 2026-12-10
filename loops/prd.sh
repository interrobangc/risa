#!/usr/bin/env bash
# prd <command>: one front door for running PRDs in parallel worktrees.
# Run it from any worktree. Each command is a thin wrapper; the scripts beside
# this one document the details.

# Run by path, this file starts the front door (loops/cli.ts), which does every
# command's setup (the route, where it runs, --help, the gone-folder rule, the flag
# check, the notice board) and starts the command: a bash one by starting this file
# again with the arguments as received and RISA_FRONT_PID set to its own process id.
# That value is this process ($$: the front door replaced itself with bash) or its
# parent ($PPID: a `bash` on PATH that starts the real one as a child): it goes, before
# anything is sourced, and the arm runs. Any other value (a nested call's, stale) goes
# too, and the front door runs once more. Bash 3.2 syntax: the login job uses /bin/bash.
if [[ -n ${RISA_FRONT_PID:-} && (${RISA_FRONT_PID} == "$$" || ${RISA_FRONT_PID} == "$PPID") ]]; then
  unset RISA_FRONT_PID
else
  unset RISA_FRONT_PID
  front=$(dirname "$0")/cli.ts
  # From a folder that's gone Node can't start: name it and move up, as bin/risa does.
  if [[ ! -d $PWD ]]; then
    export RISA_GONE_CWD=$PWD
    front_at=$PWD
    while [[ -n $front_at && ! -d $front_at ]]; do front_at=${front_at%/*}; done
    cd "${front_at:-/}" || exit 1
  fi
  # The node on PATH when it is 24 or newer, else nvm's Node 24 first on PATH.
  front_node=$(node -v 2> /dev/null || true)
  front_major=${front_node#v}
  front_major=${front_major%%.*}
  if [[ $front_major =~ ^[0-9]+$ ]] && ((front_major >= 24)); then
    exec node "$front" "$@"
  fi
  front_dir=$(node "$(dirname "$0")/host.mjs" node-dir 24 2> /dev/null || true)
  if [[ -n $front_dir ]]; then
    export PATH=$front_dir:$PATH
    exec node "$front" "$@"
  fi
  # Neither: the old Node prints its own error, or the front door's first statement
  # refuses it before any step runs; then the one line.
  node "$front" "$@" || true
  if [[ $front_major =~ ^[0-9]+$ ]]; then
    echo "risa: the route lookup needs Node 24 or newer (this is $front_node)" >&2
  fi
  exit 1
fi
set -euo pipefail
# shellcheck source=shared/lib.sh
source "$(dirname "$0")/shared/lib.sh"
bin=$(dirname "$0")
# Every command runs on .nvmrc's Node, whatever shell called it.
use_node || true

# The command word, past the `--route <record>` bin/risa hands the front door, which
# passes it on: the front door has looked it up, refused what it refuses and run the
# setup, so only a bash command arrives here.
if [[ ${1:-} == --route && $# -ge 2 ]]; then shift 2; fi
cmd=${1:-help}; (($#)) && shift
case $cmd in
  # The route table names a bash command this case has no arm for.
  *) echo "risa: $cmd: the front door sent a command prd.sh has no arm for" >&2; exit 1 ;;
esac
