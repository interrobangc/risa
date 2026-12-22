#!/usr/bin/env bash
# Shared by the scripts in loops/. Source it; don't run it.

# loops_lib_dir → the loops/ folder (this file's folder's parent), absolute,
# resolved once as it is sourced:
# `prd` runs it by a relative path, and a later `cd` (commands/new.sh's into a new
# worktree) would point a relative one at another checkout. With CDPATH set, a
# relative `cd` prints the folder it found, so $(cd … && pwd) would read it
# twice: every script sources this first, so it goes here.
unset CDPATH
# Worked out in the shell itself (RISA-3616: a lease take and release forked a
# dozen subshells in this file's top before any lease work): the folder above the
# source's, by its name; a path with a `.`, `..` or `//` left in it, or one that
# isn't there (a gone current directory), takes the $(cd … && pwd) as before.
loops_lib_dir=${BASH_SOURCE[0]}
if [[ $loops_lib_dir == */* ]]; then loops_lib_dir=${loops_lib_dir%/*}; else loops_lib_dir=.; fi
while [[ $loops_lib_dir == ./* ]]; do loops_lib_dir=${loops_lib_dir#./}; done
if [[ $loops_lib_dir == . ]]; then
  loops_lib_dir=$PWD
elif [[ -n $loops_lib_dir && $loops_lib_dir != /* ]]; then
  loops_lib_dir=$PWD/$loops_lib_dir
fi
loops_lib_dir=${loops_lib_dir%/*}
case $loops_lib_dir/ in
  */./* | */../* | *//*) loops_lib_dir="" ;;
esac
if [[ -z $loops_lib_dir || ! -d $loops_lib_dir ]]; then
  loops_lib_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
fi
# Run from a node_modules install, where Node strips no types: every node a script
# sourcing this starts (check-hook.sh's, lease.sh's) preloads the hook that strips Risa's
# own .ts modules, as bin/risa does (RISA-2615); once per environment, and by [[ ]] tests
# alone, so a lease take starts no subshell for it (RISA-3616). The node_modules guard
# (checks/node-modules-ts.ts) reads this block to let the scripts' starts reach .ts.
if [[ ${loops_lib_dir%/*} == */node_modules/* && ${NODE_OPTIONS:-} != *"${loops_lib_dir%/*}/loops/commands/ts-hook.mjs"* ]]; then
  export NODE_OPTIONS="--import \"${loops_lib_dir%/*}/loops/commands/ts-hook.mjs\"${NODE_OPTIONS:+ $NODE_OPTIONS}"
fi

# ts_node FILE ARG… → `node FILE ARG…` for a .ts FILE started while this file is sourced,
# before any script can check or switch its Node: its output and its exit. When it fails and
# the PATH's Node is older than 24 (too old to strip types), it runs again, that command
# alone, on nvm's Node 24 (host.mjs node-dir); with none there, it returns ts_node_old,
# printing nothing. A start that works costs no other: call it in a $(…), whose shell the
# `exec` keeps to the one Node.
ts_node_old=86
# old_node_line → the line a script stops with on that code.
old_node_line() {
  echo "lib.sh: Risa needs Node 24 or newer, found $(node -v 2>/dev/null), and nvm has no Node 24" >&2
}
ts_node() {
  local err rc=0 have dir
  { err=$(exec node "$@" 2>&1 >&3 3>&-) || rc=$?; } 3>&1
  if ((rc)) && [[ -n $err ]]; then
    have=$(NODE_OPTIONS="" node -v 2>/dev/null) || have=""
    if [[ $have =~ ^v([0-9]+)\. ]] && ((BASH_REMATCH[1] < 24)); then
      dir=$(NODE_OPTIONS="" node "$loops_lib_dir/config/host.mjs" node-dir 24 2>/dev/null) || return "$ts_node_old"
      PATH=$dir:$PATH node "$@"
      return
    fi
  fi
  [[ -z $err ]] || printf '%s\n' "$err" >&2
  return "$rc"
}

# git_top_to VAR DIR → sets VAR to the top of the checkout DIR is in, as `git -C
# DIR rev-parse --show-toplevel` prints it; git_main_to VAR DIR → to its main
# checkout, the first line of `git -C DIR worktree list --porcelain`; both false,
# VAR empty, where git says nothing. Found by reading .git (a folder, or a
# worktree's file and its commondir) in the shell, so a lease take starts no git
# for them (RISA-3616); git answers whenever the shell can't vouch for the same
# path: a symlink on the way (git prints the real path), a path inside .git, a
# .git of another shape (a submodule's, a bare main), a folder someone else owns
# (git's safe.directory), or a GIT_* variable that moves the repo.
_git_walk() {
  local at=$1 g=""
  _git_at="" _git_gd=""
  [[ -z ${GIT_DIR:-}${GIT_WORK_TREE:-}${GIT_COMMON_DIR:-}${GIT_CEILING_DIRECTORIES:-} ]] || return 1
  [[ $at == /* ]] || at=$PWD/$at
  [[ $at == / ]] || at=${at%/}
  [[ -d $at && $at/ != */.git/* ]] && _git_real "$at" || return 1
  while [[ -n $at && ! -e $at/.git ]]; do at=${at%/*}; done
  [[ -n $at && -O $at ]] || return 1
  if [[ -d $at/.git ]]; then
    g=$at/.git
  elif [[ -f $at/.git ]]; then
    IFS= read -r g < "$at/.git" || true
    [[ $g == "gitdir: /"* ]] || return 1
    g=${g#gitdir: }
  fi
  [[ -n $g && -f $g/HEAD ]] || return 1
  _git_at=$at _git_gd=$g
}
# _git_real PATH → whether PATH is a plain absolute path with no symlink on it
# (realpath gives it back as it is).
_git_real() {
  local up=$1
  [[ $up == /* ]] || return 1
  case $up/ in */./* | */../* | *//*) return 1 ;; esac
  while [[ -n $up ]]; do
    [[ ! -L $up ]] || return 1
    up=${up%/*}
  done
}
git_top_to() {
  printf -v "$1" '%s' ""
  if _git_walk "$2"; then
    printf -v "$1" '%s' "$_git_at"
    return 0
  fi
  local _gt_t
  _gt_t=$(git -C "$2" rev-parse --show-toplevel 2> /dev/null) || return 1
  printf -v "$1" '%s' "$_gt_t"
}
git_main_to() {
  printf -v "$1" '%s' ""
  local _gm_c="" _gm_m=""
  if _git_walk "$2"; then
    if [[ $_git_gd == "$_git_at/.git" ]]; then
      _gm_m=$_git_at
    elif [[ -f $_git_gd/commondir ]]; then
      IFS= read -r _gm_c < "$_git_gd/commondir" || true
      # A worktree's commondir is ../.. (its folder in the main's .git/worktrees).
      [[ $_gm_c != ../.. ]] || _gm_c=${_git_gd%/*/*}
      [[ $_gm_c != /*/.git || ! -d $_gm_c ]] || _gm_m=${_gm_c%/.git}
      [[ -z $_gm_m ]] || _git_real "$_gm_m" || _gm_m=""
    fi
  fi
  if [[ -z $_gm_m ]]; then
    _gm_m=$(git -C "$2" worktree list --porcelain 2> /dev/null | sed -n '1s/^worktree //p')
  fi
  printf -v "$1" '%s' "$_gm_m"
  [[ -n $_gm_m ]]
}

# A shell left in a folder that's gone (RISA-1200: a worktree `rm` removed): git
# finds no repo there and Node can't start in it (process.cwd() throws), so the
# command runs from the nearest folder up that's still there, and RISA_GONE_CWD
# names the gone one (bin/risa may have moved first; one that exists is stale and
# goes). bye reads it; prd.sh refuses the commands that would act on that folder.
if [[ -n ${RISA_GONE_CWD:-} && -d $RISA_GONE_CWD ]]; then unset RISA_GONE_CWD; fi
if [[ ! -d $PWD ]]; then
  export RISA_GONE_CWD=$PWD
  _at=$PWD
  while [[ -n $_at && ! -d $_at ]]; do _at=${_at%/*}; done
  cd "${_at:-/}" || exit 1
  unset _at
fi

# machine_file → the machine config (machine.ts, its loader, says what it holds):
# RISA_MACHINE_CONFIG (empty: none), else ~/.risa/machine.json. Read here only to
# see whether it is there, so a machine without one never starts Node for it.
machine_file=${RISA_MACHINE_CONFIG-$HOME/.risa/machine.json}

# What Node works out from the machine and project configs, kept on disk so a source
# of this file starts no Node while the files are as they were (RISA-1281: two Node
# starts, about 0.4 s, on every lease.sh and prd.sh call). An entry is KEY's answer
# with a copy of the file it came from: it answers only while that file reads the
# same, byte for byte, and the Node script that gave it is no newer, so an edit (even
# within the second) is read fresh. The folder: $TMPDIR/risa-cache-<uid>, this user's
# own; when it can't be made, every read starts Node as before.
#   cache_get KEY FILE SCRIPT → sets cache_out to the answer; false on a miss
#   cache_put KEY TEXT OUT → stores OUT for KEY, TEXT the file's text it came from
# An entry's file is named by KEY's hash (djb2, 32 bits, and KEY's length), worked
# out in the shell (RISA-3616: a cksum start for each read); the entry's own first
# line is its key, so two keys of one hash only miss.
# The machine config's text holds the hub's URL and password, so no command with it in
# an assignment, a test or an argument runs under the caller's `set -x` (RISA-4675): an
# entry is read with the trace off (cache_read), as is machine_repo_to's miss, and each
# puts back the trace it found. Any new read of that text does the same.
cache_file() {
  local LC_ALL=C d=${TMPDIR:-/tmp} h=5381 i c
  d=${d%/}/risa-cache-$UID
  [[ -d $d ]] || mkdir -m 700 "$d" 2> /dev/null || [[ -d $d ]] || return 1
  [[ -O $d && -w $d ]] || return 1
  for ((i = 0; i < ${#1}; i++)); do
    printf -v c '%d' "'${1:i:1}"
    h=$(((h * 33 + (c & 255)) & 4294967295))
  done
  cache_at=$d/k-$h-${#1}
}
cache_get() {
  local rc=0 traced=""
  cache_out=""
  cache_file "$1" || return 1
  [[ -f $cache_at && -f $2 && ! $3 -nt $cache_at ]] || return 1
  if [[ $- == *x* ]]; then traced=1; { set +x; } 2> /dev/null; fi
  cache_read "$1" "$2" || rc=1
  [[ -z $traced ]] || set -x
  return "$rc"
}
# cache_read KEY FILE → cache_get's read of the entry at cache_at; its trace is off.
cache_read() {
  local LC_ALL=C all text n
  IFS= read -r -d '' all < "$cache_at" || true
  [[ ${all%%$'\n'*} == "$1" ]] || return 1
  all=${all#*$'\n'} n=${all%%$'\n'*} all=${all#*$'\n'}
  [[ $n =~ ^[0-9]+$ ]] || return 1
  IFS= read -r -d '' text < "$2" || true
  [[ ${all:0:n} == "$text" ]] || return 1
  cache_out=${all:n}
}
cache_put() {
  local LC_ALL=C f tmp
  cache_file "$1" && f=$cache_at || return 0
  tmp=$f.$$.$RANDOM
  printf '%s\n%s\n%s%s' "$1" "${#2}" "$2" "$3" > "$tmp" 2> /dev/null && mv -f "$tmp" "$f" 2> /dev/null \
    || rm -f "$tmp"
}
# file_text FILE → sets file_text to FILE's text (empty when it can't be read).
file_text() {
  file_text=""
  IFS= read -r -d '' file_text < "$1" 2> /dev/null || true
}

# config_in DIR → sets config_in_file to DIR's project config (config.ts configIn:
# .risa/config.json, else risa.json), empty when it has none; false on both forms
# (Node's loader names them).
config_in() {
  config_in_file=""
  local folder=$1/.risa/config.json file=$1/risa.json
  if [[ -e $folder && -e $file ]]; then return 1; fi
  if [[ -e $folder ]]; then config_in_file=$folder; elif [[ -e $file ]]; then config_in_file=$file; fi
}

# installed → whether this file is an installed copy (config.ts's `installed`: a
# path under node_modules, or a folder in $HOME/.risa/releases).
# Compared as folders (-ef) where no symlink is on loops/'s path, so it starts no
# subshell (RISA-3616); else by pwd -P, as before.
installed() {
  [[ /$loops_lib_dir/ == */node_modules/* ]] && return 0
  if _git_real "$loops_lib_dir"; then
    [[ ${loops_lib_dir%/*/*} -ef ${HOME:-}/.risa/releases ]]
    return
  fi
  local tool releases
  releases=$(cd "${HOME:-}/.risa/releases" 2> /dev/null && pwd -P) || return 1
  tool=$(cd "$loops_lib_dir/.." && pwd -P)
  [[ ${tool%/*} == "$releases" ]]
}

# read_ahead CWD → the two reads below (machine_repo's and config_load's) and the caller's own
# in one node start, when the script set lib_reads=(FILE ARG…) before sourcing this
# (sessions/rotate-into.sh, RISA-4615): the first of the two to miss its cache starts `FILE start
# CWD ARG…`, once, and evals its assignments. Each names what it answers for, and is used only where
# that is what this file found itself; one left empty (a config that doesn't load, an old Node) is
# read by its own start as ever, which names the fault.
#   ahead_repo_cwd, ahead_repo_rc, ahead_repo → machine.ts repo's CWD, exit code and lines
#   ahead_config_at, ahead_config_text, ahead_config → the config's file, its text, its dump
#   ahead_facts_at, ahead_facts → the caller's
ahead_repo_cwd="" ahead_repo_rc="" ahead_repo=""
ahead_config_at="" ahead_config_text="" ahead_config=""
ahead_facts_at="" ahead_facts=""
read_ahead() {
  [[ -n ${lib_reads[0]:-} ]] || return 0
  local got file=${lib_reads[0]}
  lib_reads[0]=$1
  got=$(ts_node "$file" start "${lib_reads[@]}") || got=""
  lib_reads=()
  eval "$got"
}

# machine_repo CWD → machine.ts repo --cwd CWD's lines and exit code (0: listed,
# the main checkout and the config; 1: not listed; 2: a machine config that doesn't
# load; ts_node_old: no Node to read it). Whether a main checkout is listed comes from the cache while the machine
# config is unchanged; the config beside it (machine.ts configFor) is found here.
# machine_repo_to CWD → the same, its lines in machine_repo_out (no subshell:
# find_repo's own call, RISA-3616).
machine_repo() {
  local rc=0
  machine_repo_to "$1" || rc=$?
  [[ -z $machine_repo_out ]] || echo "$machine_repo_out"
  return "$rc"
}
machine_repo_to() {
  local cwd=$1 m top key out rc=0 before traced=""
  machine_repo_out=""
  git_main_to m "$cwd" || m=""
  key="machine-repo $loops_lib_dir $machine_file $m"
  if cache_get "$key" "$machine_file" "$loops_lib_dir/config/machine.ts"; then
    [[ $cache_out == listed ]] || return 1
    git_top_to top "$cwd" || top=$m
    # The checkout's own config, else the main checkout's; both forms in the one
    # it reads goes to Node, which names them.
    if config_in "$top" && { [[ -n $config_in_file ]] || config_in "$m"; }; then
      machine_repo_out=$m$'\n'${config_in_file:-$m/risa.json}
      return 0
    fi
  fi
  # The machine config's text from here on: no trace (above cache_file).
  if [[ $- == *x* ]]; then traced=1; { set +x; } 2> /dev/null; fi
  file_text "$machine_file"
  before=$file_text
  read_ahead "$cwd"
  if [[ -n $ahead_repo_rc && $ahead_repo_cwd == "$cwd" ]]; then
    out=$ahead_repo rc=$ahead_repo_rc
  else
    out=$(ts_node "$loops_lib_dir/config/machine.ts" repo --cwd "$cwd") || rc=$?
  fi
  file_text "$machine_file"
  if [[ $file_text == "$before" ]]; then
    case $rc in
      0) cache_put "$key" "$before" listed ;;
      1) cache_put "$key" "$before" unlisted ;;
    esac
  fi
  file_text="" before=""
  [[ -z $traced ]] || set -x
  machine_repo_out=$out
  return "$rc"
}

# find_repo [DIR] → sets main, the repo's main checkout (its first worktree,
# which stays on the trunk), and loops, $main/.loops (every other worktree, and
# the tool's state), for the repo DIR is in. With no DIR: the repo the current
# directory is in when the machine config lists it, else the one this file is in,
# as with no machine config, unless this file is an installed release or package
# and the current directory's checkout has a config (the one config.ts's
# configPath reads). Listed, it finds the config too: the current
# checkout's risa.json, else the main checkout's (machine.ts configFor), and
# exports RISA_CONFIG and its mark RISA_CONFIG_FOUND as that path when RISA_CONFIG
# is unset or equals the mark (a found one, inherited from the shell that started
# this); any other RISA_CONFIG is a pin and stays. The one place a command finds
# its repo (and RISA_MAIN, to $main, for Node), and the only one that sets the mark
# (commands/rm.sh re-points it). False, main empty, outside a repo; a machine config that
# doesn't load stops the command with its loader's line.
# Outside any repo (the inbox session's own directory), an inherited RISA_MAIN (the
# session's project) stands in for the current directory, and names the repo when
# nothing else does, its config with it: from an installed release the tool's own
# folder is a clone, which the inbox's `rotate --self` once took for the project,
# cd'ing its hand-off tab there, so no fresh session came (RISA-1178).
find_repo() {
  local from=${1:-} listed="" rc=0 listed_config="" cwd=$PWD pinned=""
  if [[ -z $from && -n ${RISA_MAIN:-} && -d $RISA_MAIN ]] && ! _git_walk "$PWD" \
    && ! git -C "$PWD" rev-parse --git-dir > /dev/null 2>&1; then
    cwd=$RISA_MAIN pinned=$RISA_MAIN
  fi
  if [[ -z $from && -n $machine_file && -f $machine_file ]]; then
    machine_repo_to "$cwd" || rc=$?
    listed=$machine_repo_out
    case $rc in
      0) { read -r from; read -r listed_config; } <<< "$listed" ;;
      1) ;;
      "$ts_node_old")
        # No Node reads the machine config. session.sh (old_node=ask, config_load below)
        # goes on to its own stop, its log in the current checkout's .loops when that
        # checkout has a project config, as a listed one's is; any other script stops here.
        if [[ ${old_node:-} != ask ]]; then old_node_line; exit 2; fi
        old_node=stop
        if git_main_to from "$cwd" && config_in "$from" && [[ -z $config_in_file ]]; then from=""; fi
        ;;
      *) exit 2 ;;
    esac
  fi
  # Unlisted, from an installed copy (config.ts's `installed`: a path under
  # node_modules, or a folder in $HOME/.risa/releases): the checkout configPath takes
  # the config from, the nearest folder up from here holding .git when it has one.
  local at
  if [[ -z $from ]] && installed; then
    at=$cwd
    while [[ -n $at && ! -e $at/.git ]]; do at=${at%/*}; done
    if [[ -n $at && (-f $at/risa.json || -f $at/.risa/config.json) ]]; then from=$at; fi
  fi
  # RISA_MAIN's stand-in: config.ts reads the current directory, still outside any repo, so the
  # repo's config goes to Node as RISA_CONFIG (a found one, by the mark) when no listing gave one.
  if [[ -n $pinned ]]; then
    from=${from:-$pinned}
    local c
    for c in "$from/.risa/config.json" "$from/risa.json"; do
      [[ -n $listed_config || ! -f $c ]] || listed_config=$c
    done
  fi
  git_main_to main "${from:-$loops_lib_dir}" || true
  loops=$main/.loops
  # RISA_MAIN: the repo for the Node parts this command runs, which can't see the
  # machine config's choice (the tool lives outside the project).
  if [[ -n $main ]]; then export RISA_MAIN=$main; fi
  if [[ -n $listed_config && -f $listed_config ]] \
    && [[ -z ${RISA_CONFIG:-} || ${RISA_CONFIG} == "${RISA_CONFIG_FOUND:-}" ]]; then
    export RISA_CONFIG=$listed_config RISA_CONFIG_FOUND=$listed_config
  fi
  # A found config another checkout's (RISA-1356): a session started in the PRD
  # worktree carries its found pair into a slice worktree, a slice agent's shell
  # its orchestrator's. When the current directory's checkout has a config of its
  # own, that one is found instead (config.ts ownConfigElsewhere, the same rule),
  # before any command, check or hook runs; a pin (no mark) stays.
  if [[ -z ${1:-} && -n ${RISA_CONFIG:-} && ${RISA_CONFIG} == "${RISA_CONFIG_FOUND:-}" ]]; then
    # The current directory by its name when no symlink is on it (pwd -P's answer
    # then), and the two compared as folders (-ef): no subshell (RISA-3616).
    local top owner
    if _git_real "$PWD"; then top=$PWD; else top=$(pwd -P); fi
    while [[ -n $top && ! -e $top/.git ]]; do top=${top%/*}; done
    owner=${RISA_CONFIG%/*}
    [[ ${owner##*/} != .risa ]] || owner=${owner%/*}
    if [[ -n $top ]] && ! [[ $owner -ef $top ]] && config_in "$top" && [[ -n $config_in_file ]]; then
      export RISA_CONFIG=$config_in_file RISA_CONFIG_FOUND=$config_in_file
    fi
  fi
  # A project's folders inherited from another project's session (RISA-1910, every
  # RISA_*_DIR since RISA-4213): when the repo was found from here ($from: listed,
  # installed or RISA_MAIN's), a RISA_*_DIR <owner>/.loops/.<name> whose owner holds a
  # project config and isn't this repo's folder (-ef) gives way to this repo's
  # .loops/.<name>, or `risa status` reads the other project's sessions and `risa land`
  # its landing journals. Any other one (a test's or a job's temp folder, the tool's
  # own repo standing in) is a pin and stays.
  local dir_var dir_val owner_dir dir_name
  if [[ -z ${1:-} && -n $from && -n $main ]]; then
    for dir_var in $(compgen -v RISA_); do
      [[ $dir_var == RISA_*_DIR ]] || continue
      dir_val=${!dir_var}
      [[ $dir_val == */.loops/.* ]] || continue
      dir_name=${dir_val##*/}
      [[ $dir_name == .?* ]] || continue
      owner_dir=${dir_val%/.loops/"$dir_name"}
      [[ $owner_dir/.loops/$dir_name == "$dir_val" ]] || continue
      if [[ -f $owner_dir/risa.json || -f $owner_dir/.risa/config.json ]] \
        && ! [[ $owner_dir -ef $main ]]; then
        export "$dir_var=$loops/$dir_name"
      fi
    done
  fi
  [[ -n $main ]]
}
find_repo || true
[[ ${old_node:-} != stop ]] || return 0

# The helpers lease.sh and lease-run.sh use, above the line it stops at: lease.sh sets
# lib_base_only and sources this file only to here, so a lease take skips the
# rest (the project config's reads and the variables from it; RISA-2254). Every
# other script sources it whole.

# env_get FILE KEY → the value of KEY in an env file, or nothing.
env_get() { [[ -f $1 ]] && grep "^$2=" "$1" | tail -1 | cut -d= -f2- | tr -d '"' || true; }

die() { echo "$*" >&2; exit 1; }

# refuse_live_under_test WHAT → stops WHAT (down, recover) under a test run (VITEST, or the
# test home RISA_TEST_HOME a child env built from scratch carries) when $main is a real
# checkout: one outside the run's temp folder (RISA_TEST_TEMP, else TMPDIR, else /tmp). A
# fixture's repo is always in it; the live fleet never is, so a test that strays onto it
# fails loudly instead of stopping live sessions (RISA-4205, as session.sh's RISA-2310).
refuse_live_under_test() {
  [[ -n ${VITEST:-}${RISA_TEST_HOME:-} ]] || return 0
  local m t
  m=$(cd -P "${main:-$PWD}" 2> /dev/null && pwd -P) || m=${main:-$PWD}
  t=$(cd -P "${RISA_TEST_TEMP:-${TMPDIR:-/tmp}}" 2> /dev/null && pwd -P) || t=${RISA_TEST_TEMP:-${TMPDIR:-/tmp}}
  t=${t%/}
  [[ $m == "$t"/* ]] && return 0
  die "$1: refusing to act on $m under a test: it is a real checkout, outside the test run's temp folder $t; a test runs it in a fixture repo there (RISA-4205)"
}

# fmt_secs N → 1m05s.
fmt_secs() { printf '%dm%02ds' $(($1 / 60)) $(($1 % 60)); }

# load_avg → the 1, 5 and 15 minute load averages.
# One clean line: sysctl on macOS, uptime on Linux (where sysctl prints nothing).
load_avg() {
  local l
  l=$(sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | xargs) || l=""
  [[ -n $l ]] || l=$(uptime 2>/dev/null | sed 's/.*load average[s]*: //' | tr -d ',') || l=""
  echo "$l"
}

# file_mtime PATH → its modification time (epoch seconds); false when it can't be
# read. GNU's form first: on Linux, `stat -f %m` prints a `File:` block to stdout
# before it fails, so only an all-digit answer counts.
file_mtime() {
  local t
  t=$(stat -c %Y "$1" 2>/dev/null) && [[ $t =~ ^[0-9]+$ ]] && { echo "$t"; return 0; }
  t=$(stat -f %m "$1" 2>/dev/null) && [[ $t =~ ^[0-9]+$ ]] && { echo "$t"; return 0; }
  return 1
}

# _mkdir_excl DIR → makes DIR, false when it is there, through mkdir(2) itself
# (Perl's, a start of a few milliseconds; Node's where there is no perl): the
# mkdir command isn't always exclusive. Ubuntu 26.04's (Rust coreutils) checks
# first and takes a create that fails on a folder now there as made, so two
# started at once both "made" one folder and both took the lock (RISA-1430, CI on
# ubuntu-26.04). A folder already there costs no start. Node's start was most of
# a lease take's own time (RISA-2254).
_mkdir_excl() {
  [[ ! -e $1 ]] || return 1
  local rc=0
  perl -e 'mkdir $ARGV[0] or exit 1' "$1" 2>/dev/null || rc=$?
  ((rc == 127)) || return "$rc"
  node -e 'require("fs").mkdirSync(process.argv[1])' "$1" 2>/dev/null
}

# pid_tree PID → PID and every process under it, one per line (a pgrep -P walk).
# List a tree before killing it: a child whose parent dies goes to init, out of
# reach (lease-run.sh's stop, session.sh's bounded; RISA-1573, RISA-2007).
pid_tree() {
  local c
  echo "$1"
  for c in $(pgrep -P "$1" 2>/dev/null || true); do pid_tree "$c"; done
}

[[ -z ${lib_base_only:-} ]] || return 0

# work_switch WHO → returns when the machine config lets work start in $main (the
# work switch, machine.ts); off, it prints one line naming the switch and
# RISA_WORK_SELF and exits 3. Only commands that start work ask it (start, queue,
# plan, slice); reads never do. No machine config, or RISA_WORK_SELF=1: on.
work_switch() {
  [[ ${RISA_WORK_SELF:-} != 1 && -n $machine_file && -f $machine_file ]] || return 0
  local rc=0
  node "$loops_lib_dir/config/machine.ts" work --main "$main" --who "$1" || rc=$?
  ((rc == 0)) || exit "$rc"
}

# permission_mode → the permission mode a session starts with (RISA-1391): the
# machine config's sessions.permissionMode, default auto (machine.ts
# permissionModeOf, the one open-session.mjs and session.sh read), for a command
# that builds its own session line (prd.sh hotfix, RISA-1422). Fails on a bad file.
permission_mode() { node "$loops_lib_dir/config/machine.ts" permission-mode; }
leases=$loops/.slots

# The project config (risa.json; config.ts is its loader, and config_where below
# finds the same file only to key the cache). Bash reads it once per process:
# config_load starts Node once and keeps every value, and config_get answers from
# that copy. It is loaded here, as lib.sh is sourced, so a $(config_get …) never
# starts Node again; Node's dump is cached (cache_get) while the file reads the
# same, so a source mostly starts none.
#   config_get KEY → the value (a list: one item per line); fails, with a line
#   on stderr, when the config has no value for KEY.
# config_where → sets config_at to the file config.ts's configPath reads, and
# config_key to its cache key (the file, and for the folder form which rule files
# its folder has: RULE_FILES fill unset paths); false when bash can't tell.
config_where() {
  local f
  config_at=""
  if [[ -n ${RISA_CONFIG:-} ]]; then
    config_at=$RISA_CONFIG
    [[ $config_at == /* ]] || config_at=$PWD/$config_at
    [[ ! -d $config_at ]] || config_at=${config_at%/}/config.json
  else
    if installed; then
      local at=$PWD
      while [[ -n $at && ! -e $at/.git ]]; do at=${at%/*}; done
      if [[ -n $at ]]; then config_in "$at" || return 1; fi
      config_at=$config_in_file
    fi
    if [[ -z $config_at ]]; then
      config_in "${loops_lib_dir%/*}" || return 1
      config_at=${config_in_file:-${loops_lib_dir%/*}/risa.json}
    fi
  fi
  config_key="config-dump $loops_lib_dir $config_at"
  if [[ $config_at == */.risa/config.json ]]; then
    for f in tiers.json check-plan.json brake-list.txt quarantine.txt; do
      [[ -e ${config_at%/*}/$f ]] && config_key+=" $f"
    done
  fi
  return 0
}
config_load() {
  [[ -n ${_config_loaded:-} ]] && return 0
  local before="" cacheable=""
  if config_where && [[ -f $config_at ]]; then
    if cache_get "$config_key" "$config_at" "$loops_lib_dir/config/config.ts"; then
      _config=$cache_out _config_loaded=1
      return 0
    fi
    cacheable=1
    file_text "$config_at"
    before=$file_text
  fi
  read_ahead "$PWD"
  # Read ahead of BEFORE, so only while the file's text is the one it was made from.
  if [[ -n $cacheable && -n $ahead_config && $ahead_config_at == "$config_at" && $ahead_config_text == "$before" ]]; then
    _config=$ahead_config
  else
    _config=$(ts_node "$loops_lib_dir/config/config.ts" dump) || return
  fi
  _config_loaded=1
  if [[ -n $cacheable ]]; then
    file_text "$config_at"
    [[ $file_text != "$before" ]] || cache_put "$config_key" "$before" "$_config"
  fi
  return 0
}
config_get() {
  local line found=""
  config_load || return 1
  while IFS= read -r line; do
    case $line in
      "$1="* | "$1".[0-9]*=*) echo "${line#*=}"; found=1 ;;
    esac
  done <<< "$_config"
  [[ -n $found ]] || { echo "risa.json: no value for $1" >&2; return 1; }
}
# A config that doesn't load stops the sourcing script, not just this file: a
# caller run on would have none of the functions below (lease.sh looped forever). Only
# session.sh, which stops on an old Node with its own line and trace, asks to go on
# (old_node=ask): with no Node to read the config it gets old_node=stop, and $loops.
config_load || {
  if (($? == ts_node_old)); then
    if [[ ${old_node:-} == ask ]]; then old_node=stop; return 0; fi
    old_node_line
  fi
  echo "lib.sh: the project config didn't load" >&2
  exit 1
}
trunk=${TRUNK:-$(config_get branches.trunk)}
# The rest of the project's names, from the config: its name (which the lock and
# marker files in the git dir carry), the branch kinds' prefixes (prd/, slice/,
# plan/, hotfix/ here), the backlog's files and CI's two lists (either may be
# unset). The protected branches are the git hooks' own constant and commands/tidy.ts's
# (from the config), so no script here reads them.
project_name=$(config_get name)
prd_prefix=$(config_get branches.prefixes.prd)
slice_prefix=$(config_get branches.prefixes.slice)
plan_prefix=$(config_get branches.prefixes.plan)
hotfix_prefix=$(config_get branches.prefixes.hotfix)
backlog_files=("$(config_get paths.backlog)" "$(config_get paths.inbox)" "$(config_get paths.archive)")
ci_lists=()
# The keys are config.ts's CI_LIST_KEYS, from dump's _ciListKeys lines (RISA-2717).
while IFS= read -r _k; do
  _b=$(config_get "$_k" 2>/dev/null) && ci_lists+=("$_b")
done < <(config_get _ciListKeys)
# The files trunk_drift skips: config.ts's DRIFT_SKIP_KEYS, from dump's _driftSkipKeys
# lines; land's carry check reads the same keys (codex-review's driftSkipped, RISA-3065).
drift_skipped=()
while IFS= read -r _k; do
  _b=$(config_get "$_k" 2>/dev/null) && [[ -n $_b ]] && drift_skipped+=("$_b")
done < <(config_get _driftSkipKeys)
unset _b _k
# Backlog ids are <idPrefix>-<n> (config.ts's backlogIds builds the rest from the
# same value): backlog_id_prefix is "B-" here.
backlog_id_prefix=$(config_get backlog.idPrefix)-
# A former prefix (backlog.formerIdPrefix: B- for items moved in from another
# backlog), else empty: everywhere an id is read, a former one is read too, as its
# own (backlog_id_normalize B-772 → RISA-772); nothing new is made with it.
# backlog_id_re matches an id of either, unanchored, for [[ =~ ]].
backlog_former_prefix=$(config_get backlog.formerIdPrefix 2>/dev/null)- || backlog_former_prefix=""
if [[ -n $backlog_former_prefix ]]; then
  backlog_id_re="(${backlog_id_prefix}|${backlog_former_prefix})[0-9]+"
else
  backlog_id_re="${backlog_id_prefix}[0-9]+"
fi
backlog_id_normalize() {
  if [[ -n $backlog_former_prefix && $1 == "$backlog_former_prefix"[0-9]* ]]; then
    echo "$backlog_id_prefix${1#"$backlog_former_prefix"}"
  else
    echo "$1"
  fi
}

# tool_command NAME → what the tool's own command NAME (prd, backlog) is called
# in this repo: the config's tool.NAME (config.ts's toolCommands and toolCmd in Node).
tool_command() { config_get "tool.$1"; }
# prd_cmd, backlog_cmd → the two, as every printed hint, prompt and usage line names
# them (the boundary lint refuses the literal names in a core file).
prd_cmd=$(tool_command prd)
backlog_cmd=$(tool_command backlog)

# project_command NAME → the project's command NAME (commands.NAME in the config:
# install, check, typecheck, typegen, datastoreStart…); fails when it isn't set.
project_command() { config_get "commands.$1"; }
# run_project NAME [ARG…] → runs that command here, ARGs after it, and gives its
# exit code; 127, with a line, when the config doesn't set it. In a subshell, so
# a `cd` or `exit` in the command can't change the caller.
run_project() {
  local c
  c=$(project_command "$1") || return 127
  shift
  (eval "$c" '"$@"')
}
# run_hook NAME [ARG…] → runs the project's hook NAME (hooks.NAME in the config:
# the project's own script the tool calls, checkAreas, docBudget…) from the top
# of the checkout the command runs in, ARGs after it, stdin passed on, and gives
# its exit code; 127, with a line, when the config doesn't set it.
run_hook() {
  local c top
  c=$(config_get "hooks.$1") || return 127
  top=${hook_top:-$(git rev-parse --show-toplevel)} || return 1
  shift
  (cd "$top" && eval "$c" '"$@"')
}

# has_hook NAME → whether the config sets hooks.NAME (quietly): a repo without a
# stack (Risa's own) sets no stack or testDb hooks, and the steps they'd do are
# skipped, not failed (RISA-973).
has_hook() { config_get "hooks.$1" >/dev/null 2>&1; }

# doc_budget_hook TRUNK HEAD REPO → the project's docBudget hook through the seam
# `ci run` reads (hooks.ts docBudgetHook, its arguments docBudgetArgs: `land TRUNK
# --head HEAD --repo REPO`, from the config's main checkout), so no caller keeps a
# copy of the call: its lines (stdout, then stderr) and its exit code: 1 a breach,
# another non-zero a hook that didn't run (125 when this node step itself fails, a
# failed import or a config error; 128 + n for a signal: never 1, RISA-2683); 0,
# silent, with no hook. HEAD is read in the main checkout: a worktree's caller
# passes a commit, not `HEAD`.
doc_budget_hook() {
  HOOKS_MJS="$loops_lib_dir/config/hooks.ts" node --input-type=module -e '
    const [trunk, head, repo] = process.argv.slice(1);
    let r;
    try {
      const { docBudgetHook } = await import(process.env.HOOKS_MJS);
      r = docBudgetHook(head, { trunk, repo });
    } catch (e) {
      console.error(`the docBudget hook did not run: ${e instanceof Error ? e.message : e}`);
      process.exit(125);
    }
    if (!r) process.exit(0);
    if (r.out) console.log(r.out);
    if (r.err) console.error(r.err);
    process.exit(r.status);' "$1" "$2" "$3"
}

# budget_merge [BRANCH TRUNK] → the sha of a commit merging TRUNK (drift_ref by
# default) into BRANCH (branch by default), for the doc budget to read (RISA-1838),
# the main checkout untouched: git merge-tree --write-tree and commit-tree on git
# 2.38 or newer, else a merge in a temporary worktree, removed after. Fails (no
# sha) when the merge conflicts or can't be built: the tip is read then, and the
# landing's own merge judges the conflict. landing/land.sh's doc budget and `risa pr`
# (doc_budget_note --merge, RISA-2684) both read this one (RISA-2706).
budget_merge() {
  local b=${1:-$branch} d=${2:-$drift_ref} v major minor tree tmp sha rc=0
  local -x GIT_AUTHOR_NAME=risa GIT_AUTHOR_EMAIL=risa@localhost GIT_COMMITTER_NAME=risa GIT_COMMITTER_EMAIL=risa@localhost
  v=$(git version) || return 1
  v=${v#git version }
  IFS=. read -r major minor _ <<< "$v"
  if ((major > 2 || (major == 2 && ${minor%%[!0-9]*} >= 38))); then
    tree=$(git -C "$main" merge-tree --write-tree --no-messages "$b" "$d" 2>/dev/null) || return 1
    git -C "$main" commit-tree "${tree%%$'\n'*}" -p "$b" -p "$d" -m "doc budget: merge $d into $b"
    return
  fi
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/risa-land-budget.XXXXXX") || return 1
  if git -C "$main" -c core.hooksPath=/dev/null worktree add -q --detach "$tmp/merge" "$b" 2>/dev/null &&
    git -C "$tmp/merge" -c core.hooksPath=/dev/null merge -q --no-ff --no-verify \
      -m "doc budget: merge $d into $b" "$d" >/dev/null 2>&1; then
    sha=$(git -C "$tmp/merge" rev-parse HEAD) || rc=1
  else
    rc=1
  fi
  git -C "$main" worktree remove --force "$tmp/merge" 2>/dev/null || git -C "$main" worktree prune 2>/dev/null || true
  rm -rf "$tmp"
  ((rc == 0)) && echo "$sha"
}

# doc_budget_note BRANCH [--refuse] [--merge REF] → the doc budget land would hold
# BRANCH to, ahead of the landing (RISA-1575: `risa pr` and `risa ready`): with
# hooks.docBudget set, runs it as landing/land.sh does (doc_budget_hook, TRUNK BRANCH
# MAIN) and prints its lines (the doc, its bytes, its budget), then a one-line
# warning on a breach (exit 1) or a hook that didn't run. Never fails, land is
# where it refuses; with --refuse (`risa pr`, RISA-2657) a breach prints the
# hook's lines and returns 1, for the caller to refuse on. With --merge REF (the
# ref land measures the sync against, its drift_ref) and REF not in BRANCH, it
# reads BRANCH's merge with REF (budget_merge) against REF, as land does on an
# unsynced tip (RISA-2684), naming the merge in a line first; a merge that can't
# be built reads the tip. No hook: nothing.
doc_budget_note() {
  has_hook docBudget || return 0
  local out rc=0 refuse="" with="" name=$1 head=$1 base=$trunk m
  shift
  while (($#)); do
    case $1 in
      --refuse) refuse=1; shift ;;
      --merge) with=${2:?--merge REF}; shift 2 ;;
      *) die "doc_budget_note: unknown argument $1" ;;
    esac
  done
  if [[ -n $with ]] && ! git -C "$main" merge-base --is-ancestor "$with" "$head" 2>/dev/null &&
    m=$(budget_merge "$head" "$with") && [[ -n $m ]]; then
    echo "doc budget: read on the merge of $head with $with (${m:0:8}, built only to measure), as land reads an unsynced tip"
    base=$with head=$m
  fi
  out=$(doc_budget_hook "$base" "$head" "$main" 2>&1) || rc=$?
  [[ -z $out ]] || printf '%s\n' "$out"
  if ((rc == 1)); then
    [[ -z $refuse ]] || return 1
    echo "warning: $name grows a doc past its budget (the config's docBudget hook): trim it before land"
  elif ((rc)); then
    echo "warning: the doc budget (the config's docBudget hook) failed to run (exit $rc): fix it before land"
  fi
  return 0
}

# stack_hook NAME [ARG…] → run_hook from the main checkout of the repo the
# project's config is in (on the trunk), even when the config is a worktree's
# own, not the checkout the shell is in: a worktree made from an older branch may
# not have the hook's script, and the tool lives outside the project (B-846,
# RISA-972); the config's repo root (config.ts dump's _root: a .risa folder's
# parent) when it is in no checkout. ARGs that name a worktree must be absolute. A caller
# that sets stack_hook_top (stack_hook_top_load) gives the main checkout once for every call.
stack_hook_top_load() {
  local cfg_root
  cfg_root=$(config_get _root) || return 0
  git_main_to stack_hook_top "$cfg_root" || stack_hook_top=""
}
stack_hook() {
  local cfg_root top
  cfg_root=$(config_get _root) || return 1
  # Read from .git where the shell can vouch for it, or once per run where the caller set
  # stack_hook_top (status calls this per worktree, RISA-4457).
  if [[ -n ${stack_hook_top+set} ]]; then
    top=$stack_hook_top
  else
    git_main_to top "$cfg_root" || top=""
  fi
  hook_top=${top:-$cfg_root} run_hook "$@"
}

# fact KEY [FACTS] → the value of KEY in a hook's key=value lines (FACTS, else
# stdin), the last one when there are several; nothing when it has none.
fact() {
  local line value=""
  while IFS= read -r line; do
    [[ $line == "$1="* ]] && value=${line#*=}
  done < <(if (($# > 1)); then printf '%s\n' "$2"; else cat; fi)
  [[ -z $value ]] || echo "$value"
}

# landing_hook ARG… → the project's landing hook (hooks.landing: how to try a
# landing, what the main checkout needs after one), its lines on stdout; nothing
# when the config sets none. Never fails.
landing_hook() {
  config_get hooks.landing >/dev/null 2>&1 || return 0
  run_hook landing "$@" || true
}

# not_files FILE… → stdin without the lines that are exactly one of FILEs (none
# named: all of it). Never fails.
not_files() {
  if (($#)); then grep -vxF -f <(printf '%s\n' "$@") || true; else cat; fi
}
# The PRD cap (lanes): `dispatch --cap <n>` stores it in .loops/.prd-cap, which
# wins over RISA_MAX_PRDS; the default is 4. max_prds_from says which one set it.
prd_cap_file=$loops/.prd-cap
max_prds=${RISA_MAX_PRDS:-4} max_prds_from=${RISA_MAX_PRDS:+RISA_MAX_PRDS}
max_prds_from=${max_prds_from:-default}
if [[ -r $prd_cap_file ]] && _cap=$(<"$prd_cap_file") && [[ $_cap =~ ^[1-9][0-9]?$ ]]; then
  max_prds=$_cap max_prds_from="${prd_cmd} dispatch --cap"
fi
unset _cap

# dispatch_pid → the running dispatcher's pid (dispatch: its lock,
# .loops/.dispatch.lock), or nothing and false when none runs.
dispatch_pid() {
  local p
  p=$(cat "$loops/.dispatch.lock" 2>/dev/null) || return 1
  [[ $p =~ ^[0-9]+$ ]] && kill -0 "$p" 2>/dev/null && echo "$p"
}

# parent_of BRANCH → the branch it merges into:
#   slice/<topic>/<n> → prd/<topic>;  prd/*, plan/* and hotfix/* → trunk.
parent_of() {
  case $1 in
    "$slice_prefix"*/*) local t=${1#"$slice_prefix"}; echo "$prd_prefix${t%/*}" ;;
    *) echo "$trunk" ;;
  esac
}

# branch_name BRANCH → what follows its kind's prefix (prd/x, plan/x, hotfix/x → x;
# slice/x/2 → x/2), else the branch itself: config.ts's nameOf in bash.
branch_name() {
  local p
  for p in "$prd_prefix" "$slice_prefix" "$plan_prefix" "$hotfix_prefix"; do
    [[ $1 == "$p"* ]] && { echo "${1#"$p"}"; return 0; }
  done
  echo "$1"
}

# re_escape TEXT → TEXT with every character a grep -E or [[ =~ ]] pattern reads
# specially escaped, so a name from the config matches only itself.
re_escape() { printf '%s\n' "$1" | sed 's/[][\.*^$+?(){}|]/\\&/g'; }

# lease_slot N NAME → atomically claim slot N for NAME (_mkdir_excl is the lock).
lease_slot() {
  mkdir -p "$leases"
  _mkdir_excl "$leases/$1" || return 1
  echo "$2" > "$leases/$1/name"
}

# release_slot NAME → drop every lease NAME holds.
release_slot() {
  local d
  for d in "$leases"/*/; do
    [[ -f $d/name && $(cat "$d/name") == "$1" ]] && rm -rf "$d"
  done
  return 0
}

# leased_by NAME → true when NAME holds a slot lease.
leased_by() {
  local d
  for d in "$leases"/*/; do
    [[ -f $d/name && $(cat "$d/name") == "$1" ]] && return 0
  done
  return 1
}

# prd_count → how many PRD integration worktrees exist.
prd_count() {
  local d n=0
  for d in "$loops"/*/; do
    [[ $(git -C "$d" branch --show-current 2>/dev/null) == "$prd_prefix"* ]] && n=$((n + 1))
  done
  echo "$n"
}

# end_pid PID LABEL [SECS] → end a session's process: TERM, then KILL after SECS
# seconds (default 10). For the end command and commands/rm.sh, which ends its caller's own
# session; say what it ends first, since ending the caller's session may take
# the output with it.
end_pid() {
  local pid=$1 label=$2 wait_secs=${3:-10} i s
  kill -TERM "$pid" 2>/dev/null || true
  for ((i = 0; i < wait_secs * 5; i++)); do
    # Gone, or a zombie waiting for its parent.
    s=$(ps -o stat= -p "$pid" 2>/dev/null) || return 0
    [[ -n $s && $s != Z* ]] || return 0
    sleep 0.2
  done
  kill -KILL "$pid" 2>/dev/null || true
  echo "$label ignored TERM for ${wait_secs}s: killed it."
}

# bg_job → the job id of the background session (claude --bg) this shell runs under: its
# CLAUDE_JOB_DIR's name, when its CLAUDE_PID is an ancestor of this shell (RISA-4249); else fails.
bg_job() {
  local p=$$ job=${CLAUDE_JOB_DIR%/}
  [[ -n $job && ${CLAUDE_PID:-} =~ ^[0-9]+$ ]] || return 1
  while [[ -n $p ]] && ((p > 1)); do
    if [[ $p == "$CLAUDE_PID" ]]; then
      echo "${job##*/}"
      return 0
    fi
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  return 1
}

# end_own_pid PID LABEL [SECS] → end_pid, unless PID is the claude of the background session this
# shell runs under (CLAUDE_PID, bg_job): that one is stopped through its job, `claude stop <id>`,
# since Claude Code's job host resumes a signalled one (RISA-4382, RISA-4340). A stop that fails
# says so and signals as before.
end_own_pid() {
  local job
  if [[ ${CLAUDE_PID:-} == "$1" ]] && job=$(bg_job); then
    "${RISA_CLAUDE_BIN:-claude}" stop "$job" >/dev/null && return 0
    echo "warning: claude stop $job failed: ending $2 (pid $1) by signal" >&2
  fi
  end_pid "$@"
}

# run_log [--once <field,…>] KIND [key=value|key:=json]… → one event in the run log
# (landing/run-log.ts; $RISA_RUN_LOG, else .loops/.run-log.jsonl in the main
# checkout). It never prints and never fails: watching never hurts the work.
run_log() {
  local once=()
  if [[ ${1:-} == --once ]]; then once=(--once "${2:-}"); shift 2; fi
  ts_node "$loops_lib_dir/landing/run-log.ts" append --log "${RISA_RUN_LOG:-$loops/.run-log.jsonl}" \
    ${once[@]+"${once[@]}"} "$@" </dev/null >/dev/null 2>&1 || true
}

# here_name → the name of the .loops worktree the shell is in, or nothing.
here_name() {
  local top
  top=$(git rev-parse --show-toplevel 2>/dev/null) || return 0
  [[ $top == "$loops"/* ]] && basename "$top"
  return 0
}

# topic_of NAME → the PRD topic of a worktree name or branch (prd/x, x, x-3 → x).
topic_of() {
  local b
  b=$(git -C "$loops/$1" branch --show-current 2>/dev/null || echo "$1")
  case $b in
    "$slice_prefix"*/*) b=${b#"$slice_prefix"}; echo "${b%/*}" ;;
    "$prd_prefix"*) echo "${b#"$prd_prefix"}" ;;
    *) echo "$1" ;;
  esac
}

# web_port DIR → the dev server port of a stacked worktree, or nothing (the
# stack status hook's web_port).
web_port() { fact web_port "$(stack_hook stackStatus "$1" 2>/dev/null || true)"; }

# migrations_current DIR → true unless the config's migrationsBehind hook (run
# with DIR, a checkout's absolute path) says DIR's stack trails the repo's
# migrations: then its line and the fix (commands.datastoreReset) on stderr, and
# false. No hook: true, as before (RISA-1179).
migrations_current() {
  has_hook migrationsBehind || return 0
  local out rc=0 fix
  out=$(stack_hook migrationsBehind "$1" </dev/null 2>&1) || rc=$?
  ((rc == 0)) && return 0
  fix=$(project_command datastoreReset 2>/dev/null) || fix="the project's datastore reset"
  echo "Refusing to serve $(basename "$1"): its stack's migrations trail the repo's (hooks.migrationsBehind):" >&2
  echo "  ${out:-the hook exited $rc}" >&2
  echo "Reset its datastore in $1 first: $fix" >&2
  return 1
}

# serve_stack [NAME] [ARG…] → the serve hook for the .loops worktree NAME (else
# the one the shell is in, named to the hook: `serve --restart` in .loops/<topic>
# acts on <topic>, RISA-1336; in the main checkout the hook gets no name and asks
# which), ARGs passed on as given; refused, the server never started, while its
# migrations trail (migrations_current). A --stop is never refused. `serve` and
# the browser checks both start servers through it. The hook runs under the
# worktree's typegen lock (with_typegen_lock): a serve hook builds, typegen with
# it, and a landing's typecheck may run one there. Each call that succeeds is
# logged in the worktree's served file (served_file) as "<kind> <start> <end>",
# its kind built (--built), dev (--dev), else the last call's (else dev), so the
# browser checks can tell a server serve started from any other (RISA-1337).
# With no serve hook it says so and succeeds (RISA-1394), naming each service of
# the main checkout's `risa service status --json` that sets restartOnLand: the
# landing restarts it, so there is nothing to serve by hand (RISA-2741), and each
# that doesn't, with its restart from the main checkout (RISA-3739); a failing or
# empty status adds nothing. A start in a .loops
# worktree records the server it left listening (serve_record_write), and a
# --stop stops what that record names after the hook's own stop; with the
# worktree gone, the hook isn't run and the record alone is stopped
# (serve_stop_recorded), or it says nothing was recorded; both succeed (RISA-3335).
serve_stack() {
  local name=${1:-} dir a kind="" start rc=0 f
  has_hook serve || {
    echo "No dev server: the project config sets no hooks.serve; nothing to serve."
    serve_landed_services
    return 0
  }
  if [[ -z $name || $name == -* ]]; then
    [[ $# -gt 0 && -z $name ]] && shift
    name=$(here_name)
    [[ -n $name ]] && set -- "$name" "$@"
  fi
  if [[ -n $name ]]; then dir=$loops/$name; else dir=$main; fi
  for a in "$@"; do
    case $a in
      --stop)
        if [[ -n $name && ! -d $dir ]]; then
          serve_stop_recorded "$name" || {
            echo "No dev server recorded for $name (no worktree at $dir); nothing to stop."
            # A listener started some other way, its cwd the removed worktree's: named, not stopped.
            f=$(cd "$loops" && pwd -P)/$name
            worktree_listeners "$f" | while IFS=$'\t' read -r l_pid l_port; do
              echo "Still listening with its cwd in $f: pid $l_pid, port $l_port (kill $l_pid)"
            done
          }
          return 0
        fi
        stack_hook serve "$@" || rc=$?
        [[ -z $name ]] || serve_stop_recorded "$name" || true
        return "$rc"
        ;;
      --built) kind=built ;;
      --dev) kind=dev ;;
    esac
  done
  migrations_current "$dir" || return 1
  f=$(served_file "$dir")
  [[ -n $kind || -z $f ]] || kind=$(tail -1 "$f" 2>/dev/null | cut -d' ' -f1 || true)
  start=$(date +%s)
  if [[ -d $dir ]]; then with_typegen_lock "$dir" stack_hook serve "$@" || rc=$?; else stack_hook serve "$@" || rc=$?; fi
  if ((rc == 0)) && [[ -n $f ]]; then
    echo "${kind:-dev} $start $(date +%s)" >> "$f"
    # The last 100 calls: a server started before those (kept through 100
    # serve calls) counts as unknown, and is replaced on the next stop.
    tail -100 "$f" > "$f.tmp" 2>/dev/null && mv "$f.tmp" "$f"
  fi
  ((rc != 0)) || [[ -z $name || ! -d $dir ]] || serve_record_write "$name" "$dir" || true
  return "$rc"
}

# serve_landed_services → a line per main-checkout service of this machine's
# services file (`risa service status --json`): one that sets restartOnLand, that
# the landing restarts it and its notice says so; any other, that the landing
# doesn't, so the user restarts it in the main checkout ($main) or sets
# restartOnLand (RISA-3739). Through the `risa` command, as
# this script may start no .ts module (node-modules-ts). Nothing when there is no
# `risa` or the status fails, lists none or isn't JSON; never fails (serve_stack,
# RISA-2741).
serve_landed_services() {
  local out
  command -v risa > /dev/null 2>&1 || return 0
  out=$(cd "$main" && risa service status --json 2>/dev/null) || [[ -n $out ]] || return 0
  RISA_SERVE_MAIN=$main node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  let recs = [];
  try { recs = JSON.parse(s); } catch { return; }
  if (!Array.isArray(recs)) return;
  for (const r of recs) {
    if (!r || r.worktree !== null) continue;
    if (r.restartOnLand === true)
      console.log(`Service ${r.name}: the landing restarts it itself (restartOnLand); land, then wait for its notice "restarted ${r.name} on <sha7>".`);
    else
      console.log(`Service ${r.name}: the landing does not restart it; the user restarts it with \`risa service restart ${r.name}\` in ${process.env.RISA_SERVE_MAIN}, or sets "restartOnLand": true for it in the services file so landings do (say so in the ready report).`);
  }
});' <<< "$out" 2>/dev/null || true
}

# serve_record NAME → the record of the dev server serve started for the .loops
# worktree NAME: in .loops/.served/, outside the worktree, so it outlives the
# worktree's removal (RISA-3335). Lines "<pid>\t<start>", start as ps's lstart.
serve_record() { echo "$loops/.served/$1"; }

# serve_record_write NAME DIR → after a start, records the pids listening on
# DIR's web_port (the stack status hook's) with their start times; nothing
# without a port or a listener.
serve_record_write() {
  local port pid lines="" f
  port=$(web_port "$2") || port=""
  [[ -n $port ]] || return 0
  for pid in $(server_pids "$port"); do
    lines+="$pid"$'\t'"$(ps -p "$pid" -o lstart= 2>/dev/null | xargs)"$'\n'
  done
  [[ -n $lines ]] || return 0
  f=$(serve_record "$1")
  mkdir -p "${f%/*}" && printf '%s' "$lines" > "$f.tmp" && mv "$f.tmp" "$f"
}

# serve_stop_recorded NAME → stops the dev server NAME's record names, each pid
# only while it runs with its recorded start time (a reused pid is another
# process; never a pgrep match), TERM then KILL after 5 s, and says what it
# stopped; a record whose processes are gone is cleared quietly. False when
# nothing is recorded.
serve_stop_recorded() {
  local f pid started live=()
  f=$(serve_record "$1")
  [[ -f $f ]] || return 1
  while IFS=$'\t' read -r pid started; do
    [[ $pid =~ ^[0-9]+$ && -n $started ]] || continue
    kill -0 "$pid" 2>/dev/null || continue
    [[ $(ps -p "$pid" -o lstart= 2>/dev/null | xargs) == "$started" ]] && live+=("$pid")
  done < "$f"
  if ((${#live[@]})); then
    stop_pids "${live[@]}"
    echo "Stopped $1's dev server (pid ${live[*]})"
  fi
  rm -f "$f"
  return 0
}

# stop_pids PID… → TERM, then KILL whichever still run after 5 s.
stop_pids() {
  local pid left=() _
  kill "$@" 2>/dev/null || true
  for _ in $(seq 1 20); do
    left=()
    for pid in "$@"; do kill -0 "$pid" 2>/dev/null && left+=("$pid"); done
    ((${#left[@]})) || break
    sleep 0.25
  done
  ((${#left[@]} == 0)) || kill -9 "${left[@]}" 2>/dev/null || true
}

# worktree_listeners DIR → "<pid>\t<port>" for each process listening on a TCP port
# whose cwd (lsof's) is DIR, a real path, or inside it: never one elsewhere (the main
# checkout's, another worktree's), nor this shell or its ancestors. Without lsof, one
# line on stderr and nothing (RISA-3335). One lsof (RISA-4430: two machine-wide scans cost
# rm seconds): its selections are ORed, so `-iTCP -sTCP:LISTEN -d cwd` lists each process's
# cwd and the TCP ports it listens on, under its pid.
worktree_listeners() {
  local root=$1 mine=" " p
  if ! command -v lsof >/dev/null 2>&1; then
    echo "No lsof here: a listener left in $root isn't looked for." >&2
    return 0
  fi
  p=$$
  while [[ $p =~ ^[0-9]+$ ]] && ((p > 1)); do
    mine+="$p "
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ') || p=""
  done
  { lsof -nP -iTCP -sTCP:LISTEN -d cwd -Fpfn 2>/dev/null || true; } |
    awk -v root="$root" -v mine="$mine" '
      function flush(p) {
        if (pid != "" && inside && index(mine, " " pid " ") == 0) for (p in ports) print pid "\t" p
        split("", ports)
      }
      /^p/ { flush(); pid = substr($0, 2); inside = 0; fd = ""; next }
      /^f/ { fd = substr($0, 2); next }
      /^n/ {
        n = substr($0, 2)
        if (fd == "cwd") inside = (n == root || index(n, root "/") == 1)
        else { sub(/.*:/, "", n); ports[n] = 1 }
      }
      END { flush() }' | sort -u
}

# stop_worktree_listeners NAME DIR → stops each listener worktree_listeners finds in
# DIR (one no serve record names: started some other way), as serve_stop_recorded
# stops a recorded one, and names each pid and port it stopped (RISA-3335).
stop_worktree_listeners() {
  local found pid port pids=()
  found=$(worktree_listeners "$2")
  [[ -n $found ]] || return 0
  while IFS=$'\t' read -r pid port; do
    [[ " ${pids[*]-} " == *" $pid "* ]] || pids+=("$pid")
  done <<<"$found"
  stop_pids "${pids[@]}"
  while IFS=$'\t' read -r pid port; do
    echo "Stopped a listener left in $1 with no serve record: pid $pid, port $port"
  done <<<"$found"
}

# served_file DIR → the log of DIR's successful serve calls (serve_stack), in
# its git dir; nothing when DIR isn't a checkout.
served_file() {
  local gd
  gd=$(git -C "$1" rev-parse --absolute-git-dir 2>/dev/null) || return 0
  echo "$gd/$project_name-served"
}

# pid_started PID → when PID started, in epoch seconds (from ps's elapsed time,
# [[dd-]hh:]mm:ss), or nothing when it's gone.
pid_started() {
  local e d=0 h=0 m=0 s=0 parts
  e=$(ps -p "$1" -o etime= 2>/dev/null | tr -d ' ') || return 0
  [[ -n $e ]] || return 0
  [[ $e == *-* ]] && { d=${e%%-*}; e=${e#*-}; }
  IFS=: read -r -a parts <<< "$e"
  case ${#parts[@]} in
    3) h=${parts[0]} m=${parts[1]} s=${parts[2]} ;;
    2) m=${parts[0]} s=${parts[1]} ;;
    *) s=${parts[0]} ;;
  esac
  echo $(($(date +%s) - ((10#$d * 24 + 10#$h) * 60 + 10#$m) * 60 - 10#$s))
}

# served_by DIR PID KIND → whether PID started during one of DIR's serve calls
# of KIND (served_file): a server serve started or kept for that kind, not one
# started some other way. pid_started is within a second of the true start
# (now and the elapsed time are both whole seconds), so a process started
# during a call reads at or after its whole-second start: no slack before it, or
# a server started up to two seconds before the call would pass as its own (CI
# saw that, RISA-1337); two seconds after its end, for ps and date read apart.
served_by() {
  local f t k s e
  f=$(served_file "$1")
  t=$(pid_started "$2")
  [[ -n $f && -f $f && -n $t ]] || return 1
  while read -r k s e; do
    [[ $k == "$3" && $s =~ ^[0-9]+$ && $e =~ ^[0-9]+$ ]] || continue
    ((t >= s && t <= e + 2)) && return 0
  done < "$f"
  return 1
}

# server_pids PORT → pids listening on PORT: lsof's, else (no lsof, as on some
# Linux machines) ss's.
server_pids() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null || true
  elif command -v ss >/dev/null 2>&1; then
    ss -Hltnp "sport = :$1" 2>/dev/null | grep -Eo 'pid=[0-9]+' | cut -d= -f2 | sort -u || true
  fi
}

# port_open PORT → whether something accepts connections on PORT at 127.0.0.1,
# whoever it is (for a listener server_pids can't name).
port_open() { (exec 3<> "/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# checked_file DIR → where `check` records the commit it passed on
# (in the worktree's git dir, so it never shows up as a change).
checked_file() { echo "$(git -C "$1" rev-parse --absolute-git-dir)/$project_name-checked"; }
# tooling_record_file DIR → where a job running the project's tooling tests records
# the tree it ran on and how it ended (tooling-record.ts; land's tooling gate reads it).
tooling_record_file() { echo "$(git -C "$1" rev-parse --absolute-git-dir)/$project_name-tooling-run"; }

# check_base DIR ASKED (full|quick|slice) → the commit a check's diff starts from.
# A slice: where it left its PRD branch. A quick check: the last full pass (or a
# quick pass's own base) when it's an ancestor of HEAD. Otherwise where the
# branch left the trunk.
check_base() {
  local dir=$1 asked=$2 cur parent prev="" pmode="" qbase="" _rest
  if [[ $asked == slice ]]; then
    cur=$(git -C "$dir" branch --show-current); parent=${cur#"$slice_prefix"}; parent=$prd_prefix${parent%/*}
    if git -C "$dir" rev-parse -q --verify "$parent" > /dev/null; then
      git -C "$dir" merge-base "$parent" HEAD; return
    fi
  fi
  if [[ $asked != full ]]; then
    read -r prev pmode qbase _rest 2>/dev/null < "$(checked_file "$dir")" || true
    [[ $pmode == quick ]] && prev=$qbase
    if [[ -n $prev ]] && git -C "$dir" merge-base --is-ancestor "$prev" HEAD 2>/dev/null; then
      echo "$prev"; return
    fi
  fi
  git -C "$dir" merge-base "$trunk" HEAD
}

# slice_own_changes DIR BASE → of the files a slice check's diff lists (stdin, one a
# line: `git diff --name-only` from BASE, check_base's slice base), those the slice's
# own work changed (RISA-1474). A slice that merged the trunk takes in all the files
# the trunk's commits changed, and a slice check would size its tests on them. Its own
# work: the files of its own commits since BASE that the trunk doesn't hold, and of
# its merges' conflict resolutions; the rule for a merge is git's combined diff
# (`log --cc`): a file whose merged copy differs from every parent's, which no clean
# merge makes. A file both sides changed and git merged cleanly is in the slice's
# own commits already. Kept only while it still differs from BASE (the diff given),
# in the diff's order. A slice that merged no trunk commit past BASE (or no trunk to
# tell): the diff as given.
slice_own_changes() {
  local dir=$1 base=$2 diff own fork
  diff=$(cat)
  if [[ -z $diff ]] || ! git -C "$dir" rev-parse -q --verify "$trunk^{commit}" > /dev/null ||
    ! fork=$(git -C "$dir" merge-base "$trunk" HEAD 2> /dev/null) ||
    git -C "$dir" merge-base --is-ancestor "$fork" "$base" 2> /dev/null; then
    [[ -z $diff ]] || printf '%s\n' "$diff"
    return 0
  fi
  own=$(git -C "$dir" log --cc --no-renames --name-only --format= "$base..HEAD" "^$trunk") || return
  own=$(grep -v '^$' <<< "$own" | sort -u)
  [[ -n $own ]] || return 0
  grep -Fx -f <(printf '%s\n' "$own") <<< "$diff" || true
}

# own_changes DIR BASE → the branch's own changes against BASE, one per line, deleted files too
# (slice_own_changes); fails, git's words on stderr, when they can't be read.
own_changes() {
  local diff
  diff=$(git -C "$1" diff --name-only --no-renames "$2...HEAD") || return 1
  slice_own_changes "$1" "$2" <<< "$diff"
}

# The record is one line: `<sha> full`, or `<sha> quick <base> <why>` for a
# `check --quick` (typecheck, lint, format and the tests related to
# the diff since <base>). A bare `<sha>` (older records) reads as full. A check whose
# unit step narrowed past the cap (check-hook.sh, say_capped) adds `--capped` after
# the mode's fields (`<sha> full --capped`, `<sha> quick <base> --capped <why>`;
# RISA-2174): a why never begins with `-`.

# exempt_re → the paths that need no check: docs, the tool's own folders while
# they sit in this repo, and the project's tooling (the config's paths.tooling)
# (AGENTS.md: docs-only and tooling-only changes skip `pnpm check`).
exempt_re='loops|backlog'
while IFS= read -r _p; do exempt_re+=${exempt_re:+|}${_p//./\\.}; done < <(config_get paths.tooling)
exempt_re="(\\.md\$|^($exempt_re)(/|\$))"
unset _p

# docs_re → the files a Codex review needs no look at: Markdown (`*.md`
# anywhere, plans included). Tooling scripts are code: they keep the review.
# landing/codex-review.ts takes it too (--docs), for commits after Codex's approval.
docs_re='\.md$'
# docs_only BASE TIP → succeeds when BASE...TIP changes something and every
# file it changes is docs (docs_re). An empty diff is not docs only.
# --no-renames lists both sides of a rename, so a code file renamed to .md
# isn't docs only.
docs_only() {
  local files
  files=$(git -C "$main" diff --name-only --no-renames "$1...$2") || return 1
  [[ -n $files ]] && ! grep -qvE "$docs_re" <<< "$files"
}

# deps_re → the files whose change needs the main checkout's install.
deps_re='(^|/)package\.json$|^pnpm-lock\.yaml$'
# main_install LANDED CHANGED → after a landing whose diff (CHANGED, a path a
# line) touches the lockfile or a package.json, the project's install
# (commands.install) in the main checkout (B-432), only in the narrow safe case:
# it is on $trunk, holds LANDED (the landed commit) and has no uncommitted change
# to those files. The main checkout is the user's: in any other state, or when the
# install fails, it prints why, sets install_why and returns 1 (landing/land.sh posts the
# notice for the dev keeper); never a retry or a fix. A failed install's log is
# the main checkout's git dir's risa-land-install.log, which the next run
# overwrites. 0: installed, or no need.
main_install() {
  local landed=$1 changed=$2 st log cmd
  install_why=""
  grep -qE "$deps_re" <<< "$changed" || return 0
  # A no-op install (`true`, `:`, `exit 0`) exits 0 having installed nothing: say so,
  # never "installed them" (RISA-1947).
  if cmd=$(project_command install 2>/dev/null); then
    cmd=${cmd#"${cmd%%[![:space:]]*}"} cmd=${cmd%"${cmd##*[![:space:]]}"}
    case $cmd in
      true | : | "exit 0")
        install_why="commands.install is \`$cmd\`, which installs nothing"
        echo "dependencies changed, but the main checkout's install didn't run: $install_why. Install the new dependencies in $main by hand"
        return 1
        ;;
    esac
  fi
  if [[ $(git -C "$main" branch --show-current 2>/dev/null) != "$trunk" ]]; then
    install_why="it isn't on $trunk"
  elif ! git -C "$main" merge-base --is-ancestor "$landed" HEAD 2>/dev/null; then
    install_why="it isn't at the landed tip ${landed:0:7}"
  elif ! st=$(git -C "$main" status --porcelain -- pnpm-lock.yaml ':(glob)**/package.json' 2>/dev/null); then
    install_why="git couldn't read its status"
  elif [[ -n $st ]]; then
    install_why="it has uncommitted changes to the lockfile or a package.json"
  else
    # One log at a fixed path in the main checkout's git dir, overwritten each run
    # and removed on success: at most one failed install's log is ever kept (RISA-1310).
    log=$(git -C "$main" rev-parse --path-format=absolute --git-path risa-land-install.log)
    if (cd "$main" && run_project install) > "$log" 2>&1; then
      echo "dependencies changed: installed them in the main checkout ($(project_command install))"
      rm -f "$log"
      return 0
    fi
    tail -20 "$log" | sed 's/^/  /'
    install_why="the install failed"
    log=" (its log: $log)"
  fi
  echo "dependencies changed, but the main checkout's install didn't run: $install_why${log:-}. Run \`$(project_command install)\` in $main by hand"
  return 1
}

# no_ci_workflow MAIN TRUNK BRANCH → whether the project has no CI workflow (RISA-3192): no
# .yml or .yaml under .github/workflows/ in MAIN's repo on the TRUNK ref nor on BRANCH's tip. A
# tree that can't be read is a workflow (fail closed). Land, `check` on a builder's branch and
# landing/ci-check.ts read it.
no_ci_workflow() {
  local ref files
  for ref in "$2" "$3"; do
    files=$(git -C "$1" ls-tree -r --name-only "$ref" -- .github/workflows/ 2> /dev/null) || return 1
    ! grep -qE '\.ya?ml$' <<< "$files" || return 1
  done
}

# propose_tier BASE TIP [DECLARED] [BRANCH] → three lines from check-plan.mjs: the tier
# this diff (BASE...TIP, which check-plan.mjs computes) should wait for, why, and
# ok | below | refused for the declared tier. The branch (BRANCH, else TIP when it names
# one) gets the wave cap (check-plan.mjs --branch); a prd/ branch whose registry row is
# standing, or whose rows can't be read, proposes as today (--standing).
propose_tier() {
  local branch=${4:-} rows wave=()
  [[ -n $branch ]] || ! git -C "$main" show-ref --verify --quiet "refs/heads/$2" || branch=$2
  if [[ -n $branch ]]; then
    wave=(--branch "$branch")
    if [[ $branch == "$prd_prefix"* ]] && { ! rows=$(cd "$main" && backlog_run prd list --json 2>/dev/null) ||
      node -e 'let rows; try { rows = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch { process.exit(0); }
        process.exit(rows.find((r) => r.topic === process.argv[1])?.flags?.includes("standing") ? 0 : 1)' \
        "${branch#"$prd_prefix"}" <<<"$rows"; }; then
      wave+=(--standing)
    fi
  fi
  node "$loops_lib_dir/check-plan.mjs" --propose --repo "$main" --base "$1" --head "$2" \
    ${3:+--declared "$3"} "${wave[@]}"
}

# ci_verdict BRANCH TIER BASE → one line for reports: the CI verdict at TIER or
# higher on BRANCH's tip (ci gate --peek: it reads only, and requests no run),
# "none needed (tier none)", or "no verdict read" when CI couldn't be asked.
ci_verdict() {
  local line
  if [[ $2 == none ]]; then echo "none needed (tier none)"; return 0; fi
  line=$(cd "$main" && node "$loops_lib_dir/../ci/ci.mjs" gate "$1" --tier "$2" \
    --base "$(git -C "$main" rev-parse "$3")" --peek 2>&1 | grep -m1 -E '^(verdict|no )' || true)
  echo "${line:-no verdict read}"
}

# use_node → put the Node that .nvmrc names (here, else the main checkout's)
# first on PATH, with the pnpm beside it. Scripts call this themselves, so no
# shell needs `nvm use` first. It doesn't rely on `nvm use` taking: in agent
# shells another node (PNPM_HOME's) sits ahead of nvm's on PATH. The host layer
# finds nvm's (host.mjs node-dir, run by whichever node is on PATH). Returns 1
# when that Node isn't installed.
use_node() {
  local want dir
  want=$(cat .nvmrc 2>/dev/null || cat "$main/.nvmrc" 2>/dev/null || echo 24)
  want=${want#v}
  node_is "$want" && return 0
  dir=$(node "$loops_lib_dir/config/host.mjs" node-dir "$want" 2>/dev/null || true)
  [[ -z $dir ]] || export PATH=$dir:$PATH
  node_is "$want" || { echo "need Node $want (from .nvmrc); got $(node -v 2>/dev/null || echo none)" >&2; return 1; }
}

# host_cli claude|codex|gh ARG… → that CLI run through the host layer
# (host.ts): its output and its exit. No other core script runs the three.
host_cli() { node "$loops_lib_dir/config/host.ts" "$@"; }

# gh_transient TEXT → true when TEXT (a gh command's stderr) is a transient GitHub
# error worth trying again: GraphQL's "Something went wrong", an HTTP 5xx, a timeout.
# landing/pr.sh's create and edit and landing/land.sh's merge retry on it.
gh_transient() {
  grep -Eqi 'Something went wrong|HTTP 5[0-9][0-9]|\b5[0-9][0-9] (Internal|Bad Gateway|Service|Gateway)|timed? ?out|timeout' <<<"$1"
}

# git_push_retry ARG… → `git ARG…` (a push), tried again up to three times in all
# (backoff 2 s, then 5 s; RISA_PUSH_RETRY_SLEEP overrides both) when it fails with a
# transient connection error; a rejection (non-fast-forward) is never retried, since
# pushes are never forced. On failure $push_err holds git's reason. With no ssh of the
# operator's (GIT_SSH_COMMAND, GIT_SSH, core.sshCommand), ssh runs in batch mode with timeouts, so a dead
# connection fails in about a minute and a missing agent at once (RISA-1681, RISA-1647;
# ci/ci-io.mjs sets the same for ci's own pushes). landing/pr.sh, push_trunk and land's
# push of a branch it synced (RISA-3822) call it.
git_push_retry() {
  local try=1 f out waits=(2 5)
  # The operator's own ssh wins: GIT_SSH_COMMAND, GIT_SSH, or core.sshCommand in the repo
  # the push runs in (the env var would override it, losing a configured identity).
  local at=()
  [[ ${1:-} != -C ]] || at=(-C "$2")
  [[ -n ${GIT_SSH_COMMAND:-} || -n ${GIT_SSH:-} ]] || [[ -n $(git ${at[@]+"${at[@]}"} config core.sshCommand 2>/dev/null) ]] ||
    export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"
  f=$(mktemp "${TMPDIR:-/tmp}/risa-push.XXXXXX")
  push_err=
  while :; do
    if git "$@" 2>"$f"; then rm -f "$f"; return 0; fi
    out=$(<"$f")
    # git's reason: a hook's remote: lines, then the fatal: or [rejected] line (else the last).
    push_err=$(grep '^remote: *[^ ]' <<<"$out" | sed 's/^remote: *//' | paste -sd ';' - || true)
    push_err+=${push_err:+; }$(grep -m1 -E '^fatal:|\[(remote )?rejected\]' <<<"$out" ||
      grep -v '^[[:space:]]*$' <<<"$out" | tail -n 1 || true)
    push_err=$(sed 's/^[[:space:]]*//' <<<"$push_err")
    if ((try >= 3)) || grep -q -e '\[rejected\]' -e 'non-fast-forward' <<<"$out" ||
      ! grep -Eqi 'Could not read from remote repository|Connection .*(closed|reset|timed out)|Operation timed out|early EOF' <<<"$out"; then
      [[ -z $out ]] || printf '%s\n' "$out" >&2
      rm -f "$f"
      return 1
    fi
    echo "a push failed (${push_err}): trying again ($((try + 1))/3)" >&2
    sleep "${RISA_PUSH_RETRY_SLEEP:-${waits[try - 1]}}"
    try=$((try + 1))
  done
}

# node_is VERSION → true when `node` on PATH is VERSION (24, 24.22 or 24.22.3).
node_is() {
  local have
  have=$(node -v 2>/dev/null) || return 1
  [[ $have == "v$1" || $have == "v$1".* ]]
}

# trunk_drift BRANCH [REF] → the files dev (or REF) changed since BRANCH last
# merged it, other than the backlog files and CI's two lists (drift_skipped: backlog and
# the ci command's commit those onto dev, and they never affect a branch's code).
# Empty means BRANCH is up to date with dev.
trunk_drift() {
  git -C "$main" diff --name-only "$1...${2:-$trunk}" | not_files ${drift_skipped[@]+"${drift_skipped[@]}"}
}

# trunk_lists BRANCH [REF] → CI's two lists that dev (or REF) changed since
# BRANCH last merged it and BRANCH itself didn't, or only took a copy of dev's
# (trunk_list_taken) older than dev's own: what `sync` brings in. A list both sides
# changed is shared, so landing/dev-brought.ts refuses and sync merges instead.
trunk_lists() {
  local base f ref=${2:-$trunk}
  base=$(git -C "$main" merge-base "$1" "$ref") || return 0
  for f in ${ci_lists[@]+"${ci_lists[@]}"}; do
    git -C "$main" diff --quiet "$base" "$ref" -- "$f" && continue
    if ! git -C "$main" diff --quiet "$base" "$1" -- "$f"; then
      trunk_list_taken "$1" "$f" "$ref" || continue
      git -C "$main" diff --quiet "$1" "$ref" -- "$f" && continue
    fi
    echo "$f"
  done
}

# trunk_list_taken BRANCH LIST [REF] → true when BRANCH's copy of LIST is one dev
# (or REF) held since BRANCH last merged it: an earlier skip-merge sync took it
# (`sync` commits dev's lists without a merge). A merge then takes dev's side of
# that list, which git would stop on once dev edits it again (RISA-1299).
trunk_list_taken() {
  local ref=${3:-$trunk} base blob c
  base=$(git -C "$main" merge-base "$1" "$ref") || return 1
  blob=$(git -C "$main" rev-parse -q --verify "$1:$2") || return 1
  for c in $(git -C "$main" rev-list "$base..$ref" -- "$2"); do
    [[ $(git -C "$main" rev-parse -q --verify "$c:$2" || true) == "$blob" ]] && return 0
  done
  return 1
}

# quarantine_lines REF LIST → LIST's entries at REF, sorted: each line is
# <file><TAB><test's full name><TAB><id>, and # lines are comments.
quarantine_lines() {
  git -C "$main" show "$1:$2" 2>/dev/null | grep -v '^[[:space:]]*\(#\|$\)' | sort -u || true
}

# trunk_unquarantined BRANCH [REF] → the test files whose quarantine lines dev (or
# REF) dropped since BRANCH last merged it, where BRANCH's copy isn't REF's: a
# skipped merge would run BRANCH's old, unfixed file unquarantined (RISA-1287), so
# `sync` merges for these. Empty with no quarantine list (paths.quarantine).
trunk_unquarantined() {
  local list base ref=${2:-$trunk} f
  list=$(config_get paths.quarantine 2>/dev/null) || return 0
  base=$(git -C "$main" merge-base "$1" "$ref") || return 0
  git -C "$main" diff --quiet "$base" "$ref" -- "$list" && return 0
  comm -23 <(quarantine_lines "$base" "$list") <(quarantine_lines "$ref" "$list") | cut -f1 | sort -u |
    while IFS= read -r f; do
      [[ -n $f ]] || continue
      git -C "$main" diff --quiet "$1" "$ref" -- "$f" || echo "$f"
    done
}

# Machine-wide leases (browser checks, check) live in lease.sh.

# The load gate (dispatch/load-gate.ts decides; busy is the 5-minute load over
# RISA_LOAD_BUSY, default twice the cores). load_gate → "<busy|ok|off|unread>
# <load> <threshold> <cores>"; a missing or failing script reads as unread (not busy).
load_gate() {
  local s out
  s="$loops_lib_dir/dispatch/load-gate.ts"
  out=$([[ -f $s ]] && node "$s" 2>/dev/null || true)
  echo "${out:-unread - - -}"
}

# load_gate_wait WHAT: while the machine is busy, poll (RISA_LOAD_POLL, 15 s)
# for at most RISA_LOAD_WAIT (600 s), then go ahead and say so. Once it has
# said busy, an unread load (the file replaced or briefly missing) keeps it
# waiting (RISA-1022); unread from the start goes ahead. A caller's
# load_wait_name names where its bound came from in the first line (else
# RISA_LOAD_WAIT). Sets load_waited to
# the seconds waited, and load_gated to "trend" when the trend rule below
# started it early (else empty). RISA_LOAD_GATE=off or RISA_LEASES=off waits for
# nothing. Always returns 0.
#
# The trend (RISA-3314): the wait only pays while the load falls; a load the
# sessions themselves hold up never does, and waiting it out only delays them.
# So each RISA_LOAD_TREND seconds (150) of the wait is judged at its end: the
# 5-minute load must be under its reading at the window's start and the
# 1-minute load (load_read) under the 5-minute one. Either not, it goes
# ahead at once and says the load isn't falling; both, a new window starts.
#
# A load plainly rising doesn't wait the window out (RISA-2714): LOAD_RISING_POLLS busy
# readings in a row with the 1-minute load over the 5-minute one, and the 5-minute one
# not under the reading before, end the wait, said in one line and load_gated "trend"
# too. One reading that isn't so starts the count again; with no 1-minute load, the
# window alone judges. Four: over 40 sampled minutes (2026-12-14) it ended 18 of the 23
# simulated waits the window ended, 58 s sooner on average, and 1 of 55 whose load
# dropped; five ended 3 of the 23, three cut 2 of the 55.
#
# A load that already fell doesn't wait for the 5-minute one to follow (RISA-2714): that
# one lags minutes behind, so LOAD_UNDER_POLLS busy readings in a row with the 1-minute
# load at or under the limit (so under the 5-minute one: falling) end the wait, load_gated
# left empty. Two, so one low reading between two bursts doesn't.
#
# Each line ending a wait ends with the loads then and the rising polls it counted
# (load_end_read; RISA-3935), so a later look can check the rule against real waits:
# load_end is "<5-minute> <1-minute> <rising polls>" (`unread` for a load it lacks),
# empty when nothing was waited.
#
# Only its first reading starts Node (load_gate, RISA-4594): what else the gate judges by
# (its limit, the check's estimate, off) holds for the whole wait, so once it said busy each
# poll reads the loads in the shell (load_read) against that reading's limit.
#
# What it waited on goes to load_wait_on, "the 5-minute load <load>, over <threshold>"
# at its first busy reading (empty when nothing was waited), for the caller's log line.
LOAD_RISING_POLLS=4
LOAD_UNDER_POLLS=2
load_waited=0 load_gated="" load_end="" load_end_say="" load_wait_on=""
load_gate_wait() {
  local what=$1 max=${RISA_LOAD_WAIT:-600} poll=${RISA_LOAD_POLL:-15} t0 state l thr _c said=""
  local bl="" trend=${RISA_LOAD_TREND:-150} w0="" wl="" m1 now rising=0 under=0 pl="" load_one="" load_five=""
  load_waited=0 load_gated="" load_end="" load_end_say="" load_wait_on=""
  [[ ${RISA_LOAD_GATE:-} == off || ${RISA_LEASES:-} == off ]] && return 0
  [[ $max =~ ^[0-9]+$ ]] || max=600
  [[ $trend =~ ^[0-9]+$ && $trend -gt 0 ]] || trend=150
  t0=$(date +%s)
  read -r state l thr _c <<< "$(load_gate)"
  # The 1-minute load beside the gate's reading; later polls read both at once.
  [[ $state != busy ]] || load_read
  while [[ $state == busy || ($state == unread && -n $said) ]]; do
    # An unread poll keeps the last busy reading for the messages, not for load_end.
    if [[ $state == busy ]]; then bl=$l; else l=$bl; fi
    now=$(date +%s)
    load_waited=$((now - t0))
    if [[ -z $said ]]; then
      echo "The machine is busy (5-minute load $l, over $thr): waiting up to ${max}s before $what (${load_wait_name:-RISA_LOAD_WAIT})…"
      load_wait_on="the 5-minute load $l, over $thr"
      said=1
    fi
    if ((load_waited >= max)); then
      load_end_read "$state" "$l" "$rising"
      echo "Gave up waiting for the load after ${load_waited}s (still $l, over $thr): starting $what anyway. $load_end_say"
      return 0
    fi
    if [[ $state == busy ]]; then
      m1=$load_one
      if [[ -n $m1 ]] && ! load_lt "$thr" "$m1"; then under=$((under + 1)); else under=0; fi
      if ((under >= LOAD_UNDER_POLLS)); then
        load_end_read busy "$l" "$rising"
        echo "The 1-minute load is down to $m1, not over $thr on $under polls in a row (the 5-minute load, $l, lags) after ${load_waited}s: starting $what. $load_end_say"
        return 0
      fi
      if [[ -n $m1 ]] && load_lt "$l" "$m1" && { [[ -z $pl ]] || ! load_lt "$l" "$pl"; }; then
        rising=$((rising + 1))
      else
        rising=0
      fi
      pl=$l
      if ((rising >= LOAD_RISING_POLLS)); then
        load_end_read busy "$l" "$rising"
        echo "The load is rising (5-minute load $l, 1-minute $m1, on $rising polls in a row; over $thr) after ${load_waited}s: starting $what now. $load_end_say"
        load_gated=trend
        return 0
      fi
      if [[ -z $w0 ]]; then
        w0=$now wl=$l
      elif ((now - w0 >= trend)); then
        if ! load_lt "$l" "$wl" || { [[ -n $m1 ]] && ! load_lt "$m1" "$l"; }; then
          load_end_read busy "$l" "$rising"
          echo "The load isn't falling (5-minute load $l, was $wl ${trend}s ago; 1-minute ${m1:--}; over $thr) after ${load_waited}s: starting $what now (RISA_LOAD_TREND). $load_end_say"
          load_gated=trend
          return 0
        fi
        w0=$now wl=$l
      fi
    fi
    sleep "$poll"
    # A caller's step on each poll (commands/new.sh: its slot claim's progress, RISA-2913).
    [[ -z ${load_wait_tick-} ]] || $load_wait_tick
    load_read
    l=${load_five:--} state=ok
    if [[ -z $load_five ]]; then state=unread; elif load_lt "$thr" "$l"; then state=busy; fi
  done
  # Never busy: no wait (reading the load itself can cross a second).
  [[ -n $said ]] || return 0
  load_waited=$(($(date +%s) - t0))
  load_end_read "$state" "$l" "$rising"
  echo "The load dropped to $l (threshold $thr) after ${load_waited}s: starting $what. $load_end_say"
  return 0
}

# load_end_read STATE LOAD RISING: a wait's end (load_gate_wait) → load_end and its
# words, load_end_say. The 5-minute load is LOAD unless STATE is unread or it isn't a
# number; the 1-minute one is the last poll's (load_one).
load_end_read() {
  local five=unread one=${load_one:-unread}
  [[ $1 != unread && $2 =~ ^[0-9]+([.][0-9]+)?$ ]] && five=$2
  load_end="$five $one $3"
  load_end_say="At its end: 5-minute load $five, 1-minute $one; $3 rising polls in a row."
}

# check_gate: a check's load gate, where check-hook.sh calls it (after its static
# step, before its tests; RISA-3445). check-run.sh hands its lane in RISA_CHECK_GATE
# (full or light; unset: no gate, as for a queued take, RISA-2611) and the check's
# test-file list in RISA_CHECK_GATE_LIST (load-gate.ts's RISA_LOAD_CHECK_LIST,
# RISA-2714), and its expected seconds in RISA_LOAD_CHECK_EXPECT with lease.sh's short
# bound in RISA_LOAD_CHECK_SHORT (the gate's when the table gives none, RISA-3322),
# dropped here so the tests' own checks don't see them. Each poll, and its end,
# writes the seconds waited to the check state's
# `load-wait`: check-run.sh hears it as output and leaves it out of its budget, its
# silence limit and its seconds, logging it as the load waited; a start the trend
# rule made (load_gated) goes to the state's `load-gated`, and a wait's end loads and
# rising polls (load_end) to its `load-end`, logged too, and what it waited on
# (load_wait_on) to its `load-on`, for check-run.sh's wait line. Once: the lane goes.
#
# A check that started under the limit doesn't wait (RISA-2714): check-run.sh reads the
# gate as the check starts (check_gate_start) into RISA_CHECK_GATE_START, and a reading
# there that isn't busy starts the tests whatever the load reads now. By the gate, after
# the static step, the load may have climbed, the static step's own share in it, and
# the 5-minute load lags minutes behind any drop: a slice check on 2026-12-14 started at
# 10.5 under 32, met 32 after its 228 s static step and waited 486 s for the 5-minute load
# to fall, the 1-minute one 10.5 by then. Over the limit now, it says so in one line
# (into the state's `notes` too: a slice check's output isn't shown). A check busy at
# its start, or with no start reading, waits as load_gate_wait says.
#
# A quick or slice check (the light lane) waits at most its own expected seconds
# (RISA_LOAD_CHECK_EXPECT) when they are under RISA_LOAD_WAIT (RISA-4087): a slice
# rerun on 2026-12-15 took a free lease and waited 7m32s for the load before a
# 4-minute check, its first run having queued 8m50s for its lease; waiting longer
# than the check itself runs costs more than its load spares. A full check, or one
# with no expected seconds, waits RISA_LOAD_WAIT as before.
#
# A check of either lane holding its lease waits at most one trend window
# (RISA_LOAD_TREND; RISA-3314): its wait keeps the slot idle, and on a slowly falling
# load one window opened after another (10 min on 2026-12-17). Held: lease.sh run's
# RISA_LEASE_HELD, or lease_held, where check-hook.sh keeps it once it drops the variable.
# A wait that ends at that bound is logged "trend" too, so a failure after it still
# counts as one under load (sessions/slice-failures.ts).
check_gate() {
  local lane=${RISA_CHECK_GATE:-} list=${RISA_CHECK_GATE_LIST:-} start=${RISA_CHECK_GATE_START:-}
  local expect=${RISA_LOAD_CHECK_EXPECT:-} short=${RISA_LOAD_CHECK_SHORT:-} s0 l0 state l thr _c line
  local held=${RISA_LEASE_HELD:-${lease_held:-}} window=${RISA_LOAD_TREND:-150} capped=""
  unset RISA_CHECK_GATE RISA_CHECK_GATE_LIST RISA_CHECK_GATE_START RISA_LOAD_CHECK_EXPECT RISA_LOAD_CHECK_SHORT
  [[ $lane == full || $lane == light ]] || return 0
  read -r s0 l0 _ _ <<< "$start"
  if [[ -n $s0 && $s0 != busy ]]; then
    load_waited=0 load_gated="" load_end="" load_wait_on=""
    read -r state l thr _c <<< "$(check_gate_lane "$lane" "$list" "$expect" "$short" load_gate)"
    if [[ $state == busy ]]; then
      line="The 5-minute load is $l, over $thr, but read $l0 ($s0) as the check started: its tests start without a load wait (RISA-2714)."
      echo "$line"
      [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$line" >> "$RISA_CHECK_STATE/notes"
    fi
    check_gate_beat
    return 0
  fi
  local load_wait_tick=check_gate_beat bound=${RISA_LOAD_WAIT:-600} load_wait_name=""
  [[ $bound =~ ^[0-9]+$ ]] || bound=600
  if [[ $lane == light && $expect =~ ^[0-9]+$ ]] && ((10#$expect > 0 && 10#$expect < 10#$bound)); then
    bound=$((10#$expect)) load_wait_name="the check's expected seconds, RISA-4087"
  fi
  [[ $window =~ ^[0-9]+$ ]] && ((10#$window > 0)) || window=150
  if [[ -n $held ]] && ((10#$window < 10#$bound)); then
    bound=$((10#$window)) capped=1 load_wait_name="one RISA_LOAD_TREND window, as the check holds its lease"
  fi
  RISA_LOAD_WAIT=$bound check_gate_lane "$lane" "$list" "$expect" "$short" load_gate_wait "the check's tests"
  [[ -z $capped ]] || ((load_waited < bound)) || load_gated=trend
  check_gate_beat
  # Why it started (load_gated: trend, RISA-3314), for check-run.sh's log.
  [[ -z ${RISA_CHECK_STATE:-} || -z $load_gated ]] || echo "$load_gated" > "$RISA_CHECK_STATE/load-gated"
  # The loads at the wait's end and its rising polls (load_end, RISA-3935), logged too.
  [[ -z ${RISA_CHECK_STATE:-} || -z $load_end ]] || echo "$load_end" > "$RISA_CHECK_STATE/load-end"
  # What it waited on (load_wait_on), named in check-run.sh's wait line.
  [[ -z ${RISA_CHECK_STATE:-} || -z $load_wait_on ]] || echo "$load_wait_on" > "$RISA_CHECK_STATE/load-on"
  return 0
}
# check_gate_lane LANE LIST EXPECT SHORT CMD…: CMD with the gate's settings for a check's
# lane (light: load-gate.ts's light limit), its test-file list and expected seconds.
check_gate_lane() {
  local lane=$1 list=$2 expect=$3 short=$4
  shift 4
  if [[ $lane == light ]]; then
    RISA_LOAD_LANE=light RISA_LOAD_CHECK_LIST=$list RISA_LOAD_CHECK_EXPECT=$expect RISA_LOAD_CHECK_SHORT=$short "$@"
  else
    RISA_LOAD_CHECK_LIST=$list RISA_LOAD_CHECK_EXPECT=$expect RISA_LOAD_CHECK_SHORT=$short "$@"
  fi
}
# check_gate_start → the gate's reading as a check starts (check-run.sh, before its command),
# with the lane and list check_gate will use: "<busy|ok|off|unread> <load> <threshold> <cores>";
# nothing with no lane.
check_gate_start() {
  local lane=${RISA_CHECK_GATE:-}
  [[ $lane == full || $lane == light ]] || return 0
  check_gate_lane "$lane" "${RISA_CHECK_GATE_LIST:-}" "${RISA_LOAD_CHECK_EXPECT:-}" "${RISA_LOAD_CHECK_SHORT:-}" load_gate
}
check_gate_beat() { [[ -z ${RISA_CHECK_STATE:-} ]] || echo "$load_waited" > "$RISA_CHECK_STATE/load-wait"; }

# load_lt A B → true when the load A is under B (plain decimal numbers), in the shell alone.
load_lt() {
  local ai=${1%%.*} bi=${2%%.*} af="" bf=""
  [[ $1 != *.* ]] || af=${1#*.}
  [[ $2 != *.* ]] || bf=${2#*.}
  af=${af}000000 bf=${bf}000000
  ((10#$ai < 10#$bi || (10#$ai == 10#$bi && 10#${af:0:6} < 10#${bf:0:6})))
}

# load_read → sets load_five and load_one, the 5- and 1-minute loads, from where the gate
# reads (load-gate.ts's parseLoad: RISA_LOAD_FILE's numbers, else the OS's). Both empty when
# a number is unreadable; one number alone is the 5-minute load. A wait reads it on each poll
# (RISA-4594), so it starts no process but macOS's sysctl.
load_read() {
  local text="" w words=()
  load_one="" load_five=""
  if [[ -n ${RISA_LOAD_FILE:-} ]]; then
    IFS= read -r -d '' text 2> /dev/null < "$RISA_LOAD_FILE" || true
  elif [[ -r /proc/loadavg ]]; then
    read -r -a words < /proc/loadavg || true
    text="${words[*]:0:3}"
  else
    text=$(LC_ALL=C sysctl -n vm.loadavg 2> /dev/null) || text=$(load_avg)
  fi
  read -r -d '' -a words <<< "${text//[\{\},]/ }" || true
  ((${#words[@]})) || return 0
  for w in "${words[@]}"; do [[ $w =~ ^[0-9]+([.][0-9]+)?$ ]] || return 0; done
  load_five=${words[0]}
  if ((${#words[@]} >= 2)); then load_one=${words[0]} load_five=${words[1]}; fi
  # As the gate prints it: 24.30 is 24.3.
  while [[ $load_five == *.*0 ]]; do load_five=${load_five%0}; done
  load_five=${load_five%.}
}

# The disk guard: free space on the volume holding the main checkout, against
# RISA_MIN_FREE_GB (default 10). commands/new.sh (a stacked worktree), commands/stack.sh up
# and commands/browser.sh's check build call require_disk; commands/ls.sh prints disk_line.
# RISA_FREE_GB stands in for the reading (tests).

# min_free_gb → the line, in whole GB.
min_free_gb() {
  local m=${RISA_MIN_FREE_GB:-10}
  [[ $m =~ ^[0-9]+$ ]] || die "RISA_MIN_FREE_GB takes whole GB (got $m)"
  echo "$m"
}

# free_gb → whole GB free on the main checkout's volume, or nothing when df
# can't tell.
free_gb() {
  if [[ -n ${RISA_FREE_GB:-} ]]; then echo "${RISA_FREE_GB%%.*}"; return 0; fi
  df -Pk "$main" 2>/dev/null | awk 'NR == 2 && $4 ~ /^[0-9]+$/ { printf "%d\n", $4 / 1048576 }'
}

# require_disk WHAT → die, saying how much is free, when it's under the line.
# An unreadable disk doesn't block.
require_disk() {
  local free min
  free=$(free_gb) min=$(min_free_gb)
  [[ $free =~ ^[0-9]+$ ]] || return 0
  ((free >= min)) && return 0
  die "Refusing $1: only $free GB free on the disk holding $main, under the $min GB line (RISA_MIN_FREE_GB).
See what can go, and free it: ${prd_cmd} reclaim"
}

# disk_line → "disk: N GB free (line M GB)", flagged LOW under the line.
disk_line() {
  local free min
  free=$(free_gb) min=$(min_free_gb)
  if [[ ! $free =~ ^[0-9]+$ ]]; then echo "disk: free space unknown (df failed)"; return 0; fi
  echo "disk: $free GB free (line $min GB)$( ((free < min)) && echo " · LOW: new stacks and check builds are refused: ${prd_cmd} reclaim")"
}

# GitHub pull requests (landing/review.sh; land and ready reuse these). Every call goes
# through `gh` (host_cli), against origin's repository.

# pr_branch WHAT → the branch a command means: prd/, plan/ and hotfix/ branches
# (or any other with a slash) as given, else a topic's prd/<topic>.
pr_branch() { case $1 in */*) echo "$1" ;; *) echo "$prd_prefix$1" ;; esac; }

# gh_repo → origin's owner/name (cached per shell).
gh_repo() {
  [[ -n ${_gh_repo:-} ]] || _gh_repo=$(cd "$main" && host_cli gh repo view --json nameWithOwner -q .nameWithOwner) || return 1
  echo "$_gh_repo"
}

# pr_for BRANCH → the number of BRANCH's open PR into dev, or nothing.
pr_for() {
  local repo
  repo=$(gh_repo) || return 1
  host_cli gh pr list -R "$repo" --head "$1" --base "$trunk" --state open --json number -q '.[0].number // empty'
}

# pr_state NUMBER → the PR's state as GraphQL JSON (landing/codex-review.ts's PR_QUERY):
# head, reviews, review threads, comments and reactions.
pr_state() {
  local repo query
  repo=$(gh_repo) || return 1
  query=$(ts_node --input-type=module -e "import { PR_QUERY } from '$loops_lib_dir/landing/codex-review.ts'; process.stdout.write(PR_QUERY)")
  host_cli gh api graphql -F owner="${repo%%/*}" -F name="${repo#*/}" -F number="$1" -f query="$query"
}

# pr_verdict NUMBER [--line|--text] → Codex's verdict on the PR's head (JSON,
# one line, or the line and the findings); a clean one carries over dev merges
# and over docs-only commits after the approval (docs_re, as landing/land.sh passes it).
pr_verdict() {
  local state
  state=$(pr_state "$1") || return 1
  ts_node "$loops_lib_dir/landing/codex-review.ts" --repo="$main" --trunk="$trunk" --docs="$docs_re" ${2:+"$2"} <<< "$state"
}

# The PR path (landing/pr.sh, landing/land.sh): landing subjects, pushing dev, and dev-sync.

inbox_path=${backlog_files[1]}

# land_dir BRANCH → the worktree a prd/, plan/ or hotfix/ branch lives in.
land_dir() {
  case $1 in
    "$plan_prefix"*) echo "$loops/plan-${1#"$plan_prefix"}" ;;
    "$hotfix_prefix"*) echo "$loops/hotfix-${1#"$hotfix_prefix"}" ;;
    *) echo "$loops/${1#*/}" ;;
  esac
}

# backlog_run ARGS… → backlog/backlog.mjs ARGS on the config the backlog command would
# take (backlog-config.sh, shared with bin/risa: the main checkout's risa.json unless
# RISA_CONFIG is a pin), not the checkout's own that find_repo found, so a worktree
# whose config names another paths.backlog still reads the main checkout's backlog.
# Every loop script's backlog call goes through it. Sourced here, when called, so a
# test that copies only lib.sh doesn't need the file.
backlog_run() { backlog_node backlog.mjs "$@"; }
# backlog_node FILE ARGS… → another backlog/ module's command (start-read.ts) on that config.
backlog_node() {
  (
    # shellcheck source=backlog-config.sh
    source "$loops_lib_dir/backlog-config.sh"
    backlog_config "$loops_lib_dir/.." || exit 2
    exec node "$loops_lib_dir/../backlog/$1" "${@:2}"
  )
}

# land_subject BRANCH → the subject `land` gives a branch without -m:
# feat(<topic>): land prd/<topic> (B-1, B-2), fix(…) when every ready item is a
# bug or for a hotfix, docs(…) for a plan branch. A hotfix's own item (its
# session record's) is among the ids.
land_subject() {
  local topic=${1#*/} ids type
  ids=$(backlog_run list --all --prd "$topic" --status ready --json |
    node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8"));
      const t=r.length&&r.every(i=>i.type==="bug")?"fix":"feat";
      console.log(t+"\t"+r.map(i=>i.id).join(", "))')
  type=${ids%%$'\t'*}; ids=${ids#*$'\t'}
  [[ $1 == "$plan_prefix"* ]] && type=docs
  if [[ $1 == "$hotfix_prefix"* ]]; then
    type=fix
    # A hotfix's item (its session record's item: prd.sh hotfix --item, or the one an
    # agent-started hotfix filed, RISA-2156), so its landing commit cites it.
    local item
    item=$(ts_node "$loops_lib_dir/sessions/sessions.ts" get "hotfix-${topic//\//-}" item 2>/dev/null) || item=""
    [[ -z $item || ", $ids, " == *", $item, "* ]] || ids=${ids:+$ids, }$item
  fi
  echo "$type($topic): land $1${ids:+ ($ids)}"
}

# fetch_trunk → fetch origin's trunk into the main checkout (dev_sync, push_trunk,
# pr_seam, landing/land.sh). Another process fetching the same ref at that moment
# fails it with git's "cannot lock ref": that tries again, 5 tries 0.5 s apart
# (RISA-1586, RISA-1934); any other failure fails at once. git's stderr passes on.
fetch_trunk() {
  local err try
  for try in 1 2 3 4 5; do
    err=$(git -C "$main" fetch --quiet origin "$trunk" 2>&1 >/dev/null) && return 0
    [[ $err == *"cannot lock ref"* ]] && ((try < 5)) || {
      printf '%s\n' "$err" >&2
      return 1
    }
    sleep 0.5
  done
}

# pr_seam BRANCH → sets drift_ref, what a PR's branch must be synced with: dev,
# or origin/dev under the live-test seam RISA_PR_THROWAWAY=1 (landing/pr.sh and
# landing/land.sh: they then never push dev, and land stops before the merge). The seam
# takes only a branch with "throwaway" in its name.
pr_seam() {
  drift_ref=$trunk
  [[ ${RISA_PR_THROWAWAY:-} == 1 ]] || return 0
  [[ $1 == *throwaway* ]] || die "RISA_PR_THROWAWAY=1 is for throwaway branches only (a name with \"throwaway\" in it)"
  fetch_trunk || die "couldn't fetch origin/$trunk"
  drift_ref=origin/$trunk
  echo "RISA_PR_THROWAWAY: $trunk is never pushed; $1 is measured against $drift_ref"
}

# with_backlog_lock CMD… → run CMD in a subshell under backlog's lock (the
# same directory, taken over after 30 s as backlog.mjs does), so no backlog
# write moves or amends dev meanwhile. CMD's failures (die) end the subshell
# and the lock is still dropped. A stale lock is taken over under a guard
# (`<lock>.takeover`, made atomically, _take_stale_lock): only the guard's
# holder re-checks the lock and replaces a still-stale one, so of two waiters on
# one stale lock exactly one takes it and the other waits again (RISA-367).
with_backlog_lock() {
  local lock deadline=$((SECONDS + 20)) status
  lock="$(cd "$main" && cd "$(git rev-parse --git-common-dir)" && pwd)/$project_name-backlog.lock"
  until _mkdir_excl "$lock"; do
    if _lock_older "$lock" 30; then
      _backlog_lock_seen_stale
      if _take_stale_lock "$lock"; then break; fi
    fi
    ((SECONDS < deadline)) || die "the backlog is locked ($lock); try again"
    sleep 0.2
  done
  if ("$@"); then status=0; else status=$?; fi
  rm -rf "$lock"
  return "$status"
}
# _lock_older PATH SECONDS [PROBE_AT] → true when PATH exists and is older than
# SECONDS, on the filesystem's own clock: against a probe touched beside
# PROBE_AT (default PATH) now, so a file clock behind `date` can't make a live
# guard look a crashed taker's and let two takers in (RISA-1210). No probe (an
# unwritable dir): `date`.
_lock_older() {
  local t now probe="${3:-$1}.clock.$$"
  t=$(file_mtime "$1") || return 1
  if touch "$probe" 2>/dev/null && now=$(file_mtime "$probe"); then :; else now=$(date +%s); fi
  rm -f "$probe"
  ((now - t > $2))
}
# _take_stale_lock LOCK → true when this caller now holds LOCK: under the guard
# it re-checks LOCK (another waiter may have taken it fresh since) and replaces
# it only while still stale. A guard held by another taker means waiting; one
# whose owner file is older than 10 s is a crashed taker's and is removed
# (_clear_stale_guard). The same rules as loops/shared/lock.ts.
_take_stale_lock() {
  local lock=$1 guard=$1.takeover taken=1 owner
  if ! owner=$(_take_guard "$guard"); then
    _clear_stale_guard "$guard"
    return 1
  fi
  if _lock_older "$lock" 30; then
    _backlog_lock_taking
    rm -rf "$lock"
    if _mkdir_excl "$lock"; then taken=0; fi
  fi
  _drop_guard "$guard" "$owner"
  return "$taken"
}
# _take_guard GUARD → prints the owner file's name when this caller now holds
# GUARD. The guard is made whole, never empty: a fresh directory holding one
# owner file unique to this taker, renamed into place (rename(2), through node:
# mv has no portable form that won't move it into a standing guard), which lands
# only where no guard is or an empty one is left.
_take_guard() {
  local owner="owner.$$.$RANDOM$RANDOM" tmp
  tmp="$1.new.$owner"
  mkdir "$tmp" || return 1
  if : > "$tmp/$owner" && node -e 'require("fs").renameSync(process.argv[1], process.argv[2])' "$tmp" "$1" 2>/dev/null; then
    echo "$owner"
    return 0
  fi
  rm -rf "$tmp"
  return 1
}
# _drop_guard GUARD OWNER → drops GUARD's OWNER file, then GUARD if that left it
# empty (a new taker's guard renamed onto the empty one meanwhile stays).
_drop_guard() {
  rm "$1/$2" 2>/dev/null || return 0
  rmdir "$1" 2>/dev/null || true
}
# _clear_stale_guard GUARD → removes GUARD when its owner file is older than
# 10 s and the taker it names (owner.<pid>.…) is gone, by that owner file's
# name: a guard made since holds another, so a slower waiter never removes a
# fresh one (RISA-1211). A live taker's guard stands however old it looks: one
# stalled past 10 s between its check and its replace (a loaded machine) would
# otherwise have its guard taken and a live lock replaced under it (RISA-1286).
# An empty guard is left: the next taker's rename replaces it.
_clear_stale_guard() {
  local f pid
  for f in "$1"/owner.*; do
    [[ -e $f ]] && _lock_older "$f" 10 "$1" || continue
    pid=${f##*/owner.}
    pid=${pid%%.*}
    if [[ $pid =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then continue; fi
    _backlog_lock_guard_stale
    _drop_guard "$1" "${f##*/}"
  done
}
# _backlog_lock_seen_stale → a seam: runs when a waiter has judged the lock
# stale, before its takeover (a test redefines it to line two waiters up).
_backlog_lock_seen_stale() { :; }
# _backlog_lock_guard_stale → a seam: runs when a waiter has judged a guard a
# crashed taker's, just before it removes it (a test redefines it to let another
# waiter replace the guard there).
_backlog_lock_guard_stale() { :; }
# _backlog_lock_taking → a seam: runs when a taker has judged the lock still
# stale under the guard, just before it replaces it (a test redefines it to let a
# second taker in there, which only a takeover without the guard does).
_backlog_lock_taking() { :; }

# with_typegen_lock DIR CMD… → run CMD under DIR's typegen lock, so two runs of
# the project's typegen in one worktree (serve_stack's serve hook beside a
# landing's unsynced typecheck) go one after the other, not at once: a
# react-router typegen dies ENOTEMPTY on a types folder the other is rewriting
# (RISA-1328). The lock is a directory in DIR's git dir holding its holder's pid
# and start time; the holder drops it when CMD ends, and a waiter takes over one
# whose holder is gone (killed, or a reused pid) under the backlog lock's guard
# (_take_guard), so of two waiters exactly one takes it. A waiter says so once.
# The lock is made with _mkdir_excl, never the mkdir command (RISA-1430).
with_typegen_lock() {
  local dir=$1 lock me said="" status holder
  shift
  lock="$(git -C "$dir" rev-parse --absolute-git-dir)/$project_name-typegen.lock" || return 1
  me=${BASHPID:-$$}
  until _mkdir_excl "$lock" && _typegen_lock_own "$lock" "$me"; do
    if [[ -z $said ]]; then
      holder=$(_typegen_lock_pid "$lock")
      if [[ -n $holder ]]; then holder="pid $holder; $lock"; else holder="holder not recorded yet; $lock"; fi
      echo "waiting for the typegen already running in $dir to finish ($holder)" >&2
      said=1
    fi
    if _typegen_lock_dead "$lock" && _take_dead_typegen_lock "$lock" "$me"; then break; fi
    sleep 0.2
  done
  if ("$@"); then status=0; else status=$?; fi
  rm -rf "$lock"
  return "$status"
}
# _typegen_lock_own LOCK PID → writes PID and its start time into LOCK.
_typegen_lock_own() { printf '%s\n%s\n' "$2" "$(ps -p "$2" -o lstart= 2>/dev/null | xargs)" > "$1/holder.tmp" && mv "$1/holder.tmp" "$1/holder"; }
# _typegen_lock_pid LOCK → the holder's pid, or nothing.
_typegen_lock_pid() { sed -n 1p "$1/holder" 2>/dev/null; }
# _typegen_lock_dead LOCK → true when LOCK's holder is gone: its pid isn't
# running, or runs a process started at another time (a reused pid). A lock with
# no holder yet is dead only past 10 s (its maker died between the two steps).
_typegen_lock_dead() {
  local pid="" started=""
  { { read -r pid; read -r started; } < "$1/holder"; } 2>/dev/null || true
  if [[ -z $pid ]]; then
    [[ -d $1 ]] && _lock_older "$1" 10
    return
  fi
  ! kill -0 "$pid" 2>/dev/null || [[ $(ps -p "$pid" -o lstart= 2>/dev/null | xargs) != "$started" ]]
}
# _take_dead_typegen_lock LOCK PID → true when PID now holds LOCK: under the
# guard it re-checks LOCK's holder (another waiter may have taken it since) and
# replaces it only while still dead.
_take_dead_typegen_lock() {
  local lock=$1 guard=$1.takeover taken=1 owner
  if ! owner=$(_take_guard "$guard"); then
    _clear_stale_guard "$guard"
    return 1
  fi
  if _typegen_lock_dead "$lock"; then
    rm -rf "$lock"
    if _mkdir_excl "$lock" && _typegen_lock_own "$lock" "$2"; then taken=0; fi
  fi
  _drop_guard "$guard" "$owner"
  return "$taken"
}

# push_trunk → push the main checkout's dev to origin/dev, fast-forward only
# (never forced), under the backlog lock. When origin/dev has commits dev lacks
# it runs dev-sync first; a conflict there stops the push.
push_trunk() {
  local there
  fetch_trunk || die "couldn't fetch origin/$trunk"
  there=$(git -C "$main" rev-parse --verify --quiet "refs/remotes/origin/$trunk" || true)
  if [[ -n $there ]] && ! git -C "$main" merge-base --is-ancestor "$there" "refs/heads/$trunk"; then
    (dev_sync "a push of $trunk") || die "origin/$trunk has commits $trunk lacks and dev-sync stopped: nothing was pushed"
  fi
  with_backlog_lock _push_trunk
}
# land_push_trunk → push_trunk for a landing, just before its merge. The landing's
# checks saw dev as it was, so a pickup that brings anything but the files
# trunk_drift skips (drift_skipped) refuses (nothing has landed; a sync and rerun judge it) unless
# landing/land.sh's land_pickup_ok passes the picked-up dev through an unsynced landing's
# refusals and its merge's typecheck (RISA-1519).
land_push_trunk() {
  local before after moved
  before=$(git -C "$main" rev-parse "refs/heads/$trunk")
  push_trunk
  after=$(git -C "$main" rev-parse "refs/heads/$trunk")
  [[ $before != "$after" ]] || return 0
  moved=$(git -C "$main" diff --name-only "$before" "$after" | not_files ${drift_skipped[@]+"${drift_skipped[@]}"})
  [[ -n $moved ]] || return 0
  if declare -F land_pickup_ok >/dev/null && land_pickup_ok "$after"; then
    echo "origin/$trunk brought changes this landing's checks didn't see (${moved%%$'\n'*}…): $branch takes them as an unsynced landing would (its merge's checks passed), landing on"
    return 0
  fi
  die "origin/$trunk brought changes this landing's checks didn't see (${moved%%$'\n'*}…): nothing landed; run \`${prd_cmd} sync\`, then land again"
}
_push_trunk() {
  local here there
  here=$(git -C "$main" rev-parse "refs/heads/$trunk")
  there=$(git -C "$main" rev-parse --verify --quiet "refs/remotes/origin/$trunk" || true)
  if [[ $here == "$there" ]]; then echo "origin/$trunk is up to date"; return 0; fi
  [[ -z $there ]] || git -C "$main" merge-base --is-ancestor "$there" "$here" ||
    die "origin/$trunk has diverged from the main checkout's $trunk (it has commits $trunk lacks): bring them in (${prd_cmd} dev-sync), then rerun"
  git_push_retry -C "$main" push --quiet origin "refs/heads/$trunk:refs/heads/$trunk" || die "couldn't push $trunk to origin: $push_err"
  echo "pushed $trunk to origin (${there:0:7}..${here:0:7})"
}

# backlog_commit SHA → true when SHA is a backlog commit: one parent, the
# Backlog-Tool: trailer, and only the backlog files changed.
backlog_commit() {
  local files
  (($(git -C "$main" rev-list --parents -n 1 "$1" | wc -w) == 2)) || return 1
  [[ -n $(git -C "$main" log -1 --format='%(trailers:key=Backlog-Tool,valueonly)' "$1" | tr -d '[:space:]') ]] || return 1
  files=$(git -C "$main" diff-tree --no-commit-id --name-only -r "$1")
  [[ -n $files && -z $(not_files "${backlog_files[@]}" <<< "$files") ]]
}

# held_elsewhere SHA → true when another ref (a branch, remote-tracking ref, tag
# or stash) or a detached worktree holds SHA: the amend rule's test
# (backlog/backlog.mjs). Replaying such a commit would give it a new id.
held_elsewhere() {
  local sha others
  others=$(git -C "$main" for-each-ref --contains "$1" --format='%(refname)' | grep -vxF "refs/heads/$trunk" || true)
  [[ -z $others ]] || return 0
  while read -r sha; do
    git -C "$main" merge-base --is-ancestor "$1" "$sha" 2>/dev/null && return 0
  done < <(git -C "$main" worktree list --porcelain | awk '/^HEAD /{h=$2} /^detached$/{print h}')
  return 1
}

# dev_sync BRANCH → bring the main checkout's dev up to origin/dev: fast-forward
# when dev is behind; replay dev's own commits when every one is a backlog commit
# no other ref holds (unpushed, so nothing shared is rewritten); otherwise a merge
# commit (chore(dev): merge origin/dev after BRANCH). It never stops on the inbox:
# a conflict only in plans/inbox.md is resolved by the inbox merge, and uncommitted
# inbox lines stay uncommitted on top of the update. It refuses a checkout off dev
# or mid-merge, rebase or cherry-pick, a conflict in any other file, and any
# uncommitted change to another file the update touches (git read-tree -m -u),
# before changing anything, and moves dev under the backlog lock.
# DEV_SYNC_THERE=SHA: the caller just fetched and pushed SHA to origin/dev (an inbox
# push): it stands for origin/dev, with no second fetch (RISA-3996).
dev_sync() {
  local gd f there=${DEV_SYNC_THERE:-}
  unset DEV_SYNC_THERE
  [[ $(git -C "$main" branch --show-current) == "$trunk" ]] || die "dev-sync: the main checkout ($main) isn't on $trunk"
  gd=$(git -C "$main" rev-parse --absolute-git-dir)
  for f in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    [[ ! -e $gd/$f ]] || die "dev-sync: the main checkout is in the middle of a merge, rebase or cherry-pick ($f)"
  done
  [[ -n $there ]] || fetch_trunk || die "dev-sync: couldn't fetch origin/$trunk"
  with_backlog_lock _dev_sync "${1:-a GitHub merge}" "$there"
}
# _dev_sync WHY [THERE] → dev_sync's move under the lock; THERE stands for origin/dev.
_dev_sync() {
  local here there=${2:-} c tree new replay=1 own=()
  here=$(git -C "$main" rev-parse "refs/heads/$trunk")
  [[ -n $there ]] || there=$(git -C "$main" rev-parse "refs/remotes/origin/$trunk")
  if git -C "$main" merge-base --is-ancestor "$there" "$here"; then
    echo "dev-sync: $trunk already has origin/$trunk"; return 0
  fi
  if git -C "$main" merge-base --is-ancestor "$here" "$there"; then
    _move_trunk "$here" "$there" "fast-forward to origin/$trunk"
    echo "dev-sync: fast-forwarded $trunk to ${there:0:7}"; return 0
  fi
  while read -r c; do own+=("$c"); done < <(git -C "$main" rev-list --reverse "$there..$here")
  for c in "${own[@]}"; do
    if ! backlog_commit "$c" || held_elsewhere "$c"; then replay=0; break; fi
  done
  if ((replay)); then
    new=$there
    for c in "${own[@]}"; do
      tree=$(_merge_trees "$c^" "$new" "$c") ||
        die "dev-sync: backlog commit ${c:0:7} doesn't apply onto origin/$trunk: rebase it by hand (git -C $main rebase origin/$trunk)"
      new=$(git -C "$main" log -1 --format=%B "$c" |
        GIT_AUTHOR_NAME=$(git -C "$main" log -1 --format=%an "$c") \
        GIT_AUTHOR_EMAIL=$(git -C "$main" log -1 --format=%ae "$c") \
        GIT_AUTHOR_DATE=$(git -C "$main" log -1 --format=%aD "$c") \
        git -C "$main" commit-tree "$tree" -p "$new" -F -) || die "dev-sync: couldn't replay ${c:0:7}"
    done
    _move_trunk "$here" "$new" "rebase ${#own[@]} backlog commit(s) onto origin/$trunk"
    echo "dev-sync: rebased ${#own[@]} backlog commit(s) onto origin/$trunk (${there:0:7}); $trunk is ${new:0:7}"
    return 0
  fi
  tree=$(_merge_trees "" "$here" "$there") ||
    die "dev-sync: $trunk's own commits conflict with origin/$trunk: merge by hand (git -C $main merge origin/$trunk)"
  new=$(git -C "$main" commit-tree "$tree" -p "$here" -p "$there" -m "chore(dev): merge origin/$trunk after $1") ||
    die "dev-sync: couldn't write the merge commit"
  _move_trunk "$here" "$new" "merge origin/$trunk after $1"
  echo "dev-sync: merged origin/$trunk into $trunk (${#own[@]} local commit(s) kept) as ${new:0:7}"
}
# _inbox_merge BASE OURS THEIRS OUT → the inbox merge of three files, into OUT.
_inbox_merge() {
  node "$loops_lib_dir/../backlog/inbox-merge.ts" "$1" "$2" "$3" > "$4"
}
# _merge_trees BASE OURS THEIRS → the merged tree (BASE empty: git's own). A
# conflict only in the inbox is resolved by the inbox merge; any other fails.
_merge_trees() {
  local out rc=0 tree tmp blob from
  out=$(git -C "$main" merge-tree --write-tree --name-only --no-messages ${1:+"--merge-base=$1"} "$2" "$3") || rc=$?
  tree=${out%%$'\n'*}
  if ((rc == 0)); then echo "$tree"; return 0; fi
  ((rc == 1)) && [[ ${out#*$'\n'} == "$inbox_path" ]] || return 1
  from=${1:-$(git -C "$main" merge-base "$2" "$3")} || return 1
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/risa-inbox-merge.XXXXXX")
  if git -C "$main" cat-file blob "$from:$inbox_path" > "$tmp/base" 2>/dev/null &&
    git -C "$main" cat-file blob "$2:$inbox_path" > "$tmp/ours" 2>/dev/null &&
    git -C "$main" cat-file blob "$3:$inbox_path" > "$tmp/theirs" 2>/dev/null &&
    _inbox_merge "$tmp/base" "$tmp/ours" "$tmp/theirs" "$tmp/merged" &&
    blob=$(git -C "$main" hash-object -w --stdin < "$tmp/merged") &&
    GIT_INDEX_FILE=$tmp/index git -C "$main" read-tree "$tree" &&
    GIT_INDEX_FILE=$tmp/index git -C "$main" update-index --add --cacheinfo "100644,$blob,$inbox_path" &&
    GIT_INDEX_FILE=$tmp/index git -C "$main" write-tree; then
    rm -rf "$tmp"; return 0
  fi
  rm -rf "$tmp"; return 1
}
# _inbox_dirty BLOB → true when the main checkout's inbox, on disk or staged,
# differs from BLOB.
_inbox_dirty() {
  [[ $(git -C "$main" hash-object --path="$inbox_path" -- "$main/$inbox_path") != "$1" ||
    $(git -C "$main" rev-parse --verify --quiet ":$inbox_path" || true) != "$1" ]]
}
# _move_trunk OLD NEW WHY → update the main checkout's files, then dev, from OLD
# to NEW; read-tree refuses when an uncommitted change would be overwritten. When
# the update changes an inbox with uncommitted edits, read-tree moves everything
# else (so a refusal leaves the user's file untouched), then the working copy
# becomes the merge of OLD's copy, itself and NEW's copy, still uncommitted.
_move_trunk() {
  local old=$1 new=$2 why=$3 a b tmp="" target=$2 work=$main/$inbox_path gd
  git -C "$main" update-index -q --refresh >/dev/null 2>&1 || true
  a=$(git -C "$main" rev-parse --verify --quiet "$old:$inbox_path" || true)
  b=$(git -C "$main" rev-parse --verify --quiet "$new:$inbox_path" || true)
  if [[ -n $a && -n $b && $a != "$b" && -f $work ]] && _inbox_dirty "$a"; then
    tmp=$(mktemp -d "${TMPDIR:-/tmp}/risa-move-trunk.XXXXXX")
    git -C "$main" cat-file blob "$a" > "$tmp/base" &&
      cp "$work" "$tmp/ours" &&
      git -C "$main" cat-file blob "$b" > "$tmp/theirs" &&
      _inbox_merge "$tmp/base" "$tmp/ours" "$tmp/theirs" "$tmp/merged" &&
      GIT_INDEX_FILE=$tmp/index git -C "$main" read-tree "$new" &&
      GIT_INDEX_FILE=$tmp/index git -C "$main" update-index --cacheinfo "100644,$a,$inbox_path" &&
      target=$(GIT_INDEX_FILE=$tmp/index git -C "$main" write-tree) ||
      { rm -rf "$tmp"; die "dev-sync: couldn't merge the inbox; nothing changed"; }
  fi
  if ! git -C "$main" read-tree -m -u "$old" "$target"; then
    [[ -z $tmp ]] || rm -rf "$tmp"
    die "dev-sync: uncommitted changes in $main touch files the update changes: commit or stash them, then: ${prd_cmd} dev-sync"
  fi
  if [[ -n $tmp ]]; then
    gd=$(git -C "$main" rev-parse --absolute-git-dir)
    git -C "$main" update-index --cacheinfo "100644,$b,$inbox_path"
    cp -p "$work" "$gd/$project_name-inbox-merged"
    cat "$tmp/merged" > "$gd/$project_name-inbox-merged"
    mv "$gd/$project_name-inbox-merged" "$work"
    rm -rf "$tmp"
    echo "dev-sync: kept your uncommitted lines in $inbox_path"
  fi
  git -C "$main" update-ref -m "dev-sync: $why" "refs/heads/$trunk" "$new" "$old" ||
    die "dev-sync: $trunk moved meanwhile; rerun ${prd_cmd} dev-sync"
  relink_types "$main" "$old"
}
# relink_types DIR BEFORE → after a landing, sync or dev-sync moved the checkout at
# DIR from commit BEFORE: relinks .risa-types when the move changed the project's
# risaVersion (types-link.ts moved, RISA-1981), in a project that uses the link (one
# there, or its .gitignore line; else node never starts). One line or none, never a
# failure: one that can't relink names the hand command.
relink_types() {
  [[ -n ${2:-} && $(git -C "$1" rev-parse HEAD 2>/dev/null) != "$2" ]] || return 0
  [[ -L $1/.risa-types ]] || grep -qsE '^[[:space:]]*/?\.risa-types/?[[:space:]]*$' "$1/.gitignore" || return 0
  node "$loops_lib_dir/config/types-link.ts" moved "$1" "$2" || true
}
